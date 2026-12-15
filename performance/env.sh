#!/usr/bin/env bash
# Records the benchmark environment (performance/run.sh writes it next to every result). Warns when the host is
# not prepared: CPU governor other than "performance", or on battery.
set -uo pipefail
echo "label: dev host, single machine, Docker Desktop VM; not the reference host"
echo "date: $(date -Is)"
echo "host_kernel: $(uname -srm)"
echo "host_os: $(. /etc/os-release && echo "$PRETTY_NAME")"
echo "host_cpu: $(lscpu | sed -n 's/^Model name: *//p')"
echo "host_cpus: $(nproc)"
echo "host_mem: $(free -m | awk '/^Mem:/{print $2 " MiB total, " $7 " MiB available"}')"
gov=$(cat /sys/devices/system/cpu/cpu0/cpufreq/scaling_governor 2>/dev/null || echo unknown)
drv=$(cat /sys/devices/system/cpu/cpu0/cpufreq/scaling_driver 2>/dev/null || echo unknown)
epp=$(cat /sys/devices/system/cpu/cpu0/cpufreq/energy_performance_preference 2>/dev/null || echo n/a)
echo "host_governor: $gov driver=$drv epp=$epp profile=$(powerprofilesctl get 2>/dev/null || echo n/a)"
# intel_pstate (active) scales in hardware: "powersave" there is dynamic scaling, and the energy-performance
# preference decides how hard it boosts. power-profiles-daemon's "performance" profile sets epp=performance.
if [[ $gov != performance && ! ($drv == intel_pstate && $epp == performance) ]]; then
  echo "WARNING: CPU not in performance mode (governor $gov, epp $epp)" >&2
fi
for ps in /sys/class/power_supply/A*/online /sys/class/power_supply/AC*/online; do
  [[ -f $ps ]] || continue
  online=$(cat "$ps"); echo "host_ac_online: $online"
  [[ $online == 1 ]] || echo "WARNING: running on battery" >&2
  break
done
for app in chrome firefox idea code; do
  pgrep -x "$app" >/dev/null && echo "WARNING: $app is running (adds CPU and memory noise)" >&2
done
echo "host_load: $(cut -d' ' -f1-3 /proc/loadavg)"
echo "docker: $(docker version --format '{{.Server.Version}}' 2>/dev/null) context=$(docker context show 2>/dev/null)"
echo "docker_vm: $(docker info --format '{{.NCPU}} vCPU, {{.MemTotal}} bytes, kernel {{.KernelVersion}}' 2>/dev/null)"
for img in apigw-bench/wrk2:44a94c1-mono apigw-bench/upstream:local redis:8.10.3; do
  echo "image $img: $(docker image inspect --format '{{.Id}}' "$img" 2>/dev/null || echo missing)"
done
for b in "$(dirname "$0")"/.local/bin/gateway-*; do
  [[ -f $b ]] && echo "binary $(basename "$b"): $(stat -c %s "$b") bytes sha256=$(sha256sum "$b" | cut -c1-16)"
done
echo "git: $(git -C "$(dirname "$0")" rev-parse --short HEAD) dirty=$([[ -n $(git -C "$(dirname "$0")" status --porcelain) ]] && echo yes || echo no)"
