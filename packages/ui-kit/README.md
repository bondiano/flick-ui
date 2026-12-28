# Headless UI kit

[Русский](README.ru.md)

Run `just dev` at the repository root and open [the gallery](http://127.0.0.1:4174/kit).
Try typing in Search docs, changing tabs and selecting a language. These are local
examples. The external docs site migration is tracked in [#14](https://github.com/bondiano/flick-ui/issues/14).

## Start with a program

Each example below is a Flick expression bound to an MVU program. Choose one,
give it a unique ID and use `Host.mount` for tests or `Web.application` with its
Model schema for the browser. The kit supplies behavior and ARIA. You own the layout,
colors and visible focus styles.

```flick
import Ui.Kit as Kit
import Ui.Kit.Choice as Choice
import Ui.Kit.Controls as Controls
import Ui.Kit.Field as Field
import Ui.Kit.Overlay as Overlay
import Ui.Node as N

let language = Choice.program Choice.Select { id = "lang"; label = "Language"; items = ["EN", "RU"] }
let fruit = Choice.program Choice.Listbox { id = "fruit"; label = "Fruit"; items = ["Fig", "Pear"] }
let guide = Choice.program Choice.Tabs { id = "guide"; label = "Guide"; items = ["Start", "API"] }
let search = Choice.program Choice.Combobox { id = "search"; label = "Search"; items = ["API", "Install"] }
let actions = Choice.program Choice.Menu { id = "actions"; label = "Actions"; items = ["Copy", "Paste"] }
let theme = Choice.program Choice.Radio { id = "theme"; label = "Theme"; items = ["Dark", "Light"] }

let updates = Controls.program Controls.Checkbox "updates" false
  (fun attrs msg -> Controls.button attrs msg [N.text "Email updates"])
let sound = Controls.program Controls.Switch "sound" true
  (fun attrs msg -> Controls.button attrs msg [N.text "Sound"])

let email = Field.field_example
let contact = Field.form_example

let review = Overlay.example { mode = Overlay.Dialog; id = "review"; name = "Review" } "Publish?"
let remove = Overlay.example { mode = Overlay.AlertDialog; id = "delete"; name = "Delete" } "Delete draft?"
let info = Overlay.example { mode = Overlay.Popover; id = "info"; name = "Details" } "Version 1"
let saved = Overlay.example { mode = Overlay.Toast; id = "saved"; name = "Save" } "Draft saved"
let help = Overlay.example { mode = Overlay.Tooltip; id = "help"; name = "Help" } "Press F1"
```

## Keyboard and focus

| Widget | Interaction |
| --- | --- |
| Select | Space or Enter opens the list. ↑/↓ or a prefix highlights an option while focus stays on the trigger. Enter selects, Escape cancels. |
| Listbox | ↑/↓, Home, End or a prefix moves focus. Repeat a letter to cycle. Space or Enter commits. |
| Tabs | ←/→, Home and End focus and activate a tab. Tab moves into the visible panel. |
| Combobox | Typing filters the list. ↑/↓ highlights, Enter accepts and Escape closes. Focus stays in the input. |
| Menu | Enter, Space or ↓ opens the menu. Navigate by ↑/↓ or prefix. Activation and Escape return focus to the button. |
| Radio group | Arrows move and select. Space selects the focused option. Only one radio is in the tab order. |
| Checkbox | Space or Enter toggles `aria-checked` without changing the label. |
| Switch | Space or Enter toggles the switch and keeps focus. |
| Field | Editing updates the controlled value. Blur validates. Enter submits. |
| Form | Enter or the submit button validates and focuses the first invalid field. |
| Dialog | Focus moves to Close. Tab and Shift+Tab wrap inside. Escape restores the opener. |
| Alert dialog | The safe action receives focus before Delete. Tab stays inside. Escape cancels. |
| Popover | Space or Enter opens and focuses Close. Tab can leave. Escape returns to the opener. |
| Toast | A persistent polite live region announces the message. Opening keeps focus in place. Activate Close to dismiss. |
| Tooltip | Focus or hover reveals the description. Escape dismisses it. The tooltip itself never takes focus. |

## Supply your markup

Keep the supplied keys, attributes and handlers when changing a part. For instance,
replace the tab panel contents while retaining its relationship to the tab.

```flick
render : Choice.Render
let render part spec =
  match part with
  | Choice.Panel i -> N.Element { ...spec; children = [N.text ("Article " ++ show i)] }
  | Choice.Trigger -> N.Element spec
  | Choice.Group -> N.Element spec
  | Choice.Item _ -> N.Element spec

let articles = Choice.custom Choice.Tabs { id = "articles"; label = "Read"; items = ["A", "B"] } render
```

- [Controls](src/Ui/Kit/Controls.fl) passes the attributes and activation message to your renderer. Keep the accessible name stable.
- [Field](src/Ui/Kit/Field.fl) provides a single email field and a contact form. Use `Field.parts prefix description model descriptor` to arrange `label`, `input []`, `description` and `issue`. `Field.program prefix spec emit view` uses [Ui.Form](../ui-router/src/Ui/Form.fl). Your submit adapter receives the validated payload and attempt number. Reply with `Form.Accepted` or `Form.Rejected` for that attempt. The demo only emits the number.
- [Overlay](src/Ui/Kit/Overlay.fl) provides `Overlay.program spec render`. Compose `trigger`, `panel`, `description`, `close` and `confirm` as needed. Place Close inside a dialog and outside a toast's live region.

## Apply commands after commit

In a [Scene test](test/Ui/ChoiceTest.fl), import `Ui.Host`, `Ui.Core`, `Ui.Test.Scene`
and `Ui.Test.Story` as Host, Core, Scene and Story. Use the listbox above inside a test.
Typing “p” should focus Pear while Fig stays selected.

```flick
let root = Host.mount fruit
Scene.focus root (Scene.Id "fruit-0")
let _ = Scene.key root (Scene.Id "fruit-0") "p"
let commands = Story.commands root (Core.root_path "fruit")
List.each (fun cmd -> Scene.command root (Kit.command cmd)) commands
Scene.expect_focus root (Scene.Id "fruit-1")
Scene.expect_attr root (Scene.Id "fruit-1") "aria-selected" (Some "false")
Host.close root
```

The [browser example](../../tools/devtools/public/kit.mjs) imports `command` from the
compiled `Ui.Kit` and [hostCommand](../ui-web/js/commands.mjs) from the DOM host.
Use `project` and `validate` from the same Flick build as the app.

```js
mount(container, app, {
  project, validate,
  onCommand(cmd) {
    const operation = command(cmd);
    if (operation.op === 'emit') container.dataset.value = operation.value;
    else hostCommand(container, operation);
  },
});
```

`Focus id` moves focus. `Position popupId anchorId` positions the menu, popover or
tooltip against its trigger. Scene checks both IDs without measuring geometry.
Handle `Emit id value` in the parent. The gallery stores the last value on the container.

The DOM supports all 15 widgets. The terminal capability check accepts select,
tabs, field, checkbox, radio and switch. Use `Choice.for_host`, `Overlay.for_host` or
`Kit.supported Kit.Terminal "form"` at construction and handle `Err` there. The terminal
renderer is tracked in [#19](https://github.com/bondiano/flick-ui/issues/19).

Run `just e2e-js` for JS and browser tests and `just bundle-size` for the
[select-only](src/Ui/Kit/Select.fl) release budget.
