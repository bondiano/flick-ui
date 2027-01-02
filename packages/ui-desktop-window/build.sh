#!/usr/bin/env bash
# Rebuild the guest only when its code or the SDK changes.
set -euo pipefail
cd "$(dirname "$0")/../.."
bash desktop/runner/prepare.sh --window-sdk
root=$PWD
export PATH="$root/.flick/stock/bin:$PATH" RUSTUP_TOOLCHAIN=1.100.1
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0
export CARGO_TARGET_DIR="$root/.flick/stock-target"
(cd .flick/desktop-sdk && cargo build --locked -p flick-component-build --bin flick-component-build)
builder=$CARGO_TARGET_DIR/debug/flick-component-build
cd packages/ui-desktop-window
export CARGO_TARGET_DIR="$PWD/adapter/target"
export RUSTFLAGS="--remap-path-prefix=$root=/flick-ui --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo"
cargo build --manifest-path adapter/Cargo.toml --release --locked --target wasm32-unknown-unknown
"$builder" "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/flick_ui_window.wasm" plugin/component.wasm
node --input-type=module <<'JS'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
const pin = {
  identity: { id: 'ui_window', version: '0.1.0' },
  sha256: createHash('sha256').update(readFileSync('plugin/component.wasm')).digest('hex'),
  vm_plugin_api: { minimum: '0.2.0', maximum_exclusive: '0.3.0' },
}
writeFileSync('plugin/vm-plugin.json', JSON.stringify(pin, null, 2) + '\n')
JS
for project in . example ../../examples/flick-desk/desktop; do
  flick install --offline --project "$project"
done
