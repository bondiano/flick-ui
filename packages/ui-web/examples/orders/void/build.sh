#!/usr/bin/env bash
# Run from the repository root. Void has no release tags at this revision.
set -euo pipefail
project=packages/ui-web/examples/orders/void
repo=https://github.com/rogerok/flick-void.git
revision=258490da0e56e1cab67bb965d8b73aa886a030d1
checkout=.flick/orders-void
if [[ ! -e "$checkout" ]]; then
    temp=$(mktemp -d .flick/orders-void-tmp.XXXXXX)
    git init --quiet "$temp"
    git -C "$temp" fetch --quiet --depth=1 "$repo" "$revision"
    git -C "$temp" checkout --quiet --detach FETCH_HEAD
    mv "$temp" "$checkout"
fi
if [[ "$(git -C "$checkout" rev-parse HEAD)" != "$revision" ||
      -n "$(git -C "$checkout" status --porcelain -- packages/void-auth packages/void-security)" ]]; then
    echo "Expected clean Void packages at $revision under $checkout" >&2
    exit 1
fi

# Both local Void packages depend only on std and http.
# Reuse the exact plugin and backend checksums from the standalone host.
cp "$project/../host/flick.lock" "$project/flick.lock"
flick install --locked --offline --project "$project"
flick fmt --check --project "$project"
flick check --warnings-as-errors --project "$project"
flick build --warnings-as-errors --target go --project "$project"
