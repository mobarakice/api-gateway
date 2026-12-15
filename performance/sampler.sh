#!/bin/sh
# Runs inside the probe container (compose.bench.yml). Prints one CSV line per container per second until killed:
#   epoch_s,name,cpu_usage_usec,anon_bytes,file_bytes
# Arguments: name=containerId ... (cgroup v2 at /cg/docker/<id> in the Docker Desktop VM).
echo "epoch_s,name,cpu_usage_usec,anon_bytes,file_bytes"
while :; do
  now=$(date +%s)
  for pair in "$@"; do
    name=${pair%%=*}
    dir=/cg/docker/${pair#*=}
    [ -d "$dir" ] || continue
    cpu=$(awk '$1=="usage_usec"{print $2}' "$dir/cpu.stat")
    mem=$(awk '$1=="anon"{a=$2} $1=="file"{f=$2} END{print a "," f}' "$dir/memory.stat")
    echo "$now,$name,$cpu,$mem"
  done
  sleep 1
done
