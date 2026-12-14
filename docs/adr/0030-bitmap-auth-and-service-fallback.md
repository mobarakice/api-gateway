# 0030 `bitmap-auth` and the permission-service fallback

- Status: Accepted (2026-12-15)
- Amends: architecture invariant 2 (CLAUDE.md) and [0018](0018-rate-limiting-and-redis.md) ("Redis is the only
  network call allowed in the request path")

## Context
The auth service ([`docs/bitmap-auth/`](../bitmap-auth/architecture.md)) issues HS256 JWTs carrying `uid`, `sid`
and `roleId`. At login it writes permission bitmaps to Redis:

- a role bitmap;
- per-user allow and deny override bitmaps;
- `perm:index`, which maps `METHOD:/path` to a bit index.

An APISIX Lua plugin (`bitmap-auth.lua`) enforced them. We need the same check, `(role OR allow) AND NOT deny`,
as a compiled-in gateway plugin.

One requirement is new: when Redis is unavailable, the gateway must ask the auth service instead, behind a
circuit breaker. Invariant 2 allowed only Redis in the request path, so a second network dependency needs an
explicit decision.

## Options
Redis down:

1. **Fail closed only (503).** Keeps invariant 2. But any Redis incident takes every protected route down.
   Rejected by the requester.
2. **Fail open.** Unacceptable for authorization.
3. **Ask a permission service, guarded.** It is opt-in per route. Each call has a hard deadline. A breaker,
   a cap on calls in flight and a short decision cache keep a dying service from adding latency or load.
   *Chosen.*

Where the service is configured:

1. **In the plugin config (etcd).** An Admin API user could then point the gateway, and its bearer token, at any
   host: a server-side request forgery and token-exfiltration path. Rejected.
2. **In the gateway environment** (`GW_BITMAP_AUTH_SERVICE_*`), like Redis. *Chosen.* The plugin config only
   switches the fallback on and sets its budget.

Permission key:

1. **The Lua heuristic.** Numeric, UUID-like and long segments of the raw path become `{id}`. That is a guess:
   `/users/me` and `/users/42` can fall either way.
2. **The matched route's path template.** It is exact, known when the config compiles, and memoized per route
   and method. *Chosen.* `perm:index` entries must use the route templates.

Redis key names: the two docs disagree (plain `role:{roleId}:perm:{chunk}` against hash-tagged
`{user:uid}:role:…`). Key names are **templates in the config**, defaulting to the plain layout of
`architecture.md`.

JWT handling: `bitmap-auth` does no cryptography. The existing `jwt` plugin verifies the token (HS256 from a
secret file) and builds the principal, and `bitmap-auth` reads its claims.

## Decision
- `bitmap-auth`: ACCESS phase, priority 1050 (after `jwt` 2100 and `key-auth` 2050, before `authz` and
  `rate-limit`).
  - Claim values must be 1–64 characters of `[A-Za-z0-9_.-]`, so a token cannot inject Redis key text. Anything
    else gives 401.
- Redis path:
  - The bit index comes from the process cache or `HGET`. It is cached for `permCacheSeconds`, and as
    unknown for `negativeCacheSeconds`.
  - Then one `EVALSHA` (with an `EVAL` fallback on `NOSCRIPT`) reads deny, then role, then allow.
  - Bitmaps are never cached, so the auth service's writes apply on the next request.
  - An unregistered permission gives 403.
- Redis failure (timeout, disconnect, error reply, unexpected reply) marks Redis degraded for 1 s, the same
  pattern as `rate-limit`. Requests then go to the fallback, or get 503 when it is off.
- Fallback:
  - `POST {url}` with `{uid, sid, roleId, method, permKey}` and a bearer token read from a file. The answer is
    `200 {"allowed": bool}`; anything else is a failure.
  - Hard deadline `fallback.timeoutMs`, enforced by resetting the request.
  - A count-based breaker (window, minimum calls, failure rate, open period, half-open trials), shared by every
    route of the process.
  - An in-flight cap. When the breaker is open or the cap is reached, the request gets 503 at once, without
    a call or a wait.
  - Answers are cached per `uid|sid|roleId|permKey` for `decisionCacheSeconds` (default 5).
- Identity headers `x-user-id`, `x-session-id` and `x-role-id` are set on allow. Like the other identity
  headers, they are stripped from every inbound request (`CompiledSettings.RECOMPUTED`).
- **Invariant 2 now reads:** Redis, plus the opt-in `bitmap-auth` permission service as a fallback when
  Redis fails, are the only network calls allowed in the request path. Each has a timeout and a defined
  failure mode, and the service sits behind a breaker and an in-flight cap.

## Performance
- Warm path (bit index cached): one Redis round trip, one script running at most 3 `GETBIT`.
- `TrafficBenchmark.bitmapAuthAllowWarm` measures the plugin's CPU cost with an in-memory store (no I/O).
  On the dev host (macOS arm64, GraalVM 25 JVM) it measured once 262 ns/op and 576 B/op. That covers the
  three rendered keys and the future composition. It is not a reference-host result.
- Redis down: after the first failure there is no Redis wait for 1 s. A service call costs one pooled
  keep-alive HTTP round trip, at most `fallback.timeoutMs`.

## Memory
- Two Caffeine caches (bit indexes, service decisions), each bounded by `GW_BITMAP_AUTH_MAX_KEYS`
  (default 100,000).
- They are size-bounded only, with expiry checked on read, so the vendored native metadata for that variant
  covers them.
- A per-instance memo of permission keys, bounded by routes × methods of one snapshot (hard cap 50,000).

## Native Image
No new dependency. Vert.x `HttpClient` (already used for OIDC), Jackson and Caffeine are covered. The plugin is
exercised natively by `BitmapAuthPipelineTest` (`nativeTest`) and by `BitmapAuthIT` (`nativeIntegrationTest`).

## Operational impact
- New gateway environment variables `GW_BITMAP_AUTH_*` ([configuration](../operations/configuration.md)).
- The Redis ACL for the gateway user needs `+hget +getbit` and the bitmap key patterns.
- New metrics `gw_bitmap_auth_*` and the alert `GatewayBitmapAuthBreakerOpen`
  ([runbook](../operations/observability.md#gatewaybitmapauthbreakeropen)).
- The auth service must implement the check endpoint ([contract](../plugins/bitmap-auth.md#permission-service-contract)).
  Restrict it to gateways with a NetworkPolicy.
- Redis Cluster: the default key layout spans hash slots. Use hash-tagged templates and a single-primary
  endpoint or proxy (ADR 0018 client).
