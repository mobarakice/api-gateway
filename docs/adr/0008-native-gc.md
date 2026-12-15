# 0008 Native Image garbage collector

- Status: Accepted (2026-12-15, M10 measurements)

## Context
Native Image offers Serial GC (default; CE and Oracle) and G1 (Oracle GraalVM, Linux only). Epsilon is for testing only. The tail-latency targets are p99.9 of 5 ms or less, and the memory target is an idle RSS of 64 MB or less.

## Options
1. Serial GC with a tuned young generation (`-XX:MaximumYoungGenerationSizePercent`, `-Xmn`).
2. G1 (`--gc=G1`) on Linux.

## Decision (proposed)
- Develop and test on Serial, which is the only option on macOS.
- In M10, measure Serial and G1 on Linux under the same workload (throughput, p99/p99.9, peak RSS, pause times) and pick per deployment profile.
- Try PGO (`--pgo-instrument` then `--pgo`) on the plain-proxy and full-pipeline workloads.

## Impact
- Performance: G1 is expected to give better tails under high allocation, and Serial better RSS. To be measured.
- Memory: G1 has a higher baseline RSS.
- Native Image: G1 needs Oracle GraalVM on Linux. The CE fallback is Serial.
- Operational: GC flags are recorded per overlay in M9.

**M9 amendment (2026-11-22).** The native images are built with `NATIVE_GC=serial` (Docker build argument, passed through as
`-Pgw.nativeGc`). `--build-arg NATIVE_GC=G1` builds a G1 image (Oracle GraalVM on Linux only). The GC is fixed at image build
time, so the choice is made per image tag and not per overlay. The heap is sized per overlay through container arguments
(`-Xmx320m` gateway and `-Xmx192m` control plane in the base; dev lowers only the requests). The memory limit is kept about 1.5× above `-Xmx` for off-heap
overhead (thread stacks, Netty direct buffers, image heap). M10 still decides Serial vs G1 from Linux measurements.

## M10 measurements (plain proxy, 2 vCPU, 2026-12-13/14)
Dev host, Docker Desktop VM; full numbers and method in `docs/performance/results.md`.

| Build | Confirmed max | p99 / p99.9 added at 70% | Idle / peak RSS | Ready |
|---|---|---|---|---|
| Serial | 11,900 req/s | 0.57 / 3.50 ms | 36 / 87 MiB | 27 ms |
| G1 | 11,900 | 0.23 / 3.24 ms | 47 / 122 MiB | 34 ms |
| Serial + `-march=native` | 11,900 | 0.59 / 5.87 ms | 36 / 87 MiB | 32 ms |
| Serial + PGO | 17,200 | 1.29 / 3.21 ms | 29 / 79 MiB | 19 ms |
| G1 + PGO | 21,300 | 0.81 / 4.67 ms | 38 / 110 MiB | 20 ms |
| JVM (GraalVM 25 JIT), for reference | 15,800 | 0.56 / 4.53 ms | 144 / 228 MiB | 474 ms |

- Option 1 is not available: native Serial sizes its young generation adaptively (about 4 MB under this load, about
  20 collections a second), and `-Xmn64m` / `-Xms128m` did not change it on GraalVM 25.0.4.
- PGO is the largest single gain (+45% Serial, +79% G1) and also shrinks the binary and the start time.
- `-march=native` measured no gain and makes the binary host-specific.

Full pipeline (JWT RS256 + authz + rate limit + headers + CORS + request-transform + metrics), same setup:

| Build | Confirmed max | p50 / p99 / p99.9 added at 70% | GCs in 6 min at 70% (total pause) |
|---|---|---|---|
| Serial + PGO | 6,600 req/s | 0.11 / 0.30 / 4.12 ms | 8,666 (6.1 s) |
| G1 + PGO | 12,500 | 0.06 / 0.19 / 2.89 ms | 1,118 (0.7 s) |
| JVM, for reference | 10,700 | 0.15 / 0.88 / 5.11 ms | 2,194 |

With the pipeline's allocation rate Serial collects about 24 times a second; the stop-the-world pauses, not CPU
(0.48 of 2 cores used at its max), push its p99 over the limit at half the G1 rate.

## Decision
- **Linux images: G1 + PGO.** `NATIVE_GC=G1`, built with profiles from the plain-proxy and full-pipeline
  workloads. It is the fastest variant measured on both workloads (1.79× plain, 1.89× full pipeline over Serial +
  PGO; 1.35× and 1.17× over the JIT-compiled JVM) and meets the latency and idle-RSS targets (38 MiB idle).
  Cost over Serial + PGO: about 10 MiB idle and 30 MiB peak RSS.
- **Serial** stays the fallback where G1 is not available (GraalVM CE, macOS) and for deployments where RSS
  matters more than throughput. It needs no tuning flags; the young-generation flags have no effect.
- **No `-march=native`**: no measured gain, and the binary would depend on the build machine's CPU.
- **PGO build cost**: an instrumented build (134 MB binary, about 6 GB builder RSS), a profiling run of a few
  minutes per workload, then the optimised build. Profiles (about 13 MB each) are regenerated per release, not
  committed; the recipe is in `docs/performance/method.md`. Wiring profiles into the release image build is a
  follow-up; until then `gateway.native.Dockerfile` builds without PGO.

## Native Image flags in effect (M1)
- `-H:+SharedArenaSupport` (experimental, unlocked in a scope). Netty 4.2 on JDK 25 frees direct buffers through `Arena.ofShared` (`CleanerJava25`), which Netty chose deliberately for native images. Without the flag, buffer release throws `UnsupportedFeatureError` on event loops. M1 hit this on the first native run, at shutdown. Revisit with each GraalVM update, and remove the flag if shared arenas become default.
- `-march=compatibility` for portable binaries. Benchmark builds in M10 also try `-march=native`.
