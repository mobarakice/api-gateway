# Writing a plugin

Plugins are compiled in (CLAUDE.md invariant 7). A plugin consists of:

| Part                                                                                                                    | Where                                                                                                     |
|-------------------------------------------------------------------------------------------------------------------------|-----------------------------------------------------------------------------------------------------------|
| `PluginFactory`: name, version, phases, priority, schema resource, `create(JsonNode, PluginContext)`, `authenticates()` | `gateway-plugins/src/main/java/apigw/plugins/<name>/`                                                     |
| JSON Schema 2020-12 of its `config`                                                                                     | `config-model/src/main/resources/schemas/plugins/<name>.json`                                             |
| Registration                                                                                                            | one line in `apigw.plugins.BuiltinPlugins`                                                                |
| Tests                                                                                                                   | unit tests next to the code, a JVM + native integration test, a JMH benchmark if it runs on every request |

## Lifecycle

1. The control plane and the gateway validate `config` against the same schema file.
2. When a snapshot compiles, the factory's `create(config, context)` validates again in code and returns an
   **immutable, thread-safe** instance. Throw `PluginConfigException` with every error; paths are
   relative to `config` (`request.set.Host`). The compiler prefixes the scope path.
3. The instance is shared by every route with the same config at that scope, on every event loop.
   Never block, never do I/O except through async clients with timeouts (and only where an ADR allows
   it), never keep per-request state in fields.
4. `PluginContext` gives the factory the snapshot's authz policies (`authzPolicies()`), long-lived
   process services (`services().find(Type.class)`, e.g. the OIDC key-set cache), and the clock. A
   factory that uses a shared resource calls `context.use(resource)`; after each publish, services
   implementing `PluginServices.SnapshotAware` release resources no published snapshot uses.
5. A factory whose plugin establishes identity returns `authenticates() == true` and calls
   `exchange.authenticate(principal)`. That sets the identity headers, enforces the route's tenant,
   and switches the rest of the chain to the consumer's overrides. It must skip work when
   `exchange.principal()` is already set, so that several auth plugins on one route mean "any of".

## Phases and interfaces

| Phase           | Interface               | Runs                                               |
|-----------------|-------------------------|----------------------------------------------------|
| `REWRITE`       | `RequestPlugin`         | first; path/header rewrites                        |
| `ACCESS`        | `RequestPlugin`         | IP rules, authn, authz, rate limits                |
| `BEFORE_PROXY`  | `RequestPlugin`         | request transforms, cache lookup                   |
| `HEADER_FILTER` | `ResponseHeadersPlugin` | upstream response headers known, body not yet sent |
| `LOG`           | `LogPlugin`             | once, after the exchange completed or failed       |

An instance joins a phase only if the factory lists the phase **and** the instance implements its
interface. Return a narrower instance for a narrower config so unconfigured phases cost nothing.

`RequestPlugin.onRequest` returns:

- `CONTINUE`: next plugin, then proxy.
- `STOP`: you responded (use `exchange.respond(status, title)`: generic RFC 9457 body, request ID, no
  internal detail).
- `PENDING`: you started async work; call `exchange.resume()` or `respond(...)` later on the same
  event loop.

Other exchange methods (M5):

- `respond(status, title, headers)`: problem response with extra headers (e.g. `Retry-After`).
- `respondWith(status, headers, body)`: a plugin-made response (cache hit). Header filters still run.
- `addResponseHeader(name, value)`: added to whatever response the client gets, including errors.
- `tapResponse(ResponseTap)`: observe the upstream head and body as they stream; `onEnd` runs before
  the LOG phase. Buffer only within a cap.
- `limitRequestBody(maxBytes)`: 413 when the streamed body exceeds the cap.
- Gateway error responses also pass through `HEADER_FILTER` plugins, so CORS headers reach the browser
  on 401/429.

A plugin that throws fails only its request (500) in request phases, or is skipped in late phases; the
error is logged with route ID and request ID.

## Precedence and order

Scopes: consumer > route > service > global. A narrower scope replaces a wider one by plugin name; a
narrower entry with `"enabled": false` removes the plugin for that route. Within a phase, higher
`priority()` runs first; ties break by name.

Consumer scope (ADR 0016) is applied at run time. Once a consumer authenticates, every later chain
slot uses the consumer's instance of that plugin, or skips it if the consumer disabled it. A consumer
can only override plugins that the route's merged chain already contains, and cannot override
authenticating plugins.

Any scope may reference a shared config: `{"name": "headers", "configRef": "std-headers"}` refers to
`plugin-configs/std-headers` (`{plugin, config}`). `config` and `configRef` are mutually exclusive.

Built-in plugins, their priorities and options: [plugin index](README.md). A new or changed plugin updates
its page and the index.
