# Desktop VM component

[Русский](README.ru.md)

Flick 0.5.0, runtime `dev` with VM plugins, capabilities `plugins`, `input` and
`window`. The shipped component works with FFI disabled. It renders to **memory**.
Each printed label is read back from Wasm. The counter, handlers and updates
stay in Flick. No external runner, Rust toolchain or GPU is needed to run it.

From this directory, with the locked standard library in the Flick store:

```sh
cd example
flick run --target vm --deny-capability ffi
flick build --target vm
flick run --target vm dist/main.fvm --vm-tier reference --deny-capability ffi
flick run --target vm dist/main.fvm --vm-tier engine --native off --deny-capability ffi
```

Each run prints 0, 1, 2 and zero live nodes, bindings, queued events and
waiters after one close. Pass `-- wake`, `-- stop`, `-- cancel`, `-- burst` or
`-- malformed` to exercise a specific failure or scheduling path.
`node --test test.mjs` from this package runs the stock CLI, including negative
capability and signature checks in isolated fixtures.

## Ownership and wire format

Use `Ui.Desktop.Wasm.with_root` with a command-free program. A session owns
one component instance, with one active attachment and one waiting consumer.
The callback gets the opaque attachment only after the first commit succeeds.
Use `bindings`, `offer` and `step` on its owner. `step` suspends on the VM's
versioned host task until a copied input or close. Cancellation releases the
waiter. Scope exit revokes the Flick root independently of guest cleanup.

- A frame replaces the committed projection. Every field is encoded as its
  decimal UTF-8 byte length, a colon and the value. Order is v1, attachment,
  node count, then preorder rows of id, parent (-1 at root), tag, text,
  attribute count and pairs, event count and (kind, binding) pairs.
  The memory host retains text, node identities and live subscriptions.
  Malformed or oversized frames (>1 MiB) close that attachment.
- Input is five tab-separated UTF-8 fields (v1, attachment, binding, kind,
  remaining payload including any tabs), at most 16 KiB. No model or closure
  crosses the ABI. Revoked and wrong-kind events are rejected. The FIFO holds
  32 events and rejects the newest on overflow. Close bypasses the queue,
  drops pending input and wakes the reader with empty bytes.
- The raw module is the ABI layer. Adapter tests alone use numeric fixture IDs.

## Native window

This component renders to memory. The [window package](../ui-desktop-window/README.md)
uses the same v1 encoding with the pinned stock VM's `host-document` interface.
It requires a separate renderer and additional capabilities. The memory
example's `-- window` probe checks for an existing VM graphics window via
the older `host-window` interface and reports `none` when run on its own.

## Rebuild

From the repository root with Node, Flick, Rust 1.100.1 and its
`wasm32-unknown-unknown` target. Set `FLICK_LANG` to a checkout containing
the v0.5.0 commit (default `../flick-lang`). The script extracts the pinned
SDK, compiles the guest and component encoder, updates SHA-256 metadata and
refreshes both lockfiles. Review the binary and lock changes together.

```sh
bash packages/ui-desktop-wasm/build.sh
cargo test --locked --manifest-path packages/ui-desktop-wasm/adapter/Cargo.toml
bash packages/ui-desktop-wasm/build.sh --trap-fixture
PATH="$PWD/.flick/stock/bin:$PATH" FLICK_TEST_TRAP=1 node --test packages/ui-desktop-wasm/test.mjs
```

The test-only component stays in the Cargo target directory. Run the
failure tests with the CLI from the [pinned VM revision](../../desktop/stock/lang.rev).
The original 0.5.0 release skips Flick finalizers on a plugin fault.

The fixture runs the same image on Reference and Engine with FFI denied.
One case appends an invalid field after a binding in the first frame.
The other traps inside Wasm on commit. Neither reaches the application
callback. A test observer counts `Ui.Host.on_close` and reads the root
after its deferred close. It expects one release, zero nodes and zero
bindings. This observer is independent of the failed component.

For plugin images, `FLICK_MEMORY=run.json` records `teardown.heap_objects`
after the VM releases its outcome and `teardown.native_handles` from the
native host table after scope cleanup. Both counts must be zero. A second
plugin error during cleanup preserves the original error and leaves the
remaining finalizers the unused part of the VM's cleanup budget.
