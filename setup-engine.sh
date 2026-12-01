#!/bin/sh
# Build the app and native CPU commands. Model weights are installed in settings.
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cd "$root"
pnpm install --frozen-lockfile
pnpm run build:app
sh packages/tooling/build-engines.sh "${AMARRE_ENGINE:-$root/.engine}/bin"

