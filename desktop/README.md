# Flick desktop hosts

Use Flick 0.5.0, Rust and Git. The VM uses a [pinned commit](runner/lang.rev)
based on 0.5.0. Preparation prefers a local `bondiano/flick-lang` checkout
at `FLICK_LANG` (default `../flick-lang`) and otherwise fetches the commit.
Run `just setup` from the repository root. Preparation extracts the pinned
VM sources without changing the source checkout. The renderer also fetches
zgui commit `6fabe3ba2758bb132260ca18dd43ec3aa05eaf9b` into `.flick/zgui`.

| Command | What it exercises |
| --- | --- |
| `just stock-setup` and `just desk-stock` | [Stock CLI](../packages/ui-desktop-window/README.md) and native Flick Desk |
| `just stock-test` and `just stock-smoke` | Protocol tests without a display and scripted native windows on both tiers |
| `just desktop-test` | [External VM](runner/README.md), queued input, shutdown, rejected frames and resource counts |
| `just desktop` | Counter window, keyboard and pointer activation |
| `just desktop Editors` | Two controlled fields, reorder and removal |
| `just desktop Triangle` | [GPU surface](renderer/GPU.md), pointer position and Clear |
| `just renderer-test` | Portable scene checks, Rust tests and a build of the Desk window |
| `just desktop-smoke` | Real windows for the four guests, scripted mailbox input and zgui document checks |
| `just desk` and `just desk-test` | [Flick Desk](../examples/flick-desk/README.md) with local data and an isolated test process |
| `just test-desktop-wasm` | [Stock VM plugin](../packages/ui-desktop-wasm/README.md) with a memory host and FFI denied |
| `just desk-perf` | [Flick Desk in a macOS window](../examples/flick-desk/README.md#window-profile), with Metal completion and display timestamps |
| `just perf` and `just ratchet` | [VM frame timings](../bench/desktop/README.md) with an 8.3 ms p99 gate |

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

[Set up the stock CLI and its renderer](../packages/ui-desktop-window/README.md).
The [Desk manifest](../examples/flick-desk/desktop/flick.toml) selects
`vm/desktop`. Its entry imports the native window package. The CLI
links the package component, checks grants and runs the application on
Engine or Reference. The component uses the optional `host-document` WIT
import. The renderer owns the OS event loop on its main thread and
acknowledges complete v1 batches. VM heap references never leave Flick.

The external runner uses an independent embedding interface, `host:desktop`.
It can also supply the explicitly enabled live provider and measure the
frame pipeline in-process. The [memory component](../packages/ui-desktop-wasm/README.md)
remains a standalone CLI fixture requiring neither a display nor a renderer.

## macOS verification notes

With the [pinned stock CLI](stock/lang.rev), `just stock-smoke` passed
all six real-window scenarios on Engine and Reference with C FFI denied.
The counter advanced once. The keyed editor kept focus and its Japanese
text across a reorder. Flick Desk kept both drafts across a session switch
and reorder, showed one echo in Alpha and preserved the draft in Beta.
The scenario sends input through the renderer after presentation and
closes each window. It uses the local session port.

The external runner used Flick 0.5.0 at
`cdc54a7aff95c688db2ad49ae2a5711d6c28968f` on an Apple M4 Max. The
window builds used the zgui revision above. The native tests and the
[frame report](../bench/desktop/README.md) cover different boundaries.

- The macOS accessibility tree exposed the Alpha, Beta, Reorder, Send
  and Stop buttons, and the Prompt text field. Keyboard input in Alpha
  and Beta produced different drafts. After Reorder and returning to
  Alpha, Send produced one local echo and cleared that field. Returning
  to Beta showed its original draft. Closing the window exited normally.
  This used the local fixture. No prompt went to a remote service.
- A separate automated paste into the focused Prompt field left it
  empty. The keyboard was using a Cyrillic layout. The zgui keymap
  checks the logical character for shortcuts. The test did not establish
  whether key translation or clipboard timing caused the failed paste.
  The scripted Editors scenario injects Japanese text into the inbox.
  It does not exercise system IME composition or VoiceOver.
- The Metal test sampled the scene before and after Clear, changed
  the pass, resized and switched devices. A native pointer check then
  found that the original listener received no bounds. The revised
  [surface listener](renderer/src/surface.rs) reads the mounted panel's
  window-relative rectangle. Repeat the [window check](renderer/GPU.md)
  when changing the adapter or upgrading zgui. Device replacement in
  the test is controlled. Live device loss and occlusion need separate
  checks on graphics hardware.
