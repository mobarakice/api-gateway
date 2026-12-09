# Plugin execution flow

Chains are built once, when a snapshot is compiled. A request only walks arrays.
Decisions: [ADR 0011](../adr/0011-snapshot-and-plugin-chains.md),
[ADR 0016](../adr/0016-authorization-tenants-and-consumer-precedence.md). Plugins: [index](../plugins/README.md).

## Compile time: `SnapshotCompiler.compile`

```mermaid
flowchart TD
  reg["BuiltinPlugins.registry -> PluginRegistry"] --> res["SnapshotCompiler.resolve<br/>global, service, route, consumer entries"]
  res --> create["PluginFactory.create(config, PluginContext)<br/>one instance per identical PluginRef"]
  create --> merge["merge: global < service < route, by plugin name<br/>drop enabled=false, sort by priority"]
  merge --> route["route: split into per-phase arrays + slots"]
  route --> cr["CompiledRoute<br/>requestChain, headerFilter, logPlugins"]
  res --> sec["security: CompiledConsumer overrides"]
  cr --> snap["Snapshot"]
  sec --> snap
```

- A narrower scope **replaces** the wider entry of the same name; configs are not merged.
- `configRef` is replaced by the referenced `pluginConfigs` entry.
- A plugin joins a phase only if its factory lists the phase **and** the instance implements the matching
  interface, so an unused phase costs nothing.
- `requestChain` is REWRITE, then ACCESS, then BEFORE_PROXY. Within a phase: higher priority first, ties by
  name.
- A tenant route without an authenticating plugin is a compile error.
- Any error rejects the whole snapshot ([config lifecycle](config-lifecycle.md#when-a-change-is-rejected)).

## Run time

```mermaid
flowchart TD
    start["Route matched"] --> rw["REWRITE<br/>(no built-in plugins)"]
    rw --> ac["ACCESS<br/>cors > uri-blocker > header-blocker > ip-restriction > request-size-limit > jwt > key-auth > authz > rate-limit"]
    ac --> bp["BEFORE_PROXY<br/>cache > request-transform > headers"]
    bp --> tenant{tenant route without principal?}
    tenant -- yes --> deny[401]
    tenant -- no --> proxy["Forwarder.forward"]
    proxy --> hf["HEADER_FILTER<br/>cors > headers"]
    hf --> body["body streamed (ResponseTap observes)"]
    body --> log["LOG<br/>cache"]
    ac -. " STOP " .-> hf2["HEADER_FILTER"]
    bp -. " STOP (cache hit) " .-> hf2
    deny --> hf2
    hf2 --> log
```

| Phase | Interface and method | Called from |
|---|---|---|
| REWRITE, ACCESS, BEFORE_PROXY | `RequestPlugin.onRequest` | `ExchangeImpl.run` |
| HEADER_FILTER | `ResponseHeadersPlugin.onResponseHeaders` | `ExchangeImpl.runHeaderFilters`, from `beginResponse` and `respond` |
| LOG | `LogPlugin.onComplete` | `ExchangeImpl.finish` |

### Outcomes
| `Outcome` | Meaning | What `run` does |
|---|---|---|
| `CONTINUE` | Admit | Next plugin, then proxy |
| `STOP` | Already answered (`respond`, `respondWith`) | Returns |
| `PENDING` | Async work started | Returns; `resume()` continues at the next plugin |

`PENDING` is used by `jwt` (key refresh), global `rate-limit` (Redis fetch) and `cache` (waiting for another
request's fetch, or an L2 lookup). Continuations run on the same event loop.

### Authentication and consumer overrides
1. An auth plugin calls `Exchange.authenticate(principal)`.
2. `ExchangeImpl.authenticate` enforces the route's tenant (403 on mismatch) and sets `x-consumer-id`,
   `x-consumer-username`, `x-tenant-id`, `x-authenticated-user`, `x-credential-identifier`.
3. If the consumer has overrides, every *later* slot (request, header filter, log) uses the consumer's
   instance, or is skipped when the consumer disabled the plugin. Plugins that already ran are unaffected.
4. Later auth plugins see `principal() != null` and do nothing, so two of them mean "either".

An override cannot add a plugin that the route's chain does not have.

### Response side
- Header filters run on proxied responses, plugin responses (cache hit, CORS preflight) and gateway errors
  raised after routing.
- They run in priority order, so `headers` (0) runs after `cors` (4000) and can overwrite its headers.
- `addResponseHeader` values are added before the filters run.
- `ResponseTap` sees the upstream headers *before* the filters, so `cache` stores unfiltered headers and
  filters run again on every hit.
- LOG plugins run once per routed request, including short-circuited and aborted ones, even if the same
  plugin's request phase never ran.

### Errors in a plugin
`ExchangeImpl.invoke` catches `RuntimeException`: a request phase answers 500; a header filter or log
plugin is skipped. The route and request id are logged. Code in async callbacks is not covered by this and
must handle its own failures.
