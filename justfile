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
    flick install --locked --project packages/ui-terminal
    flick install --locked --project packages/ui-desktop-wasm/example
    flick install --locked --project tools/devtools
    flick install --locked --project formal/runner
    flick install --locked --project packages/ui-web/fixtures/go
    flick install --locked --project packages/ui-web/fixtures/go-stream
    flick install --locked --project packages/ui-web/fixtures/auto-view
    flick install --locked --project bench/web
    flick install --locked --project tools/components
    flick install --locked --project packages/ui-syntax
    flick install --locked --project {{orders_dir}}
    flick install --locked --project {{orders_dir}}/http
    flick install --locked --project {{orders_dir}}/host
    pnpm --dir packages/ui-terminal install --frozen-lockfile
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
    flick install --locked --offline --project packages/ui-terminal
    flick install --locked --offline --project packages/ui-desktop-wasm/example
    flick install --locked --offline --project tools/devtools
    flick install --locked --offline --project formal/runner
    flick install --locked --offline --project packages/ui-web/fixtures/go
    flick install --locked --offline --project packages/ui-web/fixtures/go-stream
    flick install --locked --offline --project packages/ui-web/fixtures/auto-view
    flick install --locked --offline --project bench/web
    flick install --locked --offline --project tools/components
    flick install --locked --offline --project packages/ui-syntax
    flick install --locked --offline --project {{orders_dir}}
    flick install --locked --offline --project {{orders_dir}}/http
    flick install --locked --offline --project {{orders_dir}}/host

# Check installed toolchains for VM, JS, and Go targets.
doctor:
    flick doctor --project packages/ui-core --target vm
    flick doctor --project packages/ui-core --target js
    flick doctor --project packages/ui-core --target go

# Format all Flick sources in place.
fix:
    flick fmt
    flick fmt --project tools/components
    flick fmt --project packages/ui-syntax
    flick fmt --project {{orders_dir}}
    flick fmt {{orders_dir}}/http/src {{orders_dir}}/http/test {{orders_dir}}/host/src
    flick fmt --project targets/demo
    flick fmt targets/demo/checks/test
    flick fmt targets/generator/src
    flick fmt packages/ui-web/fixtures packages/ui-core/fixtures formal/runner/src tools/devtools/src

# Verify formatting without modifying files.
fmt-check:
    flick fmt --check
    flick fmt --check --project tools/components
    flick fmt --check --project packages/ui-syntax
    flick fmt --check --project targets/demo
    flick fmt --check targets/demo/checks/test
    flick fmt --check targets/generator/src
    flick fmt --check packages/ui-web/fixtures packages/ui-core/fixtures formal/runner/src tools/devtools/src

# Format check and strict type/lint check across the workspace.
check: fmt-check orders-check
    flick check --warnings-as-errors
    flick check --project tools/components --warnings-as-errors
    flick check --project packages/ui-syntax --warnings-as-errors
    flick check --project targets/demo --warnings-as-errors
    flick check --project tools/devtools --warnings-as-errors

# Build library artifacts for targets that support library builds.
build:
    flick build --target vm --warnings-as-errors
    flick build --target js --warnings-as-errors

# Infer browser dependencies, then bundle and precompress release applications.
build-web project profile="release":
    flick build --project "{{project}}" --target js --profile "{{profile}}" --emit-ir=json --offline --warnings-as-errors
    node packages/ui-web/compiler/compile.mjs "{{project}}/dist"
    if [[ "{{profile}}" == release && "{{project}}" -ef "{{orders_dir}}" ]]; then \
      node packages/ui-web/compiler/widgets.mjs "{{project}}/dist" "{{project}}/widgets.mjs" && \
      node "{{project}}/stage.mjs"; \
    else node packages/ui-web/compiler/bundle.mjs "{{project}}" "{{profile}}"; fi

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
test-web: build test-go orders-build
    flick build --project tools/devtools --target js --warnings-as-errors
    node --test packages/ui-web/test/driver.test.mjs packages/ui-web/test/trace.test.mjs packages/ui-web/test/history.test.mjs packages/ui-web/test/lean-dom.test.mjs packages/ui-web/test/schema-client.test.mjs tools/components/*.test.mjs
    node --test packages/ui-web/test/web.test.mjs packages/ui-web/test/go-stream.test.mjs packages/ui-router/test/router.test.mjs
    # flick dev watches path dependencies, including the Go fixtures built above.
    node --test tools/devtools/test/*.test.mjs

# Exercise ANSI output, keyboard input and restoration in a pseudo-terminal.
test-terminal:
    bash packages/ui-terminal/test.sh

# Run the keyboard-driven demo on the current TTY.
terminal:
    bash packages/ui-terminal/test.sh --run

# Exercise the packaged component through both stock CLI execution tiers.
test-desktop-wasm:
    flick fmt --check packages/ui-desktop-wasm/src packages/ui-desktop-wasm/example/src desktop/runner/flick/src
    flick check --project packages/ui-desktop-wasm/example --warnings-as-errors
    node --test packages/ui-desktop-wasm/test.mjs

# Build the stock desktop CLI and its renderer side by side, outside PATH.
stock-setup:
    bash desktop/stock/setup.sh

stock-test:
    bash desktop/stock/test.sh

stock-smoke:
    bash desktop/stock/test.sh --window

desk-stock:
    PATH="$PWD/.flick/stock/bin:$PATH" flick run --target vm --project examples/flick-desk/desktop

# External headless VM. Set FLICK_LANG to a checkout containing v0.5.0.
desktop-test:
    bash desktop/runner/prepare.sh
    flick install --locked --project desktop/runner/examples
    flick fmt --check desktop/runner/examples/src bench/desktop/src
    flick build --project desktop/runner/examples --target vm --warnings-as-errors
    cargo fmt --manifest-path desktop/Cargo.toml --check
    cargo test --locked --manifest-path desktop/Cargo.toml
    node --test tools/perf/ratchet.test.mjs tools/perf/desk.test.mjs

# Compile the window, check VM scenes, and test the renderer without a display.
renderer-test:
    bash desktop/renderer/test.sh

# Render four real windows on a graphics host, then close each one.
desktop-smoke:
    bash desktop/renderer/smoke.sh

# Open an external zgui window with Counter, Editors or Triangle.
desktop module="Counter":
    bash desktop/renderer/run.sh {{quote(module)}}

# Run Desk with a scripted provider in tests or open its local demo.
desk-test:
    bash examples/flick-desk/test.sh

desk *args:
    bash examples/flick-desk/run.sh {{args}}

# Measure real Desk frames through Metal presentation on macOS.
desk-perf warmup="60" samples="600" clock="display":
    bash examples/flick-desk/profile.sh {{quote(warmup)}} {{quote(samples)}} {{quote(clock)}}

# Benchmark a headless VM. Raw samples are in bench/desktop/dist/results.json.
perf:
    bash bench/desktop/run.sh

ratchet:
    node tools/perf/ratchet.mjs

# Keep the preview tab and active roots alive across flick dev restarts.
preview *args:
    flick build -p ui-kit --target js --warnings-as-errors
    node tools/devtools/preview.mjs {{args}}

# Fresh flick dev processes and end-to-end caption edits in Chromium.
preview-perf:
    node tools/devtools/measure.mjs

# Start the inspector, MCP endpoint, isolated Orders pages and kit gallery.
dev *args: orders-build
    flick build -p ui-kit --target js --warnings-as-errors
    flick dev --project tools/devtools -- {{args}}

orders_dir := "packages/ui-web/examples/orders"

# Maintainers only. Package the freestanding guest and refresh consumer locks.
syntax-build:
    flick install --locked --project tools/components
    flick build --project tools/components --offline --warnings-as-errors
    cp tools/components/dist/component.wasm packages/ui-syntax/plugin/component.wasm
    flick install --offline --project {{orders_dir}}
    flick install --offline --project {{orders_dir}}/http
    flick install --offline --project {{orders_dir}}/host
    flick install --offline --project tools/devtools
    flick install --offline --project examples/flick-desk
    flick install --offline --project desktop/renderer/flick/example

# Inspect compiler expansion without creating any source files.
orders-expand:
    flick expand --project {{orders_dir}} {{orders_dir}}/src/Orders/Filters.fl {{orders_dir}}/src/Orders/Requests.fl {{orders_dir}}/src/Orders/LivePage.fl {{orders_dir}}/src/Orders/Table.fl {{orders_dir}}/src/Orders/LiveServer.fl

# Two independent builds. Only the client files go into the static directory.
orders-build: (build-web orders_dir)
    flick build --project {{orders_dir}}/host --target go --warnings-as-errors

# Local Go demo. An existing HTTP application can mount Orders.Routes directly.
orders: orders-build
    ./{{orders_dir}}/host/dist/flick-main

# Embed the same live route in Void with session and origin checks.
orders-void-build: orders-build
    bash {{orders_dir}}/void/build.sh

orders-void: orders-void-build
    ./{{orders_dir}}/void/dist/flick-main

orders-void-test: orders-void-build
    node --test {{orders_dir}}/void/void.test.mjs

# Check the authored modules with the compiler plugin, without building any hosts.
orders-check:
    flick fmt --check --project {{orders_dir}}
    flick fmt --check {{orders_dir}}/http/src {{orders_dir}}/http/test {{orders_dir}}/host/src
    flick check --project {{orders_dir}} --warnings-as-errors
    flick check --project {{orders_dir}}/http --warnings-as-errors
    flick check --project {{orders_dir}}/host --warnings-as-errors

# Offline scenario loop. Both suites run on virtual time.
orders-scenario:
    flick test --offline -p ui-test --target vm --native off --filter 'scheduled peers' --forbid-only --warnings-as-errors
    cd {{orders_dir}} && flick test --offline --target vm --native off --filter 'Orders scenario' --forbid-only --warnings-as-errors test/Orders/Scenario*Test.fl

# Validate each recording before generating the isolated portable witnesses.
orders-replay file="": orders-build
    node {{orders_dir}}/replay-targets.mjs {{if file == "" { "tools/devtools/fixtures/*.json" } else { quote(file) } }}

# No wall-clock gate. Smoke checks invariants on the real server and browser.
orders-bench-smoke: orders-build
    node bench/web/orders.mjs --smoke
    node --expose-gc bench/web/history.mjs --smoke

orders-bench: orders-build
    RESULTS=.flick/orders.json node bench/web/orders.mjs
    RESULTS=.flick/orders-tails.json node bench/web/orders.mjs --tails

orders-history: orders-build
    node --expose-gc bench/web/history.mjs
    node bench/web/history-authoring.mjs
    node bench/web/go-profile.mjs

# Verify v1 fixtures, keyed commits and peer admission against the Go host.
orders-wire: orders-build
    node --test --test-name-pattern='wire v1:' {{orders_dir}}/orders.test.mjs

# Print the local browser and Go observations for one interaction.
orders-trace: orders-build
    node --test --test-name-pattern='trace:' {{orders_dir}}/orders.test.mjs

# Compare the same dispatch workload with tracing off, on and sampled.
trace-bench: build
    node bench/web/trace.mjs

# Verify shared orders, revocation and foreground recovery across isolated browsers.
orders-sharing: orders-build
    node --test --test-name-pattern='sharing:|screen:' {{orders_dir}}/orders.test.mjs

# Exercise the pure components, the HTTP adapter and the browser together.
orders-test: orders-check orders-build
    flick test --project {{orders_dir}} --target vm --forbid-only --warnings-as-errors
    flick test --project {{orders_dir}} --target js --forbid-only --warnings-as-errors
    flick test --project {{orders_dir}} --target go --forbid-only --warnings-as-errors
    flick test --project {{orders_dir}}/http --target go --forbid-only --warnings-as-errors
    node --test {{orders_dir}}/orders.test.mjs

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
e2e-js: test-js test-web test-terminal

# Report module sizes and complete release payloads including the JS runtime.
bundle-size: build orders-build
    just build-web bench/web
    flick build -p ui-kit --profile release --target js --warnings-as-errors --out-dir "$PWD/.flick/release-kit"
    flick build -p ui-web --profile release --target js --warnings-as-errors --out-dir "$PWD/.flick/release-web"
    node scripts/bundle-size.mjs
    node tools/components/size.mjs

# Full local and CI gate. Formal checks have their own toolchain.
ci: check build test contracts test-web test-terminal test-desktop-wasm orders-test orders-bench-smoke native-demo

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
