#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/desktop/target}"
bash desktop/renderer/prepare.sh
for project in desktop/renderer/flick desktop/renderer/flick/example; do
  flick install --locked --offline --project "$project"
  flick fmt --check --project "$project"
  flick check --project "$project" --warnings-as-errors
done
test_gpu() {
  flick test --project desktop/renderer/flick --target vm --warnings-as-errors --forbid-only "$@"
}
test_gpu
test_gpu --native off
test_gpu --vm-tier reference
flick build --project desktop/renderer/flick/example --target vm --warnings-as-errors
cargo fmt --manifest-path desktop/renderer/Cargo.toml --check
cargo test --locked --manifest-path desktop/renderer/Cargo.toml
cargo build --locked --manifest-path examples/flick-desk/window/Cargo.toml
