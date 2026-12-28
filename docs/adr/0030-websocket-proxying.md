# 0030 WebSocket proxying

- Status: Accepted (2026-12-28)
- Amends: [0013](0013-request-validation-and-forwarding.md) (`Upgrade` is no longer always dropped)

## Context
Clients sign in with a JWT or an API key and then want one connection that carries live updates both ways. The
gateway dropped `Upgrade` like any hop-by-hop header, so a handshake reached the upstream as a plain GET and failed.

A WebSocket differs from a request in three ways that matter to a gateway:

- After the `101` the bytes are no longer HTTP. A proxy that starts relaying on a half-valid handshake lets a client
  send requests past the plugins (request smuggling).
- It lives for hours. The credential is checked once, but may expire or be revoked while the connection is open.
- Browsers cannot set headers on it, so `Authorization` and `x-api-key` are not available to a web page.

## Options
Relay:

1. **Parse messages** (Vert.x `ServerWebSocket` to `WebSocket`). Allows a message size limit, gateway pings and a
   close code such as "token expired". Costs unmasking, re-masking and buffering of every frame, and the gateway has
   to follow every extension the two ends negotiate. Rejected for now.
2. **Relay bytes** after the handshake. *Chosen*: extensions and message sizes stay between client and upstream, and
   an idle connection costs little. The price: a connection the gateway ends has no close frame, so clients see code
   1006.

Credential from browsers:

1. **Token in the URL.** URLs end up in logs, histories and proxies. Rejected.
2. **A one-time ticket** issued by the gateway. Needs shared state between gateways and an endpoint of our own.
   Rejected.
3. **A subprotocol entry**, `Sec-WebSocket-Protocol: apigw.auth, bearer.<token>`: the only header a browser lets a
   page fill in. *Chosen*, opt-in per plugin.

Expiry: check at the handshake only, or for as long as the connection is open. *Chosen*: the latter. Otherwise
revoking a stolen token would not end the connection opened with it.

## Decision
- **Opt-in per route**: `websocket: {"maxConnections": 1000}`. The limit is per route and gateway process; beyond it
  the handshake gets 503. Without the block nothing changes. Other requests on the route are plain HTTP as before.
- **Handshake** (`WebSocketHandshake`, HTTP/1.1 only): `GET`, no body, exactly one `Upgrade: websocket`, version 13
  (else 426) and one valid key (else 400). Then the route's normal plugin chain runs, so a refusal is an ordinary
  401, 403 or 429. `cache` skips handshakes.
- **Switch only on a valid `101`**: `Upgrade`, `Connection`, the matching `Sec-WebSocket-Accept`, and only a
  subprotocol that was offered. Anything else that claims to be a `101`, on any request, is a 502 and its connection
  is closed. Every other status goes back as a normal response.
- **Credentials**: `websocketProtocol: true` on `jwt` (`bearer.<token>`) and `key-auth` (`apikey.<key>`). The header
  wins if both are sent. Several entries of one kind are refused. A plugin with the setting on always removes its
  entry before proxying (with it off, the entry is an unknown subprotocol and goes upstream like any other); the
  token or key is then forwarded only if the plugin is set to forward it (`forwardToken`, `hideCredentials`). If the
  upstream picks no subprotocol, the gateway answers `apigw.auth`, because browsers fail a connection whose offers all
  go unanswered.
- **`ConnectionGrant`**: what an open connection depends on, given by the plugin that authenticated it. Once a
  second each event loop checks its connections against the clock and, after a config change, against the new
  snapshot. A connection ends when its token expires or is revoked, its key, secret or consumer is gone, or its route
  is unpublished, deleted, moved to another tenant or no longer allows WebSockets.
- **Upstream side**: `ProxyCall` is reused, so balancing, the SSRF check, the circuit breaker and connect retries
  apply. Connections come from a separate HTTP/1.1 client (up to 10,000 per target and event loop), so open
  WebSockets never use up `pool.maxConnections`.
- **Limits in time**: `connectMs` and `firstByteMs` apply to the handshake; `idleMs` and `totalMs` do not apply to an open
  connection. A connection with no data in either direction for 58 s is closed, just before the listener's own 60 s
  timeout would do it without a reason.
- **Shutdown**: connections are closed at random times over 80 % of `GW_SHUTDOWN_GRACE_SECONDS`, so clients do not
  all reconnect at once.
- **Telemetry**: the request is recorded when the handshake ends (`code="1xx"`). The connection has its own metrics
  (open, refused, closed by reason, bytes) and one access-log line at its end.

Not included: WebSocket over HTTP/2 (RFC 8441), per-message authorization or rate limits, and message size limits.

The `Origin` header is not checked. The gateway's credentials are never sent by a browser on its own, so another
site's page cannot use them. An upstream that relies on cookies must check `Origin` itself.

## Performance
Nothing is added to other routes. On a route with `websocket`, each request has one extra header lookup. Relayed
buffers are passed on without parsing or copying, and a side that cannot keep up pauses the other. The one-second
check is a clock comparison per connection, plus a few map lookups per connection after a config change. No throughput
benchmark was run.

## Memory
An open connection holds two sockets, their handlers and a small tunnel object. It holds neither the exchange nor the
snapshot, so old configurations are not kept alive by long connections. Per connection cost was not measured; size
`maxConnections` with your own load test.

## Native Image
No new dependency, reflection or resource. SHA-1 for the accept value comes from the JDK.

## Operational impact
- Gateways older than this version reject `websocket` and `websocketProtocol` as unknown and keep their previous
  snapshot (invariant 6). Upgrade every gateway before using them.
- Clients must send a ping (or data) at least every 50 s or so, and reconnect with a fresh token when closed.
- A load balancer in front needs an idle timeout above the ping interval and must pass `Upgrade` through.
- `gw_upstream_inflight` includes open WebSockets.
- A change to the connection settings or targets of an upstream closes its WebSockets after 30 s, when the old pool
  is retired.
- Adding an authentication plugin to a route does not end connections opened without one, and removing a JWT issuer or
  rotating its keys does not end connections already accepted. They end when their token expires. To end them now,
  unpublish the route or revoke the token.
