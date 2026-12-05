# How configuration is loaded and updated

The gateway reads configuration from one source, builds an immutable `Snapshot`, and swaps it in with one
volatile write. Requests only read the current snapshot. To write configuration, see the
[how-to](../guides/configure-with-files.md). Decisions: [ADR 0011](../adr/0011-snapshot-and-plugin-chains.md),
[ADR 0014](../adr/0014-config-worker.md), [ADR 0020](../adr/0020-control-plane.md).

## Boot

```mermaid
flowchart TD
  main["GatewayMain.main"] --> serve["serve: BootstrapConfig.fromEnvironment,<br/>plugin services, SnapshotCompiler"]
  serve --> srv["GatewayServer.start: status port,<br/>one TrafficVerticle per event loop"]
  srv --> sc["GatewayMain.startConfig"]
  sc -- GW_CONFIG_FILE --> file["FileConfigSource.load, then watch"]
  sc -- GW_ETCD_ENDPOINTS --> etcd["startEtcd: ConfigWorker verticle<br/>(worker thread)"]
  sc -- "both or neither" --> nr["not ready"]
```

Listeners open before configuration is loaded. Until the first publish, requests get 503 and `/readyz`
reports why. Invalid bootstrap environment variables exit with status 2.

## Common core

Both sources end the same way:

```mermaid
flowchart LR
  gc["GatewayConfig"] --> c["SnapshotCompiler.compile<br/>ConfigValidator.validate, plugin factories,<br/>route tries, security index"]
  c --> pub["SnapshotHolder.publish<br/>(volatile write)"]
  pub --> cb["onPublished callback"]
  cb --> s1["PluginServices.published<br/>release unused JWKS sources and route meters"]
  cb --> s2["health().sync: health checks"]
  cb --> s3["Readiness.markReady"]
```

## File source

```mermaid
sequenceDiagram
  participant T as Timer (GW_CONFIG_POLL_MS)
  participant F as FileConfigSource
  participant C as SnapshotCompiler
  participant H as SnapshotHolder
  F->>F: load() -> readAndCompile() on a worker thread
  F->>C: compile(ConfigDecoder.decode(bytes))
  F->>H: publish()
  loop watch()
    T->>F: checkForChange()
    alt modification time or size changed
      F->>C: readAndCompile()
      F->>H: publish()
    end
  end
```

- A rejected file is logged once and not retried until it changes again.
- Replace the file atomically (write a temporary file, then rename). Maximum size 64 MiB.

## etcd source: initial load

```mermaid
sequenceDiagram
  participant W as ConfigWorker
  participant L as LkgStore
  participant E as etcd
  participant B as EtcdSnapshotBuilder
  participant C as SnapshotCompiler
  participant H as SnapshotHolder
  W->>L: start() -> restoreLkg() -> load()
  opt valid last-known-good file
    W->>C: compile
    W->>H: publish (source lkg, state SERVING_STALE)
  end
  W->>W: NodeHeartbeat.start(), sync()
  W->>E: loadAll(): countPrefix, then page() per subtree at one revision
  W->>B: applyWorkingCopy("sync") -> build(prefix, kvs, revision)
  B-->>W: GatewayConfig
  W->>C: compile
  W->>H: publish()
  W->>L: save(revision, kvs)
  W->>E: startWatch() from revision + 1
```

## etcd source: applying a change

```mermaid
sequenceDiagram
  participant A as Admin
  participant CP as Control plane (Publisher)
  participant E as etcd
  participant W as ConfigWorker
  participant H as SnapshotHolder
  A->>CP: POST /admin/v1/changesets/{id}/publish
  CP->>CP: publish() -> attempt(): conflict check, DryRun.check
  CP->>E: commit(): one Txn with mod_revision compares
  E-->>W: watch events
  W->>W: onWatch(): collect config keys, armDebounce()
  W->>W: flushPending(): new copy of the working map
  W->>W: applyWorkingCopy("watch"): build, compile
  W->>H: publish()
  W->>W: LkgStore.save()
  W->>E: NodeHeartbeat.publish: nodes/{gatewayId}
```

- Debounce is 100 ms after the last event, and at most 1 s during a continuous burst.
- Only keys under the config subtrees (`EtcdSnapshotBuilder.CONFIG_SUBTREES`) trigger a rebuild.
- The whole configuration is rebuilt each time; a batch is applied completely or not at all.
- The control plane validates with the same builder and compiler, so a publish that a gateway would reject
  is normally refused before it reaches etcd. Values that depend on gateway-local files can still fail on
  the gateway.

## What changes on a swap

| Item | Effect |
|---|---|
| Requests in flight | Finish on the snapshot they started with |
| New requests | Use the new snapshot |
| Upstream pools, breaker, balancer | `HttpForwarder.reconcile`, on each event loop's next proxied request. Kept unless `CompiledUpstream.definitionKey` changed; retired pools drain for up to 30 s |
| Retry budgets | Reset |
| Plugin instances | Recompiled |
| Rate-limit counters | Kept. A changed rate-limit config gets new keys |
| Response cache | Kept; purge entries apply at lookup |
| Environment variables, listeners, TLS files | Not reloaded: restart |

Files that a plugin reads at compile time (such as `jwt` `secretFile`) are read again only when a new
snapshot is compiled.

## When a change is rejected

`applyWorkingCopy` keeps the serving snapshot, logs `config change rejected` with key paths, and sets
`INVALID_CONFIG`. The working map still holds the bad keys, so publishing a fix recovers without a restart.

## Failures and states

```mermaid
stateDiagram-v2
  [*] --> NO_CONFIG
  NO_CONFIG --> SERVING_STALE: LKG restored
  NO_CONFIG --> SYNCING: sync()
  SERVING_STALE --> SYNCING: sync()
  SYNCING --> SERVING: snapshot published
  SYNCING --> INVALID_CONFIG: rejected
  SYNCING --> NO_CONFIG: rejected or etcd down, nothing to serve
  SERVING --> INVALID_CONFIG: rejected
  INVALID_CONFIG --> SERVING: valid change
  SERVING --> SERVING_STALE: etcd unreachable
  SERVING_STALE --> SERVING: reconnected
  SERVING --> SYNCING: watch compacted
```

| Failure | Method | Action |
|---|---|---|
| Load fails | `sync` -> `retry` | Backoff 200 ms to 10 s with jitter (`Backoff`) |
| Watch ends | `onWatchEnd` | Apply pending events, restart the watch |
| Revision compacted | `onWatchEnd` -> `sync` | Full reload |
| etcd revision went backwards (restore) | `onWatch` -> `sync` | Full reload |
| Heartbeat fails or the client changed member | `onEtcdCall` | Recycle the watch |
| LKG corrupt, wrong prefix or rejected | `LkgStore.load`, `restoreLkg` | Ignored with a warning |
| LKG write fails | `applyWorkingCopy` | Warning; the new snapshot still serves |

Check the result at `/configz` on the status port, or `GET /admin/v1/gateways`. State and `/readyz` values:
[configuration reference](../operations/configuration.md#etcd-source).
