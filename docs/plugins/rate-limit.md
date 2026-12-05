# `rate-limit`

Limits requests per key, per gateway process or across all gateways through Redis.

Phase ACCESS · priority 900 (after authentication, so consumer keys are known) ·
[ADR 0018](../adr/0018-rate-limiting-and-redis.md)

```json
{
  "name": "rate-limit",
  "config": {
    "limit": 100,
    "windowSeconds": 60,
    "key": [
      "consumer",
      "route"
    ]
  }
}
```

| Field              | Type     | Default        | Notes                                                                          |
|--------------------|----------|----------------|--------------------------------------------------------------------------------|
| `name`             | string   | `default`      | `[a-z0-9_-]{1,32}`; appears in the response headers                            |
| `algorithm`        | string   | `token-bucket` | Or `fixed-window`, `sliding-window`                                            |
| `limit`            | integer  | required       | Requests per window                                                            |
| `windowSeconds`    | integer  | `1`            | 1–86400                                                                        |
| `burst`            | integer  | `limit`        | Token-bucket capacity; token-bucket only                                       |
| `key`              | string[] | `["ip"]`       | `ip`, `consumer`, `credential`, `tenant`, `route`, `header:<name>`; combinable |
| `mode`             | string   | `local`        | Or `global` (needs `GW_REDIS_URL`)                                             |
| `global.failMode`  | string   | `open`         | `open` = use the local limit; `closed` = 503                                   |
| `global.timeoutMs` | integer  | `25`           | Redis call budget, 1–5000                                                      |
| `global.prefetch`  | integer  | `10`           | Units reserved per Redis call; at most `limit` (set it when `limit` < 10)      |
| `global.reserveMs` | integer  | `1000`         | Lifetime of a reserve, 10–60000                                                |
| `headers`          | boolean  | `true`         | Send `RateLimit-Policy` and `RateLimit`                                        |

## Behaviour

- Over the limit: 429 with `Retry-After`.
- A key part with no value (no consumer, header absent) falls back to the client IP.
- Routes sharing one config at the same scope share counters. Add `route` to the key for per-route quotas.
- `local` limits apply per gateway: N gateways admit up to N × `limit`.
- Global mode waits for Redis asynchronously only when the local reserve is empty. After a failed call the
  key skips Redis for 1 s.
- A `header:` key is chosen by the client, so it does not limit abusive clients.

Source: [
`RateLimitPluginFactory`](../../gateway-plugins/src/main/java/apigw/plugins/ratelimit/RateLimitPluginFactory.java),
`RateLimitStore`, `Algorithm`, `RedisScripts` ·
[schema](../../config-model/src/main/resources/schemas/plugins/rate-limit.json)
