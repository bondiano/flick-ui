# ui-web

A portable Flick application can produce server HTML on Go or JS and attach
to browser DOM. [Ui.WebExample](src/Ui/WebExample.fl) is a working counter
with an editable value, keyed rows and a command. It runs on Flick 0.5.0
and the JS `rt` backend.

See [portable rows and stacks](layout.md) to enable layout per root,
including first-paint CSS, typed dimensions and native geometry.
Use [host widgets](widgets.md) for a typed, accessible outlet with
post-commit acquisition, scoped events and cleanup. The
[Orders demo](examples/orders/README.md) combines live updates with a
retained browser progress control.

## Define the application

Call `Ui.Web.client program` for a browser-only root. To transfer a model
from the server, derive `Schema` and call
`Ui.Web.application Model.schema program`. The program uses
[`Ui.Core.Program`](../ui-core/src/Ui/Core.fl) with a pure view returning
`Ui.Node.Node Msg`. The schema must describe exactly that model. A function
field in a server model fails at derivation and at the use of
`Model.schema`. Keep credentials and server-only state out of the model.
Everything encoded in the model is public to the browser.

## Write HTML

[Ui.Web.Root](src/Ui/Web/Root.fl) offers a complete response fragment with
`Root.render app "cart" model`, returning `Result String String`. A server
can also write `Root.state app "cart" model` followed by
`Root.markup app "cart" model`. Keep the same immutable model and a unique
root ID across both calls. The ID accepts ASCII letters, digits and
`._:-`. The first fragment is inert JSON in a script tag. The second is
a sibling container. Preserve their order and adjacency.

See [the Go entry point](fixtures/go/src/Main.fl) for a complete example.
On JS, [streamRoot](js/server.mjs) yields the two fragments in the same
order. Returning from the iterator after the first fragment skips the view.

```js
import * as Root from './dist/Ui/Web/Root.js';
import { app } from './dist/Ui/WebExample.js';
import { renderRoot } from './js/server.mjs';

const html = renderRoot(Root, app, 'cart', { ...app.init, count: 5 });
```

### A streaming HTTP response

For a Fetch handler, pass the request signal and a loader returning the
public model. The loader receives a separate signal for this response.
Use it to cancel pending work and release request-owned subscriptions.
The first read waits for the model and writes its state. The second writes
the view. Finishing, failing or cancelling the stream ends its scope once.

```js
import { responseStream } from './js/server.mjs';

export function handle(request) {
  const body = responseStream(Root, app, 'cart', async signal => {
    const count = await readCartCount(request, signal);
    return { ...app.init, count };
  }, request.signal);
  return new Response(body, {
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}
```

The [Go streaming example](fixtures/go-stream/src/Main.fl) uses the official
HTTP and stream packages. Its response sends state followed by HTML from a
live subscription. The [HTTP test](test/go-stream.test.mjs) disconnects
while that subscription is open. The server waits for the release signal,
then verifies the subscription is gone.

## Attach in a browser

Use the modules from the same Flick build as the application. Resolve
`@flick-lang/runtime` through the application's bundler or import map.

```js
import { app } from './dist/Ui/WebExample.js';
import { project } from './dist/Ui/Web.js';
import { validate } from './dist/Ui/Html.js';
import { mount } from './js/dom.mjs';

const root = mount(document.querySelector('[data-ui-root="cart"]'), app, {
  project, validate, hydrate: true,
  onError: ({ root, error }) => console.error(root, error),
  onCommand: (command, signal) => console.log(command, signal.aborted),
});

// When the owner of the container is disposed, call root.close().
```

With `hydrate: false`, the initial view replaces the container contents.
With hydration enabled, the client validates the snapshot version, root ID,
program name and model. A valid snapshot survives a markup mismatch. Invalid
state falls back to `init`. Adoption preserves pre-boot input through input
messages, with focus and selection retained on unchanged nodes.

`root.send(...messages)` runs a batch in order and commits once. A command
sink receives each command, the root's abort signal and the element whose
binding handled the event. The third argument is `undefined` for `root.send`.
This lets a sink group concurrent work by control without recording DOM
objects in the message log. A failed patch or
attachment releases listeners and ends the root. `root.close()` is idempotent.
A live adopted root accepts a complete, validated snapshot string through
`root.applyChunk(text)`. Invalid chunks end that stream, keep the prior model
and notify `onRestart`. Late chunks after recovery or close are ignored.

For controls that accept edits through asynchronous commands, set
`deferCommandPaint: true` on the root. When a batch starts commands and
returns the same model by identity, the host commits its log and starts the
commands without overwriting the user's draft or selection. Send a model
transition to accept or reject the draft. The default keeps inputs controlled.

## Live server components

The [orders page](examples/orders/src/Orders/LivePage.fl) connects a local
form to a server table. The [browser adapter](examples/orders/live.mjs)
waits for a committed `data-server` slot before opening its WebSocket.
Only the contents of that preserved element are owned by the server.
The [v1 protocol](examples/orders/WIRE.ru.md) carries public rows, allowed
actions, final key order and summary props. The browser checks the entire
projection before applying it with the same Flick view used for HTTP.
Typing updates only the field. Run `just orders-scenario` to exercise a
[lost reply](examples/orders/SCENARIO.ru.md) offline or `just orders-trace`
to [follow a real interaction](trace.md) across the two hosts.

Use `just orders` and open `/live.html` or run [the Void host](examples/orders/void/README.md)
with `just orders-void`. The latter verifies a session and origin before
upgrading. In either host, the server adapter receives the authenticated
identity from the application. The [portable registry](../ui-core/README.md#server-lifetimes)
uses it to check access to the matching lifetime.

The [screen adapter](examples/orders/live-lifecycle.mjs) folds visibility,
page and network changes with [Ui.Lifecycle](../ui-core/lifetimes.md).
`just orders-sharing` checks recovery and [two authorized views of one
catalog](examples/orders/SHARING.ru.md). The [Orders inspector](../../tools/devtools/ORDERS.md)
runs each development page in isolation. Use the standalone demo to observe
a second subscriber to the same catalog.

## Asynchronous commands

[createDriver](js/driver.mjs) owns one mounted lifetime. Use a fresh driver
for every mount. The [orders client](examples/orders/client.mjs) submits
commands in the DOM host's post-commit sink. It passes the compiled
`Ui.Command` module as `scheduler` and the application's pure
`Cmd -> (String, Core.Policy)` as `describe`.

- `submit(cmd)` requests admission. The scheduler assigns a run ID only
  for an admitted command. `Latest` interrupts previous work of that
  name. `Exhaust` ignores a duplicate. `Queue n` buffers at most n
  requests behind one worker. `Concurrent n` allows n active workers.
- `execute(cmd, signal, run)` returns a value or a promise. Settle it
  **after cleanup**, including on abort. Never wait for the UI callback
  from inside the worker. Synchronous returns and exceptions also cross
  a promise boundary. An interrupted worker cannot deliver a result.
  Its replacement waits for cleanup.
- The driver checks the run ID with `Ui.Command.finish` or `fail` before
  calling `resolve(value, run)` or `reject(error, run)`. Deliver the typed
  message synchronously to that mount here. A queued successor starts
  after this callback. `observe` receives the name, request ID, optional
  run ID and decision without application payloads. An ignored or
  overflowing request has no result callback.
- Call `close()` on the root's abort signal. It stops admission immediately
  and returns a promise for pending cleanup. Await it from the owner
  outside the worker. `idle()` waits without closing admission.
  The [supervisor](js/workers.mjs) uses JS timers for the cleanup deadline
  (`joinTimeoutMs`, default 5000). Supply `release()` to dispose the
  provider once, after all workers settle. Keep credentials and handles
  in this mount's service closure and out of commands and recordings.

On timeout the supervisor closes the owner, calls `onError` and completes
the bounded wait. A JavaScript promise can still be running. `stats()`
reports outstanding worker tickets, how many are joining and the number
of quarantined workers. Check `quarantined` before reusing a provider.
Even after `close()` returns, `release` stays deferred until every
quarantined worker settles. A worker that never settles requires the
application to dispose of its isolated execution environment. Give the
release callback its own deadline if it performs external I/O.

The observer receives decision metadata only. The DOM driver also reports
`discarded` for buffered requests dropped on close. Treat `onError` as a
privileged supervisor callback. Keep raw errors out of shared diagnostics.
After interruption, `stale` means the result cannot reach that owner.
An interrupted shipment still needs its application operation key. Look up
the original receipt before resolving the outcome. Neither driver retries
a write on timeout, reconnect or replay.

### Managed Flick programs

Use [mountManaged](js/managed.mjs) for an ordinary single-root Flick program.
Supply the compiled `Ui.Host`, `Ui.Core`, `Ui.Log`, `Ui.Effects` and
`Ui.Command` modules from the same build. The managed root already owns
admission, so use one adapter per program. Here `repository` is the service
authorized for this mount. The example handles read commands only.

```js
const driver = await mountManaged({
  Host, Core, Log, Effects, Command, program: Client.program,
  describe: cmd => Requests.policy(cmd._0),
  async execute(cmd, signal) {
    const page = await repository.list(cmd._0._0, signal);
    return Client.Received(Requests.complete_load_orders(page));
  },
  failure: () => Client.Failed,
  release: () => repository.close(),
});
await driver.send(Client.Filter(Filters.DraftChanged('Анна')));
await driver.send(Client.Filter(Filters.Search));
await driver.idle();
await driver.close();
```

The synchronous `State` callback appends committed changes to an outbox.
After each turn the supervisor installs an abort handle and starts the
service once per admitted run that survives until acquisition. A replacement
waits for the interrupted worker's cleanup. The UI can keep sending messages
during that wait. `Host.resolve` and `Host.reject` share a serialized mailbox
with input and close. A typed service outcome goes through `resolve`.
For a thrown or rejected infrastructure failure, `failure(error, run)`
maps it to an application message and the recorded supervisor reason is
`failed`. Only the original root and run can accept either completion.
The worker must settle independently of that mailbox.

Use `await driver.model()` for the latest committed Model and
`await driver.recording()` for the log and completion receipts accepted
by `Ui.Test.Replay.managed`. Enabling `observe` also inspects the scheduler
history after each delivery. Request IDs are local to the observer and
follow a queued request through promotion, even when the promoting
delivery belongs to a different request.

The [DOM tests](test/driver.test.mjs) cover the cleanup deadline with a
virtual clock. The [managed tests](examples/orders/driver.test.mjs) compare
the compiled declaration and explicit union under the same delayed search,
failure, retry and replay. Run `just test-web` and `just orders-test`.
The [portable tests](examples/orders/test/Orders/RequestsTest.fl) exercise
the same policies with `Ui.Host`, `Ui.Test.Play` and replay.

## Infer dependencies from an ordinary view

The web build compiles a supported `Web.client` or `Web.application` directly from its
Flick view. The same definition still renders the complete tree for SSR.
For example, the [acceptance fixture](fixtures/auto-view/src/AutoExample.fl)
has two independent lists and a captured prefix.

```flick
view : Model -> N.Node Msg
let view model =
  let names = model.rows
  N.stack [
    N.text "Title: ",
    N.text model.title,
    N.stack (List.map row names),
    N.row (List.map (fun item -> N.text (model.prefix ++ item.label)) model.other),
  ]
```

From the repository root, run `just build-web packages/ui-web/fixtures/auto-view`.
Pass `debug` as a second argument for the debug profile. For an installed
application with a browser entry point, the equivalent commands are

```sh
flick build --project my-app --target js --profile release --emit-ir=json
node packages/ui-web/compiler/compile.mjs my-app/dist
node packages/ui-web/compiler/bundle.mjs my-app release
```

Run this pass before bundling. Keep `program.ir.json` in the build directory.
The browser only needs the JS modules. Use the usual
`mount(container, app, { project, validate })`. The host finds generated
metadata on the application and creates independent caches per root.
Explicit `template` and `plan` options still take precedence.

The [compiler](compiler/infer.mjs) reads resolved names and types from
Flick 0.5.0 IR. It recognizes direct applications, local program records,
`Ui.sandbox`, local view functions, `N.stack` and `N.row` groups, model field
paths and aliases, and pure `List.map` over a model path. A stack or row
constructed with `N.element` can have literal attributes and no event
bindings. The compiler tracks captures in inline mappers.
In the example, changing `title` skips both lists. Changing `prefix`
invalidates the second list even if `other` is unchanged. For simple keyed
text elements the compiler emits the text, key and optional click message
directly. Other row builders use the regular validated projector.
The [controls example](fixtures/auto-view/src/AutoExample.fl) uses
`Ui.decorate` to give `N.text_input` a model-dependent accessible name.
Editing the value or changing the label skips the list of keyed `N.action`
buttons. Changing one row keeps the input and the other buttons intact.
An unsupported view, such as a match over the whole layout, keeps the
ordinary renderer. The build prints which applications it compiled.

## Browser releases

Run `just setup` to install the pinned web tools. Put the browser entry in
`main.mjs` next to the project's `flick.toml`, as in [the keyed rows example](../../bench/web/main.mjs).
`just build-web bench/web` follows its imports, removes unused exports and
minifies for ES2022 browsers. Deploy `dist/public/main.js` with its
`br/main.js` and `gzip/main.js` variants. Serve just one representation per
request with the matching `Content-Encoding` and `Vary: Accept-Encoding`.
The esbuild input graph in `dist/main.js.meta.json` stays outside the web root.
Debug builds and libraries without `main.mjs` keep the module workflow.

Use `Web.client program` for client-only roots. Their models need no
`Schema`. Use `Web.application Model.schema program` when a server snapshot
has to be encoded or restored. Browser-only roots can still adopt markup
with `hydrate: 'markup'`. A state snapshot requires an application decoder.
The release pass groups generated derived schema initializers for tree
shaking. Any codec used for actual data exchange stays in the graph.

The default DOM host supports all capabilities. Optionally add a sibling
`web.config.json` with an explicit feature list. Keyed rows uses
`{"features":["PLAN"]}`. An empty list selects the basic renderer. The mount
function rejects options disabled by the build.

| Feature | Use |
| --- | --- |
| `PLAN` | Compiler-generated views and explicit plans |
| `TEMPLATES` | Manually memoized view templates |
| `HYDRATE` | Adopt HTML or restore snapshots |
| `OVERLAYS` | Modal focus, popup positioning and overlay commands |
| `WIDGETS` | Widget outlets and their lifecycle |
| `LOCAL` | Scoped local actions and references |
| `HISTORY` | Custom history retention |
| `TRACE` | Optional observer callbacks |

`just bundle-size` measures the complete script including the Flick runtime,
verifies both compressed representations and reports the retained runtime
schema code separately. The earlier library measurements exclude std and
the runtime, so use the application rows for transfer budgets.

## Automatic list storage in web builds

The [JS pass](compiler/lists.mjs) specializes the native `List.Core.set`
binding in debug and release builds, including applications whose views
use the ordinary renderer. Both direct and curried calls use that binding.
This applies to `just build-web` and the compiler pass above.
Standalone `flick build`, VM and Go keep their usual list implementations.

Lists start as ordinary dense arrays. Up to 32 elements, `List.set` copies
at most one leaf with the native runtime. Larger lists keep the original
array as an immutable base, store the latest edit inline and share other
edits in a [32-way tree](js/list-edits.mjs). An update copies at most one
path of O(log₃₂ n) nodes. The base stays live while a version refers to it.
`List.map_indexed` reads the tree directly and produces a fresh flat array.

The array proxy supports indexed reads, iteration, `Array.isArray` and
the Flick codec. Keep all input arrays immutable. For JS interop use
`Array.from(rows)` before passing a list to `structuredClone` or
`postMessage`. Use the codec for models with nested lists.

The view checks the exact predecessor before using a recorded index.
One keyed text change inside an otherwise static layout can write its
slot directly. When two successive writes exchange keys, the host
checks both text targets and both new keys before moving either node.
It updates each label and click message in place, with one DOM move
for adjacent rows and two otherwise. Missing history and
replacement arrays fall back to comparison. Other key or shape changes
go through normal validation and reconciliation.

The root listens for clicks, keyboard navigation and combobox mouse
handling from mount. Other delegated listeners are installed once,
when a committed view first needs that event type. Removing a binding
revokes the handler immediately. Closing the root releases the listeners.

## Fixed-size rows in the browser

When CSS already sets the width and height of each row, load
[fixed-rows.css](css/fixed-rows.css) and put `flick-fixed-rows` on the
list. A text change can then stay inside one row. The browser still lays
out the list when rows move. No style is installed by `mount`.

```flick
N.element N.Stack [{ name = "class"; value = "flick-fixed-rows" }] [] (List.map row model.rows)
```

The rule applies `contain: size layout` to **every direct child**. Keep
content-sized children, baseline-dependent layouts, and descendants that
depend on an outer containing block or stacking context out of this mode.
It does not clip overflowing content or hide off-screen rows. See
[CSS containment](https://www.w3.org/TR/css-contain-2/#layout-containment).

## Retained DOM targets and memoized subtrees

At mount or hydration the host compiles the projected tree into slots holding
the DOM nodes that own text, attributes, events and child lists. A compatible
patch writes through those references. Changed element kinds, keys and
fragment boundaries are reconciled locally. A reordered keyed list keeps a
longest increasing subsequence in place, moving only the remaining siblings.
Browsers with `moveBefore` preserve focus during those moves.

Without generated metadata the host still retains DOM targets and calls
the view on each paint. A view with expensive pure subtrees can also opt into
`Web.template`. Define the reference view and the browser plan together.

```flick
view : Web.Memo Row Msg -> Model -> N.Node Msg
let view memo model = N.stack (List.map (memo row) model.rows)

template : Web.Template Model Row Msg
let template = Web.template view

app : Web.Application Model Msg String
let app =
  Web.application Model.schema { name = "Rows"; init = { rows = [] }; view = template.view; update }
```

Export both `app` and `template` from the application module. SSR uses
`app.view`. In the browser pass the matching template and the cached projector
from the same build.

```js
import { app, template } from './dist/MyApp.js';
import { project_cached as project } from './dist/Ui/Web.js';
import { validate } from './dist/Ui/Html.js';
import { mount } from './js/dom.mjs';

mount(container, app, { project, validate, template });
```

Use a stable builder and immutable inputs. Include every dependency in the
input, including values read by event handlers. A new closure or a new record
rebuilds the subtree even when its DOM key is unchanged. Reuse depends on
builder and input identity within a root across consecutive renders. A
template has one input type. The parent still enumerates the list. An
unchanged element skips projection and DOM patching except for live controls,
such as a text field whose draft diverged from its model.

## Explicit layouts with persistent rows

Use `Ui.Web.View` for layouts that read independent parts of the model.
Define the layout once. `View.render` builds the portable tree for SSR and
tests. At mount, `View.compile` connects the typed reads to the browser
compiler. Each root owns its own caches. No message names, dirty flags or
model field names cross the host boundary.

```flick
import Ui.Node as N
import Ui.Web.Rows as Rows
import Ui.Web.View as View

type alias Model = { title : String; names : Rows.Rows String }
type Msg = Select Int

layout : View.Builder Model Msg part -> part
let layout ui =
  ui.stack [
    ui.fixed (fun () -> N.text "Team "),
    ui.read .title N.text,
    ui.each .names (fun i name ->
      N.keyed name (N.button [N.on_click (Select i)] [N.text name])
    ),
  ]

view : Model -> N.Node Msg
let view model = layout (View.render model)

plan : View.Compiler Model Msg part -> part
let plan target = layout (View.compile target)
```

In this example names must be unique. For editable labels, use a stable
record ID as the key. Pass `view` to `Web.application`, export `app` and
`plan`, and use the standard projector from the same build.

```js
import { app, plan } from './dist/MyApp.js';
import { project } from './dist/Ui/Web.js';
import { validate } from './dist/Ui/Html.js';
import { mount } from './js/dom.mjs';

mount(container, app, { project, validate, plan });
```

- `fixed` builds once. `read` runs the selector on each paint and only
  rebuilds if its result changes by `Object.is`. Keep inputs immutable.
  An allocating selector that returns a fresh record always invalidates.
- `each` renders its own stack. `Rows.modify index change rows` and
  `Rows.set index value rows` copy the path to one block of at most 16
  values. The host skips shared branches and builds each changed row once
  for the final model of a batch. Reading that path costs O(log n + 16).
  Direct writes require stable keys and compatible nodes. Empty and
  multi-node rows use offsets into the flattened children.
- Resizing, changing a row's width in DOM nodes, or merging adjacent text
  across rows can rebuild a region. Key changes need sibling validation
  and reconciliation. The host also restores live controls in indexed
  rows and checks modal candidates and preserved islands on commit.
  These costs depend on the controls and islands in the tree.
- `Rows.schema` uses a flat list on the wire. SSR, snapshot serialization
  and bulk operations such as `Rows.map_indexed` can traverse the collection.
  Recreating it from a list on each update loses structural sharing.

The explicit compiler operates on this typed layout at runtime. Choose
either `plan` or `template` for a mount. The [current benchmark](../../bench/web/src/Bench.fl)
uses automatic inference. See the [Chromium measurements](../../bench/web/README.md)
for both approaches.

The [Larana renderers](https://github.com/laranatech/larana-js/tree/1d14c2230c38615a2240db1e13dea6a122125902/src/ui/rendering)
and [LaReQ queue](https://github.com/laranatech/lareq/blob/bfd3d0b88cea885b2044920cced8c14965c39470/src/queue.ts)
inspired the separation of responsibilities. Flick keeps its synchronous
MVU queue in [dom.mjs](js/dom.mjs). [Dependency comparison](js/dependencies.mjs)
uses an opaque collection reader. [Layout compilation](js/view.mjs) and
[projection validation](js/projection.mjs) run without a DOM. Only the
[slot patcher](js/tree.mjs) applies view edits to live nodes.

## Local commands and user activation

Use [typed local refs](local.md) for focus, scroll and revocable requests
after a commit. A local gesture is a separate capability. The [invoice
example](examples/orders/invoice.mjs) checks user activation and records
only the request number and result. The [DOM widget adapter](widgets.md)
owns private descendants and releases resize observers at teardown.

## Keyboard, focus and positioning

Bind `Ui.Node.on_key` to a pure function from the key name to an optional
message. A handled key cancels the browser default synchronously. Printable
keys keep their case and reverse tab is `"Shift+Tab"`. Composition and
browser shortcuts using Ctrl, Alt or Meta remain with the browser.
`on_focus`, `on_blur`, `on_enter` and `on_leave` apply when focus or the
pointer crosses the bound subtree.

The host traps Tab and Shift+Tab inside a visible `role="dialog"` or
`role="alertdialog"` with `aria-modal="true"`. Opening a modal makes its
background inert. Closing it restores focus to the opener when still
attached. For a kit application, pass the projected command to
[`hostCommand`](js/commands.mjs) from the root's command sink. Focus and
anchor IDs resolve within that container. Positioned panels follow the
anchor across renders, scroll and resize. The host measures anchors after
panels leave normal flow and reads independent boxes together before
writing coordinates. A nested anchor sees its parent's pending movement.

```js
import { hostCommand } from './js/commands.mjs';
import { command } from './dist/Ui/Kit.js';

const root = mount(container, app, {
  project, validate,
  onCommand(cmd) {
    const operation = command(cmd);
    if (operation.op === 'emit') onChange(operation.target, operation.value);
    else hostCommand(container, operation);
  },
});
```

## Verify

From the repository root run `just setup` followed by `just ci`.
`just test-web` invokes a real browser. Set `CHROME_BIN` to a Chrome or
Chromium executable, or `PLAYWRIGHT_PATH` to an installed Playwright ESM
entry point. The browser test renders both roots through the Go fixture
offline, compares the response with JS output and hydrates both roots.
A forced mismatch replaces only the first root.

## Сервер на Go

В [примере на Go](fixtures/go/src/Main.fl) вызовы
`Root.render` и `Root.render_layout` формируют снимок состояния и HTML для каждого корня. Для поэтапной отправки сначала запишите результат `Root.state`,
затем `Root.markup` с той же моделью и идентификатором. В браузере передайте
контейнер в `mount` с параметром `hydrate: true`. Для каждого корня нужен
отдельный идентификатор. В модель включайте только данные, доступные
клиенту. Проверка `just test-web` сравнивает байты Go и JS и запускает
гидратацию в браузере. [Отдельный HTTP-сервер](fixtures/go-stream/src/Main.fl)
передаёт состояние и разметку по открытой подписке. Когда клиент обрывает
соединение, тест проверяет, что финализатор вызван один раз и подписка
снята.

На JS `responseStream` принимает загрузчик модели и сигнал входящего
запроса. Для каждой загрузки создаётся отдельный сигнал. Привяжите к нему
отмену запросов и освобождение ресурсов. Он срабатывает при завершении
ответа, ошибке загрузки или отключении клиента. Если клиент ушёл до
получения модели, запоздалый результат не вызывает отрисовку.
