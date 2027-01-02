#!/bin/sh
set -eu
cd "$(dirname "$0")"
root="$(cd ../.. && pwd)"
export PATH="$root/.flick/bin:$PATH"
export FLICK_STORE="${FLICK_STORE:-$root/.flick/store}"
export FLICK_NO_CHECKOUT_STD=1

flick install --locked
(cd "$root" && just build-web bench/web)
cp dist/public/main.js dist/flick.js

(cd elm && elm make src/Main.elm --optimize --output=../dist/elm-app.js)
printf '\nElm.Main.init({node:document.getElementById("app").appendChild(document.createElement("div"))});\n' >> dist/elm-app.js
# Elm installs its exports on top-level this. Use script mode outside dist's ESM package.
esbuild --minify --target=es2022 < dist/elm-app.js > dist/elm.js

if [ -n "${SOLID_TOOLS:-}" ]; then
  node build-solid.mjs
fi
