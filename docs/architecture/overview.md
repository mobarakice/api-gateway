# Architecture overview

## Deployables

| Deployable | Form | Talks to |
|---|---|---|
| Gateway (data plane) | Native binary, Linux container | Clients, upstreams, etcd (read-only on config; writes its own `nodes/` key), Redis, OIDC/JWKS, OTLP collector and the `bitmap-auth` permission service (all optional) |
| Control plane (Admin API) | Native preferred, JVM fallback | etcd (write role), OIDC provider (JWKS), audit file (optional) |
| Admin console | Static assets served by a minimal non-root static server | Admin API and OIDC provider (sign-in), over HTTPS |
| etcd | 3-node cluster, TLS + auth | — |
| Redis | Optional | Gateway only (global rate limits, L2 cache, `bitmap-auth` bitmaps) |
| Permission service | Optional, owned by the auth service | Gateway only: `bitmap-auth` fallback when Redis fails (ADR 0030) |

```mermaid
flowchart LR
  client([Clients]) -->|HTTP/1.1, h2, TLS| gw1[Gateway pod]
  client --> gw2[Gateway pod]
  gw1 -->|pooled h1/h2| up[(Upstreams)]
  gw2 --> up
  gw1 -.->|watch, heartbeat| etcd[(etcd cluster)]
  gw2 -.-> etcd
  gw1 -.->|opt-in, timeout| redis[(Redis)]
  gw1 -.->|bitmap-auth fallback, breaker| perms[(Permission service)]
  admin([Admins]) --> console[Admin console]
  console -->|HTTPS + OIDC token| cp[Control plane / Admin API]
  cp -->|txn, write role| etcd
  cp -.->|optional| audit[(Audit file)]
```

## Modules

| Module | Responsibility | Depends on |
|---|---|---|
| `config-model` | Config records (routes, services, upstreams, consumers, credentials, plugin config sets, policies, settings), decoder and validator, JSON Schemas for every plugin | Jackson |
| `gateway-core` | Immutable `Snapshot` + `SnapshotCompiler`, segment route trie, plugin SPI and static `PluginRegistry`, request pipeline, `Forwarder` and telemetry SPIs | `config-model`, Vert.x core |
| `gateway-plugins` | Built-in plugins ([index](../plugins/README.md)), OIDC key sets, minimal RESP2 Redis client | `gateway-core`, Caffeine |
| `gateway-proxy` | Upstream pools, load balancers, health checks, circuit breaker, retries + budget, streaming proxy, SSRF connect-time check | `gateway-core` |
| `gateway-config` | etcd HTTP/JSON client, config worker (envelopes, sync, watch, LKG, heartbeat), file source | `gateway-core`, `gateway-observability` |
| `gateway-observability` | In-house metric registry and Prometheus text, W3C trace context and OTLP/HTTP export, SLF4J JSON log provider | SLF4J API |
| `gateway-app` | `main`, constructor wiring, server bootstrap, telemetry wiring, Native Image metadata | the five gateway modules above |
| `control-plane` | Admin API, authn/authz, validation, change sets, publish/rollback, migrations, audit | `config-model`, `gateway-config`, `gateway-core`, `gateway-plugins`, `gateway-observability` |
| `admin-console` | React + TS console (pnpm, not Gradle) | Admin API |
| `test-support` | Test-only PKI, etcd and Redis Testcontainers fixtures | Bouncy Castle, Testcontainers |
| `integration-tests` | Testcontainers suites against the gateway and control-plane processes (JVM and native) | `gateway-app`, `control-plane`, `test-support` |
| `benchmarks` | JMH microbenchmarks (`./gradlew :benchmarks:jmh`) | gateway modules |

## Request flow

Class and method detail: [request flow](request-flow.md), [plugin execution](plugin-execution.md).

```mermaid
sequenceDiagram
  participant C as Client
  participant EL as Event loop (Vert.x)
  participant S as SnapshotHolder
  participant P as Compiled plugin chain
  participant U as Upstream pool
  C->>EL: request
  EL->>S: read current snapshot (one volatile read)
  EL->>EL: framing, path and body-size validation
  EL->>S: host check + trie lookup -> CompiledRoute
  EL->>P: rewrite -> access -> before-proxy
  alt short-circuit (401/403/429/cache hit)
    P-->>C: response
  else proxy
    P->>U: select target (LB, breaker), stream body with backpressure
    U-->>P: response head
    P->>P: header-filter, response tap
    P-->>C: streamed response
  end
  P->>P: telemetry (metrics, access log, span), then log phase
```

A request captures the snapshot once at the start and uses it to the end, so a config swap mid-request
is invisible to it.

## Config publish-to-apply

Class and method detail: [config lifecycle](config-lifecycle.md).

```mermaid
sequenceDiagram
  participant A as Admin (console)
  participant CP as Control plane
  participant E as etcd
  participant W as Config worker (each gateway)
  participant G as Gateway event loops
  A->>CP: POST /changesets/{id}/publish (If-Match)
  CP->>CP: validate against shared schemas, referential integrity, size + op-count limits
  CP->>E: Txn(compare mod_revision of every touched key puts/deletes history entry)
  E-->>CP: succeeded @ revision R
  E-->>W: watch events (R)
  W->>W: debounce (100 ms), apply to working copy, validate, compile
  W->>G: SnapshotHolder.publish(newSnapshot)
  W->>W: persist LKG (R) to disk
  W->>E: update leased nodes/{gatewayId} = {appliedRevision: R, status}
  CP->>E: GET /gateways reads node keys
```

## Thread ownership

| Component | Thread(s) | Rule |
|---|---|---|
| HTTP server, routing, plugin chain, proxy | Vert.x event loops, one per core (`GW_EVENT_LOOPS`) | Never blocks. No etcd calls |
| Upstream connections | Same event loop as the inbound request | One client and pool per upstream per event loop |
| Upstream DNS resolution | Vert.x worker pool, results cached | Off the event loop |
| Config worker (watch, debounce, compile, LKG write) | Worker-threaded verticle | Compiles off the event loop; publishes with one volatile write |
| File config source | Vert.x worker pool | Reads and compiles off the event loop |
| Node heartbeat (lease keepalive) | Config worker context | Async etcd calls |
| JWKS / OIDC discovery refresh | Async `HttpClient` and timers on one context | Off the hot path; unknown-`kid` refresh rate limited |
| Active health checks | Timers and async client on one context per process | Verdicts shared with all event loops |
| Redis client | Own RESP2 client, one connection on one context | Timeout + fail-open/closed on every call |
| Permission-service client (`bitmap-auth`) | Async `HttpClient` from the request's event loop | Only when Redis fails; deadline, breaker, in-flight cap (ADR 0030) |
| Metrics scrape | Vert.x worker pool | Rendered off the event loop |
| Logging | Caller renders; one `gw-log-writer` daemon drains a bounded queue | Drops (and counts) instead of blocking when full |
| Trace export | One `gw-trace-exporter` thread | Bounded queue; drops and counts |
| Control plane handlers | Two event loops; validation (dry run) on the worker pool | Not latency-critical |

## Key design choices

- **Snapshot.** An immutable object graph: route trie, compiled routes (per-route plugin chain arrays per
  phase), upstream definitions, consumer, API key and revoked-token indexes, cache purges. Built from the whole
  key space at one etcd revision, validated, compiled, then published with one volatile write (`SnapshotHolder.publish`).
  A long-lived holder (upstream pools, breaker state) is keyed by stable ID, so a swap does not reset
  traffic state unless the upstream's definition changed.
- **Plugins.** Each plugin is a factory that turns validated JSON config into an immutable instance at
  compile time. Precedence: consumer > route > service > global. A route with no enabled plugin for a
  phase gets an empty array for it, so a disabled feature costs nothing per request.
- **Routing.** A host table (exact, then wildcard suffix) leads to per-host segment tries over path
  segments (static > param > prefix/catch-all), then a priority-ordered predicate list per leaf
  (method bitmask, header, query).
- **Errors.** Public errors are generic RFC 9457-shaped bodies with a request ID and no upstream detail.

## Roadmap

See [`PROGRESS.md`](../../PROGRESS.md). M0–M9 are done (docs, build and native, core and proxy, config worker,
security and traffic plugins, control plane, console, observability, deployment). M10 (benchmarks, profiling,
JVM vs native report) is not started.

## ADRs

| ADR | Title | Status |
|---|---|---|
| [0001](../adr/0001-record-architecture-decisions.md) | Record architecture decisions | Accepted |
| [0002](../adr/0002-module-layout.md) | Module layout | Accepted |
| [0003](../adr/0003-vertx-networking-core.md) | Vert.x 5 as the networking core | Accepted |
| [0004](../adr/0004-no-spring-boot.md) | No Spring Boot | Accepted |
| [0005](../adr/0005-json-library.md) | JSON with Jackson | Accepted |
| [0006](../adr/0006-metrics-and-tracing.md) | Metrics: Micrometer + Prometheus; tracing: OpenTelemetry | Superseded by 0023 |
| [0007](../adr/0007-logging-backend.md) | Logging backend | Accepted |
| [0008](../adr/0008-native-gc.md) | Native Image garbage collector | Proposed (measured in M10) |
| [0009](../adr/0009-etcd-client.md) | etcd client | Accepted |
| [0010](../adr/0010-dependency-vulnerability-scan.md) | Dependency vulnerability scan | Accepted |
| [0011](../adr/0011-snapshot-and-plugin-chains.md) | Immutable snapshots and compile-time plugin chains | Accepted |
| [0012](../adr/0012-routing.md) | Routing: host table + segment radix trie | Accepted |
| [0013](../adr/0013-request-validation-and-forwarding.md) | Request validation, path policy and forwarding headers | Accepted |
| [0014](../adr/0014-config-worker.md) | etcd config worker, last-known-good store and node heartbeat | Accepted |
| [0015](../adr/0015-authentication-and-ssrf.md) | Authentication (JWT/OIDC, API keys), token revocation, and SSRF rules | Accepted |
| [0016](../adr/0016-authorization-tenants-and-consumer-precedence.md) | Authorization (RBAC/ABAC), tenant isolation, and consumer-scope plugin precedence | Accepted |
| [0017](../adr/0017-upstream-resilience.md) | Upstream resilience: retries, retry budget, circuit breaker, health checks | Accepted |
| [0018](../adr/0018-rate-limiting-and-redis.md) | Rate limiting and the Redis client | Accepted |
| [0019](../adr/0019-response-cache.md) | Response cache | Accepted |
| [0020](../adr/0020-control-plane.md) | Control plane: change sets, single-transaction publish, validation, Admin API auth | Accepted |
| [0021](../adr/0021-audit-retention.md) | Audit events and retention | Accepted |
| [0022](../adr/0022-admin-console.md) | Admin console: stack, sign-in, schema forms, CSP, local stack | Accepted |
| [0023](../adr/0023-in-house-metrics-and-tracing.md) | In-house metrics registry and W3C/OTLP tracing | Accepted |
| [0024](../adr/0024-etcd-on-kubernetes.md) | etcd on Kubernetes: a dedicated StatefulSet, operated by Jobs | Accepted |
| [0025](../adr/0025-local-admin-login.md) | Local admin login without an identity provider | Accepted |
| [0026](../adr/0026-revocation-sweeper.md) | Revoke by pasting a JWT; remove expired revocations automatically | Accepted |
| [0027](../adr/0027-request-pattern-matching.md) | Pattern matching in the request path: uri-blocker, header-blocker, regex rewrite (RE2J) | Accepted |
| [0028](../adr/0028-schema-driven-console.md) | Schema-driven console: object schemas, compact forms, JSON editor (CodeMirror 6) | Accepted |
| [0029](../adr/0029-route-publish-dashboard-docs.md) | Route publish state (`enabled`), dashboard summary endpoint, in-console docs | Accepted |
| [0030](../adr/0030-bitmap-auth-and-service-fallback.md) | `bitmap-auth`: Redis permission bitmaps, permission-service fallback; amends invariant 2 | Accepted |
