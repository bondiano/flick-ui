#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
export PATH="$PWD/.flick/stock/bin:$PATH"
example=packages/ui-desktop-window/example
desk=examples/flick-desk/desktop
if [[ ${1:-} == --window ]]; then
  export FLICK_DESKTOP_SMOKE=1
  smoke() {
    local title=$1 output
    shift
    if ! output=$("${run[@]}" "$@" 2>&1); then
      printf '%s\n' "$output" >&2
      return 1
    fi
    printf '%s\n' "$output"
    grep -Fq "$title presented, scenario passed" <<< "$output"
  }
  for tier in engine reference; do
    run=(flick run --target vm --vm-tier "$tier" --offline --deny-capability ffi)
    smoke Counter --project "$example"
    smoke Editors --project "$example" --entry WindowEditors
    smoke 'Flick Desk' --project "$desk"
  done
  exit
fi
cargo fmt --manifest-path packages/ui-desktop-window/adapter/Cargo.toml --check
for project in packages/ui-desktop-window "$example" "$desk"; do
  flick install --locked --offline --project "$project"
  flick fmt --check --project "$project"
  flick check --project "$project" --warnings-as-errors
done
node --test --test-concurrency=1 desktop/runner/test-profile.mjs packages/ui-desktop-window/test/stock.mjs
