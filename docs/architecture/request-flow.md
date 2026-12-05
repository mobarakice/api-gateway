# Request flow

One request, from socket to log line, with the class and method for each step. Everything here runs on the
request's Vert.x event loop. Related: [plugin execution](plugin-execution.md),
[config lifecycle](config-lifecycle.md).

## Main path (proxied request)

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant P as Pipeline
    participant H as SnapshotHolder
    participant R as Router
    participant X as ExchangeImpl
    participant PL as Plugins
    participant F as HttpForwarder
    participant PC as ProxyCall
    participant U as Upstream
    C ->> P: Pipeline.handle(request)
    P ->> P: RequestIds.next(), RequestTelemetry.begin()
    P ->> H: current()
    H -->> P: Snapshot (used until the request ends)
    P ->> P: RequestValidator.check(), Pipeline.host()
    P ->> R: Router.match(host, method, path, query, headers)
    R -->> P: RouteMatch (CompiledRoute, path params)
    P ->> P: request.pause()
    P ->> X: new ExchangeImpl(...), run()
    Note over X: constructor derives client IP, strips identity headers, sets forwarding headers
    loop REWRITE, ACCESS, BEFORE_PROXY
        X ->> PL: RequestPlugin.onRequest(exchange)
        PL -->> X: Outcome.CONTINUE
    end
    X ->> F: Forwarder.forward(exchange)
    F ->> F: reconcile(snapshot) if newer, UpstreamState lookup
    F ->> PC: new ProxyCall(...).start()
    PC ->> PC: attemptStart(): CircuitBreaker.tryAcquire(), UpstreamState.pick()
    opt target is a host name
        PC ->> PC: TargetResolver.resolve(host, allow list)
    end
    PC ->> U: connect(), then send(): body piped with backpressure
    U -->> PC: response head
    PC ->> PC: onResponse(): metrics, breaker and health, retry decision
    PC ->> X: respond(): ResponseTap.onHead(), beginResponse(status, headers)
    X ->> PL: runHeaderFilters(): onResponseHeaders()
    PC ->> C: HttpServerResponse.send(body)
    C -->> X: response end: complete(), finish()
    X ->> X: RequestTelemetry.completed()
    X ->> PL: LogPlugin.onComplete()
```

## Where each step lives

| Step | Class and method | Module |
|---|---|---|
| Listeners, one per event loop | `GatewayServer.start`, `TrafficVerticle.start` | `gateway-app` |
| Entry point | `Pipeline.handle` | `gateway-core` |
| Framing, path and size checks | `RequestValidator.check` | `gateway-core` |
| Routing | `Router.match`, `RouteTrie` | `gateway-core` |
| Forwarding and identity headers | `ExchangeImpl` constructor, `Headers.forwardable` | `gateway-core` |
| Plugin chain | `ExchangeImpl.run` | `gateway-core` |
| Upstream selection | `HttpForwarder.forward`, `UpstreamState.pick`, `Balancer` | `gateway-proxy` |
| Attempt, retry, timeouts | `ProxyCall` | `gateway-proxy` |
| SSRF check at connect | `TargetResolver.resolve` | `gateway-proxy` |
| Response head and filters | `ProxyCall.respond`, `ExchangeImpl.beginResponse` | both |
| End of exchange | `ExchangeImpl.complete`, `clientGone`, `finish` | `gateway-core` |
| Metrics, access log, spans | `GatewayTelemetry` (`RequestTelemetry`) | `gateway-app` |

## Rejected before routing

These call `Pipeline.reject`. No plugin runs, including header filters and log plugins.

| Check | Status |
|---|---|
| `SnapshotHolder.current()` is null | 503 |
| `CONNECT` | 501 |
| Bad path, framing or `Host` | 400 |
| `Content-Length` over `settings.maxRequestBodyBytes` | 413 |
| `Router.match` finds nothing (also a method mismatch) | 404 |

## Answered by the gateway after routing

```mermaid
flowchart TD
  run["ExchangeImpl.run"] --> p["plugin.onRequest"]
  p -- CONTINUE --> more{more plugins?}
  more -- yes --> p
  more -- no --> tenant{tenant route without principal?}
  tenant -- yes --> r401["respond 401"]
  tenant -- no --> fwd["Forwarder.forward"]
  p -- "STOP: respond / respondWith" --> sent["response sent by the plugin"]
  p -- PENDING --> wait["wait for async work"]
  wait -- "resume()" --> run
  wait -- "respond()" --> sent
  p -- throws --> r500["respond 500"]
  r401 --> fin["ExchangeImpl.finish: telemetry, LOG plugins"]
  sent --> fin
  r500 --> fin
```

## Upstream failures

```mermaid
flowchart TD
  a["ProxyCall.attemptStart"] --> br{breaker admits?}
  br -- no --> e503["finish 503"]
  br -- yes --> go["connect, send"]
  go -- "response" --> on["onResponse"]
  go -- "connect error, reset, timeout" --> failed["attemptFailed"]
  on -- "retryable status and mayRetry" --> sch["scheduleRetry: backoff with jitter"]
  on -- otherwise --> resp["respond"]
  failed -- "mayRetry" --> sch
  failed -- otherwise --> err["finish 502, 503 or 504"]
  sch --> a
```

| Event | Method | Result |
|---|---|---|
| Connect or protocol error, reset | `attemptFailed` | 502 |
| Resolved address denied | `attemptFailed` | 502, not retried |
| Pool wait queue full | `attemptFailed` | 503, not retried |
| First-byte timeout / total timeout | `attemptFailed` / `timeout` | 504 (total is never retried) |
| Streamed body over the limit | `tooLarge` | 413 |
| Client disconnects | `ExchangeImpl.clientGone`, `ProxyCall.clientGone` | upstream reset, recorded as 499 if nothing was sent |
| Failure after the response head | `ExchangeImpl.respond` | stream reset |

`mayRetry` requires: attempts left, an allowed method, the retry condition, an unsent body (except for
connect failures), and the route's `RetryBudget` ([ADR 0017](../adr/0017-upstream-resilience.md)).
