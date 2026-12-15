# PROGRESS

Resume rule: read `CLAUDE.md` and this file, then continue from the last green milestone.

| # | Scope | Status |
|---|---|---|
| M0 | Environment report, architecture, ADRs, risk register, roadmap | done (2026-11-18) |
| M1 | Gradle multi-project, quality gates, Vert.x h1/h2/h2c, first native binary, etcd native spike | done (2026-11-18) |
| M2 | Snapshot model, route trie, plugin SPI/registry, upstreams, LB, streaming proxy | done (2026-11-19) |
| M3 | Config worker against etcd | done (2026-11-21) |
| M4 | Security plugins: JWT, OIDC/JWKS, API keys, RBAC/ABAC, tenant isolation, SSRF | done (2026-11-21) |
| M5 | Traffic plugins: rate limit, cache, breaker, retries, health, transforms, CORS, IP rules | done (2026-11-21) |
| M6 | Control plane | done (2026-11-21) |
| M7 | Admin console | done (2026-11-21) |
| M8 | Observability | done (2026-11-22) |
| M9 | Docker, Kubernetes, hardening | done (2026-11-22) |
| M10 | Benchmarks, profiling, JVM vs native report | in progress (variants and pipeline measured; features batch running) |

## M0 results

- `docs/environment.md` (now `docs/history/environment-2026-11.md`), `docs/architecture/{overview,etcd-keys,risks}.md`, ADRs 0001–0009 written.
- ADRs 0007, 0008, 0009 were Proposed; 0007 and 0009 were decided in M1, 0008 was accepted in M10 (2026-12-15).
- Exit check: files present and committed. No code in M0.

## M1 results (2026-11-18, dev host: macOS arm64, Oracle GraalVM 25+37.1)

Exit checks, all run and passing:
- `./gradlew build`: green (compile with `-Werror`, unit tests, Checkstyle, SpotBugs, OSV dependency scan).
- `./gradlew :gateway-app:nativeCompile`: produces a 47 MB executable (`gateway`).
- `./gradlew :gateway-app:nativeTest`: 11/11 tests pass natively. They cover h1, h2c (prior knowledge and
  upgrade), h2 over TLS with ALPN, h1 over TLS, health/readiness, and the 404 problem body.
- `./gradlew :integration-tests:integrationTest` (JVM process) and `:nativeIntegrationTest` (native binary):
  12/12 each.
  - `GatewayProcessIT`: every protocol, readiness 503 without config, SIGTERM drain with exit 143 and
    "shutdown complete", and exit 2 on invalid configuration.
  - `EtcdClientIT`: real etcd v3.7.3 with TLS and auth. Covers read, role write-denial, watch, compaction
    cancel, wrong password, and an unreachable endpoint.
  - `EtcdCheckIT`: `gateway check-etcd`. Connects over TLS with the read-only role, reads, confirms it
    cannot write, watches and gets an event, and does not leak passwords.
- ADR 0009 (etcd client) accepted: HTTP/JSON gateway over Vert.x. jetcd was disqualified because it
  depends on Vert.x 4.

Numbers measured once in the integration tests on the dev host. These are not reference-host results
and not benchmarks:

| | JVM (GraalVM JDK) | Native |
|---|---|---|
| spawn → listening, no config | 383 ms | 104 ms |
| RSS after protocol probes | 206 MB | 36 MB |

Notes:
- Startup is measured without an LKG snapshot. The cold-start target (≤ 100 ms with LKG) is measured
  once LKG exists (M3).
- The installed GraalVM 25.0.0 was too old for the reachability-metadata schema. Resolved in M2: upgraded
  to 25.0.4 (requester approved).

## M2 results (2026-11-19, dev host: macOS arm64, Oracle GraalVM 25.0.4)

Delivered:
- `config-model`:
  - config records;
  - a reflection-free decoder that reports errors with field paths and rejects unknown fields;
  - a cross-object validator (ids, references, path, host and CIDR syntax, duplicate-match detection);
  - `Cidr`;
  - the `headers` plugin schema.
- `gateway-core`:
  - `SnapshotCompiler` and immutable `Snapshot` with a one-volatile `SnapshotHolder` (ADR 0011);
  - the host table plus segment trie router (ADR 0012);
  - plugin SPI (phases, outcomes, factory, static registry) with per-route per-phase arrays;
  - the request pipeline: framing and path validation, hop-by-hop and identity stripping, trusted-proxy
    forwarding headers, generic errors (ADR 0013).
- `gateway-proxy`:
  - per-event-loop pools per upstream, kept across swaps unless the definition changes, otherwise
    retired gracefully;
  - balancers: round robin, smooth weighted, least-requests (P2C), consistent hash;
  - a streaming proxy with backpressure (`pipeTo`/`send`) and a body cap for unknown-length bodies;
  - connect, first-byte, idle and total timeouts;
  - 502/503/504 mapping, and a stream reset after the response head.
- `gateway-plugins`: the static `BuiltinPlugins` registry and the `headers` plugin.
- `gateway-config`: `FileConfigSource`. It loads `GW_CONFIG_FILE` off the event loop, publishes
  atomically, and polls for changes. An invalid change is rejected and the current snapshot keeps
  serving.
- `gateway-app`: pipeline and forwarder per verticle. Readiness turns on at the first published
  snapshot, and shutdown is sticky.
- Docs:
  - ADRs 0011–0013 and an amendment to ADR 0003 (QUIC classes, run-time init);
  - `docs/plugins/authoring.md` and `docs/operations/configuration.md`;
  - risk updates (R3, R8 closed, R13 re-checked, R14 new).

Exit checks, all run and passing:
- `./gradlew build` (including OSV scan): green. Unit tests on the JVM: config-model 10, gateway-core 17,
  gateway-proxy 16 (12 end-to-end over real loopback servers), gateway-plugins 4, gateway-config 10,
  gateway-app 11, gateway-observability 8.
- `./gradlew nativeTest`: config-model 10/10, gateway-core 17/17, gateway-proxy 16/16,
  gateway-plugins 4/4, gateway-app 11/11 as native images.
- `./gradlew :integration-tests:integrationTest` and `:nativeIntegrationTest`: 14/14 each.
  - `ProxyIT` (new) runs the real process. It covers: template route, `headers` plugin on both sides,
    forwarding headers, round robin across two targets, a 3 MB upload, h2c client to h2c upstream,
    a generic 502, 404 on a method mismatch, live file reload, and a rejected invalid change that keeps
    serving and stays ready.
  - `GatewayProcessIT` now covers ready with a config, and 503 / not-ready without one.
- JMH `RouterBenchmark` (dev host, `-prof gc`): 56.1 / 69.4 / 72.8 ns per lookup at 10 / 1K / 10K
  routes, ≈ 0 B/op.
- Native unit tests with real servers caught two upstream-library problems that the JVM-only M1 suite
  could not (ADR 0003 amendment):
  - Vert.x needs `netty-codec-classes-quic` for `remoteAddress()`;
  - Netty `SslContext` must initialise at run time.

Dev-host measurements from the integration tests. These are not reference-host results:

| | JVM (GraalVM JDK 25.0.4) | Native |
|---|---|---|
| spawn → listening | 448 ms | 100 ms |
| spawn → ready (file config loaded) | 529 ms | 107 ms |
| RSS after protocol probes | 177 MB | 42 MB |

Not in M2 (planned later, per spec order):
- Active and passive health checks, retries with budget, and circuit breaker (done in M5).
- SSRF connect-time checks (M4).
- gRPC trailers and `TE: trailers` passthrough (M5).
- WebSocket upgrade proxying (M5).
- Consumer-scope plugin precedence (M4).
- etcd as the config source (M3).

## M3 results (2026-11-21, dev host: macOS arm64, Oracle GraalVM 25.0.4, etcd v3.7.3)

Delivered (ADR 0014):
- `gateway-config/worker`:
  - `ConfigWorker` (a worker verticle). It does a full paged sync at one revision, then one prefix
    watch with progress notifications. Changes are debounced (100 ms, up to 1 s), applied to a working
    copy, then built, validated, compiled and swapped atomically.
  - Compaction, or etcd moving backwards, triggers a full resync. Other errors resume after
    exponential backoff with jitter.
  - The watch is recycled when a heartbeat call fails, or when the client has rotated off the watch's
    member (partition detection).
- `EtcdSnapshotBuilder`:
  - envelope checks: kind, id = key, schemaVersion, no unknown fields;
  - errors are reported against etcd keys;
  - `meta/schema-version` is required, `meta/settings` is optional.
- `LkgStore`: SHA-256-checked JSON, written temp → fsync → atomic rename, mode 0600. It is restored at
  boot only if this build compiles it.
- `NodeHeartbeat`: `nodes/{gatewayId}` on a 15 s lease, renewed every 5 s, rewritten only on change,
  re-granted after expiry, revoked on graceful shutdown.
- etcd client: `leaseGrant`, `leaseKeepAlive`, `leaseRevoke`, `Watch.endpoint()`. `EtcdEnv` is shared
  with `check-etcd`.
- `config-model`: `ConfigDecoder.decodeSettings` and `decodePluginRef`.
- `gateway-app`:
  - etcd source wiring (`GW_ETCD_*`, `GW_LKG_DIR`, `GW_GATEWAY_ID`), mutually exclusive with
    `GW_CONFIG_FILE`;
  - `/configz` on the status port.
- `test-support`: `EtcdTestCluster` (N members, TLS + auth, fixed loopback ports, kill/restart/pause).
  `EtcdTestNode` is now a 1-member cluster.
- Docs: ADR 0014; updates to `etcd-keys.md` (`meta/settings`, `GlobalPlugin`, heartbeat value,
  build rules) and `configuration.md` (env vars, state table).

Exit checks, all run and passing:
- `./gradlew build` (including OSV scan): green. gateway-config unit tests: 18 (new:
  `EtcdSnapshotBuilderTest`, `LkgStoreTest`, `BackoffTest`).
- `./gradlew nativeTest`: 76/76 as native images. gateway-config now applies `gw.native-conventions`
  (18/18 native).
- `:integration-tests:integrationTest` 23/23 and `:nativeIntegrationTest` 23/23, against real etcd
  containers with TLS + auth and the gateway's read-only role.
  - `ConfigWorkerIT` (single node):
    - sync, watch and heartbeat (lease attached, key removed on graceful stop, no password in logs);
    - invalid change rejected (previous snapshot serving, still ready, error names `routes/bad`, valid
      changes in the same state held back, malformed JSON rejected, fix applies everything);
    - etcd down at boot with no LKG (503 / NO_CONFIG, recovers);
    - etcd restart (kill -9: SERVING_STALE and still 200, watch resumes);
    - network partition via a paused container;
    - LKG restore with etcd down, plus a corrupted LKG never served.
  - `EtcdClusterIT` (3 members):
    - leader change via `move-leader`, then leader crash;
    - partitioned member abandoned for a healthy one;
    - compaction while disconnected forces a full resync.
- The cluster partition test found a real bug, fixed before commit (ADR 0014, "Partitions"): a
  rotated client left the watch on a frozen member.

Dev-host measurements from the integration tests. These are not reference-host results and not
benchmarks:

| | JVM (GraalVM JDK 25.0.4) | Native |
|---|---|---|
| etcd `put` → first 200 on the new route | 108–111 ms | 99–105 ms |
| etcd `del` → 404 | 106–115 ms | 103–112 ms |
| spawn → ready from LKG, etcd down | 390 ms (in-process 303 ms) | 25 ms (in-process 8 ms) |
| partitioned member → change served via another | 3.3 s | 8.2 s |
| binary size | – | 49 MB |

Notes:
- Propagation is dominated by the 100 ms debounce.
- Partition detection is bounded by keepalive interval plus request timeout (5 s + 3 s in the tests).
- The spec's propagation target at fleet scale (many gateways, 10K routes) needs the reference hosts
  and is measured in M10.

Not in M3 (planned later):
- Compiling consumers, credentials, policies, plugin-configs and certificates (M4). They are already
  read, envelope-checked and kept in the LKG.
- The control-plane writer, change sets, transactions with `mod_revision` compares, and history
  (M6).
- Watch relay or fan-out for large fleets (risk register, M10).
- Config-worker metrics: applied revision, apply latency, rejects (M8). Today they are in
  `/configz`, the heartbeat and logs.

## M4 results (2026-11-21, dev host: macOS arm64, Oracle GraalVM 25.0.4)

Delivered (ADR 0015 authentication + SSRF, ADR 0016 authorization + tenants + consumer precedence,
`docs/security/threat-model.md`):
- **`jwt` plugin**, on JDK crypto only: RS256/384/512, PS256/384/512, ES256/384/512, EdDSA (Ed25519),
  HS256/384/512.
  - Algorithms pinned per issuer; `none` is not configurable and HS/public-key mixing is refused. The
    key family must match the alg, and header-supplied keys (`jku`, `jwk`, `x5u`, `x5c`) are ignored.
  - Strict parsing: duplicate claims, `crit` and padding are rejected.
  - Claims: `exp` required; `nbf`, `iat` and max age with skew; exact `iss`; `aud` intersection; `jti`
    deny-list.
  - Key sources: inline JWKS, secret file, `jwksUri`, or OIDC discovery (HTTPS only, CA pin,
    periodic refresh with jitter, rate-limited refresh on unknown `kid`, async resume).
  - Claims map to the principal: subject, roles, tenant, consumer.
- **`key-auth` plugin**: `<keyId>.<secret>`, salted SHA-256 hashes in `credentials/{consumerId}/{id}`,
  constant-time compare, uniform 401, header hidden from upstream.
- **`authz` plugin**: RBAC + ABAC policies (`policies/authz/*`) compiled into per-route indexes,
  condition trees, deny overrides allow, default deny.
- **Tenant isolation**:
  - `tenantId` on routes, services, upstreams, consumers, credentials and policies;
  - the validator forbids cross-tenant references;
  - tenant routes must authenticate (compile error otherwise);
  - a principal from another tenant gets 403 and a warn log.
- **Consumer-scope precedence** (consumer > route > service > global) via per-consumer override
  instances; `plugin-configs/*` reused through `configRef`.
- **Identity headers** are set only by authentication and always stripped inbound (hardening found
  during M4: before, they were only in the *default* strip list).
- **SSRF** (`AddressPolicy`, `TargetResolver`):
  - deny list unless `settings.upstreamAllowCidrs` covers the address; literal targets are rejected
    at validation;
  - names are resolved off-loop, every answer must pass, and the connection is pinned to the checked
    IP with Host/SNI kept.
- **Revocation**: `policies/revoked-tokens/*` (≤ 100,000), matched locally from the snapshot.
- etcd builder: new subtrees compiled, envelope `tenantId` injected, `credentials/{consumerId}/{id}`
  key-derived IDs.
- JSON Schemas: `jwt.json`, `key-auth.json`, `authz.json`. Docs: authoring guide, `etcd-keys.md`,
  `configuration.md`.

Exit checks, all run and passing:
- `./gradlew build` (Checkstyle, SpotBugs, OSV scan, unit tests): green.
- `./gradlew nativeTest`: 110/110 as native images (core 17, config-model 18, app 18, config 20,
  plugins 17, proxy 20).
- `:integration-tests:integrationTest` 24/24 and `:nativeIntegrationTest` 24/24.
- Security suite:
  - `JwtVerifierTest` (10): all algorithm families; alg confusion (HS256 keyed with the RSA public
    key); `none` in three spellings; tampering; header-key injection; expired/nbf/iat/wrong
    iss/wrong aud; duplicate claims; `crit`; revocation; max age; the cache bound to its key.
  - `SecurityPipelineTest` (7, JVM + native), real pipeline, upstream and HTTPS OIDC fixture:
    - identity spoofing;
    - generic 401/403 bodies with no token, key, upstream or policy leakage;
    - RBAC, deny-over-allow and ABAC;
    - API keys;
    - consumer override precedence;
    - cross-tenant (tenant b and global credentials on a tenant-a route, tenant claim vs consumer
      tenant mismatch);
    - discovery, key rotation and rate-limited forged-kid refresh.
  - `SsrfTest` (4): metadata, private, loopback, ULA, IPv4-mapped, CGNAT and unspecified answers
    never connected; mixed answers refused; pinning (a name that doesn't exist in real DNS is
    reached only through the checked IP); unknown host gives a generic 502.
  - `SecurityConfigTest` (8), `SecurityPluginFactoriesTest` (4), `EtcdSnapshotBuilderTest` (+2).
  - `SecurityIT` (process level, JVM + native):
    - discovery over TLS with RS256/ES256/EdDSA;
    - HS256 from a secret file;
    - alg confusion, `none`, expired, audience, issuer and revoked cases;
    - API keys and cross-tenant 403 (audited in the log);
    - CL+TE and duplicate-CL smuggling (400); a 20 KB header (431); obs-fold header injection
      (unfolded, never a separate header);
    - an SSRF change to 169.254.169.254 rejected while traffic continues;
    - process output scanned: no token, API key secret or HMAC secret appears.
  - Unchanged and green: the gateway etcd role cannot write config (`EtcdClientIT`, `EtcdCheckIT`).
- No external OIDC provider was used. OIDC is tested against a local HTTPS discovery/JWKS fixture
  with real keys and TLS (TestPki CA), not a mock of the plugin.

Dev-host measurements (JMH `AuthBenchmark`, JIT, 1 fork). These are not reference-host results:

| per verification | first sight of a token | repeat token (cache) |
|---|---|---|
| RS256 | 39.2 µs | 1.65 µs |
| ES256 | 359.6 µs | 1.27 µs |
| EdDSA | 390.8 µs | 1.29 µs |
| HS256 | 1.37 µs | 1.14 µs |
| API key | 0.13 µs | – |

- The ES256/EdDSA cost on the event loop was found by this benchmark and led to the
  verified-signature cache (ADR 0015).
- Floods of distinct valid EC/EdDSA tokens remain about 0.4 ms each (threat model, residual risks).
- The native binary is 49.4 MB.

Notes:
- Native image builds log one ERROR line from Netty: `BouncyCastleAlpnSslUtils` cannot find
  `BouncyCastleJsseProvider`. Netty probes for Bouncy Castle while its class initializes at image
  build time, and the binary then uses JDK ALPN. Nothing is logged at run time (native `ProxyIT`
  asserts no ERROR lines). Not verified whether this predates M4.

Not in M4 (planned later):
- HMAC request signing with a replay window (spec §9, "optional"): deferred again in M5. It needs a replay cache;
  Redis is optional, with a local per-gateway fallback.
- Writing `policies/revoked-tokens/*` with etcd leases (TTL = `expiresAt`) so etcd expires them: M6,
  in the control-plane writer. The gateway already ignores entries past `expiresAt`.
- Redis-distributed revocation: M5, together with the other Redis features.
- Certificates (`certificates/`), TLS hot reload, mTLS to upstreams: M5.
- Admin API privilege escalation tests: M6. Console plugin forms for the new schemas: M7.
- Auth metrics (rejections by reason, JWKS refresh state): M8. Today they are in debug/warn logs.

## M5 results (2026-11-21, dev host: macOS arm64, Oracle GraalVM 25.0.4, Redis 8.10.3, etcd v3.7.3)

Delivered (ADR 0017 upstream resilience, ADR 0018 rate limiting + Redis client, ADR 0019 response cache):
- **Resilience** (`gateway-proxy`):
  - per-upstream circuit breaker (failure-rate and slow-call thresholds, half-open trial limit);
  - passive outlier ejection with growing ejection time and `maxEjectionPercent`;
  - process-wide active health checks through the SSRF resolver;
  - availability-aware balancers, plus panic mode when no target is available;
  - retries for idempotent methods only, with jittered backoff and a per-route budget (20% + 3/s);
    bodies are retried only before they were read;
  - mTLS to upstreams (`clientCert`).
- **Plugins** (`gateway-plugins`, all with JSON Schemas in `config-model`):
  - `ip-restriction`: real client IP via trusted proxies;
  - `request-size-limit`: Content-Length check and a streaming cap;
  - `cors`: preflight answered by the gateway; headers also on gateway errors;
  - `request-transform`: path strip/add/template, query and header rename;
  - `rate-limit`: token bucket, fixed window or sliding window; composite keys; local or global
    (Redis, Lua, prefetch); fail-open or fail-closed; `RateLimit` / `RateLimit-Policy` /
    `Retry-After` headers;
  - `cache`: Caffeine L1 plus optional Redis L2, key isolation, Cache-Control rules, miss coalescing,
    in-band stale-while-revalidate, purge by route or tag via `policies/cache-purge/{id}`.
- **SPI** additions: `respondWith`, `respond(..., headers)`, `addResponseHeader`, `tapResponse`,
  `limitRequestBody`. Problem responses now run header filters.
- **Redis**: in-house pipelined RESP2 client (TLS, ACL auth from a password file, per-command
  timeouts, bounded queue and parser, jittered reconnect). Configured by `GW_REDIS_*`.
- **Native metadata**: Caffeine 3.2.4 reachability-repo metadata vendored, plus a reviewed file for
  the four generated classes we use.
- Docs: `configuration.md`, `authoring.md`, `etcd-keys.md`. Tests: `RedisTestNode` in test-support.

Checks (all run on the dev host):
- `./gradlew build` (Checkstyle, SpotBugs, OSV scan, unit tests): green, 162 JVM unit tests, including
  `TrafficPipelineTest` (13), `ResilienceTest` (7), `CircuitBreakerTest` (5), RESP parser, algorithms,
  cache rules, factories.
- `./gradlew nativeTest`: green in all six modules (21 + 17 + 20 + 32 + 33 + 30 tests).
- `./gradlew :integration-tests:integrationTest`: 28/28 green. Includes `TrafficIT` (4) against real
  Redis:
  - a global limit shared by two gateway processes;
  - **Redis paused**: fail-open falls back to local limits, fail-closed returns 503, then recovery;
  - L2 shared across processes;
  - **miss coalescing**: 16 concurrent misses → 1 upstream request;
  - Redis password absent from logs.
- `./gradlew :integration-tests:nativeIntegrationTest`: 28/28 green, the same suites against the
  native binary.
- Native binary: 48.8 MB.
- JMH `TrafficBenchmark` (dev host, JDK 25 JIT, 1 fork, `-prof gc`). The request is a dynamic-proxy
  stand-in, so these are upper bounds:

| Benchmark | ns/op | B/op |
|---|---|---|
| ip-restriction (3 allow CIDRs, 1 deny) | 36.9 | 48 |
| CORS response headers | 36.6 | 120 |
| rate limit, local token bucket, with headers | 84.9 | 440 |
| cache hit (key, L1, purge check, serve) | 159.3 | 767 |

Notes:
- The first integration run failed because the Docker daemon had stopped ("Previous attempts to find
  a Docker environment failed"). After restarting Docker Desktop, all suites passed; no code changed
  in between.
- Rate-limit local state is now size-bounded only (no access expiry): idle keys leave by eviction.
  This keeps us on the Caffeine classes the reviewed metadata covers (ADR 0018).

Not in M5 (planned later):
- HMAC request signing (spec §9 "optional"): not done; it needs a replay cache. Revisit after M6.
- WebSocket upgrade proxying and gRPC trailers / `TE: trailers` passthrough: still open, now M9
  hardening.
- Certificates from etcd (`certificates/`) and TLS hot reload: M6 (control-plane writer) and M9.
- Redis-distributed token revocation: not done; revocation stays snapshot-local (etcd).
- Redis TLS (`rediss://`) is implemented but no integration test covers it. Redis Cluster and
  Sentinel are not supported.
- Background (detached) stale-while-revalidate: we revalidate in-band instead (ADR 0019).
- Breaker, rate-limit and cache metrics: M8; today they are logs only. Console forms for the new
  schemas: M7. Purge API writing `policies/cache-purge/*`: M6.

## M6 results (2026-11-21, dev host: macOS arm64, Oracle GraalVM 25.0.4, etcd v3.7.3)

Built:
- `control-plane`: a Vert.x Admin API (`/admin/v1`; ADR 0020), with no Spring and no new
  dependencies.
  - CRUD for routes, services, upstreams, consumers, credentials, plugin-configs, global-plugins,
    `policies/{type}` and certificates (references only), plus settings.
  - Plugin catalog and schemas; change sets (create, stage, unstage, discard, validate, diff,
    publish); history and rollback; `GET /gateways` with `behind`; `GET /audit`; health and ready.
  - ETag / If-Match, 428 when it is missing, cursor pagination, and RFC 9457 errors with field
    paths.
- Publish: one etcd transaction with `mod_revision` compares on every touched key plus
  `history/head`; re-validated on retry; op and byte limits enforced. The dry run reuses the
  gateway's snapshot builder and compiler.
- Auth: OIDC bearer tokens through the gateway's JWT verifier, using pinned asymmetric algorithms;
  roles viewer < editor < publisher < admin.
- API keys are generated server side and shown once; only the hash is stored, and hashes are
  removed from every read.
- Audit (ADR 0021): successful mutations are written to etcd in the same txn, the log and an
  optional JSON Lines sink. Refused attempts go to the log and sink only.
- Schema migration v1 for `meta/schema-version`. A new etcd role `control-plane` can write the config
  subtrees, `changesets/`, `history/` and `audit/`, but not `nodes/`.
- Shared changes:
  - `EtcdHttpClient.txn` plus `Txn`.
  - A `ValidationOnly` plugin service: a JWT `secretFile` is checked for shape only.
  - `OidcKeySources.validationOnly`.
  - `JsonLogging.event`.
- Docs: OpenAPI 3.1 `docs/api/admin-v1.yaml` (Redocly lint: valid, 52 warnings, all missing
  `operationId`s), `docs/operations/control-plane.md`, and `etcd-keys.md` updated.

Checks:
- `./gradlew build` (with the OSV scan): green.
- Control-plane unit tests: 22 (PublisherTest, AdminApiTest, AuditLogTest, AdminAuthTest).
- `./gradlew nativeTest`: green in all 7 modules (config-model 21, gateway-config 20, core 17,
  proxy 33, plugins 32, app 31, control-plane 22).
- `ControlPlaneIT` (3-member etcd with TLS and auth, the control plane over HTTPS, 3 gateway
  processes), JVM and native: 7/7 each. It covers:
  - Exit 1: publish to live on all 3 gateways, measured from sending the publish to the last
    gateway serving the route, 5 samples. Native 115–193 ms; JVM 135–154 ms. Target ≤ 2 s.
    `GET /gateways` shows 3 nodes, none behind.
  - Exit 2: concurrent edits give 412 with the conflicting key; staging against a stale ETag gives
    412.
  - Exit 3: rollback restores v1 on all 3 gateways (about 100 ms), and `rollbackOf` is recorded.
  - An API key issued through the API works on all gateways through key-auth plus rate-limit plus
    cache. The secret is not in etcd, the control-plane output, the audit sink or any API response.
  - Privilege escalation is refused: viewer write, editor publish/rollback, publisher
    settings/audit, wrong audience, `alg: none` and no token. Denials are audited with the subject.
  - etcd least privilege: the control plane cannot write `nodes/`; gateways cannot write config,
    `changesets/` or `audit/`.
  - Gateways keep serving while the control plane is down; after a restart, publishing works.
- Full integration suites: JVM 35/35, native 35/35.
- Native control-plane binary: 48.4 MB.

Fixed along the way:
- The plugin schemas were not in the native image (resource metadata added).
- `System.exit` was called on an event loop and deadlocked against the shutdown hook (now exits on a
  fresh thread).
- `TrafficPipelineTest` purge race: an entry stored in the purge's own millisecond counts as purged,
  and the native run was fast enough to hit that.

Not in M6 (planned later):
- Tenant-scoped admins: roles are global today, so tenant admins wait for the console's needs (M7).
- Revoked-token keys with etcd leases: not done; the gateway ignores expired entries, and they are
  removed through the API.
- Envelope encryption: nothing recoverable is stored yet. Required before any recoverable secret
  field ships.
- External HTTP audit sink: the file sink and logs feed the pipeline.
- Watch relay for large fleets (risk R5).
- Admin API metrics: M8.
- Certificate material loading and TLS hot reload on gateways: M9.
- Interop against a real IdP: still a local JWKS file in tests.
- Propagation was measured on the dev host with a local etcd cluster in Docker, not on the reference
  topology.

## M7 results (2026-11-21, dev host: macOS arm64, Node 22.13, Docker Desktop, Chromium 158 headless)

Built:
- **`admin-console/`** (ADR 0022): React 19, TypeScript 6 strict, Vite 8, TanStack Query, React Router 7.
  - Screens: gateways, routes, services, upstreams, consumers and credentials, plugin configs,
    global plugins, authz policies, revoked tokens, cache purges, certificates, settings, the plugin
    catalog, change sets (ops, validate, diff, publish), history and rollback, and audit.
  - Sign-in: OIDC authorization code + PKCE (`oidc-client-ts`) with tokens in memory. A reload re-enters
    through the IdP's SSO session.
  - Plugin forms render from the served JSON Schemas, with client validation (`@cfworker/json-schema`,
    no `eval`). Server field errors appear on the field and in an error summary.
  - The UI is role-aware.
  - API keys are shown once.
  - Publish and rollback always show a diff and need confirmation.
- **Control plane:** `CP_CORS_ORIGINS` (exact origins, no credentials) plus `CorsTest`.
- **Local stack:** `deployment/docker/compose.yml` runs etcd (TLS + auth), Redis (ACL), an echo upstream,
  2 gateways, the control plane, Keycloak 26 (realm with 4 role users) and the console on
  static-web-server.
  - A generated dev PKI and passwords live in `.local/` (git-ignored).
  - Services run hardened: non-root, read-only, all capabilities dropped.
- **Docs:** ADR 0022, `docs/operations/admin-console.md`, and the CORS addition to `control-plane.md` and
  the OpenAPI spec.

Checks:
- `pnpm lint` (typescript-eslint strict type-checked plus jsx-a11y strict; `localStorage` banned):
  clean.
- `pnpm typecheck`: clean.
- `pnpm test` (Vitest): 20/20.
  - Every built-in plugin schema renders, and client validation maps errors like the server.
  - Role gating, If-Match on staging, inline server errors, the publish confirmation, and the API key
    shown once and then dropped.
- `pnpm e2e` (Playwright against the Compose stack, no mocks): 8/8, two consecutive runs.
  - The console is served with a strict CSP, including Trusted Types, and has no inline script or style.
  - **No CSP violation** was recorded on any console page (a `securitypolicyviolation` listener plus
    console errors).
  - axe-core WCAG 2.0/2.1/2.2 A+AA reports 0 violations on gateways, settings, the route editor with
    plugin forms, the route editor with errors, the change set, the publish dialog and audit.
  - Flow:
    - an admin allows the Compose network;
    - an editor stages an upstream, a service, a consumer with an API key, and a route with key-auth
      plus rate-limit through the schema form, then validates;
    - the viewer is read-only;
    - a server field error shows on its field;
    - a publisher publishes after reviewing the diff;
    - both gateways serve the route with the API key (401 without it) **232–269 ms after the publish
      click** (target ≤ 2 s);
    - a rollback removes the route from both gateways;
    - the admin sees the audit trail, and sign-out works.
- `./gradlew build`: green. `:control-plane:nativeTest`: 25/25. `ControlPlaneIT` (JVM): green.

Not in M7 (planned later):
- Native, distroless images for the gateway and control plane, and Kubernetes manifests including
  the console's Deployment and NetworkPolicy: M9. The Compose stack uses JVM images today.
- Staging checks each object on its own: decoding, unknown fields, references-free rules. Some rules
  (for example route path syntax) are only reported by **Validate** and publish, which run the full
  compiler.
- Tenant-scoped admin roles: still global roles.
- Console metrics and RUM: none. A visual design review on real devices: not done; the checks were
  axe plus keyboard-only flows in e2e.
- Upgrade TypeScript 7, ESLint 10, React Router 8 and jsdom 30+ once typescript-eslint and
  jsx-a11y support them and the toolchain moves to Node ≥ 22.22.

## M8 results (2026-11-22, dev host: macOS arm64, Oracle GraalVM 25.0.4, Docker Desktop; Prometheus v3.16.0, Jaeger 2.23.0, Grafana 13.3.0)

Built (ADR 0023 supersedes 0006: in-house registry and tracer, no new dependencies):
- **Core SPI `gateway-core/.../observe/`:** `RequestTelemetry`, `RouteTelemetry`, `Trace`, `AttemptOutcome`.
  - Per-route meters are resolved in `SnapshotCompiler` through `RouteTelemetryFactory`, and pruned on publish
    (`SnapshotAware.retainOnly`).
  - `Pipeline`, `ExchangeImpl` and `ProxyCall` report completion, local responses, and every upstream attempt with its outcome.
- **`gateway-observability`:**
  - `MetricRegistry`: counters, gauges, histograms, Prometheus text 0.0.4, name/label validation.
  - `ProcessMetrics`: CPU, RSS, fds, heap, GC, threads, build info.
  - `LogLine` builder.
  - Tracing: `TraceParent` (W3C), a parent-based and ratio sampler, SERVER and CLIENT spans, and `OtlpHttpExporter`
    (OTLP/HTTP JSON over the JDK client, bounded queue, drops counted).
- **Gateway:**
  - `/metrics` on the status port. The catalogue is in `docs/operations/observability.md`.
  - Metrics: requests and latency per route and status, unrouted, local responses (authn/authz 401/403, rate-limit 429),
    upstream attempts and outcomes, retries and latency, in-flight (pool usage), open breakers,
    active connections, cache hit/miss/stale/bypass, L1 bytes, Redis commands and connection,
    log queue and drops, and span export.
  - Config: applied, etcd and published revisions; publish-to-applied propagation; last etcd success
    (staleness); resyncs, watch restarts, rejections, worker state; etcd latency and errors per op.
  - JSON access log (`GW_ACCESS_LOG`) with trace ID, request ID, route, service, upstream, consumer, tenant,
    method, status and duration.
- **Control plane:** `CP_METRICS_PORT` (default 9902) serves `cp_http_requests_total` and
  `cp_http_request_duration_seconds` by a fixed endpoint name, etcd latency and errors, and process metrics.
- **`deployment/observability/`:** Prometheus scrape config; 3 recording rules and 21 alerts (error rate,
  p99, pool saturation, breaker open, CPU, heap, log drops, trace export, down/not ready, config stale,
  config rejected, behind on revision, slow propagation, control plane, etcd down/no leader/leader churn/DB near
  quota), each with a promtool unit test and a runbook section; the Grafana dashboard (36 panels) and provisioning.
- **Compose:** adds Prometheus, Grafana (admin password generated into `.local/`) and Jaeger. etcd now
  exposes `--listen-metrics-urls`, and gateways export traces at a 0.1 sample ratio.
  - Fixed `init.sh etcd-auth` on re-runs: once auth is enabled, the health probe needs root credentials.
    A restarted stack used to fail at etcd-auth.
- **Docs:** ADR 0023, `docs/operations/observability.md` (endpoints, Kubernetes scraping, metric catalogue,
  logs, tracing, runbooks), `configuration.md` (`GW_ACCESS_LOG`, `GW_TRACING_*`), `control-plane.md`.

Checks:
- `./gradlew build`: green.
- `nativeTest`: 187/187 across 7 modules (config 20, observability 22, core 17, proxy 33, plugins 32, app 37, control-plane 26).
- promtool `check rules` and `test rules` (prom/prometheus:v3.16.0): pass.
- `ObservabilityIT`, JVM and **native**, against real Prometheus and Jaeger containers:
  - Prometheus scrapes the gateway (`up == 1`) and reads exact request, 401, 404, upstream and ready values.
  - All 24 rules report health `ok` against live series, and promtool tests pass inside the container.
  - All 44 dashboard queries execute (25 return data from the test traffic).
  - **Trace propagation:** a sampled caller `traceparent` with ratio 0 produces a SERVER span (parent = caller)
    and a CLIENT span (parent = server) in Jaeger, with `http.route`, route ID and status attributes.
  - The upstream receives `traceparent` carrying the client span's ID.
  - Unsampled requests pass through without a gateway-made `traceparent`.
  - The access log carries `traceId`.
- `ControlPlaneIT` with metric assertions (7/7, JVM and native):
  - every gateway records `gw_config_propagation_seconds` for each publish, with a mean of 104–111 ms (native)
    and 109 ms (JVM). End-to-end publish-to-all-3-gateways measured 124–156 ms;
  - published revision ≤ applied revision, `gw_config_state{SERVING} == 1`;
  - the control plane counts the 5 publishes and its etcd txns.
- The Compose stack runs with all 4 Prometheus targets up (2 gateways, control plane, etcd).
  - All 24 rules are healthy, and Grafana provisions the "API Gateway" dashboard. The Prometheus datasource health check returns OK.
  - Jaeger lists the `apigw-gateway` service.
  - The stack has no routes seeded, so routed panels there stay empty. Routed traffic is covered by `ObservabilityIT`.
- `TelemetryBenchmark` (JMH, dev host, `-prof gc`):
  - route meters per request (attempt + completion): 19 ns, 0 B/op; 41 ns with 4 contending threads, 0 B/op;
  - unsampled inbound `traceparent` parse plus decision: 23 ns, 104 B/op (keeps the trace ID for the access log);
  - no-parent decision: 1.4 ns, 0 B/op.
  - These are dev-host numbers, not reference numbers.
- Full integration suites, JVM and **native** (forced rerun): ConfigWorkerIT 6, ControlPlaneIT 7, EtcdCheckIT 3,
  EtcdClientIT 7, EtcdClusterIT 3, GatewayProcessIT 3, ObservabilityIT 1, ProxyIT 1, SecurityIT 1 (suite), TrafficIT 4.
  All green.
  - Fixed a pre-existing intermittent failure in SecurityIT. The cross-tenant check forbade the substring `cb` in the 403 body,
    and a random hex request ID can contain `cb` (about 6% of runs). The request ID is now removed before the check; the body
    is still asserted to be the generic problem.

Not in M8 (planned later or deferred):
- Auth metrics by reason (bad signature, expired, audience) and JWKS refresh state: today 401/403
  counts come from `gw_local_responses_total`, and the reasons are in debug logs.
- Per-plugin latency, and event-loop or worker queue depth, beyond the log and span queues.
- Exemplars (trace ID on histogram buckets), OTLP gRPC or protobuf, `tracestate` mutation, baggage.
- Control-plane tracing.
- Dashboards for the control plane and etcd. The gateway dashboard has config and etcd-health rows; etcd
  upstream dashboards can be imported as-is.
- Kubernetes `PodMonitor`/`PrometheusRule` manifests: M9, together with the Kustomize base.
- Intermittent: `HttpForwarderTest.preserveHostForwardsClientAuthority` failed once (empty body) and then
  passed 3/3 in isolation and in later full builds. The test dates from M2 and M8 did not touch it; it is tracked for investigation.

## M9 results (2026-11-22, dev host: macOS arm64, Docker Desktop; kind v0.33.0, Kubernetes v1.37.0, 1 control plane + 3 workers, kindnet NetworkPolicy)

kind is a functional target only. None of the latencies below are reference numbers.

Built:
- Native multi-stage images: an Oracle GraalVM 25.0.4 build stage, then `distroless/base-debian13:nonroot` (digest-pinned), uid 10001,
  everything static except glibc (`-Pgw.nativeStaticLibc`), Serial GC (`-Pgw.nativeGc`). Sizes: gateway 88.8 MB, control plane 85.7 MB,
  console 7.54 MB, etcd-tools 120 MB. Compose now uses the native images; `compose.jvm.yml` keeps the JVM ones.
- `deployment/kubernetes`:
  - The base has a PSA-restricted Namespace, ServiceAccounts, ConfigMaps, Secret references, Deployments, Services, HPA and PDBs.
  - Default-deny NetworkPolicies with explicit allows. Gateway → etcd 2379 only. Console → control plane only. Only the
    control plane and etcd-ops write etcd (by role).
  - Probes, preStop and grace periods, topology spread, anti-affinity, and the LKG on an emptyDir.
  - etcd: a 3-member StatefulSet (ADR 0024) with TLS for clients and peers, auth, a PDB, required anti-affinity, an hourly backup
    CronJob to S3-compatible storage (checksum verified after upload, retention), and a weekly defrag CronJob.
  - The `monitoring` component holds PodMonitors and the PrometheusRule generated from `deployment/observability`.
  - Overlays: dev (echo upstream and an in-cluster `rclone serve s3` store), staging and prod (hard zone spread, LB Service).
  - HPA: CPU 60 % plus `gw_requests_per_second` via prometheus-adapter. The docs explain why CPU alone lags.
- Docs: `docs/operations/kubernetes.md`, the `etcd-backup-restore.md` runbook, ADR 0024, and the ADR 0008 amendment.

Exit checks:
- **Images non-root, read-only rootfs, no capabilities.** The native gateway smoke-tested with `--read-only --cap-drop ALL --user 10001`:
  ready in 11 ms, h1 and h2c return 200, about 9.8 MiB RSS, SIGTERM drain about 0.2 s. On kind, every pod runs under PSA `restricted`
  with `readOnlyRootFilesystem: true` and `capabilities.drop: [ALL]`.
- **`kustomize build` + `kubeconform -strict`** (`validate.sh`): dev 40/40, staging 36/36 and prod 36/36 resources valid against
  Kubernetes 1.30.0 and 1.34.0, CRDs included. The PrometheusRule has no drift from `deployment/observability`.
- **Applied on kind (dev overlay).** All workloads came up on the first apply. Gateways stay not-ready until config exists, then serve.
  NetworkPolicy probes, all as expected:

  | From → To | Result |
  |---|---|
  | gateway → etcd 2379 | open |
  | gateway → etcd 2380 | blocked |
  | console → etcd | blocked |
  | console → control plane | open |
  | console → echo | blocked |
  | unlabelled pod → etcd | blocked |

- **Rollout drain test** (`drain-test.sh`, 3 rollouts under open-model k6 load through the Service):
  - pre-fix image, 300 req/s for 180 s: 54,001 requests, **0 failed**, p99 5.53 ms, max 74 ms;
  - pre-fix image, 800 req/s for 150 s: 120,001 requests, **0 failed**;
  - final image, 300 req/s for 180 s: 54,001 requests, **0 failed**, p99 4.71 ms, p99.9 102 ms, max 300 ms (kind on a laptop; not a reference number).
- **etcd backup + restore rehearsed** (`backup-restore.sh`, total loss of the StatefulSet and all 3 volumes, under 100 req/s):
  - backup job ok (snapshot verified after upload);
  - etcd restored and ready **20 s** after the disaster, and gateways resynced at **21 s**: `/before` 200, `/after` (post-backup) 404;
  - a publish after the restore reaches the gateways;
  - **0 of 24,001** requests failed during the outage (p99 5.57 ms, max 29 ms).
- Compose stack on the native images (uid 10001, read-only rootfs, `cap_drop: ALL`): all services up, and the gateway restored the LKG,
  then synced from etcd. Console Playwright e2e **8/8** (including publish to every gateway within 2 s, rollback, and no CSP violations).
- `./gradlew build` green. `nativeTest`: gateway-config 20/20 and gateway-app 37/37.
- Integration tests, JVM and **native**: ConfigWorkerIT 7/7 (new restore case plus etcd down at boot, restart, partition,
  invalid change, LKG), EtcdClientIT 7, EtcdClusterIT 3 (leader change, compaction), ControlPlaneIT 7.

Bug found by the rehearsal and fixed (config worker / etcd client):
- After a snapshot restore, gateways stayed `SERVING_STALE` indefinitely.
- Cause: an etcd simple auth token is `<token>.<raftIndex>`, and a member honours it only once its applied index reaches that
  index. A restored cluster restarts at a low raft index, so every request carrying the old token **hung** until timeout instead
  of failing as an invalid token. The client never re-authenticated. Heartbeat timeouts then kept recycling the watch.
- Fix: on any transport failure, `EtcdHttpClient` drops its token and closes its pooled connections (which also re-resolves DNS).
- Regression test: `ConfigWorkerIT.restoreFromSnapshotIsPickedUpByRunningGateways` restores a real etcd from a snapshot
  under a running gateway (`EtcdTestNode.snapshot` / `restoreFrom`).

Not in M9:
- The multi-replica benchmark on a real cluster: BLOCKED (see below). kind proves the manifests and procedures, not capacity.
- prometheus-adapter and Prometheus Operator are not installed on kind. The HPA custom metric and the PodMonitors are
  schema-validated only; the dev overlay drops the custom metric.
- Ingress / Gateway API objects for the console and Admin API, cert-manager, and External Secrets: left to the platform.
  Secrets are referenced by name only.
- WebSocket proxying and gRPC trailers passthrough (M5 note): not done in M9, still open.

## Docs: deployment and user guides (2026-11-23)

- Added `README.md`, `docs/guides/deploy-docker.md`, `docs/guides/deploy-kubernetes.md` and
  `docs/guides/user-guide.md`. Cross-links were added from `docs/operations/{kubernetes,admin-console}.md`.
- Checked: every relative link and anchor resolves. Console labels, Admin API shapes, plugin fields, compose
  ports and env vars were checked against the source (`admin-console/src`, `docs/api/admin-v1.yaml`,
  `config-model/.../schemas/plugins`, `compose.yml`).
- `docker compose ... up -d --build` built the gateway, control-plane, console and dev-init images.
- BLOCKED: running the guides end to end (Compose readiness, the user-guide `curl` walkthrough, sign-in) and
  `deployment/kubernetes/validate.sh`. The Docker Desktop daemon hung after the image build: containers stayed
  in `Created`, and `docker run` and `docker info` did not return. Re-run once Docker is restarted.

## Docs: audit and index (2026-12-06)

- `docs/README.md`: index with the reading order (overview → architecture → configuration → deployment → operations).
- Archived to `docs/history/`: the original build spec (was `API Gateway Engineering Prompt.md` at the root) and
  `docs/environment.md` (now `environment-2026-11.md`). `docs/guides/configuration.md` → `configure-with-files.md`.
- Duplicates removed: the field bullets in `operations/configuration.md` (now on the `config/` pages, plus the
  cache-purge limit and consistent-hash vnodes moved there) and the change-set steps in `operations/admin-console.md`
  (in the user guide).
- Threat model extended to the control plane and console; risk register sorted, R11 updated.
- No paths referenced from alert rules, manifests or code changed.

## Local admin login without an IdP (2026-12-06, ADR 0025; macOS arm64, Oracle GraalVM 25.0.4, etcd v3.7.3)

Built:
- **Control plane:** OIDC is optional. Any `CP_OIDC_*` → OIDC as before; otherwise `CP_LOCAL_USERS_FILE`
  (`username:role:pbkdf2-sha256$…`, JDK PBKDF2, 600k iterations) → `POST /auth/login` / `POST /auth/logout`,
  opaque `gws_` tokens, absolute 60-min sessions (`CP_LOCAL_SESSION_MINUTES`) stored as
  `sessions/{sha256(token)}` on etcd leases (shared by replicas). Hashing on a 2-thread worker pool; dummy hash
  for unknown users; per user+IP and per-IP throttling (429 + `retry-after`); users file reloaded every 30 s;
  role re-resolved per request; `session.login`/`session.logout` audited. `control-plane hash-password`.
  Neither mode set → startup error. `auth.login`/`auth.logout` metric endpoints.
- **etcd:** control-plane role `readwrite` on `sessions/` (`init.sh`, `etcd-ops.sh` incl. upgrade of an
  already-bootstrapped cluster, `EtcdTestCluster`). No schema-version change.
- **Console:** `config.json` without `oidc` → password form (`LocalAuthProvider`, `LocalSignIn`); token in memory
  only; warning banner 5 min before expiry; sign-out revokes the session.
- **Local stack:** `compose.local-auth.yml`; init generates `.local/secrets/admin-users` (same 4 users/passwords as
  Keycloak, OpenSSL PBKDF2 — cross-checked against Python `hashlib`).
- **Docs:** ADR 0025; control-plane, admin-console, etcd-keys, OpenAPI, threat model, observability catalogue,
  user/deploy guides (incl. Kubernetes patch for local mode), CLAUDE.md.

Checks (all run, all green):
- `./gradlew build` (Checkstyle, SpotBugs, OSV scan); control-plane unit tests 58/58 (new: `PasswordHashTest`,
  `UsersFileTest`, `LoginLimiterTest`, `LocalAuthTest`, `CpConfigTest`, `HashPasswordCommandTest`,
  `AdminApiLocalLoginTest`).
- `:control-plane:nativeCompile` + `:control-plane:nativeTest`: green.
- `integrationTest` and `nativeIntegrationTest`: `ControlPlaneLocalLoginIT` 4/4 (sessions shared by two replicas,
  hashed on a lease, logout, real lease expiry, throttling, no secrets in logs/audit), `ControlPlaneIT` 7/7
  (incl. `sessions/` role grants), `SecurityIT` 1/1 — on the JVM and native binaries.
- Console: `pnpm lint`, `pnpm typecheck`, `pnpm test` 29/29.
- Compose (native images) with `compose.local-auth.yml`: curl login/me/logout; `pnpm e2e` local-login 3/3 (axe
  clean). Back on the default stack: `console.spec.ts` 8/8 (OIDC unchanged).
- `deployment/kubernetes/validate.sh`: all overlays valid. Not run: a kind rehearsal of local mode (docs-only
  patch; manifests unchanged).

## Revoke by pasted JWT; expired-revocation sweeper (2026-12-08, ADR 0026; macOS arm64, Oracle GraalVM 25.0.4, etcd v3.7.3)

Built:
- **Console:** "New revoked token" takes only the JWT (`src/revoke/`): `jti`/`iss`/`exp` decoded in the browser
  (signature not checked), ID = `sha256hex(token)`; the token is never sent or stored. Missing `jti`/`exp` → inline
  error; already-expired token → warning. Stored spec and Admin API unchanged.
- **Gateway:** revocations stay in force until `expiresAt` + 300 s (`SecurityIndex.REVOCATION_GRACE`, max JWT clock
  skew; previously a revoked token was accepted again inside the skew window); entries past that are skipped at
  snapshot compile time (no per-request cost).
- **Control plane:** `RevocationSweeper` (`CP_REVOCATION_SWEEP_SECONDS`, default 600, 0 = off) deletes expired entries
  through `Publisher.publishInternal` as `system:revocation-sweeper` (one txn, compares, history, audit); ≤ one change
  set per run. Metrics `cp_revocations_expired_total`, `cp_revocation_sweep_failures_total`.
- **Docs:** ADR 0026 (amends 0015), control-plane env, observability catalogue, etcd keys, jwt plugin page, user guide,
  threat model, CLAUDE.md.

Checks:
- `./gradlew build` green. Unit: `RevocationSweeperTest` 4/4, `SnapshotCompilerTest` (grace + compile-time drop).
- `./gradlew nativeTest` green (all modules).
- `integrationTest` (JVM): `ControlPlaneIT` 8/8 incl. new `expiredRevocationsAreRemovedByTheSweeperThroughHistory`.
- Console: `pnpm lint`, `pnpm typecheck`, `pnpm test` 48/48 (decoder 17, page tests for derive/stage/no-token-sent).
- NOT RUN (stopped before completion): `nativeIntegrationTest` for `ControlPlaneIT`/`SecurityIT`; Compose image rebuild
  and `pnpm e2e` (new case "editor revokes a token by pasting the JWT", axe). Run both before release.

## uri-blocker, header-blocker, regex rewrite (2026-12-08, ADR 0027; Linux x86_64, Oracle GraalVM 25.0.4 in Docker)

Built:
- **Dependency:** RE2J 1.9 (`com.google.re2j:re2j`), linear-time regex. Native Image: the jar has no reflection,
  `Unsafe`, resources, JNI or `ServiceLoader` (checked); no metadata needed.
- **`uri-blocker`** (ACCESS 3100): RE2 `block` patterns combined into one alternation, `allow` exceptions,
  `caseInsensitive`, `matchQuery`, `status`. Encoded unreserved characters decoded before matching (`/%61dmin`).
- **`header-blocker`** (ACCESS 3050): rules on exact `values`, `prefix`, RE2 `regex` or `missing`; any rule, any value.
- **`request-transform` 1.1.0:** `path.regex {pattern, replacement}` (`$1`, `${n}`, `${name}`, `$$`), validated at
  compile time; a rewritten path that fails the ADR 0013 path policy gets 400. `RequestValidator.validPath` now public.
- **Docs:** ADR 0027, `docs/plugins/uri-blocker.md`, `header-blocker.md`, `request-transform.md`, plugin index,
  plugin-execution diagram, user guide, threat model, ADR index, CLAUDE.md.

Checks (2026-12-09; this host has no GraalVM toolchain, so Gradle ran in
`container-registry.oracle.com/graalvm/native-image:25.0.4-ol10`, the console in `node:22`; Docker Desktop VM 8 GB):
- `./gradlew build` green: 252 unit tests (config-model 21, control-plane 62, gateway-app 40, gateway-config 20,
  gateway-core 18, gateway-observability 22, gateway-plugins 36, gateway-proxy 33), Checkstyle, SpotBugs, OSV scan
  (incl. RE2J). New: `BlockerPluginFactoriesTest` 4/4; `TrafficPipelineTest` 16/16 incl.
  `uriBlockerRunsBeforeAuthenticationAndResistsEncodingTricks`, `headerBlockerRefusesByValuePrefixRegexAndAbsence`,
  `requestTransformRegexRewritesAndGuardsThePathPolicy`.
- `./gradlew nativeTest` green: same 252 tests as native images, all modules.
- `:gateway-app:nativeCompile` OK (54 MB). `nativeCompile` needs `--max-workers=1` in an 8 GB VM (two parallel
  native-image builds were OOM-killed, exit 137).
- Integration (Testcontainers, real Redis): `TrafficIT` 4/4 JVM and native (new `pluginSmoke` cases for all three
  features); `SecurityIT` 1/1 and `ProxyIT` 1/1 JVM and native.
- Console: `pnpm lint`, `pnpm typecheck`, `pnpm test` 49/49.
- JMH `TrafficBenchmark` (JVM, Linux x86_64 dev host, 1 fork, 5×2 s; bench exchange uses a dynamic-proxy request, so
  upper bounds): `uriBlockerPass` (5 patterns, request let through) 1114 ± 33 ns, 48 B/op; `headerBlockerPass`
  (3 rules incl. a regex on a 50-char user agent) 1999 ± 70 ns, 184 B/op; `requestTransformRegex` 887 ± 50 ns,
  384 B/op; reference `ipRestriction` 37 ± 2 ns. RE2J's unanchored search is ~1 µs per pass: affordable per request,
  but an order of magnitude above the CIDR/hash plugins. Prefer `values`/`prefix` header rules where they suffice.
- BLOCKED in this environment (not related to this change; the same suites passed on the macOS host in earlier
  milestones): `ConfigWorkerIT`, `EtcdClientIT`, `EtcdCheckIT`, `EtcdClusterIT`, `ControlPlaneIT`,
  `ControlPlaneLocalLoginIT`, `ObservabilityIT` — the etcd test fixtures connect to fixed ports on `localhost`, which
  is not the Docker host when Gradle itself runs in a container; `GatewayProcessIT` needs `ps`, absent from the
  GraalVM image. Needs a host with a local GraalVM toolchain (or the fixtures honouring a Docker host override).
- NOT RUN: Compose stack + `pnpm e2e` (no console UI change beyond schema-rendered forms).

## Console: schema-driven forms, JSON editor, compact layout (2026-12-09, ADR 0028; macOS arm64, Oracle GraalVM 25.0.4, Docker Desktop, Chromium headless)

- Object JSON Schemas for all 11 kinds in `config-model/.../schemas/objects/`, served at `GET /admin/v1/schemas/{kind}`.
  `ConfigDecoder` field sets lifted to named constants (no behaviour change). `ObjectSchemasTest` checks fields,
  defaults, enums and shared `$defs` against the decoder; `AdminApiTest.servesEveryObjectSchema` (200 per kind,
  certificate = `Envelopes.CERT_FIELDS`, 404, 405, 401).
- Console 0.8.0: every field of every kind in the form (collapsible groups, `x-presence` "Enable …" checkboxes that keep
  `{}`, checkbox groups for enum arrays, default and range in each hint); "ID" is labelled "Name"; Form | JSON switch
  with a CodeMirror 6 editor (schema suggestions with defaults, plugin config by sibling name, lint, hover), lazy-loaded
  in a shadow root; compact layout only.
- `./gradlew build` green. `./gradlew :config-model:nativeTest :control-plane:nativeTest` green (26 + 63 tests).
  `ControlPlaneIT` 8/8 (JVM). Native control plane in Compose serves every schema (curl: 200 per kind, 404 unknown).
- Console: `pnpm lint`, `pnpm typecheck`, `pnpm test` 74/74 (new: scanner/suggestion/lint suite, object schema forms,
  presence pruning, Name label, Form/JSON switch, deferred "required" errors).
- Bundle (gzip): main chunk 126.4 → 128.9 KB; editor chunk 130.7 KB, loaded on first JSON editor.
- e2e (Compose, OIDC stack): 10/10 twice, incl. axe on the upstream editor with groups open and on the JSON editor
  with suggestions open, and zero CSP violations across all sessions. One caveat: the local stack has a
  catch-all key-auth route (`routeee`, not created by e2e) that answers 401 on every path, so the rollback test's
  final "gateways answer 404" wait cannot pass there; for those two runs it waited for 401 instead (the rollback
  itself published: gateway snapshot `routes=2` → `routes=1`). Unmodified, the suite needs a stack without a
  catch-all route. Local-auth suite 3/3.
- e2e found two CSP issues the spike missed, both fixed: Chrome's native editing added inline styles when replacing
  a selection via `insertText` (IME/autocorrect path) and copied span backgrounds (matched brackets) into the merged
  line. The completion list's scroll container failed axe `scrollable-region-focusable` (now a non-scrolling window of
  12 options).
- NOT RUN: `nativeIntegrationTest` (no gateway or request-path change).

## Console: route publish state, dashboard, in-console docs (2026-12-10, ADR 0029; Linux x86_64, Oracle GraalVM 25.0.4 in its container image, Docker)

- Route `spec.enabled` (default `true`): decoded, validated and compiled, but an unpublished route has no router entry
  and no meters; it may duplicate a published route's conditions. `gw_snapshot_routes` counts published routes.
  Schema, `docs/config/route.md`, metric catalogue updated. Tests: `SnapshotCompilerTest`
  (not routed, plugins still compiled), `ConfigValidatorTest` (duplicate allowed, references still checked).
- `GET /admin/v1/summary`: live counts per collection, routes by publish state, upstream targets, plugin use, last
  publish; numbers only. OpenAPI updated. `AdminApiTest.summaryCountsLiveObjectsAndUnpublishedRoutes`.
- Console 0.9.0: dashboard home page (fleet, revision, open change sets, plugins in use, counts linking to lists, pods,
  recent publishes); grouped side menu; routes list with status, All/Published/Unpublished filter and
  Publish/Unpublish per row (starts from the staged version); editor with status line and Publish/Unpublish, Form | JSON
  switch first, JSON view = whole object `{id, tenantId?, spec}`; docs page `/docs` (concepts, first-API tutorial,
  a section per kind, search), linked from every list.
- Toolchain note: this host has no Oracle GraalVM (only GraalVM CE 25.0.2 and Oracle JDK 25), so Gradle ran inside
  `container-registry.oracle.com/graalvm/native-image:25.0.4-ol10` (the native Dockerfiles' build image) with the repo
  mounted. No Node on the host: pnpm ran in `node:22.13.0`.
- `./gradlew build` green. `./gradlew --max-workers=1 nativeTest` green: 261 tests in 8 modules (parallel native
  compiles ran out of memory on this 14 GB host).
- Console: `pnpm lint`, `pnpm typecheck`, `pnpm test` 87/87 (new: list publish/unpublish and filter, staged-version
  start, editor Publish/Unpublish and switch position, dashboard, docs, whole-object JSON schema/errors/parsing).
- Bundle: main chunk 437.2 → 468.1 KB (gzip 128.9 → 137.0 KB); CSS 8.5 → 12.7 KB.
- Images rebuilt (native gateway and control plane, console) and the Compose stack recreated. e2e (Playwright 1.65 in
  its image, Chromium): OIDC suite 12/12 twice (new: unpublish from the list → gateways stop serving after publish →
  Publish from the editor → served again, on both gateways; dashboard and docs with axe; whole-object JSON errors and
  suggestions), zero CSP violations; publish-to-all-gateways 221 ms and 176 ms. Local-auth suite 3/3. e2e caught one
  axe `target-size` failure on the docs menu links (fixed). The stack was put back on `compose.local-auth.yml`.
- NOT RUN: `integrationTest` / `nativeIntegrationTest` (Testcontainers needs a host toolchain; the request-path change
  is covered by unit and native tests).

## Console: cleaner pages, placeholders instead of hint text (2026-12-10, ADR 0028 amendment; Linux x86_64, Oracle GraalVM 25.0.4 in its container image, Docker)

- Design canvas first (routes list, route editor), then implemented in the console.
- Forms: a field shows its label and a short placeholder only. Placeholder = schema `x-placeholder` (new, on 18 object
  schema fields), else first `examples`, else `default`. Description, default and range stay on the control via
  `aria-describedby` but are visually hidden; group and list descriptions likewise. Name and tenant share the spec's
  grid in one card. Enum arrays (methods) are toggle chips over real checkboxes.
- Pages: no intro paragraphs, no "How to configure …" links, no dashboard "New here?" callout, no sign-in subtitle
  (docs stay in the side menu). Lists get a filter box (name and columns, current page), a single-page list hides the
  pager, and a disabled Publish/Unpublish says why in its tooltip. Editor: Form | JSON switch in the status line;
  actions row Stage / Cancel … Publish·Unpublish / Stage deletion. Kind `intro` texts removed.
- Restyle (`styles.css`): 56 px top bar, pill side menu, table and form cards, 36 px controls, segmented controls,
  status dots; light and dark tokens (new `--surface-2`, `--line`, `--placeholder`, `--accent-bg`).
- Docs: ADR 0028 amendment (`x-placeholder`, hidden descriptions), `docs/operations/admin-console.md`, CLAUDE.md.
- `./gradlew build` green (in the Oracle GraalVM 25.0.4 image; `ObjectSchemasTest` accepts the new keyword). A first
  run that overlapped image builds and e2e had `HttpForwarderTest.streamsLargeBodiesBothWays` time out and the Gradle
  daemon die; the rerun alone was green. No Java change, so `nativeTest` was not rerun.
- Console: `pnpm lint`, `pnpm typecheck`, `pnpm test` 88/88 (new: no docs link + list filter; placeholder from the
  schema with the description hidden but still the accessible description; disabled-button tooltip).
- Bundle: main chunk 468.1 → 466.5 KB (gzip 137.0 → 136.3 KB); CSS 12.7 → 15.2 KB.
- Control-plane (native) and console images rebuilt. e2e: OIDC suite 12/12 (axe on every page, zero CSP violations;
  the docs test now goes through the side menu), local-auth suite 3/3; the stack was put back on
  `compose.local-auth.yml`. Light and dark screenshots checked.

## M10 in progress (2026-12-10; dev host: Linux x86_64 laptop, i7-12650H 16 threads, 14 GB, Docker Desktop 29.10.1 VM)

Plan: harness → variants (Serial, G1, `-march=native`, PGO, JVM) → overnight campaign → profiling and fixes →
`docs/performance/results.md`, ADR 0008 decision. Method: `docs/performance/method.md`.

Built (not committed yet):
- `performance/`: `prepare.sh` (images, fixtures, jvm-prod dists, native variant binaries, all in Docker),
  `run.sh` (one point: fresh stack, warm-up, steady, cgroup/RSS/GC/metrics capture), `sweep.sh` (max sustainable
  RPS search + full-protocol confirm + 70% table), `campaign.sh` (batches), `analyze.py` (gateway-added latency vs
  same-rate direct baseline, validity rules), `compose.bench.yml` (cpuset layout), `compose.etcd.yml` + `tools/cp_bench.py`
  (churn, propagation), wrk2 image (pinned 44a94c1, patched for LuaJIT 2.1) and Lua scripts, k6 script (TLS, h2).
- `benchmarks/.../load/`: `BenchUpstream` (Vert.x upstream) and `BenchFixtures` (scenario configs, JWT keys and
  token pools via `TestJwt`, API keys via `ApiKeyHash`); `:benchmarks:installDist`, `:benchmarks:benchFixtures`.
- `performance/gradlew-docker.sh`: this host has no Oracle GraalVM (only Oracle JDK 25 and GraalVM CE 25.0.2), so
  the toolchain lookup fails on the host; Gradle runs in the `native-image:25.0.4-ol10` image instead.

Found by the harness smoke runs:
- **Fixed: L1 response cache under-counted retained memory.** `CachedResponse.Builder.build` stored the store path's
  preallocated buffer (up to 16 KiB capacity) while `weight()` counted only the body length: ~16 KiB held per
  128-byte entry. Unique query strings on a cached route (`query` defaults to `all`) could exhaust a 320 MB heap
  after ~20K misses, long before the 64 MB L1 budget evicted anything. Smoke: post-GC live heap +20 MB every 2.5 s
  at 500 req/s, Serial pauses up to 177 ms. Now an exact-size copy is stored; regression test
  `CacheUnitTest.storedEntriesRetainOnlyTheirBodyBytes`. Verified (2026-12-10/13, in the Oracle GraalVM 25.0.4
  image): `./gradlew build` green; `:gateway-plugins:nativeTest` 37/37; `TrafficIT` 4/4 (incl. L2 cache) and
  `SecurityIT` 1/1 (`integrationTest`, JVM). Not rerun: the full integration and native-integration suites.
- Native Serial at 2 K req/s: a collection every ~2 s (~48 MB young), half of them Full GCs of 3–8 ms, so
  ~12 KB allocated per plain-proxy request. Profiling target for Phase D.
- Probe only (short runs, not results): native-serial on 2 CPUs saturates near 33 K req/s on plain proxy.

Scenario smoke (500 req/s, 12 s, native-serial): plain, routes10k, jwt-rs256/es256/eddsa, jwt-authz, apikey,
ratelimit-local/global, cache-hit, breaker-open (all 503 `circuit_open`), upstream-failure, full, full-accesslog
behave as expected. To re-smoke: routes10k (Lua sent two Host headers, fixed), jwt-hs256 and cache-miss (script
edited mid-run), cache-l2 and cache-miss (after the fix), plain-k6, tls-h1, tls-h2, etcd-steady, churn (new).

Variant binaries built (2026-12-13, in Docker): native-serial 53.8 MB, native-g1 70.7 MB, native-march 54.1 MB,
  native-pgo 40.0 MB (profiles from plain 10K + full 5K req/s; build log `PGO: user-provided`). Peak builder RSS
  3.8–6.2 GB (the instrumented build is the largest). All nine pending smoke scenarios re-run green at 500 req/s;
  propagation smoke (3 gateways, 100 publishes): p99 107 ms incl. the 100 ms debounce. Next: overnight batches
  `startup`, `variants`, `pipeline`, `features`, `scaling`, `etcd` (`performance/campaign.sh`).

First variants batch (2026-12-13 09:59): stopped after 1 h, its data discarded. wrk2 aborted on a wall-clock
  step (patched to a monotonic clock) and `sweep.sh` had a Python 3.14 syntax error in its progress line; failed
  search points now get one retry (docs/performance/method.md "Harness fixes"). Startup batch kept
  (`results/m10/startup.csv`). Variants batch restarted 11:35 with a second pass chained for native-serial.

Variants batch finished 2026-12-14 02:10 (plain proxy, 2 vCPU, confirmed with the full protocol; medians of 3):
  native-serial, native-g1, native-march 11,900 req/s; native-pgo 17,200 req/s. jvm: search ~19,400 but not
  confirmed after 4 steps down (16,600: added p99 2.08 ms). Serial young-generation trial: `-Xmn64m` and
  `-Xms128m` do not change the native Serial adaptive policy (still ~20 GCs/s at 8,300 req/s, eden ~4 MB), so
  ADR 0008 option 1 is not tunable at run time on GraalVM 25. Follow-up batch started 02:16
  (`performance/campaign-night2.log`): native-pgo-g1 sweep (new variant: PGO profiles + G1), jvm confirm with up to
  8 steps (`CONFIRM_STEPS=8`), startup rows for native-pgo-g1. Resume if interrupted:
  `cd performance && CONFIRM_STEPS=8 ./campaign.sh variants && ./campaign.sh startup`.
  Draft: docs/performance/results.md (structure only; tables filled after this batch).

Follow-up batch finished 2026-12-14 05:18: native-pgo-g1 confirmed at **21,300 req/s** (70% at 14,900: added
  p99 0.81 ms, p99.9 4.67 ms; idle RSS 38 MiB, ready 20 ms); jvm confirmed at 15,800 (70% at 11,100: p99 0.56 ms).
  results.md startup and plain-proxy tables filled; ADR 0008 has the measurements and a proposed decision
  (G1 + PGO on Linux, Serial fallback, no `-march=native`), to be accepted after the full-pipeline batch.
  `campaign.sh` default `BEST_NATIVE` is now native-pgo-g1.
  Pipeline batch started 05:19 (`performance/campaign-pipeline.log`): full and jwt-rs256 sweeps for native-pgo-g1
  and jvm. Resume if interrupted: `cd performance && CONFIRM_STEPS=8 ./campaign.sh pipeline`.
  Then: `features`, `scaling`, `etcd`, profiling (Phase D), ADR 0008 accepted, risks R1/R4/R7/R13.
  2026-12-14 07:39: the lid was closed and the host suspended for an hour mid-run; Chrome was reopened at 08:43.
  Stopped the batch at 09:30 and deleted every run from 07:37 on (full native-pgo-g1 70% table at 8,800, jvm full
  search, jwt-rs256 search points). Kept: full native-pgo-g1 search (max ~13,200) and confirm (**12,500 req/s**,
  added p99 1.21 ms). Guards added (systemd-inhibit, stretched-steady-phase check, browser warning). The batch
  restarts on its own once Chrome is closed (same resume command).
  The host rebooted at 10:58 (the restart watcher died with it). Batch restarted 16:06 under `systemd-inhibit`; a
  second pass is chained to redo the full native-pgo-g1 70% table (the first cleanup missed it).

Pipeline batch finished 2026-12-14 23:47 (2 vCPU, full protocol, zero errors):
  full: native-pgo-g1 **12,500 req/s** (70% at 8,800: added p50/p99/p99.9 0.06/0.19/2.89 ms, latency targets met),
  jvm 10,700 (70% at 7,500: 0.15/0.88/5.11 ms, p99.9 missed). jwt-rs256: native-pgo-g1 13,200, jvm 11,800.
  results.md pipeline section filled.
Night 3 started 2026-12-15 08:37 (`performance/campaign-night3.log`, under systemd-inhibit): full sweep for
  native-pgo (Serial + PGO; settles G1 vs Serial on the pipeline before ADR 0008 is accepted), then `features`.
  Resume: `cd performance && ./sweep.sh --campaign m10 --gw-cpus 0-1 --confirm-steps 8 full native-pgo && ./campaign.sh features`.
  It failed within 2 minutes: Docker Desktop hung at 08:37 (`docker ps` does not answer), every run failed at
  `compose up`; nothing was measured and the failed run directories were removed. `run.sh` now waits for Docker to
  answer before each run instead of failing. A restart (pid 296598, under systemd-inhibit) starts the same batch as
  soon as Docker answers again.
  Restarted 09:10 after Docker Desktop was restarted and Chrome closed. At the user's request only the full
  native-pgo sweep runs now (search max ~6,900; confirming 6,600); the features batch was unhooked and resumes
  tonight with: `cd performance && ./campaign.sh features` (runs under systemd-inhibit; ~14 h).
  Finished 11:33: full native-pgo (Serial + PGO) confirmed at **6,600 req/s** (70% at 4,600: added p99 0.30 ms,
  p99.9 4.12 ms; ~24 GCs/s). **ADR 0008 Accepted**: G1 + PGO for Linux images, Serial fallback, no `-march=native`.
  Follow-up: wire PGO profiles into `gateway.native.Dockerfile` / release build.
  Remaining M10: features batch (`./campaign.sh features`, ~14 h), `scaling`, `etcd`, profiling, risks, commit.

Environment incidents:
- 2026-12-10 16:12: the host OOM killer killed Docker Desktop during a native-image build (VM peak 7.5 GB + 2.1 GB
  swap; IDE and browser open). Native builds and runs now happen with the IDE closed (~9 GB available).
- 2026-12-10 17:2x: Docker Desktop stopped starting containers (new ones stay `Created`; same as the M9 docs
  note); fixed by restarting Docker Desktop. `run.sh` now puts timeouts on every Docker call and skips a stalled
  run (logged to `performance/results/failed-runs.log`, retried on the next invocation).
- CPU: intel_pstate active with power-profiles-daemon `performance` (EPP performance) counts as prepared; the
  governor still reads `powersave` (`env.sh` records both).

Next: rebuild native-serial (`performance/prepare.sh binary native-serial`) → `./gradlew build` (in Docker) +
`nativeTest` + integration/security suites for the cache fix → re-smoke the list above → build native-g1, native-march,
PGO → `performance/campaign.sh startup|variants|pipeline|features|scaling|etcd` over 4–5 nights.

## Known blockers

- BLOCKED: reference benchmark host. The spec's reference host (2 vCPU / 4 GB, Linux) and a separate
  load-generator host are not available. M10 runs on one Linux x86_64 laptop (i7-12650H, 14 GB) inside the
  Docker Desktop VM, with `cpuset` isolation and the 2 vCPU host emulated; results are labelled dev host.
  Requester must provide two Linux hosts (gateway + load generator) and a third for the upstream.
- BLOCKED: Kubernetes cluster for multi-replica benchmarks. Requester must provide a CNCF-conformant cluster >= 1.30.
  The rollout drain test and the etcd restore rehearsal ran on kind (functional, M9).
- OIDC interop: the console e2e runs against a real IdP (Keycloak 26 in Compose) through the
  control plane. The gateway's `jwt` plugin is still tested with a local HTTPS discovery/JWKS
  fixture only (`SecurityPipelineTest`, `SecurityIT`).
