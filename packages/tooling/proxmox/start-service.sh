#!/usr/bin/env bash
# Used by systemd and by the installer's URL and health checks.
set -euo pipefail

private_address() {
  ip -4 -o address show dev "$1" scope global | awk '
    !address && $3 == "inet" && $4 ~ /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/ {
      split($4, parts, "/"); address=parts[1]
    }
    END { if (!address) exit 1; print address }
  '
}

if [[ ${1:-} == --address ]]; then
  private_address "${2:?Expected a guest network interface}"
  exit
fi

if [[ $AMARRE_BIND == dhcp ]]; then
  address=$(private_address "$AMARRE_INTERFACE") || { echo "Waiting for a private IPv4 lease on $AMARRE_INTERFACE." >&2; exit 1; }
  export AMARRE_BIND=$address
  # systemd starts Amarre on the new lease if the running guest changes address.
  service_pid=$$
  (
    while sleep 15; do
      if [[ $(private_address "$AMARRE_INTERFACE") != "$address" ]]; then
        kill -TERM "$service_pid"
        exit
      fi
    done
  ) &
fi
exec /opt/amarre/current/bin/amarre
