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

## Window boundary

Run `flick run --target vm --deny-capability ffi -- window` in the example.
The standard VM reports `none`. [The pinned WIT](https://github.com/bondiano/flick-lang/blob/v0.5.0/flick-plugin/wit/vm/vm-plugin.wit#L122-L173)
can inspect and wake an existing window. No import creates a zgui document
or submits its tree. Even opening a VM graphics window in Flick would leave
that missing operation. The standard client runtime omits VM plugins.

For stock CLI window integration, a VM host service would need to own the
main-thread window, return a session-scoped document handle, atomically
apply a validated v1 batch, report copied events with a versioned wait
and support idempotent close. Deny imports before main when window or input
is denied. Drop handles on cancellation, trap and session exit. No native
pointer should cross WIT. Use the separate desktop renderer for window tests.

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
FLICK_TEST_TRAP=1 node --test packages/ui-desktop-wasm/test.mjs
```

The test-only component traps on commit. It stays in the Cargo target
directory. Tests check that the CLI reports the trap before any frame is
published. Guest counters cannot be inspected after the VM aborts.
