# Local actions after a commit

A ref names an element in one component lifetime. Host code resolves that
name only in the root that committed the declaration. No DOM handle or
file handle enters a Model, snapshot, log, completion or server frame.

## Declaring a target

[Orders.Filters](examples/orders/src/Orders/Filters.fl) uses the
[component syntax](../../tools/components/README.md). Its Reset handler
publishes an empty draft, sends the new query and requests focus.

```flick
on Reset =
  if props.disabled then stay
  else batch [set { draft = "" }, emit (Apply ""), run (Focus SearchField)]
```

The input declares `ref = SearchField` beside `bind = draft`. Both
`Focus SearchField` and `Scroll SearchField` take a constructor of the
component's own generated `LocalRef`. Export `LocalRef` and `local_name`
without the constructors to project requests at a parent boundary. Explicit
updates use `Run (Focus SearchField)`. Undeclared names and duplicate refs
fail at their source. A command in another component cannot supply that
component's private constructor.

A portable view can also declare a profile directly. Keep each owner's
constructor, profile and targets private to its module.

```flick
import Ui.Local as Local
import Ui.Web.Local as Browser

type Editor = Editor

let profile = Browser.profile Editor
let field = Local.target profile "SearchField" "1042"
let attrs = Browser.attrs profile field
let intent = Browser.project profile (Local.focus profile field)
```

Pass `attrs` to the input in the view. Emit the request in update and
project it at the host boundary. The owner type must match in both places.
`Local.require` takes the adapter's mandatory focus and scroll witnesses.
[Compiler fixtures](../ui-core/fixtures/LocalErrors.fl) check the offending
expression for a missing witness, foreign target, or private constructor.
These witnesses check the declared implementation. A particular runtime
control can still be hidden or unable to accept focus.

## What the browser authorizes

Register the [optional adapter](js/local.mjs) once per mounted root.

```js
import { mount } from './web/dom.mjs';
import { localActions } from './web/local.mjs';

const root = mount(container, app, {
  project, validate, local: localActions,
  onCommand(cmd, signal, source, local) {
    const { op, value } = Page.command(cmd);
    if (op === 'focus' || op === 'scroll') {
      return local.perform({ op, target: value });
    }
    sendToServer(value);
  },
});
```

The host reads only declarations from the local projected tree. It never
searches inside raw HTML, an outlet or a sibling root. The registry combines
the nearest `Ui.Node.Boundary` path and generation, symbolic name and local
key. The element's own key is the default when no explicit ref key is given.
Use a distinct key or boundary for repeated names. Duplicate addresses in
one commit fail the mount or update. A move of the same keyed slot retains
its lifetime. Changing the address, replacing a slot or deleting it revokes
the old lifetime before any widget disposal callbacks run.

Native bindings carry their pre-update owner through dispatch. Widget
outputs keep their own scope too. Root-level `send` addresses the root.
A synchronous command sink receives the committed owner for that delivery.
It sees the new input value. It can perform an action immediately or take
a single-use ticket during this call.

```js
const ticket = local.capture({ op: 'focus', target: 'SearchField', key: '1042' });
readiness.then(() => {
  const result = root.local.run(ticket);
  if (!signal.aborted) root.send(completed(request, result));
});
```

Capture **before** waiting. Keep only the ticket in host work. A delayed
lookup by name could address a new row. The synchronous command interface
expires when the sink returns. A host initiating work for the root itself
can use `root.local.capture`. Tokens carry no DOM references or serializable
authority. Each mount recognizes only its own tokens.

| Result | Meaning |
| --- | --- |
| `applied` | The resolved node owns focus, or the host issued an immediate nearest-edge scroll request. |
| `absent` | No committed target at capture, or the node is detached. |
| `hidden` | The page, root, target or an ancestor is hidden or inert. |
| `replaced` | The lifetime changed, the ticket was consumed or foreign, or the root closed. |
| `unsupported` | Unknown operation, missing capability, disabled control or focus refused by the control. |
| `cancelled`, `denied`, `failed` | A local operation was cancelled, permission was refused or the adapter failed. |

The browser converts results through `Ui.Web.Local.outcome`. Unknown result
strings become `Failed`. A program needing completion keeps a request number
and ignores completions belonging to earlier attempts.

## User activation

[The invoice button](examples/orders/invoice.mjs) belongs to its own local
root in [Orders live](examples/orders/live.html). It saves a fixed synthetic
sample. Only a trusted click on the committed enabled button can enter
`root.local.onGesture`. Keyboard activation works through the native button.
The adapter verifies the same lifetime at capture and bubble and checks
transient activation synchronously. A synthetic click, stale completion,
server projection, historical frame or ordinary command cannot invoke the
picker. Only the local listener decides whether to prevent the browser default.

[Orders.Invoice](examples/orders/src/Orders/Invoice.fl) owns the busy flag,
request number and finite result. The picker opens before any asynchronous
wait. The adapter checks lifetime and request before opening a writable
stream, writing and closing it. Hiding the screen invalidates an outstanding
gesture. Uncommitted streams are aborted on failure. Paths, handles, host
exceptions and file contents stay out of portable state. A cancellation or
denial enables explicit retry. Without activation support or [a save picker](https://developer.mozilla.org/en-US/docs/Web/API/Window/showSaveFilePicker),
the page explains the missing capability and performs no download.

## Adapter matrix

| Host | Focus and scroll | Activation and results |
| --- | --- | --- |
| Browser | Committed DOM slots, local focus and scrollIntoView | Local click plus user activation and showSaveFilePicker when available |
| SSR, Scene, preview history, replay | Render the marker or inspect the pure intent. No browser operation. | Fold recorded results only |
| SwiftUI | Planned binding from scoped keys to FocusState and ScrollViewReader after view publication | A view-owned picker would return a finite result |
| Compose | Planned FocusRequester and list scroll for a bound, composed row | An Activity result would be checked against the current request |
| Desktop VM | Planned focus and scroll on the window thread after the retained node commits | Window-owned dialog and revocable request |

The native rows describe adapter contracts. The current mobile notebook
and desktop shader do not implement these Orders actions. An adapter must
revoke its physical control at disposal, keep the same logical owner on
keyed moves and reject late results on reuse.

## Reproducing the checks

Run `just contracts`, `just test-web`, `just orders-test`, `just ci` and
`just bundle-size`. The [pure test adapter](test/Ui/Web/LocalTest.fl)
records `Local.inspect` and checks escaped HTML. The [Chromium tests](test/local.mjs)
exercise adoption, two roots, replacement, stale completion, scroll,
keyboard activation and the same-click transition. [Orders tests](examples/orders/local.test.mjs)
exercise a [real permission refusal](https://wicg.github.io/file-system-access/#verify-that-environment-is-allowed-to-show-a-file-picker)
in a cross-origin frame. Cancellation and successful writes use a controlled
picker and writable stream with trusted browser input. They never write a user file. To exercise
the platform dialog manually, run `just orders` and open `/live.html` on
the printed loopback address. Cancel once, then retry with a sample file.
