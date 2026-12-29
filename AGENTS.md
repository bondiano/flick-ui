# Working on flick-ui

These instructions govern all work in `flick-ui`. Read [docs/architecture.md](docs/architecture.md) for the system contracts and roadmap including web hosts, and [docs/agents/validation.md](docs/agents/validation.md) to select checks before finishing any change.

## Start here

- Use Flick `0.5.0`. Do not guess syntax or stdlib APIs from Elm, OCaml, or F#.
  - Generate stdlib reference docs locally with `just std-docs`.
  - Inspect any diagnostic code: `flick explain <CODE>`
- Inspect `git status` and the current branch before editing. Treat unrelated local changes as someone else's work.
- Do not commit, push, publish, or merge unless explicitly asked.

## Repository map

| Area | Path | Status |
| - | - | - |
| Workspace root & scripts | `flick.toml`, `justfile` | Active |
| Portable MVU core & in-memory host (`#8`) | [`packages/ui-core/`](packages/ui-core/README.md) | Active |
| Web hosts (#17, #18) | `packages/ui-web/` | Active |
| Story / Scene / Play / Replay (`#9`) | `packages/ui-test/` | Active |
| Headless accessible `ui-kit` (`#12`) | [`packages/ui-kit/`](packages/ui-kit/README.md) | Active |
| Time travel and MCP (`#11`) | [`tools/devtools/`](tools/devtools/README.md) | Active in the dev entry |
| Typed router & forms (`#13`) | `packages/ui-router/` | Active (derived and explicit fields) |
| Reference model & Lean proofs (`#10`) | `formal/` | Active |
| Desktop VM runner, renderer & Flick Desk (`#1`–`#7`) | `desktop/`, `examples/flick-desk/` | Planned |
| Native Apple & Android targets (`#15`, `#16`) | [`targets/`](targets/README.md) | Mobile VM, simulator and emulator |
| Architecture & agent harness docs | `docs/`, `AGENTS.md`, `CONTRIBUTING.md` | Active |

## Workflow

Run checks from the repository root via `just` (which defaults `FLICK_NO_CHECKOUT_STD=1` so a compiler built from a local `flick-lang` checkout stays pinned to `flick.lock`; set `FLICK_NO_CHECKOUT_STD=0` only when co-developing against a matching local `flick-lang` checkout):

```sh
just fix       # format Flick sources (`flick fmt`)
just check     # `flick fmt --check` + `flick check --warnings-as-errors`
just build     # compile library artifacts for VM and JS
just test-vm   # VM Engine (native), Engine (--native off), and Reference
just test-js   # JavaScript target on Flick `rt` runtime (no Effect, no React)
just test-go   # Go native target
just test      # all three backends (VM + JS + Go)
just test-web  # real browser and server rendering
just ci        # lint + build + test, including contracts and web hosts
just native-contracts  # typed facts, component, recovery and packaging
just model     # Lean proofs + acceptance examples + VM and JS comparison
```

`flick run ci` invokes the equivalent workspace scripts directly (prefix `FLICK_NO_CHECKOUT_STD=1` if your `flick` binary was built from a moving `flick-lang` checkout).

## Preserve the contracts

1. **No React, no atoms.** `flick-ui` owns the `Ui.*` namespace directly and must not depend on `flick-lang`'s legacy `ui` package, React, or atoms.
2. **One portable core.** Everything under `packages/ui-core` runs on pure Flick `std` across VM, JS (`rt`), and Go. Keep platform code strictly at host boundaries.
3. **Pure `update`, pure handlers, pure `view`.** `update` returns `Next model cmd` without executing effects; event bindings map snapshots to messages synchronously; building a view tree sends no messages.
4. **Deterministic replay.** Models are never copied into message log entries; folding `update` over the recorded log from the initial snapshot must reproduce the exact Models and started commands without running effects.
5. **Lifecycle & close invariants.** Active bindings publish only after commit. Closing a root is idempotent, revokes all bindings, releases all host nodes, and drops late events returning `AllowDefault`.
6. **Independent expectations.** Assert independently justified outcomes in tests, not mere agreement between two backends. Never weaken assertions, loosen lint limits, or use `test.only` in committed code (`--forbid-only` enforces this).

## Flick 0.5.0 conventions

Each package manifest enforces strict lint settings (`--warnings-as-errors`, `short-functions = "require"`, `no-let-assert = true`, `max-function-lines = 60`, `max-nesting = 4`, `max-complexity = 10`, `max-params = 4`):

- **Provider lists (`FLICK-T141`)** — keep the default `require` and combine directly nested providers into `provide a, b { body }`.
- **Effects** — `->{}` and `->` are pure. Declare `Alloc` for `Ref.make` and `State` for reads and updates. Keep these effects at the host boundary.
- **Short functions (`FLICK-T097`)** — prefer `.field`, `(+ 1)` and `(_.field == x)`. `flick check --fix` rewrites simple cases. Numbered placeholders such as `(f _2 _1)` are optional.
- **Record fields** — `flick fmt` shortens `{ field = field }` to `{ field }`. Write `{ field = value }` when names differ.
- **Reserved words:** `kind` is a keyword in Flick; use `tag` or a domain-specific name for record fields and parameters.
- **Recursion:** mark self-recursive functions `let rec`, group mutually recursive functions in `rec { ... }`, and quantify polymorphic recursive signatures with explicit `forall` (`FLICK-T015`).
- **Exhaustiveness (`FLICK-T055`):** match every constructor of own sum types explicitly rather than using `_`.
- **Module layout:** `src/Ui/Foo.fl` declares `module Ui.Foo`; public tests live under `test/Ui/`, private companion tests as `src/Ui/Foo.test.fl`.

## Commit messages

Use Conventional Commits: `<type>[optional scope][!]: <summary>` in concise imperative English with no trailing period (e.g. `feat(ui-core): add keyed child reconciliation`, `chore(harness): add multi-target CI gate`).

## Finish and hand off

Run the required checks from [docs/agents/validation.md](docs/agents/validation.md). Report the change, affected contracts, exact commands and results, any skipped checks with reasons, and remaining risks. Never describe unrun checks as passing.
