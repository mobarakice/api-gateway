# Plugins

Built-in plugins, compiled into the gateway and registered in `apigw.plugins.BuiltinPlugins`.
Within a phase, a higher priority runs first.

| Plugin | Purpose | Phases | Priority | Authenticates |
|---|---|---|---|---|
| [`cors`](cors.md) | CORS preflight and response headers | ACCESS, HEADER_FILTER | 4000 | no |
| [`uri-blocker`](uri-blocker.md) | Refuse requests by path pattern (RE2) | ACCESS | 3100 | no |
| [`header-blocker`](header-blocker.md) | Refuse requests by header value or absence | ACCESS | 3050 | no |
| [`ip-restriction`](ip-restriction.md) | Allow or deny client IPs | ACCESS | 3000 | no |
| [`request-size-limit`](request-size-limit.md) | Per-route body cap | ACCESS | 2900 | no |
| [`jwt`](jwt.md) | Bearer JWT / OIDC authentication | ACCESS | 2100 | yes |
| [`key-auth`](key-auth.md) | API key authentication | ACCESS | 2050 | yes |
| [`bitmap-auth`](bitmap-auth.md) | Redis permission bitmaps, permission-service fallback | ACCESS | 1050 | no |
| [`authz`](authz.md) | RBAC / ABAC policies | ACCESS | 1000 | no |
| [`rate-limit`](rate-limit.md) | Local or Redis-backed limits | ACCESS | 900 | no |
| [`cache`](cache.md) | Response cache (L1 memory, L2 Redis) | BEFORE_PROXY, LOG | 500 | no |
| [`request-transform`](request-transform.md) | Rewrite path (prefix, template, regex), query, header names | BEFORE_PROXY | 100 | no |
| [`headers`](headers.md) | Add, set, remove headers | BEFORE_PROXY, HEADER_FILTER | 0 | no |

## Attaching a plugin

Each entry on `globalPlugins`, a service, a route or a consumer has this shape:

```json
{"name": "headers", "config": {"response": {"remove": ["server"]}}}
```

| Field | Meaning |
|---|---|
| `name` | Plugin name from the table |
| `config` | Inline config, checked against `config-model/src/main/resources/schemas/plugins/<name>.json` |
| `configRef` | Id of a shared `pluginConfigs` entry, instead of `config` |
| `enabled` | `false` removes a plugin inherited from a wider scope |

Precedence by name: consumer > route > service > global. See
[plugin execution](../architecture/plugin-execution.md). To write a plugin, see [authoring](authoring.md).
