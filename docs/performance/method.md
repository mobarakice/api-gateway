# Benchmark method

How the M10 numbers in [results](results.md) are produced, and how to reproduce them. Scripts, configs and raw
results live in [`performance/`](../../performance/). The JMH microbenchmarks are separate (`benchmarks/`,
`./gradlew :benchmarks:jmh`).

## Setup

Everything runs in Docker. The host needs only Docker. Gradle and `native-image` run inside the Oracle GraalVM 25
image that the native Dockerfiles also use (`performance/gradlew-docker.sh`).

| Component      | What                                                                                                   |
|----------------|--------------------------------------------------------------------------------------------------------|
| Gateway        | The variant under test (below), plaintext `:8080` (TLS `:8443` for the TLS rows), file config           |
| Upstream       | `BenchUpstream` (`benchmarks/.../load/`): Vert.x, precomputed 128-byte JSON body, 4 event loops          |
| Load generator | wrk2 (pinned commit, constant arrival rate, coordinated-omission corrected) for HTTP/1.1; k6 `constant-arrival-rate` for TLS and HTTP/2 |
| Probe          | Sidecar that reads `/readyz`, `/metrics`, the cgroups (CPU, memory) and `/proc/<pid>/status` (RSS)       |
| etcd stack     | etcd v3.7.3 (TLS + auth), control plane (jvm-prod, not under test), gateways with the etcd source        |

`compose.bench.yml` pins every container to its own CPUs (`cpuset`) inside the Docker VM:

| CPUs  | Container                                                                                  |
|-------|--------------------------------------------------------------------------------------------|
| 0–1   | Gateway: 2 vCPU, the reference-host emulation (also 0–3 and 0–5 for scaling)               |
| 6     | Redis or etcd                                                                              |
| 7     | Probe, control plane                                                                       |
| 8–11  | Upstream                                                                                   |
| 12–15 | Load generator                                                                             |

Every gateway variant gets `-Xmx320m`, the same heap as the Kubernetes base. Access logs are set to `errors` and
tracing is off. The `full-accesslog` row measures what `GW_ACCESS_LOG=all` costs.

### Variants

| Variant         | Build                                                                                     |
|-----------------|-------------------------------------------------------------------------------------------|
| `native-serial` | Production flags: `-Pgw.nativeStaticLibc=true -Pgw.nativeGc=serial` (same as the image)    |
| `native-g1`     | `--gc=G1`                                                                                  |
| `native-march`  | Serial, plus `-march=native`. The Docker VM passes the host CPU model through (Alder Lake: AVX2, SHA-NI, VAES) |
| `native-pgo`    | Serial, plus `--pgo` with two profiles from an instrumented build (`--pgo-instrument`): plain at 10K req/s and full at 5K req/s, 30 s warm-up + 180 s steady each (`.local/pgo/{plain,full}.iprof`, about 13 MB each, not committed) |
| `jvm`           | jvm-prod distribution (`installDist`, G1) on the same Oracle GraalVM 25.0.4 JDK            |
| `jvm-temurin`   | The same distribution on `eclipse-temurin:25-jre`, the base of the shipped JVM image       |

Native binaries run on the same distroless base as `gateway.native.Dockerfile`, with the binary mounted read-only.

## Protocol

Per measurement point (scenario × variant × gateway CPUs × rate):

1. Fresh stack. Wait for `/readyz`. The gateway's own `readyMs` log value is the cold start to ready.
2. Idle RSS (`VmRSS`), then 60 s warm-up at the target rate (discarded).
3. 300 s steady phase, sampling CPU and memory every second. Afterwards: peak RSS (`VmHWM`), `/metrics` delta, GC log.
4. 3 such runs, each on a fresh stack. Reported: the median, and min–max for p99 and p99.9.

Every gateway point has a **direct baseline**: the same scenario, rate and load generator straight to the upstream.
**Gateway-added latency** = gateway percentile − direct percentile (spec §1).

**Max sustainable RPS** (`sweep.sh`) is the highest rate with errors < 0.1% and gateway-added p99 ≤ 2 ms:

- **Search:** single runs (30 s warm-up, 120 s steady). Double the rate from 5K until a point fails, then bisect to
  within 5%.
- **Confirm:** the full protocol at the found rate, stepping down 5% (at most 3 times) until it passes.
- **Latency table:** the full protocol at 70% of the confirmed maximum.

### When a point is invalid

`analyze.py` marks a point invalid instead of reporting it as a gateway number when:

- the load generator used more than 80% of its 4 CPUs;
- less than 99% of the target rate was achieved and the gateway saw no errors (the harness fell behind);
- k6 dropped more than 0.1% of iterations;
- the direct baseline at that rate is itself invalid or has errors.

The plan's rule "direct baseline p99 < 1 ms" was dropped. The Docker Desktop VM's direct p99 floor is about 2 ms at
any rate (VM networking and timer wake-ups), so that rule rejects every point. Subtracting the same-rate baseline
removes that floor from the added latency.

### Errors per scenario

Errors are socket errors and timeouts, plus responses the scenario does not expect:

| Scenario         | Expected responses                                                                |
|------------------|-----------------------------------------------------------------------------------|
| most             | 2xx                                                                               |
| `routes10k`      | 2xx and 404 (a quarter of the lookups are misses on purpose)                      |
| `breaker-open`   | 503 (the breaker answers without calling the upstream)                            |
| `upstream-failure` | Any status (5% `/fail` → 503 retried within the budget, 5% `/reset`). Only socket errors count |

## Scenarios

| Scenario                         | Config (generated by `BenchFixtures`)                    | Load                                         |
|----------------------------------|----------------------------------------------------------|----------------------------------------------|
| `plain`                          | 1 route, no plugins                                      | `GET /hello`                                 |
| `routes10k`                      | 10,000 routes, `RouterBenchmark` shapes (exact, template, prefix; 2 hosts + host-less) | random host + path, 25% misses |
| `jwt-hs256`/`rs256`/`es256`/`eddsa` | `jwt`, inline JWKS (HS256: secret file)              | 1,000-token pool, round-robin                |
| `jwt-authz`                      | `jwt` (RS256) + `authz` (role `reader`)                  | RS256 pool                                   |
| `apikey`                         | `key-auth`, 1,000 consumers                              | 1,000 keys, round-robin                      |
| `ratelimit-local` / `-global`    | `rate-limit` on `header:x-client`, limit 1M/s (admits everything; measures the limiter's cost). Global: Redis, `prefetch` 100, fail-open | 10,000 client values |
| `cache-hit` / `cache-miss` / `cache-l2` | `cache` (TTL 60 s; L2 = Redis)                    | one path / a unique query per request        |
| `breaker-open`                   | breaker on the upstream; every request to `/fail`        | after 20 failures the breaker stays open     |
| `upstream-failure`               | 1 retry, 20% budget                                      | 90% OK, 5% 503, 5% connection reset          |
| `full`                           | `jwt` RS256 + `authz` + local `rate-limit` + `headers` + `cors` + `request-transform` | token pool, client key, `Origin` |
| `full-accesslog`                 | `full` with `GW_ACCESS_LOG=all`                          | as `full`                                    |
| `highconn`                       | `plain`                                                  | 10,000 connections                           |
| `plain-k6`, `tls-h1`, `tls-h2`   | `plain`; TLS with a throwaway P-256 certificate          | k6; the baseline is plaintext HTTP/1.1, so *added* includes TLS |
| `etcd-steady`, `churn`           | `plain` seeded into a fresh etcd through the Admin API   | `churn`: one change set published per second during the steady phase |
| propagation                      | 3 and 20 gateways on etcd                                | 100 publishes; time from commit to the last gateway serving the revision |

JWT pools: the gateway caches successful signature checks per token (`VerifiedCache`). With 1,000 tokens, steady
state measures the cached path, which is what a real client population sees. The cost of a cold verification per
algorithm is in the JMH `AuthBenchmark`.

## Running

```bash
performance/prepare.sh all                 # images, fixtures, jvm-prod, native-serial/g1/march (~10 min)
performance/env.sh                         # check: governor "performance", AC power
performance/run.sh plain native-serial 20000                    # one point, spec protocol (~19 min)
performance/run.sh --runs 1 --warmup 10 --steady 30 plain direct 20000   # quick look
performance/sweep.sh plain native-serial   # max sustainable RPS, then the 70% latency table
performance/campaign.sh <batch>            # the overnight batches used for results.md
python3 performance/analyze.py summary performance/results/<campaign>
```

Before a campaign:

- `sudo cpupower frequency-set -g performance`, and run on AC power.
- Quit the IDE and browsers. The VM needs about 8 GB and the host had about 1 GB free with them open.
- Docker Desktop: 16 CPUs, at least 9 GB memory.

`env.sh` records the state of these next to every result and warns when one is off.

## Limits

- **Single machine:** load generator, upstream and gateway share one laptop, separated by `cpuset` inside a VM.
  VM vCPUs are not pinned to physical cores, and the i7-12650H mixes P- and E-cores, so pinned containers can still
  land on E-cores. The spec asks for a separate load-generator host: BLOCKED.
- **Not the reference host:** the 2 vCPU / 4 GB reference host is emulated with `cpuset` 0–1 and `mem_limit 4g`.
  The numbers are labelled dev host.
- **VM network:** the direct p99 floor is about 2 ms. Absolute latencies are higher than on bare metal. Use the
  *added* columns.
- **k6 rows** are not coordinated-omission corrected. Dropped iterations mark them invalid instead.
- **Multi-replica on Kubernetes:** BLOCKED (no real cluster). kind (M9) proves the procedures, not capacity.

## PGO recipe

```bash
performance/prepare.sh binary native-pgo-instrument
for spec in "plain 10000" "full 5000"; do set -- $spec
  performance/run.sh --runs 1 --warmup 30 --steady 180 --campaign pgo-profile --force "$1" native-pgo-instrument "$2"
  cp performance/results/pgo-profile/$1/native-pgo-instrument/2cpu/r$2/run-1/default.iprof performance/.local/pgo/$1.iprof
done
performance/prepare.sh binary native-pgo     # uses every .local/pgo/*.iprof; build log shows "PGO: user-provided"
```

The instrumented gateway runs with its working directory on the result volume and writes `default.iprof` on
shutdown; `run.sh` gives it 60 s to stop instead of 2 s.

## Config propagation

Propagation time = the control plane's publish response (etcd transaction committed) until a gateway's `/configz`
reports `appliedRevision` at or past that revision, polled every 5 ms. It includes the config worker's 100 ms
debounce window (ADR 0014), which is deliberate: a smoke run with 3 gateways gave p50 104 ms, p99 107 ms.

## Harness fixes found on the first batch (2026-12-13)

- **wrk2 clock.** Upstream wrk2 times requests and its event-loop timers with `gettimeofday()`. The Docker
  Desktop VM steps its wall clock during runs, a latency comes out negative, and wrk2 aborts in
  `hdr_histogram.c` (`bucket_index < h->bucket_count`), including on direct-to-upstream runs.
  `performance/images/wrk2-monotonic-clock.patch` switches both to `CLOCK_MONOTONIC` (image tag
  `apigw-bench/wrk2:44a94c1-mono`). Three 120 s direct runs at 20K req/s were clean after the patch.
- **Search retries.** A search point is a single run, so one VM stall fails it: in one run every GC pause
  stretched at once (a 2 ms full GC took 78 ms, 0.6 ms incremental ones took 6–13 ms) and wrk2 recorded a
  681 ms max, which coordinated-omission correction turns into a 115 ms p99. A failed search point is run once
  more and the failed run is kept as `retried-run-1`, not counted. Confirmation (median of 3) is unchanged.

- **Host suspend (2026-12-14).** Closing the laptop lid suspended the host for an hour in the middle of a steady
  phase (one run reached 400 req/s with 1.3 s p99.9). `campaign.sh` now runs under `systemd-inhibit` (sleep, idle,
  lid switch), and `run.sh` fails any run whose steady phase took more than 30 s longer than asked. `env.sh` warns
  when a browser or IDE is running. Runs made after the suspend were deleted and re-run.
