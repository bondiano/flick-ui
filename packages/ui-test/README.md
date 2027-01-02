# ui-test

Run component tests in Flick's normal `suite` and `test` blocks. From the
workspace root, `just test` exercises the package across all targets.
For one example, use `flick test -p ui-test --target vm --filter "shared cart"`
with Flick 0.5.0. No browser or platform adapter is required.

## Story and Scene

[Story](src/Ui/Test/Story.fl) mounts a program with any starting Model.
Send messages, inspect `Host.model`, and compare command names in order
(`Exact`) or as an unordered subset that counts duplicates (`Subset`).
`Story.resolve` consumes one outstanding request of that name at the given
path and sends the supplied result. The test supplies the result message
in the root's message type. No command body runs.

```flick
let root = Story.given counter 7
Story.send root Reset
Story.expect_commands root path name (Story.Exact, ["reset_after"])
Story.resolve root path name ("reset_after", Done)
expect (Host.model root) |> to.equal 0
Host.close root
```

[Scene](src/Ui/Test/Scene.fl) works on the same root. `Scene.click` and
`Scene.type_text` resolve a fresh binding each time. Selectors match exact
text, an explicit or implicit role, an `id`, or an `aria-label`. Ambiguous or missing
targets fail the test. For text shared by a wrapper and a control, the
interactive element takes precedence. Check text nodes in tree order with
`Scene.expect_text` and attributes with `Scene.expect_attr`.

Use `Scene.focus` and `Scene.blur` to cross a focus boundary, or
`Scene.enter` and `Scene.leave` to simulate pointer interaction.
`Scene.key root (Scene.Id "cancel") "Shift+Tab"` targets the nearest keyboard
handler. Unhandled Tab and Shift+Tab cycle inside a modal dialog.
`Scene.expect_focus` checks the committed node identity, which survives
keyed moves and expires on removal. Apply a projected kit command with
`Scene.command root (Kit.command cmd)`. The headless host resolves both
positioning IDs and leaves pixel measurements to browser tests.
See the [focus suite](test/Ui/Test/FocusTest.fl) for a complete example.

See the [keyed children](test/Ui/Test/RowsTest.fl) for mapped child outputs,
prop changes and a deliberately failed matcher captured by `to.fail_with`.
The [shared cart](test/Ui/Test/CartTest.fl) shows how a Scene can execute a
command inside a store provider while a Story simulates its result.

## Play and Replay

[Play](src/Ui/Test/Play.fl) attaches to a fresh single-program root before
its first message. Supply the program name and a pure declaration function
that returns the command name, policy, a positive millisecond delay and
a `State` callback. `Play.advance player 1000` runs callbacks due through
the next second of simulated time. The host handles admission, cancellation,
and queue promotion. Closing the root cancels outstanding timers.

[Replay](src/Ui/Test/Replay.fl) checks each delivery and returns a trace
of Models and command lists. Use `Replay.run program log` for direct Story
logs. For Play, capture `Replay.record root` and pass that session to
`Replay.managed program declaration session`. The declaration returns only
the name and policy. Replay verifies actual starts, including work promoted
from a queue, using completion receipts to identify runs. Keep expected
Models in test assertions, outside the recording.

The [counter suite](test/Ui/Test/CounterTest.fl) contains a typed fixture
verified against three Scene clicks and a clock-driven result, a replay
with no callback execution, and negative tests for edited recordings.
For a family of components use `Ui.Component.replay_family` to fold child
and mapped parent deliveries exactly once.

For a managed `Ui.Tree` use `Replay.tree app declare session`. Each external
input regenerates the parent deliveries. Replay checks those derived messages
against the captured entries and returns the final tree snapshot and command
starts. The [tree suite](test/Ui/Test/TreeTest.fl) covers two child emissions,
one admitted run and detection of a changed emission or extra receipt.


## Two peers on a virtual clock

[Simulation](src/Ui/Test/Simulation.fl) schedules typed packets in both
directions. Supply the delay or named fault to `offer`, then call `advance`
to obtain due deliveries in order. A seed fixes jitter. A disconnected
sender rejects new work while a dropped packet was already sent.
[Recording](src/Ui/Test/Recording.fl) counts widget lifetimes and rejects
late callbacks after disposal or key reuse. Run `just orders-scenario`
to try the [Orders example](../ui-web/examples/orders/SCENARIO.ru.md)
without a browser or server.
