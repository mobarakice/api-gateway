# Route

Says which requests match and which [service](service.md) receives them.
Chain: **route** → [service](service.md) → [upstream](upstream.md).

```json
{
   "id": "get-user",
   "hosts": [
      "api.example.com"
   ],
   "methods": [
      "GET"
   ],
   "path": "/users/{id}",
   "match": "template",
   "serviceId": "users",
   "timeouts": {
      "firstByteMs": 3000
   }
}
```

| Field | Type | Default | Notes |
|---|---|---|---|
| `id` | string | required | `[A-Za-z0-9][A-Za-z0-9._-]{0,127}`, unique |
| `path` | string | required | Starts with `/`; no `//`, `?`, `#`, `%`, `.` or `..` segments |
| `serviceId` | string | required | An existing service |
| `match` | string | `prefix` | `prefix`, `exact`, `template` |
| `hosts` | string[] | any | Lower case; `*.example.com` allowed |
| `methods` | string[] | any | Upper case |
| `headers` | object | none | Header names (case-insensitive) with exact values |
| `query` | object | none | Parameters with exact values, compared as sent (still encoded) |
| `priority` | integer | `0` | Higher wins |
| `timeouts` | object | inherited | See [service](service.md#timeouts) |
| `retries` | object | inherited | Replaces the service's [retries](service.md#retries) as a whole |
| `plugins` | object[] | none | [Plugins](../plugins/README.md); override service and global ones by name |
| `preserveHost` | boolean | `false` | Send the client's `Host` upstream instead of the target's |
| `websocket` | object | off | Present = WebSocket handshakes are allowed ([below](#websockets)) |
| `websocket.maxConnections` | integer | `1000` | 1–100000. Open WebSockets of this route on one gateway; more get 503 |
| `enabled` | boolean | `true` | `false` = unpublished: kept and validated, but not served ([below](#unpublished-routes)) |
| `tenantId` | string | none | Only this tenant's principals; needs an auth plugin |

## Unpublished routes

A route with `"enabled": false` is decoded, validated and compiled like any other (its service, plugins
and tenant rule must be valid), but it is left out of the router: its requests fall through to the next
matching route or get a 404. It keeps its history, and setting `enabled` back to `true` publishes it as
it was. An unpublished route may have exactly the same conditions as a published one, so a replacement
can be staged dark. The console's **Publish** and **Unpublish** buttons stage this field (ADR 0029);
like every edit it reaches the gateways only when its change set is published. `gw_snapshot_routes`
counts published routes only.

## WebSockets

A **WebSocket** is one long-lived connection that carries messages both ways. `"websocket": {}` allows them on the
route; without it a handshake (the request that opens one) reaches the upstream as a plain GET. Normal requests on the
route work as before. If `methods` is set it must include `GET`.

- The route's plugins run once, on the handshake: a bad credential gets 401, 403 or 429 and nothing is opened.
  `authz` and `rate-limit` do not see single messages.
- The connection is relayed only after the upstream accepts with a valid `101`. Any other answer goes back as a
  normal response.
- `timeouts.connectMs` and `timeouts.firstByteMs` apply to the handshake. `idleMs` and `totalMs` do not apply to an
  open connection.
- The gateway closes a connection when nothing was sent either way for 58 s, when its token expires or is revoked,
  when its API key or consumer is removed, and when the route is unpublished, deleted, moved to another tenant or loses
  `websocket`. Clients see close code 1006 (closed without a reason).
- HTTP/1.1 only (`ws://`, or `wss://` over TLS). There is no message size limit.

How to connect, also from a browser: [WebSocket guide](../guides/websockets.md). Reasons:
[ADR 0030](../adr/0030-websocket-proxying.md).

## Path matching

| `match` | `/users` or `/users/{id}` matches |
|---|---|
| `prefix` | `/users`, `/users/42`, not `/users-old` (segment-bounded) |
| `exact` | `/users` only; `/users/` is a different path |
| `template` | `/users/42`; each `{name}` is one whole, non-empty segment |

Template parameters are available to `request-transform` and `authz`. The path sent upstream is the
request path unchanged, unless [`request-transform`](../plugins/request-transform.md) rewrites it.

## Which route wins
1. Host: exact, then wildcard suffix, then routes without `hosts`. If nothing under one host group matches,
   the next group is tried.
2. Path, segment by segment: a literal segment beats a `{param}`, which beats a shorter prefix.
3. Among routes ending at the same place: `exact` and `template` before `prefix`, then higher `priority`, then
   more `headers` and `query` conditions, then declaration order.

`priority` does not make a shorter path beat a longer one. Two routes with identical conditions and
priority are rejected. No match is a 404, including a method mismatch. `GET` does not imply `HEAD` or
`OPTIONS`.

## Tenants
A tenant route may use a shared (no `tenantId`) service or one of its own tenant, never another tenant's. A
shared route may not use a tenant's service. The same applies between a service and its upstream.

Source: [`Route`](../../config-model/src/main/java/apigw/model/Route.java), `ConfigValidator`, `RouteTrie`,
`Router` · [ADR 0012](../adr/0012-routing.md)

JSON Schema (console forms and suggestions; the decoder stays the authority): [`schemas/objects/route.json`](../../config-model/src/main/resources/schemas/objects/route.json).
