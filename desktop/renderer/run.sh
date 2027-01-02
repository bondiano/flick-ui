#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/desktop/target}"
bash desktop/renderer/prepare.sh
case "$1" in
  Counter|Editors) project=desktop/runner/examples ;;
  Triangle) project=desktop/renderer/flick/example ;;
  *) echo "Choose Counter, Editors or Triangle" >&2; exit 2 ;;
esac
flick install --locked --offline --project "$project"
flick build --project "$project" --target vm --warnings-as-errors
exec cargo run --locked --manifest-path desktop/renderer/Cargo.toml -- "$project/dist/library.fvm" "$1"
