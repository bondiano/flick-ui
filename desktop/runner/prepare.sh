#!/usr/bin/env bash
# The VM is based on the same release as our .fvm files. Never change a
# developer's branch or fetch new objects into their checkout.
set -euo pipefail
cd "$(dirname "$0")/../.."
case ${1:-} in
  "") dest=.flick/desktop-lang; version=$(cat desktop/runner/lang.rev) ;;
  --window-sdk) dest=.flick/desktop-sdk; version=$(cat desktop/stock/lang.rev) ;;
  *) echo "usage: $0 [--window-sdk]" >&2; exit 2 ;;
esac
[[ $version =~ ^[0-9a-f]{40}$ ]] || { echo "Invalid VM revision" >&2; exit 1; }
source_root="${FLICK_LANG:-../flick-lang}"
backup=
if [[ -f "$dest/.revision" && "$(cat "$dest/.revision")" == "$version" ]]; then exit 0; fi
if [[ -e "$dest" || -L "$dest" ]]; then
  old=$(cat "$dest/.revision" 2>/dev/null || true)
  backup="$dest-$old"
  if [[ -L "$dest" || ! $old =~ ^[0-9a-f]{40}$ || -e "$backup" || -L "$backup" ]]; then
    echo "Cannot safely move previous VM sources at $dest" >&2
    exit 1
  fi
fi
mkdir -p .flick
stage=$(mktemp -d .flick/desktop-lang.XXXXXXXX)
trap 'rm -rf -- "$stage"' EXIT
if ! git -C "$source_root" cat-file -e "$version^{commit}" 2>/dev/null; then
  source_root="$stage/repo"
  git init --quiet --bare "$source_root"
  git -C "$source_root" fetch --quiet --depth=1 https://github.com/bondiano/flick-lang.git "$version"
fi
mkdir "$stage/src"
git -C "$source_root" archive "$version" | tar -xf - -C "$stage/src"
printf '%s\n' "$version" > "$stage/src/.revision"
if [[ -n ${backup:-} ]]; then mv "$dest" "$backup"; fi
mv "$stage/src" "$dest"
