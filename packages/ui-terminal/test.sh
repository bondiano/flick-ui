#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

sources=(src example)
if [[ ${1:-} != --run ]]; then sources+=(fixtures); fi
flick fmt --check "${sources[@]}"
flick check --target js --offline --warnings-as-errors "${sources[@]}"
flick build --target js --offline --warnings-as-errors --profile debug --emit-ir=json "${sources[@]}"
if [[ ${1:-} == --run ]]; then exec node js/run.mjs dist Demo.start; fi
node js/check.mjs dist Demo.start
node --test test/*.test.mjs
python3 test/pty.py
