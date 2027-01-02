#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
project=examples/flick-desk
export FLICK_NO_CHECKOUT_STD="${FLICK_NO_CHECKOUT_STD:-1}"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/desktop/target}"
bash desktop/runner/prepare.sh
flick install --locked --offline --project "$project"
flick fmt --check --project "$project"
flick check --warnings-as-errors --project "$project"
flick build --offline --warnings-as-errors --project "$project"
test_vm() {
  flick test --target vm --project "$project" --forbid-only --warnings-as-errors "$@"
}
test_vm
test_vm --native off
test_vm --vm-tier reference
cargo fmt --manifest-path "$project/agent/Cargo.toml" --check
cargo fmt --manifest-path "$project/window/Cargo.toml" --check
cargo test --locked --manifest-path "$project/agent/Cargo.toml"
