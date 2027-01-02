#!/usr/bin/env bash
# Real window, fixture provider only. Keep the instrumented build out of the
# normal Desk target so a subsequent cargo run cannot pick it up.
set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ $(uname -s) != Darwin ]]; then
  echo 'Desk presentation timing needs a macOS display and Metal.' >&2
  exit 1
fi
warmup=${1:-60}
samples=${2:-600}
case "${3:-display}" in
  display) mode=--profile ;;
  unpaced) mode=--unpaced ;;
  *) echo 'Clock must be display or unpaced' >&2; exit 1 ;;
esac
if [[ ! $warmup =~ ^(0|[1-9][0-9]{0,3})$ || ! $samples =~ ^[1-9][0-9]{0,4}$ ]] ||
    (( samples < 2 || warmup + samples > 10000 || $# > 3 )); then
  echo 'Usage: profile.sh [warmup] [samples] [display|unpaced] (at least two samples, up to 10000 frames total)' >&2
  exit 1
fi
project=examples/flick-desk
out=.flick/desk-profile
manifest="$project/window/Cargo.toml"
export FLICK_NO_CHECKOUT_STD="${FLICK_NO_CHECKOUT_STD:-1}"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/$out/target}"
bash desktop/renderer/prepare.sh
mkdir -p "$out"
flick install --locked --offline --project "$project"
flick build --offline --project "$project" --target vm --profile release --warnings-as-errors
cargo fetch --locked --manifest-path "$manifest" --target "$(rustc -vV | sed -n 's/^host: //p')"
python3 tools/perf/metal/prepare.py > "$out/override.toml"
cargo --config "$out/override.toml" build --manifest-path "$manifest" --release --locked --offline
run=$(mktemp -d "$out/run.XXXXXXXX")
echo "Desk trace and report in $run"
if ! "$CARGO_TARGET_DIR/release/flick-desk" "$project/dist/library.fvm" \
    "$mode" "$((warmup + samples))" 2> "$run/trace.csv" ||
    ! grep -Fxq "desk.done,$((warmup + samples))" "$run/trace.csv"; then
  tail -n 12 "$run/trace.csv" >&2
  exit 1
fi
node tools/perf/desk.mjs "$run/trace.csv" "$run/report.json" "$warmup" "$samples"
