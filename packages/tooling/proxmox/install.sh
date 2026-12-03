#!/usr/bin/env bash
# Run from a checkout on the Proxmox VE host.
set -euo pipefail

usage="Usage: bash packages/tooling/proxmox/install.sh [--resume CTID]"
die() { echo "$*" >&2; exit 1; }

if [[ ${1:-} == --help ]]; then
  echo "$usage"
  echo "Creates an unprivileged Debian 13 CT, or finishes setup of a CT created by this installer."
  exit 0
fi
if (( $# )); then
  [[ $# == 2 && $1 == --resume && $2 =~ ^[1-9][0-9]+$ ]] || die "$usage"
fi
[[ $EUID == 0 ]] || die "Run as root on the Proxmox VE host."
for cmd in pct pvesh pvesm pveam python3; do
  command -v "$cmd" >/dev/null || die "Missing $cmd. Run this on a Proxmox VE host."
done
[[ $(dpkg --print-architecture) == amd64 ]] || die "This installer supports amd64 Proxmox VE hosts."
version=$(dpkg-query -W -f='${Version}' pve-container)
case $version in
  5.*) minimum=5.3.1 ;;
  6.*) minimum=6.0.10 ;;
  *) die "Supported hosts are Proxmox VE 8 and 9. Found pve-container $version." ;;
esac
dpkg --compare-versions "$version" ge "$minimum" || die "Debian 13 requires pve-container $minimum or newer on this Proxmox branch. Found $version."

dir=$(cd -- "$(dirname -- "$0")" && pwd)
for file in setup-guest.sh update.sh amarre.service; do
  [[ -r $dir/$file ]] || die "Missing installer file: $dir/$file"
done
exec 9>/run/lock/amarre-install.lock
flock -n 9 || die "Another Amarre installer is running on this node."

choose_storage() {
  local content=$1 preferred=$2 storage options answer
  options=$(pvesm status --content "$content" --enabled 1 | awk '$3 == "active" {print $1}')
  [[ -n $options ]] || die "No active $content storage on this node."
  if ! grep -Fxq -- "$preferred" <<< "$options"; then preferred=${options%%$'\n'*}; fi
  echo "Available $content storage: ${options//$'\n'/, }" >&2
  read -rp "Storage [$preferred]: " answer
  storage=${answer:-$preferred}
  grep -Fxq -- "$storage" <<< "$options" || die "Unknown $content storage."
  printf '%s\n' "$storage"
}

check_bridge() {
  [[ $bridge =~ ^[[:alnum:]_][[:alnum:]_.-]*$ ]] || die "Invalid bridge name: $bridge"
  if [[ ! -d /sys/class/net/$bridge/bridge ]] &&
      ! { command -v ovs-vsctl >/dev/null && ovs-vsctl br-exists "$bridge"; }; then
    die "Expected a Linux or Open vSwitch bridge: $bridge"
  fi
}

check_address() {
  local vlan=$1 skip_ctid=${2:-}
  python3 - "$cidr" "$gateway" "$bridge" "$vlan" "$skip_ctid" <<'PY'
import ipaddress, re, sys
from pathlib import Path
cidr, gateway, bridge, vlan, skip_ctid = sys.argv[1:]
try:
    address, prefix = cidr.split("/")
    if not prefix.isascii() or not prefix.isdecimal():
        raise ValueError
    guest = ipaddress.IPv4Interface((address, int(prefix)))
    gateway = ipaddress.IPv4Address(gateway)
    private = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"]
    if not any(guest.network.subnet_of(ipaddress.ip_network(net)) for net in private):
        raise ValueError
    reserved = (guest.network.network_address, guest.network.broadcast_address)
    if gateway not in guest.network or gateway == guest.ip or gateway in reserved or guest.ip in reserved:
        raise ValueError
except ValueError:
    sys.exit("Use a private LAN subnet with distinct host and gateway addresses.")

# pmxcfs includes stopped containers and other cluster nodes. Ignore historical snapshots.
for config in Path("/etc/pve/nodes").glob("*/lxc/*.conf"):
    if config.stem == skip_ctid:
        continue
    active = True
    for line in config.read_text().splitlines():
        if line.startswith("["):
            active = line.strip().lower() == "[pve:pending]"
        elif active and (nic := re.fullmatch(r"net\d+:\s*(.*)", line)):
            fields = dict(part.split("=", 1) for part in nic[1].split(",") if "=" in part)
            if (fields.get("bridge") == bridge and fields.get("tag", "") == vlan
                    and fields.get("ip", "").split("/")[0] == address):
                network = f"{bridge} (VLAN {vlan})" if vlan else bridge
                sys.exit(f"{address} on {network} is assigned to CT {config.stem}. Inspect that CT before continuing.")
PY
  address=${cidr%/*}
  # A ping from the bare bridge cannot test a tagged guest's VLAN.
  if [[ -z $vlan ]] && [[ -z $skip_ctid || $(pct status "$skip_ctid") != "status: running" ]] &&
      ping -n -q -I "$bridge" -c 1 -W 1 "$address" >/dev/null 2>&1; then
    die "A device already answers at $address on $bridge. Choose an unused address."
  fi
}

create_container() {
  local cores ram disk templates storage confirm template volume cached choice
  echo "1) AI provider or separate Ollama server (2 cores, 4 GiB RAM, 16 GiB disk)"
  echo "2) Local Qwen and Whisper on CPU (4 cores, 8 GiB RAM, 32 GiB disk)"
  read -rp "Profile [1]: " choice
  case ${choice:-1} in
    1) profile=provider; cores=2; ram=4096; disk=16 ;;
    2) profile=local; cores=4; ram=8192; disk=32 ;;
    *) die "Choose 1 or 2." ;;
  esac
  templates=$(choose_storage vztmpl local)
  storage=$(choose_storage rootdir local-lvm)
  read -rp "Trusted LAN bridge [vmbr0]: " bridge
  bridge=${bridge:-vmbr0}
  check_bridge
  read -rp "Unused private IPv4 address for Amarre, with prefix (e.g. 192.168.1.50/24): " cidr
  read -rp "IPv4 gateway on that subnet (e.g. 192.168.1.1): " gateway
  check_address ""
  ctid=$(pvesh get /cluster/nextid)
  [[ $ctid =~ ^[0-9]+$ ]] || die "Proxmox did not return a container ID."
  echo "Create CT $ctid (amarre), $profile profile, ${disk} GiB on $storage, $cidr on $bridge?"
  read -rp "Type yes to create it: " confirm
  [[ $confirm == yes ]] || { echo "Cancelled."; exit 0; }
  pveam update
  template=$(pveam available --section system | awk '$2 ~ /^debian-13-standard_.*_amd64\.tar\.(zst|gz|xz)$/ {print $2}' | sort -V | tail -1)
  [[ -n $template ]] || die "Debian 13 amd64 template unavailable."
  volume="$templates:vztmpl/$template"
  cached=$(pveam list "$templates" | awk 'NR > 1 {print $1}')
  if ! grep -Fxq -- "$volume" <<< "$cached"; then pveam download "$templates" "$template"; fi

  pct create "$ctid" "$volume" --hostname amarre --ostype debian --unprivileged 1 --features nesting=1 \
    --description "amarre-setup-$profile" --cores "$cores" --memory "$ram" --rootfs "$storage:$disk" \
    --net0 "name=eth0,type=veth,bridge=$bridge,ip=$cidr,gw=$gateway,firewall=1"
}

if [[ ${1:-} == --resume ]]; then
  ctid=$2
  state=$(pct status "$ctid")
  if [[ $state == "status: running" ]]; then
    config=$(pct config "$ctid" --current 1)
  else
    config=$(pct config "$ctid") # Includes pending network settings applied on the next start.
  fi
  # pct encodes the trailing newline in a stored description as %0A.
  profile=$(sed -nE 's/^description: amarre-setup-(local|provider)(%0[Aa])?$/\1/p' <<< "$config")
  [[ -n $profile ]] || die "CT $ctid has no pending Amarre installation."
  net=$(sed -n 's/^net0: //p' <<< "$config" | tr ',' '\n')
  cidr=$(sed -n 's/^ip=//p' <<< "$net")
  gateway=$(sed -n 's/^gw=//p' <<< "$net")
  bridge=$(sed -n 's/^bridge=//p' <<< "$net")
  [[ -n $bridge ]] || die "CT $ctid has no bridge configured on net0."
  check_bridge
  vlan=$(sed -n 's/^tag=//p' <<< "$net")
  check_address "$vlan" "$ctid"
else
  create_container
fi

# Only a new CT or one explicitly marked for recovery reaches this point.
on_exit() {
  local status=$?
  if (( status != 0 )); then
    if [[ $(pct status "$ctid") == "status: running" ]]; then
      pct stop "$ctid" || echo "Could not stop CT $ctid. Check its state with pct status $ctid." >&2
    fi
    printf 'Setup incomplete. Inspect with pct config %s. To retry the same CT, run:\n  bash %q --resume %s\n' "$ctid" "$dir/install.sh" "$ctid" >&2
  fi
}
trap on_exit EXIT
trap 'exit 1' HUP INT TERM
if [[ $(pct status "$ctid") != "status: running" ]]; then pct start "$ctid" 9>&-; fi
echo "Waiting for the guest network and DNS..."
deadline=$((SECONDS + 90))
until timeout 5 pct exec "$ctid" -- sh -c 'ip -4 route show default | grep -q . && getent ahostsv4 deb.nodesource.com >/dev/null'; do
  (( SECONDS < deadline )) || die "CT $ctid needs a default IPv4 route and DNS for deb.nodesource.com. Check its LAN and DNS settings."
  sleep 2
done
pct exec "$ctid" -- install -d -m 700 /root/amarre-setup
for file in setup-guest.sh update.sh amarre.service; do
  pct push "$ctid" "$dir/$file" "/root/amarre-setup/$file"
done
pct exec "$ctid" -- bash /root/amarre-setup/setup-guest.sh "$profile" "$address"
pct set "$ctid" --onboot 1 --description "Amarre personal field guide"
trap - EXIT HUP INT TERM
echo "Open http://$address:8765/ on your trusted LAN."
echo "Pairing code: pct exec $ctid -- cat /var/lib/amarre/collection/pairing_code"
echo "To update, run 'pct enter $ctid' on this host, then type 'update' inside the container."
