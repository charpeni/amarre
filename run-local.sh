#!/bin/sh
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
export AMARRE_ENGINE="${AMARRE_ENGINE:-$root/.engine}"
export AMARRE_DATA="${AMARRE_DATA:-$root/.amarre}"
mkdir -p "$AMARRE_ENGINE/tmp"
if [ ! -f "$root/packages/server/dist/server.js" ]; then
  echo 'Build Amarre with pnpm run build:app first.' >&2
  exit 1
fi
exec node "$root/packages/server/dist/server.js" "$@"

