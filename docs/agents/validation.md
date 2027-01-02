# Validation matrix for flick-ui

Use this matrix with [AGENTS.md](../../AGENTS.md) and [docs/architecture.md](../architecture.md).

## Rules

1. Identify every contract affected by the change and run every matching row below.
2. Run the smallest targeted test while iterating (`flick test --target vm --filter <text>`), then run the full affected matrix before handing off.
3. All executable Flick changes must pass `just ci` (format, strict warnings-as-errors check, VM/JS build, and tests on all VM tiers, JS `rt`, and Go) before handoff.
4. Never claim an unrun check passed. If a required tool or platform is missing, report the exact check and blocker explicitly.

Commands run from the repository root. `just` exports `FLICK_NO_CHECKOUT_STD=1` by default so `flick` resolves `std` from `flick.lock` instead of an unrelated local `flick-lang` checkout.

## Active checks (current workspace)

| Changed behavior | Required checks |
| - | - |
| Component, port, page and command syntax (`packages/ui-syntax`, `tools/components`) | After changing the Flick plugin, run `just syntax-build` and include the Wasm and updated consumer locks. `just ci` checks expansion, diagnostics at authored spans, the orders example and browser behavior. `just bundle-size` compares the two handler forms. |
| Live placement and transport (`Ui.Page`, `Ui.Live`, orders) | `just ci` includes `just orders-test` with a fake duplex, real Go sockets and Chromium. Check queue bounds, takeover, teardown, committed ACKs, public assets, row identity, reconnect and restart. Run `just model` for lifecycle changes and `just orders-void-test` for the pinned Void integration, including origin checks, lost acknowledgements and revocation. |
| [Public projections](../../packages/ui-web/examples/orders/WIRE.ru.md) | `just orders-wire` checks JSON compatibility, same-key moves and handler replacement, atomic rejection, byte budgets and a real Go peer. The suite also runs in `just ci`. |
| [Screen lifetimes](../../packages/ui-core/lifetimes.md) and [shared Orders](../../packages/ui-web/examples/orders/SHARING.ru.md) | Run `just orders-scenario`, `just orders-sharing`, `just orders-void-test`, `just ci` and `just model`. Verify generation fences, restoration, both uncertain-write boundaries, two readers, a denied peer, queued revocation and cleanup totals. |
| [Regression export](../../tools/devtools/ORDERS.md), [history](../../packages/ui-core/retention.md) and [Orders measurements](../../bench/web/orders.md) | Run `just orders-replay`, `just ci`, `just bundle-size` and `just model`. For measurement changes repeat `just orders-bench` and `just orders-history`. Keep callback rejection, bounded queues, one write and resource cleanup as hard assertions. Record environment and sample counts separately for each platform. |
| [Scenarios](../../packages/ui-web/examples/orders/SCENARIO.ru.md) and [host tracing](../../packages/ui-web/trace.md) | Use `just orders-scenario` for offline virtual time, `just orders-trace` for browser and server correlation, `just trace-bench` for relative overhead and `just bundle-size` for the release graph. Run `just ci` and `just orders-void-test` to check both loss boundaries. |
| [Local refs](../../packages/ui-web/local.md) and [preserved DOM widgets](../../packages/ui-web/widgets.md) | Run `just ci` including `just contracts`, `just test-web` and `just orders-test`, then `just bundle-size`. Check typed ownership, committed focus, stale completion, trusted activation, observer teardown and private event isolation. |
| Typed widgets | Run `just ci`, `just contracts` and `just bundle-size`. Check the application registry against release IR, source errors, Scene and replay, SSR and hydration, stale emissions, failed mounts and zero live resources after close. |
| Orders recovery and asynchronous commands | `just ci` includes `just orders-test` and the browser driver tests. Check distinct counts for requests, starts, service calls and committed writes. Cover late completion, cleanup, restart, a missing receipt and a lagging projection. |
| [Portable layout](../../packages/ui-web/layout.md) | Run `just ci`, `just bundle-size` and `just wgpu-check`. Compare constructor and plugin output, independently scoped roots, geometry before and after adoption, focus and selection after reorder, and native hit regions. |
| `packages/ui-core` MVU core (`Ui.Core`, `Ui.Log`, `Ui.Node`) | `just check`, `just build`, `just test` (VM Engine native, Engine `--native off`, Reference, JS `rt`, Go). Verify pure `update`, exhaustive constructors, and deterministic log replay. |
| `packages/ui-core` host operations & lifecycle (`Ui.Host`) | `just check`, `just test`. Cover mount without messages, minimal hole/text mutations, unknown/revoked binding rejection (`AllowDefault`), idempotent close, and zero leaked nodes/bindings. Verify keyed moves preserve node and binding IDs, changed handlers take effect, and removed rows receive fresh IDs on reinsertion. |
| Child programs and instance scopes (`Ui.Component`, `Ui.Host`) | `just ci`. Verify independent Models, structured paths, moves and prop changes, fresh lifetimes after removal, exactly-once cleanup, revoked events, mapped outputs in one commit, and replay of child and parent commands. |
| [Simple controls](../../packages/ui-core/small-apps.md) and [typed slots](../../packages/ui-core/slots.md) | `just ci` covers missing and incomplete context, wrong props and outputs, nested projections, keyed focus, IME, replay and the editor paths in DevTools. Run `just bundle-size` for release imports and `just model` for changes to modeled semantics. |
| Managed roots, trees, stores and query cache (#8) | `just ci` covers policy bounds, cancellation, reentry, nested lifetimes, failed attachment, fallback isolation and store projections. `just contracts` checks the missing provider and exported facts in both build profiles. `just bundle-size` reports emitted JS sizes. |
| Story, Scene, Play and Replay (#9) | `just ci` runs the browser-free package on all targets. Verify diagnostics name the path and commands, a real clock-driven callback runs once, and replay checks command starts without running effects. |
| Formal model and differential tests (#10) | `just model` includes `just lean` with warnings as errors, the acceptance and lifecycle examples, generated VM and JS comparisons and a seeded failure with a minimal witness. Run it after changes to modeled semantics or the runner. |
| Web rendering, snapshots, hydration (`packages/ui-web`) | `just ci` including `just test-web`. Exercise DOM identity, controlled inputs, event revocation, per-root recovery, safe markup and differential renders. Verify the same literal HTML on VM, JS and Go. Hydrate both Go roots, disconnect a live Go HTTP subscription and verify isolated Fetch response lifetimes. |
| Typed routes, loaders and forms (`packages/ui-router`) | `just ci` including `just test-web`. Exercise typed Conduit URLs, SSR with no duplicate load, stale responses, history navigation, route teardown and validation of derived and explicit forms with server errors, ARIA and typed submissions on plain `rt`. |
| Headless components (#12) | `just ci` covers Scene keyboard, focus order, typeahead and ARIA plus Playwright with axe on all 15 examples, including open overlays. `just bundle-size` limits the select-only release graph to 9216 gzip bytes excluding shared runtime and std. |
| Native wgpu host and shader DSL | `just wgpu-check` checks both VM-only projects. `just wgpu-preview` checks GPU readback of ordinary nodes, dynamic shader parameters and selected buttons. `just wgpu-motion` verifies reflection, constructive and destructive interference, displacement of text and background stripes within a stationary button, the pointer glow, overlapping clicks and return to idle. Use `just wgpu --glow` for window interaction. Run `just ci` for the portable host snapshot. |
| Native mobile targets (#15, #16) | `just ci`, `just native-contracts`, `just native-host`, `just apple suite` on macOS, `just android test` with KVM or Apple Silicon. See the [toolchain and scope](../../targets/README.md). Record simulator and emulator evidence separately from host traces. |
| Time travel and MCP (#11) | `just ci` runs the real `flick dev` entry, command chains, historical state, pause/resume and child dispatch. Verify loopback binding, Origin rejection and disabled dispatch. [Orders debugging](../../tools/devtools/ORDERS.md) adds isolated hosts, scoped pairing, history, expiry, loss, lifecycle evidence and permission checks. `just bundle-size` checks the release import graphs for development code. |
| Workspace manifests, lockfiles, `justfile`, CI (`flick.toml`, `package.json`, `.github/`) | `just doctor`, `just ci`. Verify locked/offline behavior where changed and confirm no React or Effect-adapter dependencies entered `packages/ui-core`. |
| Documentation & agent harness only (`AGENTS.md`, `CONTRIBUTING.md`, `README.md`, `docs/`) | Verify every referenced file path, module name, and command against the checkout; run `git diff --check`. |

## Additional host checks

| Track / Issue | Checks |
| - | - |
| #46 Preview | `just test-web` exercises real compiler restarts, errors, focus, selection, independent owners and held commands. Run `just bundle-size` and `just preview-perf`. |
| #19 Terminal | `just test-terminal` in CI runs screen expectations, a real PTY and cleanup checks. Run `just e2e-js` for the whole JS path. |
| #2, #3, #5 Desktop VM | `just test-desktop-wasm` uses both stock VM tiers. `just desktop-test` covers the external runner. Run `just stock-setup`, `just stock-test` and, with a display, `just stock-smoke`. See [the CLI boundary and trap test](../../packages/ui-desktop-wasm/README.md). |
| #4, #6, #7 Window and Desk | `just renderer-test`, `just desk-test` and the [macOS window checks](../../desktop/README.md#window-ownership). Live provider tests require a separate opt-in. |
| #1 Frame budget | `just perf` records raw timings and allocations. `just ratchet` enforces 8.3 ms p99 for list, widgets and stream. Run `node --test tools/perf/ratchet.test.mjs` and preserve three independent release reports when updating the baseline. |
| [#28](https://github.com/bondiano/flick-ui/issues/28) `Gpu.surface` on the desktop VM | Run the [triangle example](../../README.md#drawing-inside-a-desktop-view) in a zgui window. Check known pixels offscreen before and after Clear. Verify clipping and pointer coordinates across resize, scaling and scrolling. Replay without GPU effects. Check that unrelated updates leave the surface idle. Cover keyed moves, device recovery, cleanup and diagnostics on unsupported hosts. |

## Independent expectations

- Assert observable contract invariants directly (rendered text, exact host mutation counts, binding counts, log entries, replayed Models/commands, exit/error values).
- Never accept snapshot or expectation changes mechanically without verifying the contract reason.
- Keep `test.only` out of committed code; all CI and `just` test recipes run with `--forbid-only`.
