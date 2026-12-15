#!/bin/sh
# Build the public Apple Silicon application. Packaging is separate so the
# final compiled UI can be checked before any assets are published.
set -eu
project_root="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)"
case "$#:$*" in
  0:|1:--verify) ;;
  *) echo 'Usage: ./scripts/build-release.sh [--verify]' >&2; exit 2 ;;
esac
[ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] || {
  echo 'The public build currently requires an Apple Silicon Mac.' >&2; exit 1;
}
release_flags="${RUSTFLAGS:+$RUSTFLAGS }--remap-path-prefix=$project_root=/copyrail --remap-path-prefix=$HOME/.cargo=/cargo"
cd "$project_root/apps/desktop"

# Tauri 2.x can report a signalled beforeBuildCommand as "exit code 0".
# Run Trunk directly so its diagnostics survive and a failure stops here.
echo 'Building the release frontend with Trunk...'
MACOSX_DEPLOYMENT_TARGET=13.0 RUSTFLAGS="$release_flags" \
  ../../scripts/trunk.sh build --config Trunk.toml --release --locked --skip-version-check || {
    status=$?
    echo "Trunk build failed (status $status)." >&2
    exit "$status"
  }

if [ "${1:-}" = --verify ]; then
  (
    cd "$project_root"
    ./scripts/check.sh --rust-only
    # The local updater runs in a logged-in macOS session. These tests use
    # unique synthetic boards and never request the general pasteboard.
    cargo test --locked -p paste-platform --lib native_private_ -- --ignored --test-threads=1
    for example in render_source_icons render_pdf_previews render_drag_previews render_drop_feedback; do
      cargo run --locked -p pasters-desktop --no-default-features --example "$example"
    done
  )
fi

# Skip the duplicate hook only for this invocation, after Trunk succeeded.
export MACOSX_DEPLOYMENT_TARGET=13.0 RUSTFLAGS="$release_flags"
cargo tauri build --no-sign --bundles app --config src-tauri/tauri.release.conf.json \
  --config '{"build":{"beforeBuildCommand":""}}' -- --no-default-features --locked
