#!/usr/bin/env bash
# Runs the Gradle wrapper inside the Oracle GraalVM 25 image used by the native Dockerfiles, for hosts without
# Oracle GraalVM (the build's toolchain is never auto-downloaded). Same repo, same uid; the Gradle home is kept
# in ~/.gradle-docker between runs.
#   performance/gradlew-docker.sh :benchmarks:installDist
#   GW_DOCKER_SOCKET=1 performance/gradlew-docker.sh :integration-tests:integrationTest   # Testcontainers
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
IMAGE=${GRAALVM_IMAGE:-container-registry.oracle.com/graalvm/native-image:25.0.4-ol10}
GRADLE_HOME_DIR=${GRADLE_DOCKER_HOME:-$HOME/.gradle-docker}
mkdir -p "$GRADLE_HOME_DIR"
extra=()
if [[ "${GW_DOCKER_SOCKET:-0}" == 1 ]]; then
  # Docker Desktop maps /var/run/docker.sock to the daemon inside its VM (the host-side socket path does not
  # exist there). Containers started by Testcontainers publish ports on the VM, reached via host.docker.internal.
  extra+=(-v /var/run/docker.sock:/var/run/docker.sock -e DOCKER_HOST=unix:///var/run/docker.sock
          -e TESTCONTAINERS_HOST_OVERRIDE=host.docker.internal --group-add 0)
fi
tty=()
[[ -t 1 ]] && tty=(-t)
exec docker run --rm "${tty[@]}" --user "$(id -u):$(id -g)" -e HOME=/tmp -e GRADLE_USER_HOME=/gradle-home \
  -v "$GRADLE_HOME_DIR:/gradle-home" -v "$ROOT:$ROOT" -w "$ROOT" "${extra[@]}" \
  --entrypoint ./gradlew "$IMAGE" --no-daemon --console=plain "$@"
