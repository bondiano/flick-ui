# Ui.Syntax compiler plugin

The [orders example](../../packages/ui-web/examples/orders/README.md) uses
`component`, `commands`, `ports` and `ui` directly in Flick 0.5.0 modules. An explicit import
enables each declaration in the current module. The compiler expands it into
ordinary typed definitions and applies its normal type and effect checks.

## Use it in a project

Add [ui-syntax](../../packages/ui-syntax/flick.toml) alongside `ui-core` in
`[dependencies]`. Paths are relative to the application manifest. For example,
the [orders manifest](../../packages/ui-web/examples/orders/flick.toml) uses

```toml
ui-core = { path = "../../../ui-core" }
ui-syntax = { path = "../../../ui-syntax" }
```

Run `flick install` once and keep the resulting plugin checksum in `flick.lock`.
The package includes the [Wasm component](../../packages/ui-syntax/plugin/component.wasm).
To add a field, write a regular `src/Orders/Field.fl` module.

```flick
module Orders.Field exposing (Props, Model, Msg(..), Output(..), Cmd, init, update, view, program)

import Ui.Component
import Ui.Core
import Ui.Node
import Ui.Syntax exposing (plugin component)

component Field {
  state { draft = "" }
  output Apply String

  on Search = emit (Apply draft)

  view = ui {
    form { on_submit = Search }
      input { bind = draft; label = "Поиск заказов" }
  }
}
```

Use one component or one command group per module. Each declares module-level
names such as `Msg` and `Cmd`. Keep ordinary imports, helper functions and the
module's export list in the same file. Run `flick check`, `flick test` and
`flick build` as usual. The plugin works at compile time. It writes no source
files and the application needs no plugin runtime.

From the repository root, `just orders-expand` shows the client, commands,
page and both sides of the server component using `flick expand`. Use `just orders-test` to run the example on VM, JS, Go and in
Chromium.

## Components

Start with [Filters.fl](../../packages/ui-web/examples/orders/src/Orders/Filters.fl).
`props` is a read-only record. `state` takes String, Bool and Int literals.
`output` declares a single constructor with one payload. The current view
subset includes `form`, `row`, `stack`, `input`, `button` and `text`.
Indent children with spaces. Separate attributes with newlines or semicolons.
[Portable layout](../../packages/ui-web/layout.md) covers keys and sizes,
aligned rows and stacks, wrapping controls and per-root web styling.

`bind = draft` on a text input reads `model.draft` and emits a single
`DraftChanged String`. The generated branch performs only a local update.
Two inputs bound to one field share its message. A submit button leaves
delivery to `form { on_submit = Search }`. For a custom edit, replace the
binding and add one handler, as in [Validated.fl](../../packages/ui-web/examples/orders/test/Orders/Validated.fl).

```diff
-    input { bind = draft }
+    input { value = draft; on_input = Edit }
```

```flick
  on Edit value =
    if String.length value <= 4 then set { draft = value }
    else stay
```

`on` infers a nullary message or one String payload. A guard can skip an
action with `if props.disabled then stay else ...`. A single-line predicate
on a payload can guard an action with `if ... then ... else stay`.
`batch` reads the incoming model and produces one transition. A second
write to the same field is an error. `emit`, `run (Focus SearchField)`
and `run (Scroll SearchField)` keep source order.

Declare `ref = SearchField` on a local input. The component generates a
closed `LocalRef` type with one constructor per distinct declaration,
`type Cmd = Focus LocalRef | Scroll LocalRef` and
`local_name : LocalRef -> String`. Components without refs keep `Cmd = Unit`.
Use an unqualified constructor declared in the same component. Each name
must be unique and cannot shadow a message, output or command constructor.
The host resolves the projected name against the current owner's committed
slots. The input keeps its old `id` for markup compatibility. A matching
ID in another component, root or preserved subtree grants no access.

In an explicit update, migrate `Run (Focus "SearchField")` to
`Run (Focus SearchField)`. For consumers that project both commands, expose
`Cmd(..), LocalRef, local_name` in the declaring module. Keep the target
constructors private by omitting `(..)` after `LocalRef`. Match
`Filters.Focus target` and `Filters.Scroll target` in the host boundary,
then use `Filters.local_name target` for the symbolic name. A component
that handles commands internally can keep the helper private.

For more complex logic, replace **all** user handlers with `type Msg` and
`let update props model = fun`. Keep `state`, `bind` and `view` unchanged.
[Explicit.fl](../../packages/ui-web/examples/orders/test/Orders/Explicit.fl)
shows the migration. Write ordinary Flick branches using `Core.stay`,
`Core.with_cmd` or `Core.with_cmds`. The generated signature requires a
pure `Core.Next Model (Action Cmd Output)`. The binding branch is added
in either form. Both expose a `program props` for a standalone host and
`init`, `update` and `view` for composition.

Message tags follow the constructor name. For bindings the tag is the
field name with its first letter capitalized and `Changed` appended.
Whitespace and comments preserve tags. Renaming a bound field or constructor,
or changing a payload type, can invalidate recordings. Start a new recording
or migrate the old events explicitly. The plugin builds `Model.schema` and
`Msg.schema` from the field and constructor definitions. A custom message
payload type must expose its own schema. The compiler tests round-trip
messages and models between the short and explicit forms.

## Place a live table

The [actual page](../../packages/ui-web/examples/orders/src/Orders/LivePage.fl)
imports `Ui.Page`, `Ui.Syntax exposing (plugin ui)`, and three component
modules. Their local import aliases are the names inside `ui`.

```flick
let orders_page = ui {
  let orders = server (OrdersTable { key = "main"; page_size = 25 })
  stack { gap = 16 }
    heading "Заказы"
    client (Filters {
      on_apply = orders.search
      disabled = orders.props.locked
    })
    client (Summary { counts = orders.props.counts })
    orders
}
```

An `output Apply String` generates a `client` function. Export it alongside
`program` in the component's module. Its parameter contains the declared
props plus `on_apply : String -> input`. Each emitted value becomes one
typed action, including repeated identical values. A stateless client such as
[Summary](../../packages/ui-web/examples/orders/src/Orders/Summary.fl)
can use `Ui.Page.content` directly.

The [server's public module](../../packages/ui-web/examples/orders/src/Orders/Table.fl)
exports `server`, a pure descriptor factory. Its `connect` receives the
latest public projection and returns typed ports plus the key and props.
The host retains the private program separately. Each page currently supports
one keyed server placement in a stack. Clients use one local model and message
type. The orders page combines one interactive editor with stateless views.
The compiler rejects a missing or duplicate slot, access to the private model,
bindings across the boundary and mismatched port types. For a deliberate type
error, see the [compiler fixtures](page.test.mjs).

Run `just orders-void` to connect this page to a [Void application](../../packages/ui-web/examples/orders/void/README.md).
The [story](../../packages/ui-web/examples/orders/test/Orders/LivePageTest.fl)
uses the same program without opening a socket.

## Declare a server component

The [private table](../../packages/ui-web/examples/orders/src/Orders/LiveServer.fl)
declares the inputs accepted from the browser. The compiler parses each
`let` as ordinary Flick and verifies the generated signatures. The following
small component uses the same contract with an in-memory counter.

```flick
module Orders.Counter exposing (spec, Input(..), Props, Config, Ports, server)

import Ui.Core
import Ui.Live
import Ui.Page
import Ui.Syntax exposing (plugin component)

type alias Model = Int
type Msg = Selected Int
type alias Props = { page : Int }
type alias View = String

component Counter {
  props { first : Int }
  input GoTo Int

  let init props = props.first
  let receive = fun
    | GoTo n -> Selected n
  let update _ = fun
    | Selected n -> Ui.Core.stay n
  let expose page = { page }
  let view = Int.to_string
}
```

`spec { first = 1 }` is a pure [Ui.Live.Spec](../../packages/ui-core/src/Ui/Live.fl).
The host owns mounting, authorization, command execution and delivery.
Each `input` contributes a constructor with a single named payload type
and a snake_case port such as `go_to : Int -> Input`. The plugin also builds
`Input.schema`. Both `expose` and `view` read the same committed model. The
first must return exactly the public `Props` type. The second returns the
server's `View`, which can include private data. The host chooses how to render
it and which fields to send. In the orders example, only the rendered HTML,
public props and connection metadata are serialized.

Omit `props` for `spec ()`. The placement adds a `key : String` to `Config`.
With no commands, the command type is `Unit`. To schedule work, define
`Cmd` and provide `let commands = ...` with type
`Cmd -> (String, Ui.Core.Policy)`.

### Load on mount and refresh on events

The [orders table](../../packages/ui-web/examples/orders/src/Orders/LiveServer.fl)
imports `Ui.Life as Life`, `Orders.Feed as OrdersFeed` and `Orders.Work as Work`.
Inside the component, `let subscriptions` is a pure function of type
`Model -> List (Life.Subscription Msg)`.

```flick
  let subscriptions model =
    if Work.locked model.phase then
      []
    else
      [
        Life.mounted Work.Refresh,
        OrdersFeed.invalidated Work.Refresh,
      ]
```

`Life.mounted` delivers `Work.Refresh` once on a fresh mount. The update
requests a load. Later, the host calls `Live.notify` with the
[feed's source](../../packages/ui-web/examples/orders/src/Orders/Feed.fl)
when the repository changes. Each listening table reloads its own filter and
page. A writer stops listening until its receipt triggers its own read.
Neither the feed nor `Refresh` becomes a public input.

Existing `let mounted = [...]` declarations still work. To add subscriptions,
move each initial message into `Life.mounted` and remove `let mounted`.
The [compiler tests](server.test.mjs) cover this conflict, message types,
purity and delivery against the latest model.

### Keep private code out of the browser

The one-module form above is useful for a server-only application or tests.
For a browser build, declare `Props` with its wire schema in the
[public module](../../packages/ui-web/examples/orders/src/Orders/Table.fl)
and add the following declaration there.

```flick
import Ui.Page
import Ui.Syntax exposing (plugin ports)

ports OrdersTable {}
```

In the private module, import `Input(..)` and `Props` from the public module
and declare `component OrdersTable`. The plugin's `collect` hook shares only
configuration labels, input names and type names. It generates `Input`,
`Config`, `Ports` and `server` in the public module. That module has no
dependency on the private implementation. Package only the browser modules,
as the [example build](../../packages/ui-web/examples/orders/stage.mjs) does.

Use one unique component name per split contract. Both declarations must be
in the same package and compiler group. Whole-project checks and builds
include both. When passing explicit paths to `flick check` or `flick expand`,
include both files. Run `just orders-expand` to inspect the complete example.

## Named requests

[Requests.fl](../../packages/ui-web/examples/orders/src/Orders/Requests.fl)
declares an input type, result type and policy per command.

```flick
import Orders.Contract exposing (Filter, Page)
import Ui.Core
import Ui.Syntax exposing (plugin commands)

commands {
  command LoadOrders Filter -> Page using Latest
  let load_orders filter = run (LoadOrders filter) Loaded
}
```

The input and result are named types. Use one top-level run binding per
declaration. It generates a pure `Filter -> Cmd`, a typed `Page -> Msg`,
`policy`, a `Handlers` service and `perform : Cmd ->{Handlers} Msg`.
An optional `type Msg = Loaded Page` before the bindings checks the declared
constructor. Command modules support `Latest`, `Exhaust`, `Queue n` and
`Concurrent n`. For a domain failure choose a sum type for the result.
The HTTP demo handles transport failures separately as `Offline` or `Failed`.
It never constructs a successful page to report an error.

[RequestsTest.fl](../../packages/ui-web/examples/orders/test/Orders/RequestsTest.fl)
injects a fake with `provide Handlers repo` and verifies admission, completion
by run ID and replay on a virtual clock. The [web driver](../../packages/ui-web/README.md#asynchronous-commands)
uses the same `policy` with an asynchronous HTTP implementation.
The parent routes child outputs to requests explicitly in
[Orders.Client](../../packages/ui-web/examples/orders/src/Orders/Client.fl).
The HTTP example and the live table share the local form. The live example
uses the public event port for submissions and stores orders in memory.

## Diagnostics and inspection

The plugin uses the compiler's tokens, source spans and AST builder. The
compiler parses user-written update branches and payload predicates in their
original scopes. A conflicting `bind` and `on_input`, a duplicate message or
an invalid command policy points to the offending text in the authored module.
`flick fmt` formats the surrounding Flick module and preserves block contents.
The plugin also supplies hover descriptions for common keywords.

Export `ui_sources` to expose message and command tags, policy names and
zero-based line offsets relative to the declaration. These contain no input
values. The [demo](../../packages/ui-web/examples/orders/stage.mjs) adds the
first line of each block when packaging its inspector. The inspector reports
the original file and one-based line for bindings, handlers and request sites.

## Change the plugin

The [plugin project](flick.toml) is written in Flick 0.5.0. Its
[entry module](src/Syntax/Entry.fl) implements the plugin WIT world and
delegates to [Syntax.Hooks](src/Syntax/Hooks.fl). The guest uses
`Plugin.Bindings` and `Plugin.Quote` from the pinned SDK. No Rust toolchain,
external generator or adjacent compiler checkout is needed to rebuild it.

```sh
just setup
just syntax-build
just orders-expand
just ci
just bundle-size
just orders-void-test
```

`just syntax-build` builds one Wasm component, copies it into
[ui-syntax](../../packages/ui-syntax/flick.toml) and refreshes the orders,
HTTP and host lockfiles. Keep these files together with guest changes.
Application projects only need the packaged component. The SDK and Wasm
backend are build tools for the plugin itself.

`just test-web` exercises the artifact through the stock compiler in isolated
[component](plugin.test.mjs), [page](page.test.mjs) and
[server](server.test.mjs) projects. `just bundle-size` compares the two
Filters implementations in release mode under the same module name, with
the demo's `ui_sources` export omitted.
