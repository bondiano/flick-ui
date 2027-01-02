# Typed child slots and context

[Русский](slots.ru.md) · [Small applications](small-apps.md)

Run `just dev` and open [two editors and a dialog](http://127.0.0.1:4174/?editors).
Enter different drafts in A and B. **Reverse** moves both fields with their
drafts. Press Enter in A to open a dialog for the submitted value. Confirm
to return focus to A.

## Declare requirements at construction

The [editor](../ui-web/src/Ui/EditorExample.fl) receives a key as an
argument. Its factory also requires the page's labels.

```flick
type alias Labels = { field : String; review : String; accept : String }
type alias Draft = { key : String; value : String }

editor : String ->{Context.Read Labels} C.Program String Edit (N.Node Edit) (Action Unit Draft)
```

Inside the factory, `let labels : Labels = Context.read ()` reads the
nearest projection. Omitting the provider or a required field is a compile
error at the call. See [the failing placements](fixtures/SlotErrors.fl).

Build the children in `Context.with_value labels (fun () -> ...)` on each
render. A nested provider can override the value for a single row. A program
retains the context where it was built, even if placed elsewhere later.
Its handlers, update and view use that projection and stay pure.

Record aliases are structural. Project just the required fields. To distinguish
contexts with identical fields, define separate types and keep their constructors
private to the providing modules. Use [Ui.Store](src/Ui/Store.fl) for shared
state that changes over time.

## Route each child's outputs

```flick
type alias Model = S.Choice String Bool
type alias Event = S.Choice Edit Decision
type alias Part = S.Part Msg Model Event Unit

view : Page -> List Part
let view page =
  let controls =
    S.content [
      N.action Reverse "Reverse",
      N.action Toggle "Toggle A",
      N.element N.Stack [{ name = "role"; value = "status" }] [] [N.text page.status],
    ]
  let labels = { field = "Order "; review = "Review "; accept = "Confirm" }
  Context.with_value labels (fun () ->
    let keys = if page.visible then page.keys else List.filter (!= "A") page.keys
    let rows = List.map (fun key -> S.child key (editor key) Submitted |> S.left) keys
    let modal =
      match page.pending with
      | None -> []
      | Some draft -> [S.child draft.key (dialog draft) Confirmed |> S.right]
    List.concat [[controls], rows, modal]
  )
```

Here `S` stands for [Ui.Slot](src/Ui/Slot.fl). The two branches select types.
List order determines placement. Each editor owns a string and accepts `Edit`.
The dialog owns a Boolean and accepts `Decision`. The parent receives
`Submitted Draft` and `Confirmed String`. Swapping their output mappers is a
type error. A single child type needs no branch. For more types, nest
`Choice` and the corresponding `left` and `right` calls.

- Use `N.map` and `S.content` for an ordinary view function.
- Use `S.child key program route` for a child with its own Model. Each submit
  delivers an event even when payloads match. Replacing props or a route
  sends nothing on its own.
- Use `S.managed_child key program route { subscriptions; fallback }` for
  subscriptions and a local error view. `S.map_command Focus` adapts a
  child's command type to the host driver while preserving its owner.

The [price editor](../ui-test/test/Ui/Test/SlotTest.fl) follows incoming prices
until an edit. On conflict it keeps the draft and offers to accept the incoming
price. The [Orders test](../ui-web/examples/orders/test/Orders/SlotTest.fl)
runs generated `on` and explicit `let update` forms through the same slots
and checks the generated `ui {}` page against the same search contract.
The form receives a disabled flag and a search port. The summary receives
only counts. Slot placement checks props and mappers in ordinary Flick.
The page plugin checks public port references at the authored expression.
Generated pages share the client Model. Slots give each editor a generation
and a distinct trace path. They require no new syntax or compiler plugin.

## Direct placement or generated adapters

Run `just --command node tools/components/slot-probe.mjs` to compile the
same editor page twice. The [experiment](../../tools/components/slot-probe.mjs)
generates named, typed functions around the two branches in a temporary
copy. Both variants submit “Анна”, open the same review path and underline
`Confirmed` when it is wired to the editor by mistake.

| Flick 0.5.0 release module | JS bytes | gzip bytes | Expected mapper in the error |
| --- | ---: | ---: | --- |
| Direct slots | 5,625 | 1,764 | `{ key : String; value : String } -> _` |
| Generated adapters | 5,778 | 1,797 | `Draft -> Msg` |

These are module sizes excluding dependencies. Start with direct placement.
For repeated placements, a named function such as the price editor's `row`
can hide the branch and publish the precise signature.

## Identity and replay

`S.app { name; init; update; view }` returns an ordinary [Ui.Tree](src/Ui/Tree.fl).
Use a unique program name and key pair under each parent. A duplicate reports
`Duplicate slot Editor[A]` before publishing bindings. To change the component
type, change its name or key. Removing an editor retires its events, focus
requests and completions. For DOM moves also give the child's root element a
unique public `N.keyed` key. A component boundary adds no HTML wrapper.

Editing a direct leaf retains sibling nodes. Use `Web.project_cached` to
reuse their projections in the browser. Parent updates still refresh props,
context and event routes. See [measurements for input and moves](../../bench/web/slots.md).

| Entry | Replay |
| --- | --- |
| `Tree.mount app` | `Tree.replay app log` folds individual child and parent deliveries. |
| `Tree.managed app declare driver` | `Replay.tree app declare (Replay.record root)` checks actual starts after policy admission. |
| `let program = Tree.program app` and `Web.client program` | `Log.replay program.update program.init log` folds external inputs. Each update includes mapped parent deliveries. The host supplies subscriptions and command execution. |

Select **editors** in [DevTools](../../tools/devtools/README.md).
`Orders/Editor[A]` retains its path across moves. Removing and reinserting it
changes its generation. The dialog owns `Orders/Review[A]`. Check with
`just contracts`, `just ci` and `just bundle-size`.
