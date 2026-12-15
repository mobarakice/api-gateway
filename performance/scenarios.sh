# shellcheck shell=bash
# Scenario table for performance/run.sh: request profile and extra services per scenario.
# scenario_profile <name> sets:
#   CONFIG     fixture config (performance/.local/fixtures/configs/<CONFIG>.json)
#   URL_PATH   request path when no script sets one
#   SCRIPT     wrk2 Lua script in performance/wrk2 (empty = plain GET of URL_PATH); SCRIPT_ARGS its arguments
#   PROFILES   extra compose profiles (redis)
#   EXPECT     expected response classes, checked by analyze.py: "2xx" (default), "503" (breaker open),
#              "mixed" (upstream failures; 5xx allowed), "404ok" (route misses are part of the mix)
#   LOADGEN    wrk2 (default; HTTP/1.1, coordinated-omission corrected) or k6 (TLS, HTTP/2)
#   TLS        1 = gateway listens on 8443 with the fixture certificate and the load goes there
#   K6_H2      1 = let k6 negotiate h2 via ALPN, 0 = force HTTP/1.1; K6_PROTO = protocol each response must use
#   SOURCE     file (default) or etcd: the gateway reads config from a fresh etcd seeded through the control plane
#              (compose.etcd.yml); CHURN=1 publishes a change set every second during the steady phase
scenario_profile() {
  CONFIG=$1 URL_PATH=/hello SCRIPT= SCRIPT_ARGS= PROFILES= EXPECT=2xx LOADGEN=wrk2 TLS=0 K6_H2=0 K6_PROTO=
  SOURCE=file CHURN=0
  case "$1" in
    plain) ;;
    routes10k) SCRIPT=routes10k.lua EXPECT=404ok ;;
    jwt-hs256 | jwt-rs256 | jwt-es256 | jwt-eddsa)
      SCRIPT=tokens.lua SCRIPT_ARGS=/bench/tokens/${1#jwt-}.txt ;;
    jwt-authz) SCRIPT=tokens.lua SCRIPT_ARGS=/bench/tokens/rs256.txt ;;
    apikey) SCRIPT=apikey.lua ;;
    ratelimit-local) SCRIPT=clients.lua ;;
    ratelimit-global) SCRIPT=clients.lua PROFILES=redis ;;
    cache-hit) URL_PATH=/cacheable/item ;;
    cache-miss) SCRIPT=cache-miss.lua ;;
    cache-l2) SCRIPT=cache-miss.lua PROFILES=redis ;;
    breaker-open) URL_PATH=/fail EXPECT=503 ;;
    upstream-failure) SCRIPT=failure-mix.lua EXPECT=mixed ;;
    full) SCRIPT=full.lua SCRIPT_ARGS=/bench/tokens/rs256.txt ;;
    full-accesslog) CONFIG=full SCRIPT=full.lua SCRIPT_ARGS=/bench/tokens/rs256.txt ;;
    highconn) CONFIG=plain ;;
    # k6 baselines are plaintext HTTP/1.1 to the upstream (direct), so "added" includes the TLS cost.
    tls-h1) CONFIG=plain LOADGEN=k6 TLS=1 K6_H2=0 K6_PROTO=HTTP/1.1 ;;
    tls-h2) CONFIG=plain LOADGEN=k6 TLS=1 K6_H2=1 K6_PROTO=HTTP/2.0 ;;
    plain-k6) CONFIG=plain LOADGEN=k6 ;;   # same tool as the TLS rows, for a like-for-like plaintext reference
    etcd-steady) CONFIG=- SOURCE=etcd ;;          # plain proxy, config from etcd, no publishes (churn reference)
    churn) CONFIG=- SOURCE=etcd CHURN=1 ;;        # plain proxy while a change set is published every second
    *) echo "unknown scenario: $1" >&2; return 1 ;;
  esac
}

ALL_SCENARIOS="plain routes10k jwt-hs256 jwt-rs256 jwt-es256 jwt-eddsa jwt-authz apikey ratelimit-local
ratelimit-global cache-hit cache-miss cache-l2 breaker-open upstream-failure full full-accesslog highconn
plain-k6 tls-h1 tls-h2 etcd-steady churn"
