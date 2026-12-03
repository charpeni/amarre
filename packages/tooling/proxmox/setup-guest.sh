#!/usr/bin/env bash
# The host installer copies this helper and its siblings into the new guest.
set -euo pipefail
profile=${1:?Expected provider or local}
bind=${2:?Expected dhcp or a private IPv4 address}
interface=${3:-eth0}
[[ $EUID == 0 && ( $profile == provider || $profile == local ) && ( $bind == dhcp || $bind =~ ^[0-9.]+$ ) ]]
[[ $interface =~ ^[[:alnum:]_][[:alnum:]_.-]{0,14}$ ]]
dir=$(cd -- "$(dirname -- "$0")" && pwd)
export DEBIAN_FRONTEND=noninteractive

check_package_state() {
  local audit
  audit=$(dpkg --audit)
  if [[ -n $audit ]]; then
    printf '%s\n' "$audit" >&2
    exit 1
  fi
}

configure_status=0
dpkg --configure -a || configure_status=$?
if (( configure_status > 1 )); then exit "$configure_status"; fi

# An interrupted unpack can leave files missing even when dpkg configuration and apt-get check succeed.
damaged=$(dpkg-query -W -f='${db:Status-Status} ${db:Status-Eflag} ${binary:Package}\n' |
  awk '$1 == "half-installed" || $2 == "reinstreq" {print $3}')
repair_args=()
if [[ -n $damaged ]]; then
  mapfile -t packages <<< "$damaged"
  repair_args=(--reinstall "${packages[@]}")
elif (( configure_status != 0 )) && apt-get check; then
  exit "$configure_status"
fi

apt-get -o Acquire::Retries=3 update
if [[ -n $damaged ]] || (( configure_status != 0 )); then
  apt-get -o Acquire::Retries=3 install --fix-broken --no-remove -y --no-install-recommends "${repair_args[@]}"
fi
check_package_state
apt-get -o Acquire::Retries=3 install -y --no-install-recommends ca-certificates curl
# Use NodeSource's Node 26 repository only for the guest. APT accepts the key for this source alone.
key=$(mktemp)
trap 'rm -f -- "$key"' EXIT
curl -fsSL --retry 3 https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key -o "$key"
echo "b42e0321dabdc24e892115da705cf061167eac12a317f23d329862d0aa0a271d  $key" | sha256sum -c -
install -D -m 644 "$key" /etc/apt/keyrings/amarre-nodesource.asc
echo 'deb [arch=amd64 signed-by=/etc/apt/keyrings/amarre-nodesource.asc] https://deb.nodesource.com/node_26.x nodistro main' > /etc/apt/sources.list.d/amarre-nodesource.list
apt-get -o Acquire::Retries=3 update
packages=(nodejs ffmpeg libgomp1 util-linux)
if [[ $profile == local ]]; then packages+=(build-essential cmake git); fi
apt-get -o Acquire::Retries=3 install -y --no-install-recommends "${packages[@]}"
check_package_state
node -e 'if (process.versions.node.split(".")[0] !== "26") throw Error("Expected Node.js 26 from NodeSource")'

if ! id -u amarre >/dev/null 2>&1; then
  useradd --system --user-group --home-dir /var/lib/amarre --no-create-home --shell /usr/sbin/nologin amarre
fi
install -d -m 755 /etc/amarre /opt/amarre/releases /var/lib/amarre
install -d -m 700 -o amarre -g amarre /var/lib/amarre/{collection,engine}
install -d -m 700 /var/lib/amarre/backups
printf 'AMARRE_PROFILE=%s\nAMARRE_BIND=%s\nAMARRE_INTERFACE=%s\n' "$profile" "$bind" "$interface" > /etc/amarre/proxmox.conf
install -D -m 755 "$dir/start-service.sh" /usr/local/libexec/amarre-start
install -m 755 "$dir/update.sh" /usr/local/sbin/amarre-update
if [[ ! /usr/local/sbin/update -ef /usr/local/sbin/amarre-update ]]; then
  ln -sT amarre-update /usr/local/sbin/update
fi
install -m 644 "$dir/amarre.service" /etc/systemd/system/amarre.service
systemctl daemon-reload
/usr/local/sbin/amarre-update
systemctl enable amarre.service
