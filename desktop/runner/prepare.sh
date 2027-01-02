#!/usr/bin/env bash
# Use the release matching our .fvm files without altering a developer's checkout.
set -euo pipefail
cd "$(dirname "$0")/../.."
version=cdc54a7aff95c688db2ad49ae2a5711d6c28968f
source_root="${FLICK_LANG:-../flick-lang}"
dest=.flick/desktop-lang
if [[ -f "$dest/.revision" && "$(cat "$dest/.revision")" == "$version" ]]; then exit 0; fi
if [[ -e "$dest" ]]; then echo "Unexpected source tree at $dest" >&2; exit 1; fi
mkdir -p .flick
stage=$(mktemp -d .flick/desktop-lang.XXXXXXXX)
trap 'rm -rf -- "$stage"' EXIT
git -C "$source_root" archive "$version" | tar -xf - -C "$stage"
printf '%s\n' "$version" > "$stage/.revision"
mv "$stage" "$dest"
