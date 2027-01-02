# Flick desktop hosts

Use Flick 0.5.0, Rust, Git and a local checkout of `bondiano/flick-lang`
containing its v0.5.0 tag. The default checkout is `../flick-lang`.
To use a different checkout set `FLICK_LANG` to its absolute path.
Run `just setup` from the repository root. Preparation extracts the pinned
VM sources without changing the source checkout. The renderer also fetches
zgui commit `6fabe3ba2758bb132260ca18dd43ec3aa05eaf9b` into `.flick/zgui`.

| Command | What it exercises |
| --- | --- |
| `just desktop-test` | [External VM](runner/README.md), queued input, shutdown, rejected frames and resource counts |
| `just desktop` | Counter window, keyboard and pointer activation |
| `just desktop Editors` | Two controlled fields, reorder and removal |
| `just desktop Triangle` | [GPU surface](renderer/GPU.md), pointer position and Clear |
| `just renderer-test` | Portable scene checks, Rust tests and a build of the Desk window |
| `just desktop-smoke` | Real windows for the four guests, scripted mailbox input and zgui document checks |
| `just desk` and `just desk-test` | [Flick Desk](../examples/flick-desk/README.md) with local data and an isolated test process |
| `just test-desktop-wasm` | [Stock VM plugin](../packages/ui-desktop-wasm/README.md) with a memory host and FFI denied |
| `just perf` and `just ratchet` | [VM frame timings](../bench/desktop/README.md) in report mode |

## Window ownership

The VM thread owns the model, callbacks and command interpreter. The window
thread owns zgui, wgpu and every edit control. The worker suspends on a
copied pre-order frame. The receiver checks the whole frame and publishes
its tree before acknowledging it. Input handlers look up the current
binding by node ID. The bounded mailbox rejects stale IDs, preserves FIFO
order and wakes the worker on shutdown even with a full queue.

The renderer keys children by attachment-local node ID. A changed label or
reordered sibling leaves the editing model, caret and composition with
the same field. An acknowledgement behind several keystrokes uses the
latest queued draft for presentation until the VM catches up. Enter on a
field with a submit handler produces a submit, otherwise key handlers
receive the standard key name. Buttons use zgui's keyboard activation.
Native defaults cannot wait on a worker callback. This profile does not
implement synchronous cancellation of arbitrary native defaults. Use
ordinary controls and explicit command handlers. Image nodes show alt
text and link activation is delivered to the application. Browser-only
HTML, unknown events and invalid scenes reject the frame.

A frame acknowledgement confirms publication to the renderer. The GPU
may present the pixels later. The renderer tests and offscreen pixel
checks cannot establish screen-reader behavior. On macOS, check the
button label and role with VoiceOver, compose text in B, reorder the list,
remove and re-add B, and verify focus, marked text and stale-input
rejection separately. Close the window while the VM is idle and while
Desk is receiving output.

## Stock VM boundary for #3

Reproduce the two paths from the repository root after setup.

```sh
flick run --target vm --project packages/ui-desktop-wasm/example --deny-capability ffi
flick run --target vm --project desktop/runner/examples --entry Counter --deny-capability ffi
flick run --target vm --project desktop/runner/examples --entry Counter --deny-capability ffi --vm-tier reference
```

The packaged component applies the counter to its memory document. With
the external runner's UI, the stock 0.5.0 Engine reports FLICK-P012 for
a foreign operation. Reference reports an unbound `host:desktop.commit`.
The [VM plugin WIT](https://github.com/bondiano/flick-lang/blob/v0.5.0/flick-plugin/wit/vm/vm-plugin.wit#L122-L173)
provides input and redraw for an existing window. No operation creates
a native document or transmits a tree. The client profile omits plugins.

A generic document service in the runtime would need a versioned open
operation returning an attachment handle, a transactional commit of the
[v1 batch](../packages/ui-desktop-wasm/README.md), a cancellable wait for
copied input and idempotent close. Check window and input capabilities at
link time, dispatch window operations on the main thread and reject stale
attachment generations. Close must wake waiters even under back pressure.
Neither Flick callbacks nor device pointers cross the component boundary.
Until that service is available, the external runner supplies the native
window. No compiler checkout is patched by these commands.
