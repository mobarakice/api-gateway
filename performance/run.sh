#!/usr/bin/env bash
# One measurement point: <scenario> on <variant> (or "direct" to the upstream) at a constant arrival rate.
# Each run starts a fresh stack, waits for /readyz, warms up, then measures a steady phase with wrk2 (open model,
# coordinated-omission corrected) while sampling CPU and memory from the cgroups. See performance/README.md.
#
#   performance/run.sh [options] <scenario> <variant|direct> <rate>
#     --runs N        independent runs, each on a fresh stack (3)
#     --warmup S      warm-up seconds, discarded (60)
#     --steady S      measured seconds (300)
#     --gw-cpus SET   gateway cpuset (0-1); event loops = CPU count
#     --conns N       wrk2 connections (256); --threads N wrk2 threads (4)
#     --campaign NAME results/<NAME>/... (default: today's date)
#     --force         re-run even if the run directory is complete
#
# Variants: native-serial native-g1 native-march native-pgo native-jfr (binary performance/.local/bin/gateway-<v>),
#           jvm (Oracle GraalVM JDK) and jvm-temurin (gateway-app/build/install/gateway), direct (no gateway).
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=performance/scenarios.sh
source "$HERE/scenarios.sh"

RUNS=3 WARMUP=60 STEADY=300 GW_CPUS=0-1 CONNS=256 THREADS=4 CAMPAIGN=$(date +%F) FORCE=0
LG_CPUS=${LG_CPUS:-12-15}
WRK2_IMAGE=${WRK2_IMAGE:-apigw-bench/wrk2:44a94c1-mono}
while [[ $# -gt 0 && $1 == --* ]]; do
  case "$1" in
    --runs) RUNS=$2; shift 2 ;;
    --warmup) WARMUP=$2; shift 2 ;;
    --steady) STEADY=$2; shift 2 ;;
    --gw-cpus) GW_CPUS=$2; shift 2 ;;
    --conns) CONNS=$2; shift 2 ;;
    --threads) THREADS=$2; shift 2 ;;
    --campaign) CAMPAIGN=$2; shift 2 ;;
    --force) FORCE=1; shift ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done
[[ $# -eq 3 ]] || { sed -n '2,17p' "$0"; exit 2; }
SCENARIO=$1 VARIANT=$2 RATE=$3
scenario_profile "$SCENARIO"

cpu_count() { # "0-1" -> 2, "0-3,6" -> 5
  local n=0 part
  IFS=, read -ra parts <<<"$1"
  for part in "${parts[@]}"; do
    if [[ $part == *-* ]]; then n=$((n + ${part#*-} - ${part%-*} + 1)); else n=$((n + 1)); fi
  done
  echo "$n"
}
GW_LOOPS=$(cpu_count "$GW_CPUS")

COMPOSE=(docker compose -f "$HERE/compose.bench.yml")
[[ $SOURCE == etcd ]] && COMPOSE+=(-f "$HERE/compose.etcd.yml")
export HOST_UID HOST_GID
HOST_UID=$(id -u) HOST_GID=$(id -g)
export CONFIG GW_CPUS GW_LOOPS VARIANT
export GW_ACCESS_LOG=errors GW_REDIS_URL= GW_TLS_CERT= GW_TLS_KEY=
if [[ $TLS == 1 ]]; then GW_TLS_CERT=/bench/tls/cert.pem GW_TLS_KEY=/bench/tls/key.pem; fi
[[ $SCENARIO == full-accesslog ]] && GW_ACCESS_LOG=all
[[ $PROFILES == *redis* ]] && GW_REDIS_URL=redis://10.89.0.30:6379
services=(upstream probe)
profiles=()
for p in $PROFILES; do profiles+=(--profile "$p"); services+=("$p"); done
case "$VARIANT" in
  direct) TARGET=http://10.89.0.20:9000 GW_SERVICE= CPU_LABEL=direct ;;
  native-*)
    [[ -x $HERE/.local/bin/gateway-$VARIANT ]] || { echo "missing .local/bin/gateway-$VARIANT" >&2; exit 2; }
    TARGET=http://10.89.0.10:8080 GW_SERVICE=gateway-native CPU_LABEL=${GW_LOOPS}cpu
    profiles+=(--profile native)
    # native-<base>-xmn<N> / -xms<N>: the <base> binary (hard link) with -Xmn<N>m or -Xms<N>m (ADR 0008 option 1).
    if [[ $VARIANT =~ -(xmn|xms)([0-9]+)$ ]]; then export GW_GC_OPT="-X${BASH_REMATCH[1]#x}${BASH_REMATCH[2]}m"
    else unset GW_GC_OPT; fi
    if [[ $SOURCE == etcd ]]; then
      [[ -x $HERE/../control-plane/build/install/control-plane/bin/control-plane ]] || {
        echo "missing control-plane/build/install/control-plane (performance/prepare.sh jvm)" >&2; exit 2; }
      TARGET=http://10.89.0.11:8080 GW_SERVICE=gw-etcd
      profiles=(--profile etcd)
      services+=(init etcd etcd-auth control-plane)
    fi ;;
  jvm | jvm-temurin)
    [[ $SOURCE == etcd ]] && { echo "etcd scenarios run on native variants only" >&2; exit 2; }
    [[ -x $HERE/../gateway-app/build/install/gateway/bin/gateway ]] || {
      echo "missing gateway-app/build/install/gateway (performance/gradlew-docker.sh :gateway-app:installDist)" >&2
      exit 2
    }
    TARGET=http://10.89.0.10:8080 GW_SERVICE=gateway-jvm CPU_LABEL=${GW_LOOPS}cpu
    profiles+=(--profile jvm)
    if [[ $VARIANT == jvm-temurin ]]; then export JVM_IMAGE=eclipse-temurin:25-jre; else unset JVM_IMAGE; fi ;;
  *) echo "unknown variant $VARIANT" >&2; exit 2 ;;
esac
[[ -n $GW_SERVICE ]] && services+=("$GW_SERVICE")
[[ $TLS == 1 && -n $GW_SERVICE ]] && TARGET=https://10.89.0.10:8443
GW_ADDR=${TARGET#http://}; GW_ADDR=${GW_ADDR#https://}; GW_ADDR=${GW_ADDR%%:*}
[[ -n ${EXTRA_CONNS:-} ]] && CONNS=$EXTRA_CONNS
[[ $SCENARIO == highconn ]] && CONNS=${HIGHCONN_CONNS:-10000}

BASE="$HERE/results/$CAMPAIGN/$SCENARIO/$VARIANT/$CPU_LABEL/r$RATE"
probe() { docker exec apigw-bench-probe-1 "$@"; }
cid() { docker inspect -f '{{.Id}}' "$1"; }

K6_IMAGE=${K6_IMAGE:-grafana/k6:2.4.0}
lg_common() {
  printf '%s\n' --network apigw-bench_bench --cpuset-cpus "$LG_CPUS" --ulimit nofile=1048576:1048576 \
    -v "$HERE/wrk2:/scripts:ro" -v "$HERE/k6:/k6:ro" -v "$HERE/.local/fixtures:/bench:ro"
}

# Container that runs the load for <seconds>; its output goes to <file> (wrk2 text or k6 summary JSON).
lg_create() { # <seconds> <run dir> <name>
  local common
  mapfile -t common < <(lg_common)
  if [[ $LOADGEN == k6 ]]; then
    local godebug=
    [[ $K6_H2 == 0 ]] && godebug=http2client=0
    docker create "${common[@]}" -v "$2:/out" --user "$(id -u):$(id -g)" \
      -e TARGET="$TARGET$URL_PATH" -e RATE="$RATE" -e DURATION="$1s" -e VUS="$CONNS" -e GODEBUG="$godebug" \
      -e EXPECT_PROTO="$K6_PROTO" "$K6_IMAGE" run --quiet --no-color \
      --summary-export "/out/$3-k6.json" /k6/http.js
  else
    local a
    mapfile -t a < <(wrk2_args "$1s")
    docker create "${common[@]}" "$WRK2_IMAGE" "${a[@]}"
  fi
}

wrk2_args() { # <duration>
  local a=(-t"$THREADS" -c"$CONNS" -d"$1" -R"$RATE" --latency --timeout 10s)
  [[ -n $SCRIPT ]] && a+=(-s "/scripts/$SCRIPT")
  a+=("$TARGET$URL_PATH")
  [[ -n $SCRIPT_ARGS ]] && a+=(-- "$SCRIPT_ARGS")
  printf '%s\n' "${a[@]}"
}

one_run() { # <run dir>
  local dir=$1
  # Docker Desktop hangs now and then (2026-12-10, 2026-12-15). Wait for it instead of failing every remaining run;
  # a batch then pauses until Docker Desktop is restarted and carries on.
  local waited=0
  until timeout 20 docker run --rm alpine:3.22 true >/dev/null 2>&1; do
    (( waited % 300 == 0 )) && echo "$(date +%T) Docker not responding; waiting (restart Docker Desktop)" >&2
    sleep 30; waited=$((waited + 30))
  done
  mkdir -p "$dir"
  chmod 777 "$dir" # the gateway (uid 10001) writes its GC log here
  export RESULT_DIR=$dir
  # -v: etcd scenarios start from an empty etcd on every run (the churn routes do not accumulate)
  timeout 120 "${COMPOSE[@]}" "${profiles[@]}" down -v --remove-orphans -t 2 >/dev/null 2>&1 || true
  timeout 300 "${COMPOSE[@]}" "${profiles[@]}" up -d "${services[@]}" >/dev/null 2>&1 || {
    echo "compose up failed or timed out (Docker stalled?)" >&2; return 1; }
  if [[ $SOURCE == etcd ]]; then
    python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["admin"])' \
      "$HERE/.local/etcd-stack/e2e/users.json" >"$HERE/.local/etcd-stack/bench-admin-password"
    timeout 300 "${COMPOSE[@]}" --profile tools run --rm -T cp-bench seed >"$dir/seed.txt" 2>&1 || {
      cat "$dir/seed.txt" >&2; return 1; }
  fi

  local ready_wait=0 status=
  for _ in $(seq 1 300); do
    if [[ -z $GW_SERVICE ]]; then status=$(probe curl -s -o /dev/null -w '%{http_code}' http://10.89.0.20:9000/ || true)
    else status=$(probe curl -s -o /dev/null -w '%{http_code}' "http://$GW_ADDR:9901/readyz" || true); fi
    [[ $status == 200 ]] && break
    sleep 0.2; ready_wait=$((ready_wait + 200))
  done
  [[ $status == 200 ]] || { echo "stack not ready (status $status)" >&2; "${COMPOSE[@]}" "${profiles[@]}" logs >&2; return 1; }

  local gw_id= gw_pid= ready_ms=
  if [[ -n $GW_SERVICE ]]; then
    gw_id=$(cid "apigw-bench-$GW_SERVICE-1")
    ready_ms=$(docker logs "apigw-bench-$GW_SERVICE-1" 2>&1 | grep -o 'readyMs=[0-9]*' | head -1 | cut -d= -f2)
    gw_pid=$(docker inspect -f '{{.State.Pid}}' "apigw-bench-$GW_SERVICE-1")
    sleep 2
    probe sh -c "awk '\$1==\"anon\"{print \$2}' /cg/docker/$gw_id/memory.stat" >"$dir/idle-anon-bytes.txt"
    probe grep -E '^Vm(RSS|HWM)' "/proc/$gw_pid/status" >"$dir/idle-status.txt"
    probe curl -s "http://$GW_ADDR:9901/metrics" | gzip >"$dir/metrics-before.txt.gz"
  fi

  local lg
  lg=$(lg_create "$WARMUP" "$dir" warmup) || lg=
  [[ -n $lg ]] || { echo "load generator container not created" >&2; return 1; }
  timeout $((WARMUP + 120)) docker start -a "$lg" 2>&1 | gzip >"$dir/warmup.txt.gz" || true
  timeout 60 docker rm -f "$lg" >/dev/null 2>&1 || true

  lg=$(lg_create "$STEADY" "$dir" steady) || lg=
  [[ -n $lg ]] || { echo "load generator container not created" >&2; return 1; }
  local targets=("upstream=$(cid apigw-bench-upstream-1)" "loadgen=$lg")
  [[ -n $gw_id ]] && targets+=("gateway=$gw_id")
  [[ $PROFILES == *redis* ]] && targets+=("redis=$(cid apigw-bench-redis-1)")
  probe sh /sampler.sh "${targets[@]}" >"$dir/samples.csv" &
  local sampler=$!
  local t0 t1 churn=
  if [[ $CHURN == 1 ]]; then
    RESULT_DIR=$dir "${COMPOSE[@]}" --profile tools run --rm -T cp-bench churn --duration "$STEADY" \
      --out /out/churn.json >"$dir/churn.txt" 2>&1 &
    churn=$!
  fi
  t0=$(date +%s%3N)
  local lg_status=0
  timeout $((STEADY + 120)) docker start -a "$lg" >"$dir/wrk2.txt" 2>&1 || lg_status=$?
  t1=$(date +%s%3N)
  [[ -n $churn ]] && { wait "$churn" || echo "churn publisher failed (see churn.txt)" >&2; }
  kill "$sampler" 2>/dev/null || true
  probe pkill -f sampler.sh 2>/dev/null || true
  timeout 60 docker rm -f "$lg" >/dev/null 2>&1 || true
  if [[ $lg_status != 0 ]]; then echo "load generator exited with $lg_status (124 = timed out)" >&2; return 1; fi
  # A host suspend (lid closed) or a VM freeze stretches the steady phase; such a run is not a measurement.
  if (( t1 - t0 > STEADY * 1000 + 30000 )); then
    echo "steady phase took $(( (t1 - t0) / 1000 ))s for ${STEADY}s of load (host suspended or VM stalled?)" >&2; return 1
  fi

  if [[ -n $GW_SERVICE ]]; then
    probe grep -E '^Vm(RSS|HWM)' "/proc/$gw_pid/status" >"$dir/peak-status.txt"
    probe curl -s "http://$GW_ADDR:9901/metrics" | gzip >"$dir/metrics-after.txt.gz"
    docker logs "apigw-bench-$GW_SERVICE-1" 2>&1 | gzip >"$dir/gateway.log.gz"
    [[ -f $dir/gc.log ]] && gzip -f "$dir/gc.log"
  fi
  gzip -f "$dir/wrk2.txt" "$dir/samples.csv"
  rm -f "$dir/warmup-k6.json"
  [[ -f $dir/steady-k6.json ]] && gzip -f "$dir/steady-k6.json"

  local digest=
  case "$VARIANT" in
    native-*) digest=$(sha256sum "$HERE/.local/bin/gateway-$VARIANT" | cut -d' ' -f1) ;;
    jvm*) digest=$(cat "$HERE"/../gateway-app/build/install/gateway/lib/gateway-app*.jar | sha256sum | cut -d' ' -f1) ;;
  esac
  cat >"$dir/meta.json" <<EOF
{"scenario":"$SCENARIO","config":"$CONFIG","variant":"$VARIANT","rate":$RATE,"gwCpus":"$GW_CPUS",
 "gwLoops":$GW_LOOPS,"conns":$CONNS,"threads":$THREADS,"warmupSeconds":$WARMUP,"steadySeconds":$STEADY,
 "script":"$SCRIPT","path":"$URL_PATH","expect":"$EXPECT","loadgen":"$LOADGEN","tls":$TLS,"k6H2":"$K6_H2","readyMs":${ready_ms:-null},"readyWaitMs":$ready_wait,
 "steadyStartMs":$t0,"steadyEndMs":$t1,"artifactSha256":"$digest","wrk2Image":"$WRK2_IMAGE",
 "gitCommit":"$(git -C "$HERE" rev-parse --short HEAD)","gitDirty":$([[ -n $(git -C "$HERE" status --porcelain -- .. 2>/dev/null) ]] && echo true || echo false)}
EOF
  # The PGO-instrumented binary dumps its profile on shutdown, which needs more than 2 s.
  local stop_t=2; [[ $VARIANT == *pgo-instrument ]] && stop_t=60
  timeout 180 "${COMPOSE[@]}" "${profiles[@]}" down --remove-orphans -t "$stop_t" >/dev/null 2>&1 || true
  touch "$dir/.done"
}

mkdir -p "$BASE"
"$HERE/env.sh" >"$BASE/env.txt" 2>&1 || true
for n in $(seq 1 "$RUNS"); do
  dir="$BASE/run-$n"
  if [[ -f $dir/.done && $FORCE == 0 ]]; then echo "skip $dir (done)"; continue; fi
  rm -rf "$dir"
  echo "$(date +%T) $SCENARIO $VARIANT $CPU_LABEL r$RATE run $n/$RUNS (warmup ${WARMUP}s, steady ${STEADY}s)"
  # A failed or stalled run is logged and skipped (no .done marker), so a batch keeps going and a rerun retries it.
  if ! one_run "$dir"; then
    echo "$(date +%T) FAILED $SCENARIO $VARIANT $CPU_LABEL r$RATE run $n" | tee -a "$HERE/results/failed-runs.log" >&2
    continue
  fi
  grep -E '^ *(50|99|99\.9)\.0*%|Requests/sec|Non-2xx|Socket errors' < <(zcat "$dir/wrk2.txt.gz") | tr -s ' ' | paste -sd' ' || true
done
