#!/usr/bin/env bash
# Max sustainable RPS for one scenario/variant/CPU tier, then the latency table at 70% of it (spec §11).
#
#   performance/sweep.sh [--gw-cpus 0-1] [--start 5000] [--max 200000] [--confirm-steps 4] [--campaign NAME] <scenario> <variant>
#
# 1. Search (results/<campaign>-search): single short runs (30 s warm-up, 120 s steady) with a same-rate direct
#    baseline; double the rate until a point fails, then bisect to within 5%. A failed point is retried once.
#    Pass = valid harness, error rate < 0.1%, gateway-added p99 <= 2 ms (analyze.py).
# 2. Confirm (results/<campaign>): the spec protocol (3 runs, 60 s warm-up, 300 s steady) at the found maximum,
#    stepping down 5% (--confirm-steps tries in all) if it fails; then the same protocol at 70% of the confirmed maximum.
# Writes results/<campaign>/<scenario>/<variant>/<N>cpu/max.json. Every run is resumable (done runs are skipped).
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
GW_CPUS=0-1 START=5000 MAX=200000 CONFIRM_STEPS=4 CAMPAIGN=$(date +%F)
while [[ $# -gt 0 && $1 == --* ]]; do
  case "$1" in
    --gw-cpus) GW_CPUS=$2; shift 2 ;;
    --start) START=$2; shift 2 ;;
    --max) MAX=$2; shift 2 ;;
    --confirm-steps) CONFIRM_STEPS=$2; shift 2 ;;
    --campaign) CAMPAIGN=$2; shift 2 ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done
[[ $# -eq 2 ]] || { sed -n '2,13p' "$0"; exit 2; }
SCENARIO=$1 VARIANT=$2
SEARCH=(--campaign "$CAMPAIGN-search" --runs 1 --warmup 30 --steady 120 --gw-cpus "$GW_CPUS")
FULL=(--campaign "$CAMPAIGN" --runs 3 --warmup 60 --steady 300 --gw-cpus "$GW_CPUS")

cpus() { # "0-1" -> 2cpu
  local n=0 part
  IFS=, read -ra parts <<<"$GW_CPUS"
  for part in "${parts[@]}"; do
    if [[ $part == *-* ]]; then n=$((n + ${part#*-} - ${part%-*} + 1)); else n=$((n + 1)); fi
  done
  echo "${n}cpu"
}
LABEL=$(cpus)

passes() { # <campaign> <rate> [run.sh options...] -> exit 0 if the gateway point passes
  local campaign=$1 rate=$2; shift 2
  "$HERE/run.sh" "$@" "$SCENARIO" direct "$rate"
  "$HERE/run.sh" "$@" "$SCENARIO" "$VARIANT" "$rate"
  local verdict
  verdict=$(python3 -I "$HERE/analyze.py" point "$HERE/results/$campaign/$SCENARIO/$VARIANT/$LABEL/r$rate")
  echo "$verdict" | python3 -I -c 'import json,sys; s=json.load(sys.stdin); sys.exit("  -> no completed runs (all failed)") if s is None else print(
    "  -> rate {rate}: rps {rps}, added p99 {added_p99}, errors {error_rate}, valid {valid} {notes}, pass {pass}".format_map(s))' || true
  echo "$verdict" | python3 -I -c 'import json,sys; s=json.load(sys.stdin); sys.exit(0 if s and s["pass"] else 1)'
}

round100() { echo $(( ($1 + 50) / 100 * 100 )); }

# A search point is a single run, so one VM hiccup (a stall of a few hundred ms, which coordinated-omission
# correction spreads over thousands of requests) can fail it. A failed point is run once more; the failed run is
# kept as retried-run-1 (not counted). The full-protocol confirmation (median of 3) is unaffected.
search_passes() { # <rate>
  passes "$CAMPAIGN-search" "$1" "${SEARCH[@]}" && return 0
  local pt="$HERE/results/$CAMPAIGN-search/$SCENARIO/$VARIANT/$LABEL/r$1"
  [[ -d $pt/run-1 && ! -d $pt/retried-run-1 ]] || return 1
  mv "$pt/run-1" "$pt/retried-run-1"
  echo "  -> retrying $1 req/s once"
  passes "$CAMPAIGN-search" "$1" "${SEARCH[@]}"
}

echo "== search: $SCENARIO $VARIANT $LABEL from $START req/s"
lo=0 hi=0 rate=$START
while :; do
  if search_passes "$rate"; then
    lo=$rate
    [[ $rate -ge $MAX ]] && { hi=$MAX; break; }
    rate=$(( rate * 2 > MAX ? MAX : rate * 2 ))
  else
    hi=$rate
    break
  fi
done
if [[ $lo -eq 0 ]]; then
  echo "fails at the start rate $START; rerun with a lower --start" >&2
  exit 1
fi
while [[ $hi -gt $lo && $(( (hi - lo) * 100 / lo )) -gt 5 ]]; do
  mid=$(round100 $(( (lo + hi) / 2 )))
  if search_passes "$mid"; then lo=$mid; else hi=$mid; fi
done
echo "== search result: max ~ $lo req/s (first failure at $hi)"

confirmed=0 candidate=$lo
for _ in $(seq 1 "$CONFIRM_STEPS"); do
  echo "== confirm $candidate req/s with the full protocol"
  if passes "$CAMPAIGN" "$candidate" "${FULL[@]}"; then confirmed=$candidate; break; fi
  candidate=$(round100 $(( candidate * 95 / 100 )))
done
if [[ $confirmed -eq 0 ]]; then
  echo "could not confirm a maximum with the full protocol" >&2
  exit 1
fi
at70=$(round100 $(( confirmed * 70 / 100 )))
echo "== latency at 70% of max: $at70 req/s"
passes "$CAMPAIGN" "$at70" "${FULL[@]}" || true

out="$HERE/results/$CAMPAIGN/$SCENARIO/$VARIANT/$LABEL/max.json"
printf '{"scenario":"%s","variant":"%s","gwCpus":"%s","searchMax":%d,"firstFailure":%d,"confirmedMax":%d,"at70":%d}\n' \
  "$SCENARIO" "$VARIANT" "$GW_CPUS" "$lo" "$hi" "$confirmed" "$at70" >"$out"
cat "$out"
