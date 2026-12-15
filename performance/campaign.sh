#!/usr/bin/env bash
# The M10 measurement batches behind docs/performance/results.md. Each batch is resumable: finished runs are
# skipped, so an interrupted night can be restarted with the same command.
#
#   performance/campaign.sh <batch> [campaign name, default m10]
#
#   startup    per variant: binary size, 10 cold starts to /readyz, idle RSS                         (~15 min)
#   variants   plain-proxy sweep on 2 CPUs: native-serial, -g1, -march, -pgo, -pgo-g1, jvm  (~1 night)
#              (CONFIRM_STEPS=N lets sweeps step down further before giving up; default 4)
#   pipeline   sweeps of full and jwt-rs256 on 2 CPUs for $BEST_NATIVE and jvm                       (~1 night)
#   features   every scenario at one fixed rate ($FEATURE_RATE, default 70% of plain native-serial max),
#              full protocol, on $BEST_NATIVE; plain, full and cache-miss also on jvm                  (~1 night)
#   scaling    plain and full sweeps for $BEST_NATIVE on 4 and 6 CPUs                                (~1 night)
#   etcd       config propagation (3 and 20 gateways) and churn under load                            (~2 h)
#   summary    analyze.py summary for the campaign and its -search companion
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
# Keep the laptop awake for the whole batch: a lid close suspended the host mid-run once (2026-12-14).
if [[ -z ${GW_BENCH_INHIBITED:-} ]] && command -v systemd-inhibit >/dev/null; then
  export GW_BENCH_INHIBITED=1
  exec systemd-inhibit --what=sleep:idle:handle-lid-switch --who=apigw-bench --why="performance/campaign.sh $*" \
    --mode=block "$HERE/campaign.sh" "$@"
fi
# shellcheck source=performance/scenarios.sh
source "$HERE/scenarios.sh"
BATCH=${1:?batch}
CAMPAIGN=${2:-m10}
BEST_NATIVE=${BEST_NATIVE:-native-pgo-g1}
RESULTS="$HERE/results/$CAMPAIGN"
mkdir -p "$RESULTS"
log() { echo "$(date +%T) [$BATCH] $*" | tee -a "$RESULTS/campaign.log"; }

ENV_FILE="$RESULTS/env-$BATCH-$(date +%Y%m%dT%H%M).txt"
"$HERE/env.sh" >"$ENV_FILE" 2>&1 || true
grep -q '^WARNING' "$ENV_FILE" && log "host not prepared (see $(basename "$ENV_FILE"))"

sweep() { # <scenario> <variant> [gw cpus]
  local out="$RESULTS/$1/$2/$(cpus_label "${3:-0-1}")/max.json"
  if [[ -f $out ]]; then log "skip sweep $1 $2 ${3:-0-1} (done)"; return; fi
  log "sweep $1 $2 ${3:-0-1}"
  "$HERE/sweep.sh" --campaign "$CAMPAIGN" --gw-cpus "${3:-0-1}" --confirm-steps "${CONFIRM_STEPS:-4}" "$1" "$2" 2>&1 | tee -a "$RESULTS/campaign.log" || \
    log "sweep $1 $2 failed"
}

cpus_label() {
  local n=0 part
  IFS=, read -ra parts <<<"$1"
  for part in "${parts[@]}"; do
    if [[ $part == *-* ]]; then n=$((n + ${part#*-} - ${part%-*} + 1)); else n=$((n + 1)); fi
  done
  echo "${n}cpu"
}

feature_rate() {
  if [[ -n ${FEATURE_RATE:-} ]]; then echo "$FEATURE_RATE"; return; fi
  local f="$RESULTS/plain/native-serial/2cpu/max.json"
  [[ -f $f ]] || { echo "run the variants batch first, or set FEATURE_RATE" >&2; exit 2; }
  python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["at70"])' "$f"
}

startup() {
  local out="$RESULTS/startup.csv"
  [[ -f $out ]] || echo "variant,start,binary_bytes,ready_ms,idle_rss_kb" >"$out"
  for v in native-serial native-g1 native-march native-pgo native-pgo-g1 jvm jvm-temurin; do
    local size=
    case "$v" in
      native-*) [[ -f $HERE/.local/bin/gateway-$v ]] || { log "skip startup $v (no binary)"; continue; }
                size=$(stat -c %s "$HERE/.local/bin/gateway-$v") ;;
      jvm*) size=$(du -sb "$HERE/../gateway-app/build/install/gateway" | cut -f1) ;;
    esac
    for i in $(seq 1 10); do
      grep -q "^$v,$i," "$out" && continue
      "$HERE/run.sh" --campaign "$CAMPAIGN-startup" --runs 1 --warmup 1 --steady 2 --force plain "$v" 100 >/dev/null
      local d="$HERE/results/$CAMPAIGN-startup/plain/$v/2cpu/r100/run-1"
      local ready rss
      ready=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["readyMs"])' "$d/meta.json")
      rss=$(awk '/VmRSS/{print $2}' "$d/idle-status.txt")
      echo "$v,$i,$size,$ready,$rss" >>"$out"
    done
    log "startup $v done"
  done
}

case "$BATCH" in
  startup) startup ;;
  variants)
    for v in native-serial native-g1 native-march native-pgo native-pgo-g1 jvm; do
      case "$v" in native-*) [[ -x $HERE/.local/bin/gateway-$v ]] || { log "skip $v (no binary)"; continue; } ;; esac
      sweep plain "$v"
    done ;;
  pipeline)
    for s in full jwt-rs256; do for v in "$BEST_NATIVE" jvm; do sweep "$s" "$v"; done; done ;;
  features)
    rate=$(feature_rate)
    log "features at $rate req/s on $BEST_NATIVE"
    for s in $ALL_SCENARIOS; do
      [[ $s == churn || $s == etcd-steady ]] && continue
      "$HERE/run.sh" --campaign "$CAMPAIGN-features" "$s" direct "$rate" 2>&1 | tee -a "$RESULTS/campaign.log"
      "$HERE/run.sh" --campaign "$CAMPAIGN-features" "$s" "$BEST_NATIVE" "$rate" 2>&1 | tee -a "$RESULTS/campaign.log"
    done
    for s in plain full cache-miss; do
      "$HERE/run.sh" --campaign "$CAMPAIGN-features" "$s" jvm "$rate" 2>&1 | tee -a "$RESULTS/campaign.log"
    done ;;
  scaling)
    for c in 0-3 0-5; do for s in plain full; do sweep "$s" "$BEST_NATIVE" "$c"; done; done ;;
  etcd)
    rate=$(feature_rate)
    for s in etcd-steady churn; do
      "$HERE/run.sh" --campaign "$CAMPAIGN-etcd" "$s" direct "$rate" 2>&1 | tee -a "$RESULTS/campaign.log"
      "$HERE/run.sh" --campaign "$CAMPAIGN-etcd" "$s" "$BEST_NATIVE" "$rate" 2>&1 | tee -a "$RESULTS/campaign.log"
    done
    for n in 3 20; do "$HERE/etcd-bench.sh" propagation "$n" "$CAMPAIGN-etcd" 2>&1 | tee -a "$RESULTS/campaign.log"; done ;;
  summary)
    for c in "$CAMPAIGN" "$CAMPAIGN-search" "$CAMPAIGN-features" "$CAMPAIGN-etcd"; do
      [[ -d $HERE/results/$c ]] && python3 -I "$HERE/analyze.py" summary "$HERE/results/$c"
    done ;;
  *) sed -n '2,16p' "$0"; exit 2 ;;
esac
log "batch $BATCH finished"
