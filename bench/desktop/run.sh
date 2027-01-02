#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
bash desktop/runner/prepare.sh
flick install --locked --project desktop/runner/examples
flick build --project desktop/runner/examples --target vm --profile release --warnings-as-errors
flick install --locked --project bench/desktop
flick build --project bench/desktop --target vm --profile release --warnings-as-errors
profile=${DESKTOP_PROFILE:-release}
case "$profile" in
  release) cargo_profile=release ;;
  debug) cargo_profile=dev ;;
  *) echo "DESKTOP_PROFILE must be release or debug" >&2; exit 1 ;;
esac
cargo build --manifest-path desktop/Cargo.toml --locked -p flick-desktop-runner --bin desktop-perf --profile "$cargo_profile"
node bench/desktop/report.mjs "$profile"
