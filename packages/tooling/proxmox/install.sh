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

tui=false
if [[ -t 0 && -t 2 && -n ${TERM:-} && $TERM != dumb ]] && command -v whiptail >/dev/null; then
  tui=true
fi

dialog_box() {
  local title=$1 status
  shift
  # Keep the screen on the terminal and capture only whiptail's selected value.
  if answer=$(whiptail --backtitle "Amarre · Proxmox VE" --title "$title" --output-fd 3 "$@" 3>&1 1>&2); then
    return 0
  else
    status=$?
  fi
  case $status in
    1|255) echo "Cancelled."; exit 0 ;;
    *) die "Could not display the installer dialog (exit $status)." ;;
  esac
}

ask_value() {
  local title=$1 prompt=$2 initial=$3
  if [[ $tui == true ]]; then
    dialog_box "$title" --inputbox "$prompt" 0 0 "$initial"
  else
    read -rp "$prompt${initial:+ [$initial]}: " answer
    answer=${answer:-$initial}
  fi
}

choose_option() {
  local title=$1 prompt=$2 preferred=$3
  shift 3
  if [[ $tui == true ]]; then
    dialog_box "$title" --default-item "$preferred" --menu "$prompt" 0 0 0 "$@"
  else
    printf '%s\n' "$prompt" >&2
    printf '  %s) %s\n' "$@" >&2
    read -rp "$title [$preferred]: " answer
    answer=${answer:-$preferred}
  fi
}

choose_storage() {
  local content=$1 preferred=$2 title=$3 options name type default=
  local -a items=()
  options=$(pvesm status --content "$content" --enabled 1 | awk '$3 == "active" {print $1, $2}')
  [[ -n $options ]] || die "No active $content storage on this node."
  while read -r name type; do
    items+=("$name" "$type")
    if [[ $name == "$preferred" ]]; then default=$name; fi
  done <<< "$options"
  choose_option "$title" "Choose an active storage on this node." "${default:-${items[0]}}" "${items[@]}"
  awk -v selected="$answer" '$1 == selected {found=1} END {exit !found}' <<< "$options" || die "Unknown $content storage."
}

check_bridge() {
  [[ $bridge =~ ^[[:alnum:]_][[:alnum:]_.-]*$ ]] || die "Invalid bridge name: $bridge"
  if [[ ! -d /sys/class/net/$bridge/bridge ]] &&
      ! { command -v ovs-vsctl >/dev/null && ovs-vsctl br-exists "$bridge"; }; then
    die "Expected a Linux or Open vSwitch bridge: $bridge"
  fi
}

check_address() {
  local vlan=$1 skip_ctid=${2:-} address=${cidr%/*}
  python3 - "$cidr" "$gateway" "$bridge" "$vlan" "$skip_ctid" <<'PY' || return 1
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
  # A ping from the bare bridge cannot test a tagged guest's VLAN.
  if [[ -z $vlan ]] && [[ -z $skip_ctid || $(pct status "$skip_ctid") != "status: running" ]] &&
      ping -n -q -I "$bridge" -c 1 -W 1 "$address" >/dev/null 2>&1; then
    die "A device already answers at $address on $bridge. Choose an unused address."
  fi
}

valid_network() {
  local problem
  if problem=$("$@" 2>&1); then return 0; fi
  [[ $tui == true ]] || die "$problem"
  dialog_box "Check network settings" --msgbox "$problem" 0 0
  return 1
}

create_container() {
  local cores ram disk templates storage confirm template volume cached summary
  choose_option "Summary profile" "How should Amarre summarize posts?" 1 \
    1 "AI provider or separate Ollama · 2 cores, 4 GiB RAM, 16 GiB disk" \
    2 "Local Qwen and Whisper · 4 cores, 8 GiB RAM, 32 GiB disk"
  case $answer in
    1) profile=provider; cores=2; ram=4096; disk=16 ;;
    2) profile=local; cores=4; ram=8192; disk=32 ;;
    *) die "Choose 1 or 2." ;;
  esac
  choose_storage vztmpl local "Debian template storage"
  templates=$answer
  choose_storage rootdir local-lvm "Container disk storage"
  storage=$answer
  bridge=vmbr0
  while :; do
    ask_value "LAN bridge" "Bridge connected to your trusted LAN" "$bridge"
    bridge=$answer
    valid_network check_bridge && break
  done
  cidr=''
  gateway=''
  while :; do
    ask_value "Container address" "Unused private IPv4 address with prefix (e.g. 192.168.1.50/24)" "$cidr"
    cidr=$answer
    ask_value "LAN gateway" "IPv4 gateway on that subnet (e.g. 192.168.1.1)" "$gateway"
    gateway=$answer
    valid_network check_address "" && break
  done
  ctid=$(pvesh get /cluster/nextid)
  [[ $ctid =~ ^[0-9]+$ ]] || die "Proxmox did not return a container ID."
  printf -v summary 'Container %s (amarre)\nProfile: %s\nCPU: %s cores    RAM: %s GiB\nDisk: %s GiB on %s\nTemplate storage: %s\nAddress: %s on %s\nGateway: %s' \
    "$ctid" "$profile" "$cores" "$((ram / 1024))" "$disk" "$storage" "$templates" "$cidr" "$bridge" "$gateway"
  if [[ $tui == true ]]; then
    dialog_box "Create this container?" --yes-button Create --no-button Cancel --defaultno --yesno "$summary" 0 0
  else
    echo "$summary"
    read -rp "Type yes to create it: " confirm
    [[ $confirm == yes ]] || { echo "Cancelled."; exit 0; }
  fi
  echo "Preparing the Debian template for CT $ctid..."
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
address=${cidr%/*}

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
echo "Installing the $profile profile inside CT $ctid..."
pct exec "$ctid" -- bash /root/amarre-setup/setup-guest.sh "$profile" "$address"
pct set "$ctid" --onboot 1 --description "Amarre personal field guide"
trap - EXIT HUP INT TERM
echo "Open http://$address:8765/ on your trusted LAN."
echo "Pairing code: pct exec $ctid -- cat /var/lib/amarre/collection/pairing_code"
echo "To update, run 'pct enter $ctid' on this host, then type 'update' inside the container."
