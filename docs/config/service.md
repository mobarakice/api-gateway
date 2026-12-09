# Service

Groups the settings shared by routes that call the same backend. A service points to one
[upstream](upstream.md); many [routes](route.md) can use it.

```json
{
  "id": "users",
  "upstreamId": "users-v1",
  "timeouts": {
    "connectMs": 1000,
    "firstByteMs": 5000
  },
  "retries": {
    "attempts": 2,
    "on": [
      "connect-failure",
      "reset",
      "503"
    ]
  }
}
```

| Field        | Type     | Default   | Notes                                                           |
|--------------|----------|-----------|-----------------------------------------------------------------|
| `id`         | string   | required  | Unique                                                          |
| `upstreamId` | string   | required  | An existing upstream                                            |
| `timeouts`   | object   | inherited | Below                                                           |
| `retries`    | object   | off       | Below                                                           |
| `plugins`    | object[] | none      | [Plugins](../plugins/README.md); between global and route scope |
| `tenantId`   | string   | none      | [Tenant rules](route.md#tenants)                                |

## Timeouts

Each field is inherited separately: route, then service, then `settings.defaultTimeouts`, then the default.

| Field         | Default (ms) | Measures                                     | On expiry                           |
|---------------|--------------|----------------------------------------------|-------------------------------------|
| `connectMs`   | 2000         | TCP and TLS connect                          | 502                                 |
| `firstByteMs` | 30000        | End of the request body to the response head | 504                                 |
| `idleMs`      | 60000        | Longest silence on the upstream stream       | 504, or stream reset after the head |
| `totalMs`     | 0 (none)     | The whole exchange, including retries        | 504, or stream reset                |

Range 1 ms to 24 h; `totalMs` also accepts 0. Keep it 0 for long-lived streams.

## Retries

Off unless a `retries` object is present on the route or service ([ADR 0017](../adr/0017-upstream-resilience.md)).

| Field                 | Default                                            | Range / values                               |
|-----------------------|----------------------------------------------------|----------------------------------------------|
| `attempts`            | `1`                                                | 0–5 extra attempts; 0 turns retries off      |
| `on`                  | `connect-failure`, `reset`, `502`, `503`, `504`    | Also `timeout` (not on by default)           |
| `backoffMs`           | `25`                                               | 0–10000                                      |
| `maxBackoffMs`        | `250`                                              | `backoffMs`–60000                            |
| `budgetPercent`       | `20`                                               | 0–100, share of requests over 10 s           |
| `minRetriesPerSecond` | `3`                                                | 0–1000, allowed regardless of the budget     |
| `methods`             | `GET`, `HEAD`, `OPTIONS`, `PUT`, `DELETE`, `TRACE` | Add `POST` only if the backend is idempotent |

- The delay is random between 0 and `min(maxBackoffMs, backoffMs × 2^(n-1))`.
- Listing `on` replaces the default list.
- A request with a body is retried only if the body had not started to stream.
- A retry prefers a different target.
- The budget is counted per route and per event loop.

Source: [`Service`](../../config-model/src/main/java/apigw/model/Service.java), `Timeouts`, `Retries`,
`ProxyCall`, `RetryBudget`

JSON Schema (console forms and suggestions; the decoder stays the authority): [`schemas/objects/service.json`](../../config-model/src/main/resources/schemas/objects/service.json).
