#!/usr/bin/env bash
# Entry point for the one-command install on the Proxmox host.
set -euo pipefail

main() {
  if (( EUID != 0 )) || ! command -v pct >/dev/null; then
    echo "Run this command in the root shell on your Proxmox VE host." >&2
    return 1
  fi

  local dir status=0
  local source=amarre-main/packages/tooling/proxmox
  dir=$(mktemp -d /root/amarre-installer.XXXXXXXX)
  # Read all four files from one snapshot, even if main moves during the download.
  if ! curl -fsSL --retry 3 https://codeload.github.com/charpeni/amarre/tar.gz/refs/heads/main |
    tar -xz -C "$dir" --strip-components=4 -- "$source"/{install.sh,setup-guest.sh,update.sh,amarre.service}; then
    rm -rf -- "$dir"
    return 1
  fi

  bash "$dir/install.sh" "$@" || status=$?
  if (( status == 0 )); then
    rm -rf -- "$dir"
  else
    # The installer's --resume command points here and must survive a host reboot.
    echo "Installer files kept in $dir." >&2
  fi
  return "$status"
}

# Bash reads the launcher itself from stdin with curl | bash. Keep the host terminal for the wizard.
if [[ $# == 0 && -z ${BASH_SOURCE[0]:-} && ! -v BASH_EXECUTION_STRING ]]; then
  if ! ( : </dev/tty ) 2>/dev/null; then
    echo "Open the Proxmox host shell to answer the installer prompts." >&2
    exit 1
  fi
  main </dev/tty
else
  main "$@"
fi
