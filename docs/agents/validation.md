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
| `packages/ui-core` MVU core (`Ui.Core`, `Ui.Log`, `Ui.Node`) | `just check`, `just build`, `just test` (VM Engine native, Engine `--native off`, Reference, JS `rt`, Go). Verify pure `update`, exhaustive constructors, and deterministic log replay. |
| `packages/ui-core` host operations & lifecycle (`Ui.Host`) | `just check`, `just test`. Cover mount without messages, minimal hole/text mutations, unknown/revoked binding rejection (`AllowDefault`), idempotent close, and zero leaked nodes/bindings. Verify keyed moves preserve node and binding IDs, changed handlers take effect, and removed rows receive fresh IDs on reinsertion. |
| Child programs and instance scopes (`Ui.Component`, `Ui.Host`) | `just ci`. Verify independent Models, structured paths, moves and prop changes, fresh lifetimes after removal, exactly-once cleanup, revoked events, mapped outputs in one commit, and replay of child and parent commands. |
| Web rendering, snapshots, hydration (`packages/ui-web`) | `just ci` including `just test-web`. Exercise DOM identity, controlled inputs, event revocation, per-root recovery, safe markup and differential renders. Verify the same literal HTML on VM, JS and Go. Hydrate both Go roots, disconnect a live Go HTTP subscription and verify isolated Fetch response lifetimes. |
| Typed routes, loaders and forms (`packages/ui-router`) | `just ci` including `just test-web`. Exercise typed Conduit URLs, SSR with no duplicate load, stale responses, history navigation, route teardown and form validation with server errors and ARIA. |
| Workspace manifests, lockfiles, `justfile`, CI (`flick.toml`, `package.json`, `.github/`) | `just doctor`, `just ci`. Verify locked/offline behavior where changed and confirm no React or Effect-adapter dependencies entered `packages/ui-core`. |
| Documentation & agent harness only (`AGENTS.md`, `CONTRIBUTING.md`, `README.md`, `docs/`) | Verify every referenced file path, module name, and command against the checkout; run `git diff --check`. |

## Planned gates (activate as each track lands)

| Track / Issue | Checks to wire when the track starts |
| - | - |
| `#8` (U2) Full MVU core (commands, policies, subscriptions, stores) | Cross-target conformance across VM (3 tiers), JS `rt`, and Go; policy reentry/overflow/close tests (`exhaust`, `latest`, `queue n`, `concurrent n`); negative type-check fixtures for missing store providers; checked-facts golden snapshot. |
| `#9` (U5) Story, Scene, Play & Replay (`packages/ui-test`) | Story/Scene/Play suites on VM and JS; failing-expectation diagnostic checks naming both commands and instance path; replay fixture verifying zero effects run. |
| `#10` (U12) Formal model & Lean proofs (`formal/`) | Reference model execution against all acceptance examples and lifecycle transitions; `lake build --wfail` proving all 4 theorems with zero `sorry`; differential tests comparing model, JS, and VM. |
| `#12` (U8) Headless accessible `ui-kit` (`packages/ui-kit`) | Scene tests for WAI-ARIA keyboard, focus, and ARIA attributes; Playwright accessibility scan with zero violations; bundle-size ratchet for single-widget usage. |
| `#13` (U9) Automatic form generation and consumer switch | Verify `deriving Form` with the same validation, command and ARIA checks as explicit fields on plain `rt`. Run the migrated Conduit client. |
| `#11` (U7) Devtools & MCP | Time-travel & resume verification in `flick dev`; MCP loopback checks (refusing `Origin` header, dispatch disabled by default); release bundle-size check confirming zero dev payload. |
| `#1`–`#7` Desktop VM host, zgui renderer, Wasm plugin & Flick Desk | `cargo test` on `desktop/`, headless mailbox/overflow/close-while-parked fixtures, real-window counter & IME/accessibility smoke checks on macOS, 120 fps (`p99 <= 8.3 ms`) frame-time benchmarks in `just perf`. |
| [#28](https://github.com/bondiano/flick-ui/issues/28) `Gpu.surface` on the desktop VM | Run the [triangle example](../../README.md#drawing-inside-a-desktop-view) in a zgui window. Check known pixels offscreen before and after Clear. Verify clipping and pointer coordinates across resize, scaling and scrolling. Replay without GPU effects. Check that unrelated updates leave the surface idle. Cover keyed moves, device recovery, cleanup and diagnostics on unsupported hosts. |
| `#15`–`#16` Native Apple (SwiftUI) & Android (Compose) | Use-site diagnostics rejecting reachable `Web` constructs; generated Swift/Kotlin compilation against fake model; ABI/JNI bridge single-cleanup and snapshot tests; simulator/emulator acceptance checks. |

## Independent expectations

- Assert observable contract invariants directly (rendered text, exact host mutation counts, binding counts, log entries, replayed Models/commands, exit/error values).
- Never accept snapshot or expectation changes mechanically without verifying the contract reason.
- Keep `test.only` out of committed code; all CI and `just` test recipes run with `--forbid-only`.
