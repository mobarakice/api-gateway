#!/usr/bin/env bash
# Builds what a benchmark campaign needs. Everything is built inside Docker (performance/gradlew-docker.sh), so the
# host needs only Docker. Outputs are git-ignored (performance/.local/, build/).
#
#   performance/prepare.sh images            wrk2, bench-upstream and dev-init images; pulls k6, curl, redis
#   performance/prepare.sh fixtures          configs, JWT keys/tokens, API keys, self-signed TLS cert
#   performance/prepare.sh binary <variant>  native gateway -> performance/.local/bin/gateway-<variant>
#                                            native-serial native-g1 native-march native-jfr
#                                            native-pgo-instrument, native-pgo and native-pgo-g1 (need .local/pgo/*.iprof)
#   performance/prepare.sh jvm               jvm-prod distributions (gateway-app, control-plane)
#   performance/prepare.sh all               images, fixtures, jvm, native-serial, native-g1, native-march
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
GRADLE="$HERE/gradlew-docker.sh"
K6_IMAGE=${K6_IMAGE:-grafana/k6:2.4.0}

images() {
  "$GRADLE" -q :benchmarks:installDist
  docker build -q -f "$HERE/images/upstream.Dockerfile" -t apigw-bench/upstream:local "$HERE/../benchmarks/build/install"
  docker build -q -f "$HERE/images/wrk2.Dockerfile" -t apigw-bench/wrk2:44a94c1-mono "$HERE/images"
  # Dev init image (deployment/docker/init): certificates and etcd roles for the etcd stack, openssl for fixtures.
  docker image inspect apigw/dev-init:local >/dev/null 2>&1 || \
    docker build -q -t apigw/dev-init:local "$HERE/../deployment/docker/init"
  for img in "$K6_IMAGE" curlimages/curl:8.17.0 redis:8.10.3 eclipse-temurin:25-jre \
      gcr.io/distroless/base-debian13:nonroot@sha256:a08d9054afbaf1af9b90fd02cdc7b32236319b5376d374505a41548d42b0c5db; do
    docker image inspect "$img" >/dev/null 2>&1 || docker pull -q "$img"
  done
}

fixtures() {
  rm -rf "$HERE/.local/fixtures"
  "$GRADLE" -q :benchmarks:benchFixtures
  mkdir -p "$HERE/.local/fixtures/tls"
  # Throwaway self-signed P-256 certificate for the TLS scenarios; never used outside the bench network.
  docker run --rm --user "$(id -u):$(id -g)" -v "$HERE/.local/fixtures/tls:/out" --entrypoint openssl \
    apigw/dev-init:local req -x509 -newkey ec \
    -pkeyopt ec_paramgen_curve:P-256 -nodes -days 30 -subj /CN=gateway.bench \
    -addext subjectAltName=IP:10.89.0.10 -keyout /out/key.pem -out /out/cert.pem 2>/dev/null
  chmod -R a+rX "$HERE/.local/fixtures"
}

binary() {
  local variant=$1 props=(-Pgw.nativeStaticLibc=true -Pgw.nativeGc=serial)
  case "$variant" in
    native-serial) ;;
    native-g1) props=(-Pgw.nativeStaticLibc=true -Pgw.nativeGc=G1) ;;
    native-march) props+=("-Pgw.nativeExtraArgs=-march=native") ;;
    native-jfr) props+=("-Pgw.nativeExtraArgs=--enable-monitoring=jfr") ;;
    native-pgo-instrument) props+=("-Pgw.nativeExtraArgs=--pgo-instrument") ;;
    native-pgo | native-pgo-g1)
      [[ $variant == native-pgo-g1 ]] && props=(-Pgw.nativeStaticLibc=true -Pgw.nativeGc=G1)
      # Every profile in .local/pgo is used (native-image merges a comma-separated list).
      shopt -s nullglob; iprofs=("$HERE"/.local/pgo/*.iprof); shopt -u nullglob
      ((${#iprofs[@]})) || { echo "no .local/pgo/*.iprof (run the native-pgo-instrument workloads first)" >&2; exit 2; }
      props+=("-Pgw.nativeExtraArgs=--pgo=$(IFS=,; echo "${iprofs[*]}")") ;;
    *) echo "unknown variant $variant" >&2; exit 2 ;;
  esac
  mkdir -p "$HERE/.local/bin" "$HERE/.local/build-logs"
  "$GRADLE" "${props[@]}" :gateway-app:nativeCompile >"$HERE/.local/build-logs/$variant.log" 2>&1 || {
    tail -40 "$HERE/.local/build-logs/$variant.log" >&2
    exit 1
  }
  cp "$HERE/../gateway-app/build/native/nativeCompile/gateway" "$HERE/.local/bin/gateway-$variant"
  grep -E "Finished generating|Peak RSS" "$HERE/.local/build-logs/$variant.log" | tail -2
  ls -l "$HERE/.local/bin/gateway-$variant"
}

jvm() {
  # The control plane is only used by the etcd scenarios (not under test), from its jvm-prod distribution.
  "$GRADLE" -q :gateway-app:installDist :control-plane:installDist
}

case "${1:-}" in
  images) images ;;
  fixtures) fixtures ;;
  binary) binary "${2:?variant}" ;;
  jvm) jvm ;;
  all) images; fixtures; jvm; for v in native-serial native-g1 native-march; do binary "$v"; done ;;
  *) sed -n '2,12p' "$0"; exit 2 ;;
esac
