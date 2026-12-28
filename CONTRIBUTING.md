# Contributing to flick-ui

Read [docs/architecture.md](docs/architecture.md) for the design and roadmap, [AGENTS.md](AGENTS.md) for engineering invariants and Flick conventions, and [docs/agents/validation.md](docs/agents/validation.md) for required checks.

## Prerequisites

- **[Flick `0.5.0`](https://github.com/bondiano/flick-lang/releases/tag/v0.5.0)** (`flick --version`)
- **[just](https://just.systems/)** task runner
- **Node.js `>= 24.18.0`** and **pnpm `12.21.0`** (for the JS `rt` backend)
- **Chrome or Chromium** for `just test-web`. To use Chrome Headless Shell locally,
  link its executable at `.flick/bin/chrome-headless-shell`. An explicit
  `CHROME_BIN` takes precedence over that link and the system browser.
- **Go `>= 1.23`** (for the Go backend)
- **Lean 4** via elan for `just model`. See the [toolchain pin](formal/lean-toolchain) and [formal checks](docs/formal/README.md).

## Setup

The `just` recipes look in `.flick/bin/` before the system `PATH`. To keep
another Flick version installed globally, unpack the release for your platform
into that directory. For direct CLI commands in the same shell, run
`export PATH="$PWD/.flick/bin:$PATH"` from the repository root.

```sh
just setup
just ci
just doctor
just install-offline
```

`just setup` checks the Flick locks of all five workspace packages, DevTools, the formal runner and both
Go fixtures. It installs the JS runtime from each package's frozen pnpm lockfile. The DevTools test project also installs Playwright and axe-core for the browser checks.

Flick fetches each pinned backend on first use. Run `just doctor` after
the first `just ci`. The recipes use `.flick/store` to isolate the release
packages from development checkouts. Set `FLICK_STORE` to reuse a compatible store.

### Note on `FLICK_NO_CHECKOUT_STD`

A `flick` binary built locally from a `flick-lang` git checkout automatically loads `packages/std` from that checkout unless `FLICK_NO_CHECKOUT_STD=1` is set. A mismatch between that library and the compiler can cause `FLICK-P043`.

The `justfile` defaults `FLICK_NO_CHECKOUT_STD=1` so builds stay pinned to the member lockfiles. To test intentionally against a matching local `flick-lang` checkout, override it:

```sh
FLICK_NO_CHECKOUT_STD=0 just ci
```

## Daily workflow

```sh
just dev        # counter, MCP and headless gallery on 127.0.0.1:4174
just bundle-size # release checks for DevTools isolation and select size
just fix        # format all Flick files in place
just check      # format check + strict compiler check (--warnings-as-errors)
just build      # compile VM and JS library artifacts
just test-vm    # run VM Engine (native), Engine (--native off) and Reference tests
just test-js    # run JS `rt` tests
just test-go    # run native Go tests
just test       # run all backends (VM + JS + Go)
just test-web   # server HTML and hydration with Chrome or Chromium
just ci         # workspace, contract and browser checks
just model      # Lean build, acceptance examples, VM and JS differential tests
```

## Pull request checklist

- Every commit follows Conventional Commits (`<type>[scope]: <imperative summary>`).
- `just ci` passes cleanly with zero warnings and zero `test.only` cases.
- Lockfiles (`flick.lock`, `pnpm-lock.yaml`) are committed whenever dependencies change.
- Architecture docs or validation matrix rows are updated if contracts or checks change.
