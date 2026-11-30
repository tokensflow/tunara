#!/usr/bin/env bash
# Run against the Docker SSH matrix fixture on Linux. Delay only target egress
# in its network namespace: one trip through netem per round trip.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="${1:-$here/../..}"
if [ "$#" -gt 0 ]; then shift; fi
if [ "$#" -eq 0 ]; then set -- 0 20 50 100; fi
target="$(docker compose -f "$here/docker-compose.yml" ps -q target)"
pid="$(docker inspect -f '{{.State.Pid}}' "$target")"
netem() { sudo -n nsenter -t "$pid" -n tc qdisc "$1" dev eth0 "${@:2}"; }
clear_netem() { netem del root 2>/dev/null || true; }

if ! netem show | grep -q '^qdisc noqueue '; then
    echo 'Expected an unshaped target eth0; start with a fresh Docker SSH matrix' >&2
    exit 1
fi
trap clear_netem EXIT
git -C "$repo" rev-parse HEAD
for rtt in "$@"; do
    if [ "$rtt" -gt 0 ]; then
        netem replace root netem delay "${rtt}ms" limit 10000
    else
        clear_netem
    fi
    printf '\nAdded RTT: %s ms\n' "$rtt"
    TUNARA_SSH_MATRIX_MANIFEST="$(realpath "$repo/src-tauri/Cargo.toml")" \
        "$here/run.sh" sftp_transfer_throughput --ignored --nocapture
done
