#!/bin/sh

set -eu

project_root="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"

cd "$project_root/apps/desktop"
../../scripts/trunk.sh build --config Trunk.toml --locked --skip-version-check

cd "$project_root"
# This script builds static assets without starting a dev server. Embed them
# in the debug app so native checks never load an unrelated localhost page.
exec cargo run -p pasters-desktop --no-default-features --features tauri/custom-protocol --locked -- "$@"
