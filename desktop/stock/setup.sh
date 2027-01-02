#!/usr/bin/env bash
# Install a matched pair locally. The renderer is a sibling of the real
# compiler executable so projects never select a native executable.
set -euo pipefail
cd "$(dirname "$0")/../.."
bash desktop/runner/prepare.sh --window-sdk
bash desktop/renderer/prepare.sh
root=$PWD
bin=$root/.flick/stock/bin
mkdir -p "$bin"
(
  cd .flick/desktop-sdk
  export CARGO_TARGET_DIR="$root/.flick/stock-target" CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0
  cargo build --locked -p flick --bin flick
  install -m 755 "$CARGO_TARGET_DIR/debug/flick" "$bin/flick"
)
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$root/desktop/target}"
cargo build --locked --manifest-path desktop/renderer/Cargo.toml --bin flick-zgui
install -m 755 "$CARGO_TARGET_DIR/debug/flick-zgui" "$bin/flick-zgui"
for project in packages/ui-desktop-window packages/ui-desktop-window/example examples/flick-desk/desktop; do
  "$bin/flick" install --locked --project "$project"
done
