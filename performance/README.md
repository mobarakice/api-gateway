# performance/

Load-test harness for M10. Method, scenarios and limits: [docs/performance/method.md](../docs/performance/method.md).
Results: [docs/performance/results.md](../docs/performance/results.md).

| Path                  | What                                                                                     |
|-----------------------|------------------------------------------------------------------------------------------|
| `prepare.sh`          | Builds images, fixtures, the jvm-prod distributions and native variant binaries (in Docker) |
| `run.sh`              | One measurement point: fresh stack, warm-up, steady phase, samples                        |
| `sweep.sh`            | Max sustainable RPS (search + confirm), then the latency table at 70%                     |
| `campaign.sh`         | The batches behind `results.md`                                                           |
| `analyze.py`          | Summaries (`summary.md`, `summary.csv`) and per-point verdicts                            |
| `scenarios.sh`        | Scenario → config, request profile, expected statuses                                     |
| `compose.bench.yml`   | Gateway variants, upstream, probe, Redis; `cpuset` layout                                 |
| `compose.etcd.yml`    | etcd + control plane + etcd-sourced gateways (churn, propagation)                         |
| `wrk2/`, `k6/`        | Request scripts                                                                           |
| `tools/cp_bench.py`   | Seeds etcd through the Admin API; propagation and churn publishers                        |
| `images/`             | wrk2 (pinned, patched for LuaJIT 2.1) and bench-upstream Dockerfiles                      |
| `env.sh`, `sampler.sh`| Environment record; cgroup sampler (runs in the probe)                                    |
| `gradlew-docker.sh`   | Gradle in the Oracle GraalVM 25 image, for hosts without it                               |
| `results/<campaign>/` | Raw results (compressed wrk2 output with the full HdrHistogram spectrum, samples, metrics, GC logs) and summaries |
| `.local/`             | Git-ignored: fixtures (keys, tokens), variant binaries, etcd-stack secrets, PGO profiles |

Results under 10 MB per campaign are committed. Larger raw data (JFR recordings, profiles) is listed in
`results.md` with where it is kept.
