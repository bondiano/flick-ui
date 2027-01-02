#!/bin/sh
set -eu
rev=6fabe3ba2758bb132260ca18dd43ec3aa05eaf9b
bash desktop/runner/prepare.sh
if [ ! -d .flick/zgui ]; then
  git init -q .flick/zgui
  git -C .flick/zgui fetch --depth 1 https://github.com/zortax/zgui.git "$rev"
  git -C .flick/zgui checkout --detach "$rev"
fi
test "$(git -C .flick/zgui rev-parse HEAD)" = "$rev" || {
  echo "Expected .flick/zgui at $rev" >&2
  exit 1
}
