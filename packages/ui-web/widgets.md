# Host widgets in the browser

[Typed host widgets](../ui-core/README.md#typed-host-widgets) declare the
public data, allowed events, identity and accessibility contract in Flick.
[Ui.OrdersProgress](src/Ui/OrdersProgress.fl) provides the checked web
mapping for Orders. Use `Progress.web` when the progress control is required,
`Progress.optional` to allow a text fallback or `Progress.fallback` for
a text-only build.

```flick
import Ui.OrdersProgress as Progress

let summary counts =
  Progress.view Progress.Web Progress.web {
    key = "progress"
    props = counts
    on_output = None
  }
```

The [Orders page](examples/orders/live.mjs) registers its local implementation
at the root. The adapter module is optional in the release graph.

```js
import { mount } from './web/dom.mjs';
import * as widgetHost from './web/widgets.mjs';
import { widgets } from './widgets.mjs';

const root = mount(container, app, {
  project, validate, widgets: widgets(widgetHost),
});
```

The portable view renders a keyed `role="status"` with visible text and a
named empty outlet. SSR and pure replay use just that representation.
The DOM adapter inserts a native `<progress>` in the committed outlet. Its
name and `aria-valuetext` follow the same text. With zero orders it uses
`max=1`, `value=0` and announces “Отправлено: 0 из 0”. The host never
divides by zero or presents an indeterminate running job.
If the shipped count is negative or exceeds the total, all three variants
render an alert without an outlet. Valid counts restore the indicator.

## Check the application registry before staging

The [Orders registry](examples/orders/widgets.mjs) exports a pure factory.
The build and browser both pass it the local [host module](js/widgets.mjs).
The build validates the real adapters without acquiring resources. Each
mandatory mapping needs an adapter with the same qualified mapping name
(`Ui.OrdersProgress.web`), target (`Web`), widget name and version.
The [checker](compiler/widgets.mjs) finds references in Flick 0.5.0's checked
IR and reports the file, line, column and authored expression for a missing
implementation. It never searches source text for a naming convention.

Run `just orders-build` from the repository root. For a separate application
emit JavaScript with `--emit-ir=json` and run the checker from the same
working directory before publishing assets. For Orders the command is

```sh
node packages/ui-web/compiler/widgets.mjs packages/ui-web/examples/orders/dist packages/ui-web/examples/orders/widgets.mjs
```

Declare each mapping as a top-level value using `Widget.required` with
a target constructor and a named top-level `Widget.describe` declaration
with literal name and version. Keep this explicit shape for the IR pass.
An optional witness or text-only declaration creates no build requirement.
A required widget whose props cannot be serialized produces an accessible
error instead of publishing malformed data. The browser also checks the
mapping when attaching, covering assets that change after the build.

## Implementing an adapter

`registerWidgets(...adapters)` validates one implementation per name and
positive integer version. A registration can be reused across roots. Each
mount gets a private resource table. The registry looks up **local committed
slots** by the name and version specified by the view. It never interprets
HTML in server-owned regions or mutated DOM attributes as declarations.

An adapter supplies `name`, `version`, `decode(value)` and `mount(context)`.
Decode the copied JSON data against the expected public shape and check
domain constraints before acquiring resources. The built-in adapter accepts
only two safe integers with `0 <= shipped <= total`. Keep credentials,
native handles, executable code and callbacks out of props.

| Context field | Contract |
| --- | --- |
| `node` | Host-owned outlet. Only its children belong to the adapter. |
| `owner` | Root ID, key and per-root acquisition generation. If the view has an instance boundary, `owner.instance` includes the component path and its generation. |
| `props`, `label` | Decoded public props and the accessible name from the current view. |
| `signal` | Resource-local AbortSignal. Use it for listeners or cancellable work. |
| `defer(release)` | Register a synchronous finalizer immediately after acquiring each handle. A later exception still runs it. |
| `observeResize(callback)` | Register once during mount. The callback receives the current outlet's content rectangle while visible. |
| `emit(json)` | Allow one schema-encoded output through this slot's Flick binding. A missing binding, invalid value, inactive or hidden owner returns false. |

Return a synchronous handle with `update(props, label)` and optional
`visible(shown)` and `dispose()` methods. Use `defer` for partial acquisition,
and avoid registering the same release operation twice. Keep asynchronous
work behind the handle and honour cancellation. The adapter runs after a
successful commit and after the root's `onCommit` callback. No resource is
acquired for a failed adoption candidate. Recovery mounts once against the
replacement DOM.

For an interactive widget, bind `on_output = Some ...` in the view and pass
an encoded output such as `Progress.encode_output(Progress.Inspect)` from JS.
The decoder is separate from delegated browser event listeners. A successful
`emit` queues one delivery, rechecking liveness before dispatch. Ordinary
input events and a stale emitter retained across remove/reinsert cannot
address the new resource.

## Private descendants and resize

The host owns the outlet, its key, attributes, placement and lifetime.
The adapter receives it empty and owns only its descendants. It can manage
focus within those controls after an explicit local interaction. Mount,
prop changes and resize must leave neighbouring focus and selection intact.
Host dialog discovery ignores private descendants. Native events keep
their browser defaults and do not dispatch the wrapping application's
bindings. Use the typed emitter to send an application event. Its
[local commands](local.md) retain the widget's component scope.

The reference adapter registers a single callback during mount.

```js
observeResize(({ width }) => progress.classList.toggle('compact', width < 240));
```

The host starts a ResizeObserver only after successful acquisition and
only while visible. It watches the outlet's content box. Orders changes
the meter thickness below 240 CSS pixels without sending a message,
opening a connection or changing a prop. Other adapters can omit this
capability. A host without ResizeObserver retains the public status text.

On hide, failure, replacement or root close, the host revokes the callback
and calls [disconnect()](https://developer.mozilla.org/en-US/docs/Web/API/ResizeObserver/disconnect).
A queued notification from the old observer cannot reach the meter after
a subsequent show. A new observer then watches the same retained outlet.
A failed mount, observation, resize or update releases partial resources
and clears just that outlet. Register each external resource with `defer`
as soon as acquisition succeeds. Mounting a fresh preview requires closing
the old root first.

The [resize test](test/widget-resize.mjs) checks real geometry, exact
subscription counts, a fresh module on preview reload, and recovery next
to a live editor. [Owner tests](test/widget-owner.mjs) exercise private
events, focus and a failed nested dialog.

## Identity, visibility and failure

- The retained DOM slot identifies the widget within its keyed ancestry.
  Reordering that slot preserves the handle. Changing the component path,
  generation, widget type or version retires the old handle before mounting
  its replacement. Changed props or label update once. Identical data does
  no work. Sibling callbacks follow slot registration order across moves.
  `Ui.Node.Boundary` flattens into the parent. When two siblings both use
  the local key `progress`, give each child its own keyed container.
  This keeps sibling keys unique while preserving both resources on reorder.
- A declarative host can recycle a physical control independently of its
  logical owner. Detach handlers from the old control, bind the replacement
  to the existing owner and reapply current props. A new logical generation
  requires a fresh emitter even if the physical control was reused.
- Document visibility, a committed `hidden` ancestor and
  `root.setVisible(false)` suspend output. `visible` only runs on changes,
  including an initially hidden mount. Hiding discards queued events even
  when the widget resumes within the same turn. A resumed widget keeps its generation.
- Disposal first revokes the emitter, then aborts the signal and calls
  `dispose`, followed by deferred finalizers in reverse acquisition order.
  Closing a root twice has no extra effect.
- A missing mandatory adapter reaches the root's `onError` callback. A
  missing optional mapping leaves the text visible without an error.
  A mount, update or visibility failure retires that outlet until replacement.
  Keep the error reporter nonthrowing. Other widgets and handlers continue,
  including when a finalizer throws.

Run `just test-web` for the [recording and faulty adapters](test/widgets.mjs),
repeated preview mounts, SSR recovery, typed events, native progress and
focus tests. `just contracts` checks invalid authored uses. `just bundle-size`
reports the optional browser module separately.
