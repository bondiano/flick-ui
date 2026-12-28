# Typed routes and forms

This package builds on `ui-core` and `ui-web` with Flick 0.5.0. The portable
modules run on VM, JS `rt` and Go. [Ui.RouterExample](src/Ui/RouterExample.fl)
is a complete profile form with a typed URL, server rendering and a refined
email address. [The browser test](test/browser.mjs) connects the compiled
application to history and a native form.

## Routes

Declare a page type with `deriving Schema, Url`. Supply its URL witness to
[`Ui.Router`](src/Ui/Router.fl) on both sides.

```flick
type Page = Home | Profile String | Search { q : String; page : Option Int }
  deriving Eq, Show, Schema, Url

request : String -> Router.Model Page
let request = Router.request Page.url

profile : N.Node msg
let profile = Router.link Page.url (Profile "ada") [N.text "Ada"]
```

The example imports `Ui.Router as Router` and `Ui.Node as N`. Match
`(request address).page` on the server. Unmatched URLs give `None`.
A matched page has a canonical address produced by `Route.print`. The
standard URL codec determines parameter handling. Use a required query
field when malformed or missing input must reject the route.

`Router.update Page.url` maps `Navigate`, `Replace`, `Back` and `Forward` to
commands. The browser confirms a change through a URL subscription. Use
`Router.Location` to deliver the confirmed address to an MVU program.

```js
import { connect } from './js/history.mjs';
import { perform } from './dist/Ui/Router.js';
import { request } from './dist/Ui/RouterExample.js';

const router = connect(container, {
  request, perform,
  onRoute(route, signal, initial) {
    // The owner supplies the view and store for this route.
    const store = openPage(route, { signal, initial });
    signal.addEventListener('abort', () => store.close(), { once: true });
  },
});
```

Pass a Flick navigation command to `router.run(command)`. The host listens
to `popstate`, intercepts ordinary same-origin clicks on router links and
leaves modified clicks to the browser. The previous signal aborts before
the next page opens. Call `router.close()` on unmount or pass a parent
`signal` to `connect`. Repeating a canonical URL keeps its current scope.

[`Ui.Router.Load`](src/Ui/Router/Load.fl) carries typed load results.
`start` emits one request for a matched page. Pass its generation number and
a success or failure to `finish`. Serialize that model through `Ui.Web` to
reuse it on hydration. `visit` loads a changed URL. A late reply from an old
visit is ignored even if the new URL is identical to that earlier one.
The application owns the actual HTTP request and its cancellation.

## Forms

[`Ui.Form`](src/Ui/Form.fl) separates the editable draft from the validated
payload. A spec contains the initial draft, a list of typed field descriptors
and a validation function. Each field has a unique key and HTML name,
a visible label, a text input type and functions to read and update the
draft. Use a distinct ID prefix for each mounted form.

- `Input` edits and touches a field. `Touch` exposes errors without editing.
- `Submit` reveals all validation errors. A valid form emits a typed
  `Submission` carrying the payload and an attempt number.
- Return `Accepted attempt` or `Rejected attempt issues` after the request.
  Another submit is ignored while pending. Edits and reset revoke the old
  attempt. A field edit clears the server issue on that field.
- `Form.input` wires the label, controlled value, invalid state and error
  description to the input. `Form.submit` disables the action while pending.
  The host's `onSubmit(form, submit, signal)` also handles native submission
  without reloading. Use `novalidate` for application-owned validation.

### Derive a form

On Flick 0.5.0 import the portable type explicitly and qualify the built-in
derive marker. The compiler builds the field descriptors, record schema and
field keys. The same MVU functions handle derived and explicit fields.

```flick
import Form exposing (Form)
import Ui.Form as F
import Ui.Core as Core

type alias Signup = { email : String; age : Int; nick : Option String }
  deriving Schema, Prelude.Form

let initial = F.init Signup.form
let change = F.update Signup.form initial (F.Input Signup.fields.email "ada@example.org")
let inputs = List.map (F.input "signup" identity (Core.next_model change)) Signup.form.fields
```

Drafts keep text while editing. Empty required fields report an error.
An empty optional field submits as `None`. String fields keep their spelling,
including text like `"42"`. For numeric and boolean fields enter a JSON
number or `true` / `false`. A refined field also runs its schema validator.
Labels default to the field name. Customize the descriptors in `.fields`
to change labels and input types. Keep private data out of SSR snapshots.

## Маршруты и формы

Опишите страницы типом с `deriving Schema, Url`. Для запроса на сервере и
навигации в браузере используйте один `Page.url`. Функция `Router.request`
возвращает типизированную страницу или `None`. Ссылка `Router.link`
содержит обычный адрес. Адаптер `connect` обрабатывает историю и выдаёт
каждой странице собственный сигнал отмены. При уходе со страницы завершайте
по этому сигналу запросы и подписки. Результат загрузки, включая ошибку,
можно передать клиенту через `Ui.Router.Load`. Повторный переход на тот же
адрес при гидратации не запускает загрузку.

[Редактор профиля](src/Ui/RouterExample.fl) показывает, как описать поля
черновика и проверить адрес почты перед отправкой. `Form.input` связывает
подпись, поле и сообщение об ошибке через ARIA. Возвращайте номер попытки
из команды в `Accepted` или `Rejected`. После правки или сброса запоздалый
ответ не изменит форму.

В примере выше `deriving Schema, Prelude.Form` создаёт описание
`Signup.form` и ключи `Signup.fields`. В Flick 0.5.0 явный импорт
`Form exposing (Form)` нужен для типа результата. В черновике хранится
текст, пустое необязательное поле даёт `None`. Для чисел и логических
значений используется запись JSON. При потере фокуса поле показывает
ошибку. После успешной проверки `F.update Signup.form model F.Submit`
возвращает команду с типизированным значением `Signup`.

## Verify

From the repository root, run `just setup` then `just ci`. The tests cover
the [Conduit URL vocabulary](test/Ui/ConduitTest.fl), loader lifetimes,
typed validation and complete browser interaction. Running the Conduit
application itself belongs to the cross-repository migration.
