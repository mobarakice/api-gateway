# `cache`

Caches `GET` responses in process memory (L1), optionally in Redis (L2).

Phases BEFORE_PROXY, LOG · priority 500 · [ADR 0019](../adr/0019-response-cache.md)

```json
{
  "name": "cache",
  "config": {
    "ttlSeconds": 60,
    "vary": [
      "accept"
    ],
    "query": [
      "page",
      "sort"
    ]
  }
}
```

| Field                         | Type               | Default     | Notes                                                                   |
|-------------------------------|--------------------|-------------|-------------------------------------------------------------------------|
| `ttlSeconds`                  | integer            | `0`         | Used when the response sets no freshness; 0 = only explicitly cacheable |
| `maxTtlSeconds`               | integer            | `3600`      | Upper bound on freshness                                                |
| `staleWhileRevalidateSeconds` | integer            | `0`         | Used when the response sets none                                        |
| `statuses`                    | integer[]          | `[200]`     | 200, 203, 204, 300, 301, 308, 404, 405, 410, 414, 501                   |
| `vary`                        | string[]           | none        | Request headers that are part of the key                                |
| `query`                       | string or string[] | `all`       | `all`, `ignore`, or the parameter names to key on                       |
| `maxBodyBytes`                | integer            | `1048576`   | Larger bodies are not stored                                            |
| `cacheAuthenticated`          | boolean            | `false`     | Cache per principal                                                     |
| `tagHeader`                   | string             | `cache-tag` | Response header listing purge tags                                      |
| `l2`                          | boolean            | `false`     | Use Redis as well                                                       |
| `l2TimeoutMs`                 | integer            | `20`        | 1–5000                                                                  |
| `lockTimeoutMs`               | integer            | `5000`      | Longest wait on another request's fetch                                 |
| `statusHeader`                | boolean            | `true`      | Send `x-cache`                                                          |

L1 size is process-wide: `GW_CACHE_MAX_BYTES`.

## Behaviour

- Key: tenant, route, path, query, `vary` headers and, with `cacheAuthenticated`, the principal.
- `HEAD` is served from `GET` entries.
- Freshness: `s-maxage`, else `max-age`, else `ttlSeconds`; minus `Age`; capped by `maxTtlSeconds`.
- Not stored: `Set-Cookie`, `no-store`, `no-cache`, `private` (unless caching per principal), `Vary: *`, or
  a `Vary` header not listed in `vary`.
- Request `no-store` bypasses; `no-cache` or `max-age=0` refetches.
- Requests with a principal or `Authorization` bypass unless `cacheAuthenticated` and authenticated.
- WebSocket handshakes are never cached or answered from the cache.
- Concurrent misses wait for one upstream request.
- `x-cache`: `HIT`, `MISS`, `STALE`, `EXPIRED` (this request refreshes a stale entry), `BYPASS`.
- A hit is answered by the gateway: nothing is proxied and later plugins do not run on the request.
  Response header filters still run.

## Purge

Add a `cachePurges` entry (`policies/cache-purge/{id}`): `{"id", "routeId" | "tag", "issuedAt"}`. Entries
stored before `issuedAt` for that route or tag are treated as misses. At most 10,000 purge entries.

Source: [`CachePluginFactory`](../../gateway-plugins/src/main/java/apigw/plugins/cache/CachePluginFactory.java),
`ResponseCache`, `CachedResponse` · [schema](../../config-model/src/main/resources/schemas/plugins/cache.json)
