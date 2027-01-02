# Portable rows and stacks

[Ui.Layout](../ui-core/src/Ui/Layout.fl) describes the geometry of ordinary
`Ui.Node.Row` and `Ui.Node.Stack` elements. The [Orders toolbar](src/Ui/ToolbarExample.fl)
and its [component equivalent](../../tools/components/layout.mjs) use a wrapping
row inside a form. Each control has its own key. The browser keeps the form's
native submit behavior and tab order. The status below it announces the count,
including “Отправлено: 0 из 0” when there are no orders.

```flick
import Ui.Layout as L
import Ui.Node as N

let toolbar draft =
  let attrs = [
    { name = "aria-label"; value = "Поиск заказов" },
    { name = "value"; value = draft },
    L.width (L.Fixed 160),
    L.height 32,
  ]
  let field = N.element N.Input attrs [N.on_input DraftChanged] []
  let reset = N.element N.Button [{ name = "type"; value = "button" }]
    [N.on_click Reset] [N.text "Сбросить"]
  let row = L.row [L.gap 8, L.padding 4, L.align L.Center, L.wrap] [
    N.keyed "query" field,
    N.keyed "reset" reset,
  ]
  N.element (N.Html "form") [] [N.on_submit Search] [row]
```

Inside a `component`, the same values can be written as literals. The plugin
expands them directly into the element's attributes at their source spans.

```flick
view = ui {
  form { on_submit = Search }
    row { gap = 8; padding = 4; align = Center; wrap = true }
      input { key = "query"; bind = draft; width = 160; height = 32; label = "Поиск заказов" }
      button { key = "reset"; on_click = Reset } (text "Сбросить")
}
```

Use ordinary Flick constructors to compute dimensions from the model. The
component syntax accepts string keys, including a string field, on rows,
stacks, inputs and buttons. Only rows can declare `wrap`. The plugin reports
invalid dimensions, alignment names and unsupported properties at the authored
token. The separate page placement grammar accepts its existing `stack { gap = n }`.

## Size and behavior

Coordinates are logical pixels, measured from the top left. The web adapter
uses CSS pixels in a horizontal left-to-right writing mode. The GPU adapter
scales the entire logical frame to fit the window and converts pointer
coordinates through the same transform. Set a hint at most once per element.

| Property | Default and range | Opted-in web root | Wgpu |
| --- | --- | --- | --- |
| `row`, `stack` | Horizontal, vertical respectively | Flex row or column | Measured lines or one child per line |
| `gap` | 6, from 0 to 65535 | Between siblings and wrapped lines | Same, with no trailing gap |
| `padding` | 0, from 0 to 65535 | Uniform inside the border box | Same. Children and pointer hits clip to the content box |
| `align` | `Stretch`, `Start`, `Center`, `End` | Applies across the direction of the group | Same. Fixed sizes remain fixed. Automatic heights stretch on a row by default |
| `width` | `Fill` or `Fixed n`, from 1 to 65535 | A fixed child reserves its width. Others divide the remaining row width or fill a stack | Same. Integer boundaries round down. Allow less than one pixel difference per edge |
| `height` | Natural, or 0 to 65535 | Explicit border box, subject to control border and padding minima | Explicit box, otherwise at least 26 for input and button and 12 for images |
| `wrap` | Off | `wrap = true` starts a new line when fixed widths plus gaps exceed the available width | Same. Fill has zero basis before space is distributed |
| Text | Host font | Long labels break across lines and scale with the document font | Bitmap text occupies one 12-pixel line, clips horizontally and scales with the viewport |

The constructors clamp dimensions to their ranges, while the plugin rejects
out-of-range literals. A width of zero in the host attributes encodes
`Fill`. Fixed widths do not shrink. Place text inside a stack when treating it
as a column, since bare text has a browser-defined intrinsic width. A child
that exceeds its group is clipped. Allow space for borders and padding in
fixed sizes. With no children, a group's natural height is twice its padding.
Nested groups measure within the space their parent allocated. Use automatic
height for translated labels. Compare fixed boxes across hosts. Glyph widths and line counts can differ.

The mobile generator uses a separate [checked profile](../../targets/README.md).
It does not translate these hints into SwiftUI or Compose constraints.
The Wgpu preview has keyboard and hit testing but no native accessibility tree
or HTML table layout. A web app can use ordinary semantic forms and tables.
The [progress widget](src/Ui/OrdersProgress.fl) keeps its text in a keyed
`role="status"` region. The browser fixture explicitly permits the text
fallback, so first paint and adoption require no widget resource. The
[Orders page](examples/orders/src/Orders/Summary.fl) can attach a native
progress control to the empty outlet. The Wgpu fixture uses the same text.

## Enable web layout for one root

Serve [layout.css](layout.css) as `text/css` and include it once in the
document head so it applies to the first server paint.

```html
<link rel="stylesheet" href="/assets/layout.css">
```

Use `Root.render_layout app "orders" model`, or stream `Root.state` followed
by `Root.layout_markup`. For a client-only root set `data-ui-layout` on the
`data-ui-root` container before mounting. [The Go fixture](fixtures/go/src/Main.fl)
renders one toolbar with this marker and an adjacent legacy toolbar without it.
`Root.render` and `Root.markup` leave the legacy structure and styling intact.

The sheet uses CSS `@scope` with a nested-root boundary and typed
`attr(data-gap px, 6px)`. In a browser lacking either feature, or if the sheet
is missing or blocked, server HTML remains visible and attempting to mount an
opted-in root reports its ID and required capabilities. Use the legacy root
for hosts without support. The `flick-layout` cascade layer leaves unlayered
application declarations in control. Permit the sheet's origin in the
application's style CSP. There are no inline style attributes, injected
styles or per-root copies. The sheet costs 1,380 bytes (525 gzip) and
`Ui/Layout.js` costs 1,582 bytes (603 gzip) in the Flick 0.5.0 release build.
Run `just bundle-size` to remeasure both.

## Geometry checks

The [Chromium test](test/layout.mjs) and [native layout test](../ui-wgpu/test/ToolbarTest.fl)
use an outer stack with padding 8 and gap 12. The row has padding 4, gap 8,
center alignment and wrapping. Rectangles below are `x, y, width, height` in
logical pixels relative to the root, with zero tolerance for these integers.

| Root width | Row | Input | Search | Reset | Status top |
| --- | --- | --- | --- | --- | --- |
| 400 | 8, 8, 384, 40 | 12, 12, 160, 32 | 180, 14, 96, 28 | 284, 14, 96, 28 | 60 |
| 228 | 8, 8, 212, 76 | 12, 12, 160, 32 | 12, 52, 96, 28 | 116, 52, 96, 28 | 96 |

At 2× native scale, device point (568, 28) hits Reset at logical (284, 14).
The native empty row with width 32 and padding 4 in a 100-wide end-aligned
stack starts at x = 68 and has height 8. At 200% browser text size the
translated label must gain height without horizontal overflow. The native
fixture paints the same field value, button names, count and translated
label in that order. At width 228 the final line clips to (8, 120, 212, 12).

`just test-web` checks source diagnostics, equality with hand-written nodes,
Go HTML, adoption, input selection, focus and tab order, a keyed move and an
8-to-12 gap change. The [web compiler](compiler/infer.mjs) reuses the ordinary
constructors for static containers and leaves computed layout to the full
renderer. Debug and release tests compare projections with full renders.
`just wgpu-check` verifies native geometry, hit regions and existing examples.
