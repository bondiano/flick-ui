# GPU surfaces in the desktop renderer

[Ui.Gpu.surface](flick/src/Ui/Gpu.fl) describes an embedded panel in the
same zgui window as ordinary labels and controls. The [example](flick/example/src/Triangle.fl)
uses the external VM runner. The window owner needs a native graphics adapter,
a display and input. Flick code has no access to the GPU or to native pointers.
The package is VM-only. Select `G.Zgui` for this renderer. A host without
surfaces passes `G.Unsupported name` and gets a typed error at construction.
This selection is explicit. The stock CLI cannot provide the external
runner's `host:desktop` imports.

## Put a surface inside a layout

A standalone `ui` expression starting with `stack` or `row` builds an
ordinary `Ui.Node` tree. Import `Ui.Node` and `Ui.Syntax exposing (plugin ui)`.
Handle the result of `G.surface G.Zgui scene Place` in the pure view, give
the accepted node a key and bind it to a local name. The example uses
the following layout.

```flick
ui {
  stack
    text "Click to place the apex"
    node panel
    button { on_click = Clear } (text "Clear")
}
```

A `node` leaf takes one identifier. The compiler checks the inserted
value against the surrounding message type. Use a component for `bind`
and `ref`. Server pages still start with a server declaration. This
lowering adds no GPU operations to the syntax plugin or the core.

## Run from the repository root

Use Flick 0.5.0, Rust and the pinned zgui checkout. Set `FLICK_LANG` to a
local flick-lang checkout containing v0.5.0 (default `../flick-lang`).

```sh
bash desktop/renderer/prepare.sh
flick build --project desktop/renderer/flick/example --target vm
cargo run --locked --manifest-path desktop/renderer/Cargo.toml -- \
  desktop/renderer/flick/example/dist/library.fvm Triangle
```

The first frame shows a caption, a triangle on a dark background and a Clear
button. A primary pointer press inside the surface sets the apex. Clear
leaves the background and controls in place. Pressing the surface again
restores the triangle. Resize the window and move between displays with
different scale factors. The apex should stay at the same relative position.

## From scene data to a frame

1. The [Flick encoder](flick/src/Ui/Gpu.fl) puts one `data-gpu-scene` value
   on a leaf stack. Its grammar is `v1 (flat|invert) clear (x0 y0 x1 y1 x2 y2 rgb)*`.
   Coordinates are integers in 0…1000 relative to the top left. Packed RGB
   colours use decimal integers in 0…16777215. The limit is 1,024 triangles
   and 40 KiB. No shader text from an application is evaluated.
2. [Tree staging](src/lib.rs) calls [surface validation](src/surface.rs)
   before acknowledging the snapshot. Invalid versions, passes, coordinates
   and malformed records reject the batch. The last accepted scene is local
   to its keyed renderer. Equal scenes never invalidate it. Removing the
   keyed element drops its effect and zgui renderer, including GPU resources.
3. [The zgui callback](src/surface.rs) clears an RGBA8 target and, when there
   is geometry, writes one vertex buffer and issues one triangle-list draw in
   the same render pass. [WGSL](src/surface.wgsl) maps the panel coordinates
   to clip space and either preserves or inverts the fill. Each render submits
   one command buffer. No readback occurs during presentation. Each invalidation
   builds a pipeline and buffer on the supplied device. Device IDs can repeat
   across instances. Reusing an old buffer would require a device generation
   from the host. This favors correctness over animated scene throughput.
4. zgui owns the texture, clipping, placement and visibility. Its
   [on-demand producer](https://github.com/zortax/zgui/blob/6fabe3ba2758bb132260ca18dd43ec3aa05eaf9b/crates/zgui-wgpu/src/lib.rs#L990-L1046)
   redraws after invalidation, resize or device replacement. The renderer
   requests no animation frames. The pointer listener uses the last painted
   window-relative bounds and scale of the element's `NodeRef`, then sends
   one copied `input` snapshot to the current binding. The native dispatcher
   in this zgui revision leaves the event's own bounds empty. The pure decoder passes a typed `Point` to the application.
   Malformed or out-of-range events produce no message.

## Separate checks

```sh
flick test --project desktop/renderer/flick --target vm --forbid-only
cargo test --locked --manifest-path desktop/renderer/Cargo.toml surface::
cargo test --locked --manifest-path desktop/renderer/Cargo.toml \
  pixels_and_device_replacement -- --ignored --nocapture
```

[The Flick suite](flick/test/Ui/GpuTest.fl) exercises moves by key, removal,
fresh binding IDs, replay and repeated close entirely in memory. The
[Rust suite](src/surface/tests.rs) checks bounded decoding and coordinate
conversion. Its explicit native adapter test prints the adapter, samples
foreground and background on two device instances, changes the pass and
checks the former foreground pixel after Clear. This exercises the device
replacement path without inducing a hardware fault. It cannot certify OS
window presentation, idle wakeups, occlusion or clipping. Check those in a
live window separately.

The Triangle scenario in `just desktop-smoke` waits for the initial draw,
posts Clear from a background worker, and checks that the cleared surface
stays idle. It then projects an input one quarter across and halfway down
the actual bound panel. The payload must be `250 500` and one new draw must
restore the geometry. To check OS input separately, press Clear and click
the empty upper left quadrant. The new apex should be at the pointer.
