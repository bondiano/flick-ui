# Native documents on the stock VM

[Русский](README.ru.md)

Flick executes the app, its `Ui.Host` and its command interpreter. The
[package](flick.toml) selects a pinned Wasm component and declares the
`vm/desktop` environment. A separate `flick-zgui` process owns the window
and its platform event loop. It receives data only. It never loads an
application image or runs a second VM.

## Start

From the repository root on macOS, with Rust 1.100.1, Git, Node 24 and just,
build the [pinned CLI](../../desktop/stock/lang.rev) and zgui once. The
released Flick 0.5.0 predates `host-document` and the constructor checks.
`just stock-setup` installs the pair locally and resolves the locked packages.
Use `FLICK_LANG` to point to a local language checkout. Missing revisions
are fetched into temporary storage. No global installation is changed.

```sh
just stock-setup
export PATH="$PWD/.flick/stock/bin:$PATH"
export FLICK_STORE="$PWD/.flick/store" FLICK_NO_CHECKOUT_STD=1
flick run --target vm --project packages/ui-desktop-window/example --deny-capability ffi
flick run --target vm --project packages/ui-desktop-window/example --entry WindowEditors
cd examples/flick-desk/desktop
flick run --target vm
```

The counter starts at 0. One click changes it to 1. In Editors, change B
and reverse the list. Its value and keyboard focus follow the keyed field.
The [Desk entry](../../examples/flick-desk/desktop/src/Desk/Window.fl)
uses the same store and command port as the external fixture. It echoes
locally. The opt-in live process remains on the external runner.

## Package contract

Add `ui-desktop-window` as a path dependency and set `target = "vm"` and
`environment = "vm/desktop"` in `[build]`. Use `Ui.Desktop.Window.run title
program` for a command-free root or `run_root title root execute` for a
mounted root with a command interpreter. Both own the root until close.
Reachable `Ui.Node.Html` construction is diagnosed at the source expression.

The loader checks the digest, signatures and grants for `plugins`, `window`,
`input`, `graphics` and `process` before main. The host picks its sibling
`flick-zgui`. An explicit absolute `FLICK_DESKTOP_BIN` supplied by the host
can select a trusted test renderer. The VM passes `--document-v1`, a fresh
attachment ID and a title without invoking a shell.

- The protocol prefixes every packet with a little-endian u32 byte count.
  A nonempty request contains a [v1 batch](../ui-desktop-wasm/README.md#ownership-and-wire-format)
  up to 1 MiB. The renderer validates the entire projection and publishes
  bindings before replying `+`. Errors start with `-`. No command starts
  before the committed frame is acknowledged.
- An empty request waits for one copied event, up to 16 KiB. The renderer
  holds 64 pending inputs, rejects the newest on overflow and drops revoked
  bindings. The component snapshots a wake version before polling and parks
  the waiting fiber on that version. Each document permits one request in flight.
- Empty replies signal window close. Scope exit revokes the root and releases
  the document. The VM also shuts the renderer down when the session ends,
  including on cancellation and component failure. Repeated close is safe.

## Check

`just stock-test` runs the compiler diagnostic and an independent protocol
peer without a display on Reference and Engine. `just stock-smoke` requires
a visible display and exercises the real zgui windows with scripted input.
Use `bash packages/ui-desktop-window/build.sh` after installing the
`wasm32-unknown-unknown` target to rebuild the component, its SHA-256 pin
and the consumer locks. The source and test CLI use the same SDK revision.
