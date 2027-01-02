# Four small Flick applications

[Русский](small-apps.ru.md)

For a local field inside a component, start with `state` and `bind`.
In [Orders.Filters](../ui-web/examples/orders/src/Orders/Filters.fl)
the draft belongs to this instance. Typing changes the draft and submitting
the form sends its current value.

```flick
state { draft = "" }
output Apply String
on Search = if props.disabled then stay else emit (Apply draft)
```

```flick
form { on_submit = Search }
  input { label = "Search"; ref = SearchField; bind = draft }
  button { type = Submit } (text "Find")
```

The [syntax plugin](../../tools/components/README.md) supplies the input
message and assignment. To validate or transform each edit, replace
`bind = draft` with `value = draft; on_input = Edit` and handle `Edit`.
Keep one writer. In a hand-written view, `N.text_input model.draft Edit`
means `N.input model.draft [N.on_input Edit]`. In the pure update,
`Edit value -> { ...model; draft = value }` changes only that field.
Add `Ui.decorate` for a label or a keyboard binding. The controlled value
and the existing input handler take precedence.

The [Orders test](../ui-web/examples/orders/test/Orders/SlotTest.fl)
gives the generated form a name without rebuilding its children.

```flick
let named form = Ui.decorate [{ name = "aria-label"; value = "Фильтры" }] [] form
let view = fun model -> program.view model |> named
```

The test types into the bound input, checks the [local ref](../ui-web/local.md)
and submits the form. Both the short and explicit updates send one search
per submission. Only the child can construct `Focus SearchField`.

The equivalent Vue template uses a local `draft` ref and an `apply` callback.

```html
<form @submit.prevent="apply(draft)">
  <input v-model="draft" aria-label="Search">
  <button>Find</button>
</form>
```

Flick's explicit version adds a message and a transition for edits. That
makes the input visible to the same log and replay as a submitted search.

## From a local update to Save

The [counter](../ui-router/test/Ui/SmallCounterTest.fl) needs four
declarations. Import `Ui` and `Ui.Node as N`. The library examples below
use ordinary Flick with no component plugin.

```flick
type Msg = Increment | Reset

let update count = fun
  | Increment -> count + 1
  | Reset -> 0

let view count = N.row [N.text (show count), N.action Increment "Add", N.action Reset "Reset"]

let counter = Ui.sandbox { name = "Counter"; init = 0; update; view }
```

An explicit program has the same declaration count here, but wraps every
model-only result in `Core.stay` and writes each button's click binding and
text child. A sandbox does that wrapping once. A text action has
`type="button"`, so use a submit button for form submission.

Save adds four declarations in the example, `PageMsg`, `Cmd`, `Page` and
`page`. The page reuses `N.map Count (view model.count)`. It requests
`Store model.count` on Save and accepts `Saved value` from the host.
The test resets the counter before that reply. The current count is zero
and the saved count is one. The host supplies the driver and its
`Exhaust` policy. Replay has no driver.

## Three extensions

Counts include top-level types and values before the test suite, with each
signature and definition counted once. Each suite also compiles an
explicit version of the control or descriptor it replaces.

| Example | Declarations | What to change |
| --- | ---: | --- |
| [Keyed TodoMVC](../ui-router/test/Ui/SmallTodosTest.fl) | 9 | Replace the explicit input with `N.text_input`. The parent maps row messages with `N.map (At item.id)`. `visible` derives a filtered list from the only copy of the tasks. |
| [Registration](../ui-router/test/Ui/SmallRegistrationTest.fl) | 5 | Replace two hand-written field descriptors with `deriving Schema, Prelude.Form`. The draft can contain “x”. Only a valid integer reaches the submission. A host can handle that submission later. |
| [Keyboard autocomplete](../ui-router/test/Ui/SmallAutocompleteTest.fl) | 11 | Keep the key handler when adding a controlled input. A search needs an explicit command result and a driver with `Latest`. The test cancels the first read, ignores its late response and picks Amman with the keyboard. |

Use an ordinary mapped view for a row whose state belongs to the parent.
Give the child a lifetime when it owns a draft, a command or a subscription.

## Check an edit

From the repository root, edit one example and run one command. The tests
mount real in-memory roots and inspect their output. They require no server.

```sh
just --command flick test -p ui-router --target vm --filter Ui.Small --forbid-only --warnings-as-errors
```

Replace `vm` with `js` or `go` to check the other backends. To inspect a
rendered page, edit the linked Orders component, run `just orders` and
open the address printed by the server.
