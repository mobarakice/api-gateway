#!/usr/bin/env bash
# Config propagation: N gateways on a fresh etcd, 100 publishes through the control plane, time from the publish
# commit until every gateway serves the new revision (tools/cp_bench.py). Spec target: <= 2 s p99.
#
#   performance/etcd-bench.sh propagation <gateways> [campaign] [--count 100]
#
# Output: results/<campaign>/propagation/<N>gw/{propagation.json,cp-bench.txt,env.txt}. Needs prepare.sh jvm
# (control plane) and the native-serial binary.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
[[ ${1:-} == propagation && -n ${2:-} ]] || { sed -n '2,9p' "$0"; exit 2; }
N=$2 CAMPAIGN=${3:-$(date +%F)} COUNT=100
[[ ${4:-} == --count ]] && COUNT=${5:?}
OUT="$HERE/results/$CAMPAIGN/propagation/${N}gw"
if [[ -f $OUT/propagation.json ]]; then echo "skip propagation ${N}gw (done)"; exit 0; fi
mkdir -p "$OUT" && chmod 777 "$OUT"
"$HERE/env.sh" >"$OUT/env.txt" 2>&1 || true

export VARIANT=native-serial RESULT_DIR=$OUT HOST_UID HOST_GID
HOST_UID=$(id -u) HOST_GID=$(id -g)
COMPOSE=(docker compose -f "$HERE/compose.bench.yml" -f "$HERE/compose.etcd.yml" --profile etcd)
probe() { docker exec apigw-bench-probe-1 "$@"; }

"${COMPOSE[@]}" down -v --remove-orphans -t 2 >/dev/null 2>&1 || true
"${COMPOSE[@]}" up -d init etcd etcd-auth control-plane upstream probe >/dev/null 2>&1
python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["admin"])' \
  "$HERE/.local/etcd-stack/e2e/users.json" >"$HERE/.local/etcd-stack/bench-admin-password"
"${COMPOSE[@]}" --profile tools run --rm -T cp-bench seed | tee "$OUT/seed.txt"

"${COMPOSE[@]}" up -d --scale gw-fleet="$N" gw-fleet >/dev/null 2>&1
mapfile -t ids < <(docker ps -q --filter label=com.docker.compose.project=apigw-bench \
  --filter label=com.docker.compose.service=gw-fleet)
[[ ${#ids[@]} -eq $N ]] || { echo "expected $N gateways, got ${#ids[@]}" >&2; exit 1; }
ips=()
for id in "${ids[@]}"; do
  ips+=("$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$id")")
done
for ip in "${ips[@]}"; do
  for _ in $(seq 1 300); do
    [[ $(probe curl -s -o /dev/null -w '%{http_code}' "http://$ip:9901/readyz" || true) == 200 ]] && break
    sleep 0.2
  done
done
probe curl -s "http://${ips[0]}:9901/configz" >"$OUT/configz-sample.json"
echo "$(date +%T) propagation: $N gateways ready, $COUNT publishes"

gateways=$(IFS=,; echo "${ips[*]}")
"${COMPOSE[@]}" --profile tools run --rm -T cp-bench propagation --gateways "$gateways" --count "$COUNT" \
  --out /out/propagation.json 2>&1 | tee "$OUT/cp-bench.txt" | tail -12
"${COMPOSE[@]}" down -v --remove-orphans -t 2 >/dev/null 2>&1 || true
