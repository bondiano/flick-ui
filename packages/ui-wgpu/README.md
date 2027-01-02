# Ui.Wgpu

A desktop host for Flick 0.5.0 on the native VM. It runs a regular `Ui.Core.Program`,
reads the committed tree from `Ui.Host`, and renders the whole window with wgpu.
The package lives outside the portable workspace because it imports `Vm.Graphics`,
`Vm.Window` and `Vm.Input`. The core has no graphics dependency.

The [portable layout guide](../ui-web/layout.md) describes the shared
row and stack hints, fixed widths, cross alignment and wrapping behavior.

## Try it

Run from the repository root with a graphics-capable VM (`dev` or `client`).
The examples use the default `dev` runtime. Escape closes the window.

| Command | What it exercises |
| --- | --- |
| `just wgpu --counter` | [Portable counter](../../examples/wgpu/src/App/Counter.fl) with ordinary text, a controlled input and three buttons. Edit the label, then increment, decrement or reset the count. |
| `just wgpu --lab` | [Wave Lab](../../examples/wgpu/src/App/Lab.fl) with a shader written in Flick. Change the frequency with + and −. |
| `just wgpu --glow` | [Aurora](../../examples/wgpu/src/App/Glow.fl). Move the pointer to light the nearby rim. Click to toggle the label and watch waves bend its strokes and the lines behind them. Click at different points to see reflections and interference. |
| `just wgpu` | [Pixel Bay](../../examples/wgpu/src/App/Picker.fl) with a hand-written landscape shader. Click a button or use the arrow keys or Space. |
| `just wgpu-check` | Formatting, strict checks and VM tests of the host and examples. Works without a GPU. |
| `just wgpu-preview` | Dispatch clicks, render six frames to textures, check pixels and write PNGs to `examples/wgpu/dist/`. Requires a GPU adapter and Node.js 24. |
| `just wgpu-motion` | Check reflection, interference and refraction on isolated GPU frames. Record two single clicks and two bursts in eight seconds at 48 fps. Write `glow.gif`, `glow.mp4` and five PNGs including `interference.png` in the same directory. Requires a GPU adapter, Node.js and FFmpeg with libx264. |

## Mount a program

Use the [example manifest](../../examples/wgpu/flick.toml) with paths relative to your
project. Select `vm/native` and depend on `ui-core`, `ui-wgpu` and `vm-host`.
A portable view can stay in a separate module with just `Ui.Core` and `Ui.Node` imports.

```flick
module App.Main exposing (main)

import App.Counter as Counter
import Ui.Wgpu as Gpu

main : Unit ->{IO, Async, Alloc, State; AppError} Unit
let main () = Gpu.run Gpu.defaults Counter.program
```

`Gpu.run` owns the root and closes it on exit. For a component family, managed tree
or an existing root with an effect driver, use `Gpu.run_root config root` and close
the root in its owner's scope. Program commands still need an application driver.
The window checks for commits and focus changes on native events. Background
model updates do not independently wake the window.

## Shader styles on ordinary components

Use the same shader registry for component styles and standalone surfaces.
The [Aurora example](../../examples/wgpu/src/App/Glow.fl) registers two expressions
for a button and a third for the surrounding row. The button keeps its normal
layout, event bindings and children.

```flick
button [on_click ()] [text "✦ ЗАПУСК"]
|> Gpu.style [
  Style.shader "ink",
  Style.border_shader "aurora",
  Style.radius 12,
  Style.pointer_glow 32,
  Style.ripple (Style.rgb 80 230 255),
]
```

`Style.shader` fills the component. `Style.border_shader` paints its outline.
Either works independently. `Style.radius` rounds the styled box and
`Style.pointer_glow` concentrates the halo at the nearby edge. Use
`Style.hover_glow` to illuminate the entire outline instead. Both take the
outer halo range in logical pixels, with zero enabling motion alone. The
radius and halo range each fit in a byte. A halo may extend into the parent’s
padding. It remains clipped to the parent and adds no hit area.

`Style.ripple` starts a circular wave on primary pointer down.
The host remembers each local hit point before dispatching the click. Every
wave lasts 800 ms, even if the pointer leaves or another wave starts.
Keyboard activation keeps its normal behavior without inventing a click point.

The fragment shader mirrors each hit point across the four sides of the
component. It includes paths with one or two reflections, attenuating each
return. The rectangular box determines the paths and the rounded outline
clips the result. All clicks on a component share one propagation speed.
The shader adds signed heights before lighting the surface, so crests
reinforce one another and a trough can cancel a crest. The surface slope
controls the moving highlights and refraction. No simulation history is needed
between frames.

The face shader receives displaced UVs (`S.x`, `S.y`). The renderer uses the
same refracted ray to sample the label's bitmap strokes, including text in
nested containers. The nearest ancestor with `Style.ripple` owns the effect.
The offset stays below two logical pixels and fades to zero at the rim.
The outline, focus indicator, layout and hit regions stay in place.

| Fragment input | Meaning |
| --- | --- |
| `S.hover` | Eased strength from 0 to 1. Entry and exit each take 255 ms. |
| `S.time` | Elapsed seconds for this hover, including the fade. |
| `S.perimeter` | Clockwise distance around the rounded outline, normalized to one turn starting at the top midpoint. |
| `S.proximity` | Falloff from the pointer measured in logical pixels. Use it with `S.hover` to shade the face or border. |
| `S.wave` | Crest intensity in 0–1 after adding direct and reflected waves. The example uses it to flash the rim as each crest arrives. |

[Motion](src/Ui/Wgpu/Motion.fl) tracks committed node IDs. Descendant hits
activate an enabled ancestor. Changing direction during a fade preserves the
current phase and intensity. The window uses monotonic time only while a
transition, hover or ripple is active. The clock stops after fade-out, without adding
messages to the application log. Restricted VM executables need the `clock`
capability for this feature.

For deterministic rendering, feed elapsed milliseconds and logical pointer
coordinates to `Motion.advance`. On pointer down, call `Motion.press` on the
frame used for hit testing, dispatch `Input.click`, then pass `Motion.sample`
the newly committed frame.
The [preview](../../examples/wgpu/src/App/Motion.fl) does this with a scripted
pointer. The VM draws that cursor only in the recording.

## A fragment shader in Flick

Register a shader once in the host configuration. Each surface in the view
chooses a registered name, height and dynamic integer value.

```flick
import Ui.Node exposing (Node, button, on_click, stack, text)
import Ui.Shader as S
import Ui.Wgpu as Gpu

config : Gpu.Config
let config = {
  ...Gpu.defaults
  shaders = [Gpu.shader "fade" (S.mix (S.rgb 36 28 85) (S.rgb 50 224 196) (S.mul S.x S.value))]
}

view : Int -> Node Int
let view count = stack [
  Gpu.surface { name = "fade"; height = 100; value = count },
  text (show count),
  button [on_click (count + 1)] [text "+"],
]
```

At zero the surface is solid purple. At one it shows a full gradient, and at
two the gradient reaches teal halfway across. See the [wave expression](../../examples/wgpu/src/App/Lab.fl)
for three layered bands.

The shader has two lifetimes. At startup, ordinary Flick functions compose
expressions and `Gpu.shader` compiles the result to WGSL. At draw time, each
instance supplies its own rectangle and integer value. Two surfaces can share
one shader and show different values in the same frame. Keeping this input
explicit also lets a replay reconstruct the image from the model without
recording a GPU handle or sampling a clock in the view.

| API | Meaning |
| --- | --- |
| `S.x`, `S.y`, `S.value` | Surface-local UV from the top left to the bottom right and the current value as an f32. |
| `S.scalar`, `S.fraction`, `S.add`, `S.sub`, `S.mul`, `S.sin`, `S.clamp01` | Scalar arithmetic. A fraction with a zero denominator yields zero. |
| `S.circle cx cy radius` | Scalar mask in normalized coordinates. A nonsquare surface stretches it. |
| `S.rgb r g b`, `S.mix a b weight` | sRGB byte colors and interpolation with a clamped scalar weight. |
| `S.compile color` | Deterministic WGSL for inspection. Reused subexpressions share local variables. |

[Ui.Shader](src/Ui/Shader.fl) distinguishes opaque `Scalar` and `Color` expressions.
`Gpu.shader` accepts a color. For existing trusted code, `Gpu.wgsl` accepts a
[fragment function](../../examples/wgpu/src/App/Shader.fl) with the exact declaration
`fn shade(uv: vec2f, value: f32) -> vec3f`. The host gives each entry point a
generated name. Helper functions in hand-written WGSL share a module, so give
them unique names. Never pass external text to `Gpu.wgsl`. Node attributes
select slots by name and cannot inject WGSL. Unknown or duplicate names fail.

## Layout, interaction and drawing

- [Layout](src/Ui/Wgpu/Layout.fl) measures text and nested groups, then places
  them inside the logical canvas. Stacks and lists flow vertically. Rows share
  spare width equally after reserving fixed columns. The default gap is 6,
  text height is 12 and buttons have a minimum height of 26. The window opens
  at 4× logical size and preserves the aspect ratio on resize.
- Apply `Gpu.style [Style.padding 12, Style.gap 8]` to a node. [Style](src/Ui/Wgpu/Style.fl)
  also supplies column width, height, centered text, RGB foreground, background
  and selected button accent. Use `aria-pressed` or `aria-selected` for selection.
- [Input](src/Ui/Wgpu/Input.fl) uses the same clipped rectangles as drawing.
  It dispatches committed binding IDs, including after keyed moves. Tab and
  Shift+Tab traverse enabled controls. Enter and Space activate buttons.
  Pointer movement sends enter and leave events across subtree boundaries.
  A handled key suppresses default activation. A single root may own shortcuts.
- [Render](src/Ui/Wgpu/Render.fl) builds one pipeline per window or capture session.
  [Batch](src/Ui/Wgpu/Batch.fl) encodes rectangles, visible glyphs and surfaces
  into a single instance buffer. The face, border and glyphs of a component
  share one range of origins and ages in a per-frame texture. Frames without waves reuse an
  empty binding. A nonempty frame takes one instanced draw.
  Clipping preserves local shader coordinates. Changing the model or label
  updates the instance data. It does not recompile the shader.
- [The preview runner](../../examples/wgpu/src/App/Main.fl) uses `Gpu.frame`
  and `Gpu.capture` to read RGBA8 images. The frame contains data and IDs.
  The VM scope owns the device, pipeline and per-submission buffers.

## Current limits

This is a fixed logical canvas with a 5 × 6 bitmap font. Latin and Russian
letters display in uppercase. Unsupported glyphs use a question mark.
Controlled text entry covers unshifted Latin letters, digits, space and
Backspace. The VM exposes physical keys, with no IME or text composition.
The VM has no pointer-exit event for the window itself. Text selection,
clipboard, native accessibility and automatic scrolling are outside this version.
Scroll boxes clip children, images use alt text,
HTML nodes act as vertical containers and links require click handlers.
The renderer rebuilds the visible batch on a changed frame. It has no retained
texture cache or device recovery loop.
