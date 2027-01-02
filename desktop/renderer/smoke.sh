#!/usr/bin/env bash
# Open one short-lived native window per guest. No input is sent to other apps.
set -euo pipefail
cd "$(dirname "$0")/../.."
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/desktop/target}"
bash desktop/renderer/prepare.sh
for project in desktop/runner/examples desktop/renderer/flick/example examples/flick-desk; do
  flick install --locked --offline --project "$project"
  flick build --project "$project" --target vm --warnings-as-errors
done
cargo build --manifest-path desktop/renderer/Cargo.toml --locked
bin="$CARGO_TARGET_DIR/debug/flick-zgui"
"$bin" desktop/runner/examples/dist/library.fvm Counter --smoke
"$bin" desktop/runner/examples/dist/library.fvm Editors --smoke
"$bin" desktop/renderer/flick/example/dist/library.fvm Triangle --smoke
"$bin" examples/flick-desk/dist/library.fvm Main --smoke
