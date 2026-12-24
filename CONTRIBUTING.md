# Contributing to flick-ui

Read [docs/architecture.md](docs/architecture.md) for the design and roadmap, [AGENTS.md](AGENTS.md) for engineering invariants and Flick conventions, and [docs/agents/validation.md](docs/agents/validation.md) for required checks.

## Prerequisites

- **Flick `0.4.0`** (`flick --version`)
- **[just](https://just.systems/)** task runner
- **Node.js `>= 24.18.0`** and **pnpm `12.21.0`** (for the JS `rt` backend)
- **Chrome or Chromium** for `just test-web`. Set `CHROME_BIN` to an installed executable for a nonstandard location.
- **Go `>= 1.23`** (for the Go backend)

Future tracks will add pinned Rust (for `desktop/`, `#1`–`#5`) and Lean 4 (for `formal/`, `#10`) toolchains when those directories are introduced.

## Setup

```sh
just setup
just ci
just doctor
just install-offline
```

`just setup` installs the locked Flick standard library (`flick install --locked` or `flick install`) and the JS runtime dependency from each package’s frozen pnpm lockfile.

The first build and test fetch the JS and Go backends pinned in the lockfile. Run `just doctor` after that first run. The recipes use `.flick/store` to isolate the release packages from development checkouts. Set `FLICK_STORE` to reuse a compatible store.

### Note on `FLICK_NO_CHECKOUT_STD`

A `flick` binary built locally from a `flick-lang` git checkout automatically loads `packages/std` from that checkout unless `FLICK_NO_CHECKOUT_STD=1` is set. If your `flick-lang` checkout moves ahead of the installed `flick 0.4.0` binary, `flick` fails with `FLICK-P043`.

The `justfile` defaults `FLICK_NO_CHECKOUT_STD=1` so builds stay pinned to the member lockfiles. To test intentionally against a matching local `flick-lang` checkout, override it:

```sh
FLICK_NO_CHECKOUT_STD=0 just ci
```

## Daily workflow

```sh
just fix        # format all Flick files in place
just check      # format check + strict compiler check (--warnings-as-errors)
just build      # compile VM and JS library artifacts
just test-vm    # run VM Engine (native), Engine (--native off) and Reference tests
just test-js    # run JS `rt` tests
just test-go    # run native Go tests
just test       # run all backends (VM + JS + Go)
just test-web   # server HTML and hydration with Chrome or Chromium
just ci         # full local CI gate
```

## Pull request checklist

- Every commit follows Conventional Commits (`<type>[scope]: <imperative summary>`).
- `just ci` passes cleanly with zero warnings and zero `test.only` cases.
- Lockfiles (`flick.lock`, `pnpm-lock.yaml`) are committed whenever dependencies change.
- Architecture docs or validation matrix rows are updated if contracts or checks change.
