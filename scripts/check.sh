#!/bin/sh

set -eu

project_root="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
cd "$project_root"

case "$#:$*" in
  0:|1:--rust-only) ;;
  *) echo "Usage: ./scripts/check.sh [--rust-only]" >&2; exit 2 ;;
esac

cargo fmt --all -- --check
cargo test --workspace --all-features --locked
cargo clippy --workspace --all-targets --all-features --locked -- -D warnings
cargo clippy -p pasters-desktop-ui --target wasm32-unknown-unknown --locked -- -D warnings

# The local updater has already built the optimized frontend with Trunk.
if [ "${1:-}" = --rust-only ]; then exit 0; fi

cd "$project_root/apps/desktop"
../../scripts/trunk.sh build --config Trunk.toml
