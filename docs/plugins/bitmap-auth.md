# `bitmap-auth`

Checks each request against permission bitmaps in Redis, which the auth service writes at login. The rule is
`(role OR allow) AND NOT deny`: a deny always wins. When Redis fails, an optional permission service decides
instead, behind a circuit breaker.

Phase ACCESS · priority 1050 (after `jwt` and `key-auth`, before `authz` and `rate-limit`) ·
[ADR 0030](../adr/0030-bitmap-auth-and-service-fallback.md) · design background in
[`docs/bitmap-auth/`](../bitmap-auth/architecture.md)

```json
{
  "name": "bitmap-auth",
  "config": {
    "fallback": { "enabled": true }
  }
}
```

It needs an authenticating plugin earlier in the chain, usually [`jwt`](jwt.md) with the auth service's HS256
secret file. Without one, every request gets 401. Do not attach it to the login route.

| Field                           | Type    | Default                      | Notes                                                                                   |
|---------------------------------|---------|------------------------------|-----------------------------------------------------------------------------------------|
| `claims.uid`                    | string  | `uid`                        | Claim with the user ID (dotted paths allowed)                                           |
| `claims.sid`                    | string  | `sid`                        | Claim with the session ID                                                               |
| `claims.roleId`                 | string  | `roleId`                     | Claim with the role ID                                                                  |
| `chunkSize`                     | integer | `256`                        | Bits per chunk key, 8–4194304. Must match the auth service (`app.bitmap.chunk-size`)    |
| `permIndexKey`                  | string  | `perm:index`                 | Redis hash: `METHOD:/path` → bit index                                                  |
| `keys.role`                     | string  | `role:{roleId}:perm:{chunk}` | Must contain `{roleId}` and `{chunk}`                                                   |
| `keys.allow`                    | string  | `user:{uid}:allow:{chunk}`   | Must contain `{uid}` and `{chunk}`                                                      |
| `keys.deny`                     | string  | `user:{uid}:deny:{chunk}`    | Must contain `{uid}` and `{chunk}`                                                      |
| `permCacheSeconds`              | integer | `60`                         | How long the gateway caches a bit index, 0–3600 (0 = look it up on every request)       |
| `negativeCacheSeconds`          | integer | `5`                          | How long an unregistered permission key is cached as unknown, 0–3600                    |
| `redisTimeoutMs`                | integer | `25`                         | Budget per Redis command, 1–5000                                                        |
| `fallback.enabled`              | boolean | `false`                      | Ask the permission service when Redis fails (needs `GW_BITMAP_AUTH_SERVICE_URL`)        |
| `fallback.timeoutMs`            | integer | `200`                        | Hard deadline per service call, 1–10000                                                 |
| `fallback.decisionCacheSeconds` | integer | `5`                          | How long a service answer is reused for the same session and permission, 0–300         |
| `forwardIdentity`               | boolean | `true`                       | Send `x-user-id`, `x-session-id` and `x-role-id` upstream when the request is allowed   |

Key templates may contain only `[A-Za-z0-9:{}_.|/-]`. Only `{uid}`, `{roleId}` and `{chunk}` are
placeholders; any other brace is kept as is, so Redis Cluster hash tags work:
`{user:{uid}}:allow:{chunk}` renders as `{user:42}:allow:0`.

## Per request

1. Read `uid`, `sid` and `roleId` from the principal's claims. Each must be a single value of 1–64 characters
   from `[A-Za-z0-9_.-]`, which stops anyone injecting extra text into a Redis key. A missing or malformed
   claim gives **401** with `WWW-Authenticate: Bearer`.
2. Build the permission key from the method and the matched **route's path template**, for example
   `GET:/api/orders/{id}`. The raw request path is never used, so `perm:index` entries must use the
   same templates as the routes. A `prefix` route uses its configured path for every path under it, so attach
   the plugin to `template` or `exact` routes.
3. Look up the bit index: from the gateway's cache, otherwise `HGET perm:index <key>`. If the key is not
   registered, the answer is **403** (deny by default).
4. Compute `chunk = index / chunkSize` and `offset = index % chunkSize`, then run one `EVALSHA` that reads
   `GETBIT` on the deny, role and allow chunk keys. A missing key reads as 0, so users without overrides need no
   allow or deny keys.
5. Allowed: the request continues, with the identity headers set. Denied: **403**.

The bitmaps themselves are never cached in the gateway: a change the auth service writes to Redis takes effect
on the next request. Bit indexes are cached for `permCacheSeconds`. The `x-user-id`, `x-session-id` and
`x-role-id` headers are always stripped from client requests, on every route, so a client cannot spoof them.

## When Redis fails

A Redis failure is a timeout, a lost connection, an error reply (such as an ACL denial) or an unexpected reply.
After one, the gateway skips Redis for 1 s, so a dead Redis adds no latency, and then tries again.

| Situation | Response |
|---|---|
| `fallback.enabled` is false, or no `GW_BITMAP_AUTH_SERVICE_URL` | **503**, `Retry-After: 1` |
| The service answers `{"allowed": true}` | Continue (cached for `decisionCacheSeconds`) |
| The service answers `{"allowed": false}` | **403** (cached the same way) |
| The service times out, answers non-200, or sends a malformed body | **503**; counts as a breaker failure |
| The breaker is open, or `GW_BITMAP_AUTH_SERVICE_MAX_INFLIGHT` calls are already in flight | **503** at once; the service is not called |

The plugin never fails open. Service answers are cached per `uid|sid|roleId|permKey`, so a revoked session
does not reuse an answer given to another session.

### Permission service contract

The gateway calls this; the auth service implements it.

```http
POST {GW_BITMAP_AUTH_SERVICE_URL}
Authorization: Bearer <contents of GW_BITMAP_AUTH_SERVICE_TOKEN_FILE>
Content-Type: application/json

{"uid": "42", "sid": "8f1c…", "roleId": "2", "method": "GET", "permKey": "GET:/api/orders/{id}"}
```

```http
HTTP/1.1 200 OK
Content-Type: application/json

{"allowed": true}
```

- Evaluate the same rule from the database: `(role OR allow) AND NOT deny`. An unregistered `permKey` is
  `{"allowed": false}`.
- The service may also check that `sid` is a live session.
- Answer 200 for both decisions. Any other status, a body over 4 KiB, a body without a boolean `allowed`, or
  a redirect counts as a failure, not a denial.
- Answer fast. The gateway gives up after `fallback.timeoutMs`.
- Only gateways should be able to reach the service (NetworkPolicy), and it should check the bearer token.

### Circuit breaker

The breaker is shared by every route in the gateway process and is configured with environment variables
([configuration](../operations/configuration.md)).

- **Closed.** The last `GW_BITMAP_AUTH_BREAKER_WINDOW` results are kept (default 50). Once at least
  `MIN_CALLS` (10) are recorded and `FAILURE_RATE` % (50) of them failed, the breaker opens.
- **Open.** Calls are refused for `OPEN_MS` (10000).
- **Half-open.** `HALF_OPEN_CALLS` (3) trial calls go through. One failure re-opens the breaker; all
  succeeding closes it.

## Redis

- **ACL.** The gateway user needs `+hget +getbit +evalsha +eval` on the bitmap keys, for example
  `~perm:index ~role:* ~user:*`. It needs no write access to them.
- **Redis Cluster.** The default layout puts the role, allow and deny keys in different hash slots. A script
  over three keys must have them in one slot, so on a cluster use the hash-tagged templates, for example
  `{user:{uid}}:role:{roleId}:perm:{chunk}`, and have the auth service write the same keys. The gateway's Redis
  client itself does not support cluster redirects (ADR 0018), so use a single primary or a proxy.

## Metrics

| Metric | Labels |
|---|---|
| `gw_bitmap_auth_decisions_total` | `result` = `allow`, `deny`, `unauthenticated`, `unavailable`; `source` = `redis`, `service`, `cache`, `none` |
| `gw_bitmap_auth_service_calls_total` | `result` = `ok`, `failed`, `rejected` (breaker), `saturated` (in-flight cap) |
| `gw_bitmap_auth_service_breaker_open` | – |
| `gw_bitmap_auth_service_inflight` | – |

The alert `GatewayBitmapAuthBreakerOpen` is described in the
[observability runbook](../operations/observability.md#gatewaybitmapauthbreakeropen).

Source: [`BitmapAuthPluginFactory`](../../gateway-plugins/src/main/java/apigw/plugins/bitmapauth/BitmapAuthPluginFactory.java),
`BitmapAuthService`, `RedisBitmapStore`, `PermissionServiceClient`, `ServiceBreaker` ·
[schema](../../config-model/src/main/resources/schemas/plugins/bitmap-auth.json)
