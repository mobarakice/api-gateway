# M10 performance results

> **DRAFT, in progress.** Sections marked *pending* have not been measured yet. Every number on this page comes from a
> run in `performance/results/` (raw data and `summary.md` per campaign); nothing is estimated.

**Environment label: dev host, single machine, Docker Desktop VM; not the reference host.**
Read every number below with that label. How the runs were made and checked is in [method.md](method.md).

## Environment

| | |
|---|---|
| Host | Intel i7-12650H laptop (6 P + 4 E cores, 16 threads), 14 GB RAM, Ubuntu 26.04, on AC power |
| CPU frequency | `intel_pstate` active, power profile `performance` (EPP `performance`) |
| Containers | Docker Desktop 29.10.1, QEMU VM with 16 vCPUs and 9 GB; vCPUs are not pinned to physical cores |
| Pinning (inside the VM) | gateway CPUs 0-1 (2 vCPU reference emulation; 4 and 6 for scaling), Redis/etcd 6, probe and control plane 7, upstream 8-11, load generator 12-15 |
| Gateway heap | `-Xmx320m` for every variant |
| Upstream | `BenchUpstream` (Vert.x), 128-byte JSON body by default |
| Load generator | wrk2 (pinned commit, monotonic-clock patch) and k6 2.4.0 |

The load generator and the gateway share one physical machine, so this is not the separate-host setup the spec asks
for (BLOCKED, below). The direct-to-upstream baseline already has a p99 of about 1.85 ms at every rate measured,
mostly VM networking; *gateway-added* latency subtracts it per percentile at the same rate.

## Targets

| Target (spec §11) | Status |
|---|---|
| 100K RPS | *pending* (scaling batch) |
| Gateway-added p50 ≤ 0.5 ms, p99 ≤ 2 ms, p99.9 ≤ 5 ms at 70% of max | **Met** for the full pipeline on native-pgo-g1 (0.06 / 0.19 / 2.89 ms at 8,800 req/s, 2 vCPU); JVM misses p99.9 |
| Config propagation ≤ 2 s p99 | *pending* (etcd batch) |
| Idle RSS ≤ 64 MB (ADR 0008) | Met by every native variant (startup table); not by the JVM |

## Startup and footprint

10 cold starts per variant, median time from container start to `/readyz` = 200, and RSS right after ready
(`performance/results/m10/startup.csv`). JVM sizes are the `installDist` distribution only, without the JDK.

| Variant | Binary | Ready (median) | Idle RSS |
|---|---|---|---|
| native-serial | 53.8 MB | 27 ms | 35.9 MiB |
| native-g1 | 70.7 MB | 34 ms | 46.9 MiB |
| native-march | 54.1 MB | 32 ms | 35.6 MiB |
| native-pgo (Serial) | 40.0 MB | 19 ms | 28.5 MiB |
| **native-pgo-g1** | 52.1 MB | 20 ms | 38.1 MiB |
| jvm (Oracle GraalVM 25, C2/Graal JIT) | 11.2 MB + JDK | 474 ms | 144 MiB |
| jvm-temurin (shipped JVM image) | 11.2 MB + JDK | 481 ms | 118 MiB |

Every native variant meets the 64 MB idle-RSS goal; the JVM does not (2.3–3.8× more).

## Plain proxy: native variants and JVM (2 vCPU)

Max sustainable RPS = highest rate where the gateway-added p99 stays ≤ 2 ms with < 0.1% errors, confirmed with the
full protocol (3 runs, 60 s warm-up, 300 s steady, median). The latency table is then measured at 70% of that rate.
Source: `performance/results/m10/summary.md` and `plain/*/2cpu/max.json`. Zero errors in every run below.

| Variant | Search max | Confirmed max | Load at 70% | Added p50 / p99 / p99.9 at 70% | Gateway CPU at 70% | Peak RSS | GCs / longest pause at 70% |
|---|---|---|---|---|---|---|---|
| native-serial | 12,500 | 11,900 | 8,300 | 0.15 / 0.57 / 3.50 ms | 0.55 cores | 87 MiB | 9,280 / 5.5 ms |
| native-g1 | 12,500 | 11,900 | 8,300 | 0.13 / 0.23 / 3.24 ms | 0.55 cores | 122 MiB | 571 / 3.1 ms |
| native-march | 11,900 | 11,900 | 8,300 | 0.14 / 0.59 / 5.87 ms | 0.56 cores | 87 MiB | 9,285 / 23.1 ms |
| native-pgo (Serial) | 20,000 | 17,200 | 12,000 | 0.22 / 1.29 / 3.21 ms | 0.48 cores | 79 MiB | 11,682 / 6.9 ms |
| **native-pgo-g1** | 21,300 | **21,300** | 14,900 | 0.15 / 0.81 / 4.67 ms | 0.59 cores | 110 MiB | 994 / 3.8 ms |
| jvm | 19,400 | 15,800 | 11,100 | 0.14 / 0.56 / 4.53 ms | 0.41 cores | 228 MiB | 1,710 / 33.4 ms |

What the table shows:

- **PGO is the largest gain**: +45% confirmed max with Serial, +79% with G1, plus the smallest binaries and the
  fastest start. Without PGO, native Image loses to the JIT-compiled JVM (11,900 vs 15,800); with PGO + G1 it beats it
  (21,300) at a quarter of the idle memory.
- **G1 beats Serial** once the code is fast enough for GC to matter: same max without PGO, +24% max with PGO, and
  10–16× fewer collections. Native Serial shrinks its young generation to about 4 MB under this load and collects about
  20 times a second; `-Xmn64m` and `-Xms128m` did not change that (GraalVM 25 sizes the Serial young generation
  adaptively and offers no run-time switch for it), so ADR 0008's option 1 is not available.
- **`-march=native` gives nothing** (same max, worse tail) and ties the binary to the build machine's CPU.
- **The gateway is not CPU-bound at these "max" rates**: it uses 0.6–0.8 of its 2 cores when p99 crosses 2 ms, and
  the direct baseline p99 is already about 1.85 ms. VM scheduling and networking noise take most of the 2 ms budget;
  the max RPS figures are therefore conservative for this gateway and specific to this host.
- The 70% p99.9 values (3.2–5.9 ms) are within the 5 ms target except `native-march`.

## Serial vs G1, PGO, `-march=native`

Accepted in [ADR 0008](../adr/0008-native-gc.md): ship **PGO + G1** builds on Linux (Oracle GraalVM), keep Serial
as the CE/macOS fallback, keep `-march=compatibility`. The full pipeline confirmed the ranking with a wider gap than
the plain proxy (G1 + PGO 1.89× Serial + PGO; see the pipeline table).

## Full pipeline and JWT (2 vCPU)

`full` = JWT (RS256) + authz + local rate limit + headers + CORS + request-transform + metrics on one route; the
spec's headline row. `jwt-rs256` = RS256 JWT verification only. Same protocol as the plain proxy; zero errors in
every run. Source: `performance/results/m10/summary.md`, `{full,jwt-rs256}/*/2cpu/max.json`.

| Scenario | Variant | Confirmed max | Load at 70% | Added p50 / p99 / p99.9 at 70% | Gateway CPU at 70% | Idle / peak RSS |
|---|---|---|---|---|---|---|
| full | **native-pgo-g1** | **12,500** | 8,800 | 0.06 / 0.19 / 2.89 ms | 0.58 cores | 38 / 116 MiB |
| full | native-pgo (Serial) | 6,600 | 4,600 | 0.11 / 0.30 / 4.12 ms | 0.34 cores | 29 / 82 MiB |
| full | jvm | 10,700 | 7,500 | 0.15 / 0.88 / 5.11 ms | 0.41 cores | 185 / 241 MiB |
| jwt-rs256 | **native-pgo-g1** | **13,200** | 9,200 | 0.18 / 0.35 / 3.83 ms | 0.54 cores | 38 / 110 MiB |
| jwt-rs256 | jvm | 11,800 | 8,300 | 0.14 / 0.99 / 4.95 ms | 0.40 cores | 146 / 236 MiB |

- **The full pipeline meets the latency targets at 70% of max on native-pgo-g1** (p50 0.06 ≤ 0.5, p99 0.19 ≤ 2,
  p99.9 2.89 ≤ 5 ms). The JVM misses p99.9 (5.11 ms) and peaks at a longest GC pause of 15.7 ms there.
- Native PGO + G1 is ahead of the JVM by 17% (full) and 12% (JWT) at about a quarter of the idle memory.
- **G1 vs Serial on the pipeline**: Serial + PGO reaches only 6,600 req/s (53% of G1 + PGO). It collects about 24
  times a second (8,666 GCs, 6.1 s of pauses in 6 min at 4,600 req/s, against 1,118 and 0.7 s for G1 at 8,800);
  those pauses, not CPU (0.48 of 2 cores at its max), push p99 over the limit.
- The full pipeline costs about 41% of plain-proxy throughput (12,500 vs 21,300); most of it is the RS256
  signature check (13,200 alone).
- As with the plain proxy, the gateway uses 0.75–0.8 of its 2 cores when p99 crosses 2 ms; see the caveat above.

## Feature scenarios

*pending (features batch: every scenario at a fixed rate, full protocol)*

## Scaling (4 and 6 vCPU) and the vCPU count for 100K

*pending*

## Config propagation and churn

*pending*

## Profiling

*pending*

## Limits and BLOCKED

- BLOCKED: load generator on a separate host (single laptop).
- BLOCKED: the 2 vCPU / 4 GB reference host; emulated with a 2-CPU cpuset and a 4 GB memory limit inside the VM.
- BLOCKED: multi-replica benchmarks on a real Kubernetes cluster (no cluster; the M9 kind drain test is functional only).
- Noise: run-to-run spread of added p99 near the limit is of the same order as the 2 ms threshold
  (e.g. 2.66 ms and 0.97 ms for two runs of the same point), which is why only medians of 3 full runs are reported.
