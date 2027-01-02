#!/usr/bin/env bash
# The application only needs the checked-in component and its package lock.
set -euo pipefail
cd "$(dirname "$0")/../.."
bash desktop/runner/prepare.sh
root=$PWD
sdk=$root/.flick/desktop-lang
cd packages/ui-desktop-wasm
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0
export CARGO_TARGET_DIR="$PWD/adapter/target"
export RUSTUP_TOOLCHAIN=1.100.1
builder=${FLICK_COMPONENT_BUILD:-$CARGO_TARGET_DIR/debug/flick-component-build}
if [[ ! -x "$builder" ]]; then
  cargo build --manifest-path "$sdk/Cargo.toml" --locked -p flick-component-build --bin flick-component-build
fi
# Canonical paths keep host-specific build directories out of guest panics.
export RUSTFLAGS="--remap-path-prefix=$root=/flick-ui --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo"
output=plugin
flags=()
case "${1:-}" in
  --trap-fixture) flags+=(--features trap-fixture); output=adapter/target/trap ;;
  "") ;;
  *) echo "usage: $0 [--trap-fixture]" >&2; exit 2 ;;
esac
cargo build --manifest-path adapter/Cargo.toml --locked --release --target wasm32-unknown-unknown "${flags[@]}"
mkdir -p "$output"
"$builder" "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/flick_ui_desktop.wasm" "$output/component.wasm"
node --input-type=module - "$output" <<'JS'
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
const directory = process.argv[2];
const bytes = readFileSync(directory + '/component.wasm');
const pin = {
  identity: { id: 'ui_desktop', version: '0.1.0' },
  sha256: createHash('sha256').update(bytes).digest('hex'),
  vm_plugin_api: { minimum: '0.2.0', maximum_exclusive: '0.3.0' },
};
writeFileSync(directory + '/vm-plugin.json', JSON.stringify(pin, null, 2) + '\n');
JS
if [[ $output = plugin ]]; then
  flick install --offline
  flick install --project example --offline
fi
