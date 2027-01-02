#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
project=examples/flick-desk
export FLICK_NO_CHECKOUT_STD="${FLICK_NO_CHECKOUT_STD:-1}"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/desktop/target}"
bash desktop/renderer/prepare.sh
flick install --locked --offline --project "$project"
flick build --offline --warnings-as-errors --target vm --profile release --project "$project"
exec cargo run --release --locked --manifest-path "$project/window/Cargo.toml" -- "$project/dist/library.fvm" "$@"
