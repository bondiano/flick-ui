# ui-web

A portable Flick application can produce server HTML on Go or JS and attach
to browser DOM. [Ui.WebExample](src/Ui/WebExample.fl) is a working counter
with an editable value, keyed rows and a command. It runs on Flick 0.5.0
and the JS `rt` backend.

## Define the application

Give the program's model a derived `Schema` and call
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

## Retained DOM targets and memoized subtrees

At mount or hydration the host compiles the projected tree into slots holding
the DOM nodes that own text, attributes, events and child lists. A compatible
patch writes through those references. Changed element kinds, keys and
fragment boundaries are reconciled locally. A reordered keyed list keeps a
longest increasing subsequence in place, moving only the remaining siblings.
Browsers with `moveBefore` preserve focus during those moves.

Existing `project` callers get retained targets automatically and still build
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
import { app, template } from './dist/Bench.js';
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

These slots are compiled at runtime. Compiler-generated model read paths
and automatic tracking of dependencies remain separate work. See the
[runnable Flick and Elm benchmark](../../bench/web/README.md) and the web
roadmap in [#17](https://github.com/bondiano/flick-ui/issues/17) and
[#18](https://github.com/bondiano/flick-ui/issues/18).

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
anchor across renders, scroll and resize.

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
`Root.render` формируют снимок состояния и HTML для каждого из двух корней. Для поэтапной отправки сначала запишите результат `Root.state`,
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
