#!/usr/bin/env bash
# Installed in the guest as /usr/local/sbin/amarre-update.
set -euo pipefail

if [[ ${1:-} == --help ]]; then
  echo "Usage: ${0##*/} [X.Y.Z]"
  echo "Run inside the Amarre LXC. Defaults to npm's latest stable release."
  exit 0
fi
[[ $EUID == 0 && -f /etc/amarre/proxmox.conf ]] || { echo "Run as root inside the Amarre LXC." >&2; exit 1; }
[[ $# -le 1 ]] || { echo "Usage: ${0##*/} [X.Y.Z]" >&2; exit 1; }
# shellcheck source=/dev/null
source /etc/amarre/proxmox.conf
[[ $AMARRE_PROFILE == provider || $AMARRE_PROFILE == local ]] || { echo "Unknown Amarre profile." >&2; exit 1; }
umask 022
exec 9>/run/lock/amarre-update.lock
flock -n 9 || { echo "Another Amarre update is running." >&2; exit 1; }

current=/opt/amarre/current
data=/var/lib/amarre/collection
backups=/var/lib/amarre/backups
previous=$(readlink -e "$current" || true)
if [[ -L $current && -z $previous ]]; then
  echo "The current release link is broken. Restore a previous release before updating." >&2
  exit 1
fi
registry=https://registry.npmjs.org
version=${1:-}
if [[ -z $version ]]; then
  version=$(npm view amarre@latest version --registry="$registry" --prefer-online --json |
    node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8"))')
fi
[[ $version =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || { echo "Expected an exact stable version, got '$version'." >&2; exit 1; }

healthy() {
  # /healthz admits only a loopback client, even when Amarre listens on its private LAN address.
  address=$AMARRE_BIND
  if [[ $address == dhcp ]]; then
    address=$(/usr/local/libexec/amarre-start --address "$AMARRE_INTERFACE") || return 1
  fi
  systemctl is-active --quiet amarre.service &&
    [[ $(curl --noproxy '*' --interface 127.0.0.1 --max-time 2 -s \
      -o /dev/null -w '%{http_code}' "http://$address:8765/healthz") == 204 ]]
}

wait_for_service() {
  local attempt
  for ((attempt=0; attempt<30; attempt++)); do
    if healthy; then return 0; fi
    sleep 1
  done
  return 1
}

check_backup_space() {
  local needed available
  needed=$(du -sk -- "$data" | cut -f1)
  available=$(df -k --output=avail -- "$backups" | tail -1)
  # Allow for a full copy on non-reflink storage and 64 MiB for metadata and SQLite writes.
  if (( available < needed + 65536 )); then
    echo "Insufficient space in $backups. Need $((needed + 65536)) KiB, have $((available)) KiB. Free space before updating." >&2
    return 1
  fi
}

package_version() {
  node -p 'require(process.argv[1]).version' "$1/lib/node_modules/amarre/package.json"
}

if [[ -n $previous && $(package_version "$previous") == "$version" ]] &&
    [[ $AMARRE_PROFILE == provider || ( -x $previous/native/llama-cli && -x $previous/native/whisper-cli ) ]] && healthy; then
  echo "Amarre $version is already running."
  exit 0
fi

work=$(mktemp -d /opt/amarre/.update-XXXXXXXX)
stage=$(mktemp -d "/opt/amarre/releases/$version-XXXXXXXX")
backup=
backup_complete=0
build_dir=
stopping=0

switch_to() {
  ln -sfn -- "$1" "$work/current" && mv -Tf -- "$work/current" "$current"
}

recovery_failed() {
  echo "Recovery stopped: $1. Inspect $current and $data before restarting Amarre." >&2
  if [[ -n $backup ]]; then echo "Recovery files: $backup" >&2; fi
  exit 1
}

# Called by the EXIT trap, including after an interrupted upgrade.
# shellcheck disable=SC2317
finish() {
  local result=$?
  trap - EXIT
  trap '' HUP INT TERM
  if (( result != 0 && stopping )); then
    if [[ -n $backup ]] && (( ! backup_complete )); then
      rm -rf -- "$backup" || recovery_failed "could not remove the incomplete backup"
      backup=
    fi
    if [[ $(readlink "$current" || true) == "$stage" ]]; then
      # Retain the failed release's data alongside the offline backup before restoring.
      systemctl stop amarre.service || recovery_failed "could not stop the new service"
      if [[ -n $previous ]]; then
        if [[ -e $data || -L $data ]]; then
          mv -T -- "$data" "$backup/failed-collection" || recovery_failed "could not set aside the failed collection"
        fi
        mv -T -- "$backup/collection" "$data" || recovery_failed "could not restore the saved collection"
        switch_to "$previous" || recovery_failed "could not restore the previous release link"
      else
        unlink "$current" || recovery_failed "could not remove the failed first release link"
      fi
    fi
  fi
  if (( result != 0 )) && [[ $(readlink "$current" || true) != "$stage" ]]; then rm -rf -- "$stage"; fi
  if [[ -n $build_dir ]]; then rm -rf -- "$build_dir"; fi
  rm -rf -- "$work"
  if (( result != 0 && stopping )) && [[ -n $previous ]]; then
    echo "Starting the previous release at $previous." >&2
    systemctl start amarre.service || recovery_failed "could not start the previous release (see journalctl -u amarre)"
    wait_for_service || recovery_failed "the previous release did not become healthy (see journalctl -u amarre)"
    echo "Previous release is healthy." >&2
  fi
  exit "$result"
}
trap finish EXIT
trap 'exit 1' HUP INT TERM

echo "Installing amarre@$version in $stage"
chmod 755 "$stage"
npm install --global --prefix "$stage" --registry="$registry" --ignore-scripts --engine-strict --no-audit --no-fund "amarre@$version"
[[ $(package_version "$stage") == "$version" ]]
runuser -u amarre -- "$stage/bin/amarre" --help >/dev/null

if [[ $AMARRE_PROFILE == local ]]; then
  # The package carries the checksum-pinned native build recipe for this exact release.
  source_archive="$stage/lib/node_modules/amarre/packages/webapp/dist/integrations/amarre-source.tar.gz"
  recipe=packages/tooling/build-engines.sh
  tar -xOzf "$source_archive" "amarre/$recipe" > "$stage/build-engines.sh"
  install -d "$stage/native"
  if [[ -n $previous && -x $previous/native/llama-cli && -x $previous/native/whisper-cli ]] &&
      cmp -s "$previous/build-engines.sh" "$stage/build-engines.sh"; then
    cp -- "$previous/native/"{llama-cli,whisper-cli} "$stage/native/"
  else
    build_dir=$(mktemp -d)
    chown nobody "$build_dir"
    runuser -u nobody -- sh "$stage/build-engines.sh" "$build_dir"
    install -m 755 "$build_dir/"{llama-cli,whisper-cli} "$stage/native/"
  fi
fi

if [[ -n $previous ]]; then check_backup_space; fi
stopping=1
if [[ -n $previous ]]; then
  systemctl stop amarre.service
  backup=$(mktemp -d "$backups/before-$version-XXXXXXXX")
  cp -a --reflink=auto -- "$data" "$backup/collection"
  printf '%s\n' "$previous" > "$backup/previous-release"
  backup_complete=1
  echo "Offline collection backup: $backup"
fi
switch_to "$stage"
systemctl start amarre.service
wait_for_service || { echo "Amarre failed its startup check. See journalctl -u amarre.service." >&2; exit 1; }
echo "Amarre $version is ready at http://$address:8765/"
