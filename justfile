set shell := ["bash", "-euo", "pipefail", "-c"]

# Allow checkout-local tools without replacing system installations.
local_bin := justfile_directory() / ".flick" / "bin"
export PATH := local_bin + ":" + env("PATH")
headless_shell := local_bin / "chrome-headless-shell"
# Chrome locates its data files relative to the executable.
export CHROME_BIN := env("CHROME_BIN", if path_exists(headless_shell) == "true" {
    canonicalize(headless_shell)
} else { "" })

# Pin std resolution to flick.lock even if `flick` was installed from a moving
# local flick-lang checkout. Override with `FLICK_NO_CHECKOUT_STD=0` when
# intentionally co-developing against a matching local flick-lang checkout.
export FLICK_NO_CHECKOUT_STD := env("FLICK_NO_CHECKOUT_STD", "1")

# Keep official release contents isolated from compiler development checkouts.
export FLICK_STORE := env("FLICK_STORE", justfile_directory() / ".flick" / "store")
export FLICK_LANG := env("FLICK_LANG", justfile_directory() / ".." / "flick-lang")

default:
    @just --list

# Install locked Flick packages and JS runtime dependencies.
setup:
    flick install --locked
    flick install --locked --project targets/demo
    flick install --locked --project targets/demo/checks
    pnpm --dir targets/demo install --frozen-lockfile
    flick install --locked --project tools/devtools
    flick install --locked --project formal/runner
    flick install --locked --project packages/ui-web/fixtures/go
    flick install --locked --project packages/ui-web/fixtures/go-stream
    flick install --locked --project packages/ui-web/fixtures/auto-view
    pnpm --dir tools/devtools install --frozen-lockfile
    pnpm --dir packages/ui-kit install --frozen-lockfile
    pnpm --dir formal/runner install --frozen-lockfile
    pnpm --dir packages/ui-test install --frozen-lockfile
    pnpm --dir packages/ui-core install --frozen-lockfile
    pnpm --dir packages/ui-web install --frozen-lockfile
    pnpm --dir packages/ui-router install --frozen-lockfile

# Verify that a populated store satisfies the committed locks without a network.
install-offline:
    flick install --locked --offline
    flick install --locked --offline --project targets/demo
    flick install --locked --offline --project targets/demo/checks
    flick install --locked --offline --project tools/devtools
    flick install --locked --offline --project formal/runner
    flick install --locked --offline --project packages/ui-web/fixtures/go
    flick install --locked --offline --project packages/ui-web/fixtures/go-stream
    flick install --locked --offline --project packages/ui-web/fixtures/auto-view

# Check installed toolchains for VM, JS, and Go targets.
doctor:
    flick doctor --project packages/ui-core --target vm
    flick doctor --project packages/ui-core --target js
    flick doctor --project packages/ui-core --target go

# Format all Flick sources in place.
fix:
    flick fmt
    flick fmt --project targets/demo
    flick fmt targets/demo/checks/test
    flick fmt targets/generator/src
    flick fmt packages/ui-web/fixtures packages/ui-core/fixtures formal/runner/src tools/devtools/src

# Verify formatting without modifying files.
fmt-check:
    flick fmt --check
    flick fmt --check --project targets/demo
    flick fmt --check targets/demo/checks/test
    flick fmt --check targets/generator/src
    flick fmt --check packages/ui-web/fixtures packages/ui-core/fixtures formal/runner/src tools/devtools/src

# Format check and strict type/lint check across the workspace.
check: fmt-check
    flick check --warnings-as-errors
    flick check --project targets/demo --warnings-as-errors
    flick check --project tools/devtools --warnings-as-errors

# Build library artifacts for targets that support library builds.
build:
    flick build --target vm --warnings-as-errors
    flick build --target js --warnings-as-errors

# Infer browser dependencies from ordinary Flick views before bundling.
build-web project profile="release":
    flick build --project "{{project}}" --target js --profile "{{profile}}" --emit-ir=json --offline --warnings-as-errors
    node packages/ui-web/compiler/compile.mjs "{{project}}/dist"

# Run tests on all three Flick VM execution tiers.
test-vm:
    flick test --target vm --forbid-only --warnings-as-errors
    flick test --target vm --native off --forbid-only --warnings-as-errors
    flick test --target vm --vm-tier reference --forbid-only --warnings-as-errors

# Run tests on JavaScript using Flick's own `rt` runtime (no React, no Effect).
test-js:
    flick test --target js --forbid-only --warnings-as-errors

# Run tests compiled to native Go.
test-go:
    flick test --target go --forbid-only --warnings-as-errors

# Run tests on VM, JS, and Go.
test: test-vm test-js test-go

# Generate local stdlib Markdown reference for the pinned Flick compiler.
std-docs:
    flick doc --std --project packages/ui-core --out-dir "$PWD/.flick/std-docs"

# Remove workspace build artifacts.
clean:
    flick clean

# Verify SSR and hydration against a compiled Flick view in Chromium.
test-web: build test-go
    flick build --project tools/devtools --target js --warnings-as-errors
    node --test packages/ui-web/test/web.test.mjs packages/ui-web/test/go-stream.test.mjs packages/ui-router/test/router.test.mjs
    # flick dev watches path dependencies, including the Go fixtures built above.
    node --test tools/devtools/test/*.test.mjs

# Start the development counter, inspector, MCP endpoint and kit page.
dev *args:
    flick build -p ui-kit --target js --warnings-as-errors
    flick dev --project tools/devtools -- {{args}}

# Verify mount diagnostics and the counter's optimized metadata.
contracts:
    node --test packages/ui-core/test/contracts.test.mjs

# Compile the Lean model, its proofs and executable examples.
lean:
    cd formal && lake build --wfail

# Run the examples and compare generated traces with both Flick runtimes.
model: lean
    node formal/differential.mjs

# Include the headless browser checks in the JS end-to-end entry point.
e2e-js: test-js test-web

# Report raw and compressed module sizes without pulling in a bundler.
bundle-size: build
    flick build -p ui-kit --profile release --target js --warnings-as-errors --out-dir "$PWD/.flick/release-kit"
    flick build -p ui-web --profile release --target js --warnings-as-errors --out-dir "$PWD/.flick/release-web"
    node scripts/bundle-size.mjs

# Full local and CI gate. Formal checks have their own toolchain.
ci: check build test contracts test-web native-demo

# Independent portable expectations, also executed by the mobile hosts.
native-demo:
    flick test --project targets/demo/checks --target vm --forbid-only --warnings-as-errors
    flick test --project targets/demo/checks --target vm --native off --forbid-only --warnings-as-errors
    flick test --project targets/demo/checks --target vm --vm-tier reference --forbid-only --warnings-as-errors
    flick test --project targets/demo/checks --target js --forbid-only --warnings-as-errors
    flick test --project targets/demo/checks --target go --forbid-only --warnings-as-errors
    flick build --project targets/demo --target js --warnings-as-errors
    node --test targets/demo/test-web.test.mjs

# Build the backend component, check both projections and publish together.
native-generate:
    node targets/generator/build.mjs

native-contracts: native-generate
    node --test targets/generator/contract.test.mjs
    python3 -B targets/apple/Tests/test_driver.py

native-core:
    cd "$FLICK_LANG" && cargo rustc --locked -p flick-vm-c --lib --features dist-mobile --crate-type staticlib

apple mode="build": native-generate native-core
    cd "$FLICK_LANG" && IPHONEOS_DEPLOYMENT_TARGET=18.0 cargo rustc --locked -p flick-vm-c --target aarch64-apple-ios-sim --lib --features dist-mobile --crate-type staticlib
    python3 -B targets/apple/apple.py "{{mode}}"

android mode="build": native-generate
    targets/android/android.sh "{{mode}}"

native-host: native-contracts native-core
    targets/android/host-test.sh

# Resolve the native host only for the desktop example.
_wgpu-setup:
    flick install --locked --project examples/wgpu

# Check the renderer, shader DSL and examples without opening a GPU device.
wgpu-check: _wgpu-setup
    flick install --locked --project packages/ui-wgpu
    flick fmt --check packages/ui-wgpu/src packages/ui-wgpu/test examples/wgpu/src examples/wgpu/test
    flick check --project packages/ui-wgpu --warnings-as-errors
    flick check --project examples/wgpu --warnings-as-errors
    flick test --project packages/ui-wgpu --target vm --forbid-only --warnings-as-errors
    flick test --project examples/wgpu --target vm --forbid-only --warnings-as-errors

# Open Pixel Bay, --glow, --lab or --counter on the native Flick VM.
wgpu *args: _wgpu-setup
    flick run --project examples/wgpu --target vm --warnings-as-errors -- {{args}}

# Render and check all three examples without opening a window.
wgpu-preview: _wgpu-setup
    flick run --project examples/wgpu --target vm --warnings-as-errors -- --offscreen | node examples/wgpu/preview.mjs

# Check cursor lighting and overlapping click waves, then encode the replay with ffmpeg.
wgpu-motion: _wgpu-setup
    flick run --project examples/wgpu --target vm --warnings-as-errors -- --motion | node examples/wgpu/motion.mjs
