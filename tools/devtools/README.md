# Flick DevTools

[Русский](README.ru.md)

[Troubleshoot Orders, inspect traces and pair MCP](ORDERS.md)

Run `just setup` once, then `just dev`. This builds the kit gallery and Orders browser and Go assets, then runs
`flick dev --project tools/devtools` with the JS runtime. Open
[Counter](http://127.0.0.1:4174/) in a browser. Use `FLICK_UI_PORT=9000 just dev`
to change the port. The server binds to 127.0.0.1 only.

## Inspect a delivery

Click **Increment** twice. Each click starts a Save command. Its **Saved**
result has its own sequence number. Select the first **Increment** to see
count 1 and saved 0. The page renders the recomputed view. The inspector shows
the instance's Model, props, store reads, changes and command chain.
**Resume** returns to count 2. If you click once more while paused, the
held count increases and Resume delivers that click, reaching 3.

Try [two roots](http://127.0.0.1:4174/?workspace). Pick **workspace**, toggle
the right counter and filter by `Workspace/Counter[right]` or the exact tag
`Increment`. The counters have independent Models and share a total from
`Ui.Store.snapshot`. Creation and removal show up in the diff.

Open [typed editors](http://127.0.0.1:4174/?editors) and select **editors**.
Type in **Order A**, click **Reverse**, then choose **Review A**. The first
editor keeps its path `Orders/Editor[A]` and generation. The dialog owns
`Orders/Review[A]`. Remove and restore A with **Toggle A** to see a fresh
generation. This example exposes action names and generations to the panel
and MCP. Drafts and the [provided context](../../packages/ui-core/slots.md)
stay in the page.

Each root keeps its initial Model, Flick message log and command run metadata.
Viewing an entry folds pure update through that delivery, including command
results already in the log. Replay never starts commands. Live handler,
subscription, store, command and dispatch messages queue in arrival order
while paused. Closing a root discards that queue and aborts outstanding work.

## MCP

Point a [Streamable HTTP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)
client at `http://127.0.0.1:4174/mcp`. Keep the page open. Each connected root
has a session ID that expires on disconnect. The endpoint rejects every
request with an Origin header. Tools run in the page through a separate
same-origin connection. Local processes can read the exposed data and
pause or resume the page. Only inspect development data you can share locally.

Start with `list_sessions`. Pass the returned `session` to every other tool.
Sequence numbers start at zero. For state lookup, -1 means the initial state.
Omitting the path selects the root for state, schema and dispatch.

| Tool | Additional arguments and result |
| --- | --- |
| `list_sessions` | Connected IDs and root names |
| `list_instances` | Optional `seq` to inspect historical paths |
| `list_entries`, `count_entries` | Optional `path` and `tag` filters |
| `get_entry`, `get_chain` | `seq` for one delivery or the entire causal chain |
| `get_state` | Optional `seq` and `path`. Defaults to live state even while paused |
| `diff_state` | `seq`, optional `from` and `path`. Defaults to the preceding state |
| `show_entry` | `seq` to paint and pause |
| `resume` | Flush held messages and show the live view |
| `message_schema` | Optional `path`. Returns the JSON Schema of the message type |
| `wait_commands` | Wait for at least one run after `since` and all such runs to finish. Optional `timeout` in ms, 1–30000, default 5000 |
| `dispatch` | `message` and optional `path`. Requires `just dev --allow-dispatch` |

For example, send this tools/call request after initialization and replace
SESSION with the counter session ID. Then call get_state to read the new count.
Tool data is JSON in the first text content block.

```json
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"dispatch","arguments":{"session":"SESSION","message":{"_tag":"Increment"}}}}
```

## Inspect another program

Use a separate development entry as in [Counter.fl](src/Counter.fl) and
[counter.mjs](public/counter.mjs). Derive Schema for Msg, export
`Inspector.messages Msg.schema` and pass it as `codec` to `inspectRoot` with
the app's `project`, `validate` and a command runner. The runner receives a
command and AbortSignal and returns a message or a promise. For nested apps
expose pure `instances(model)` and `describe(msg, model)` projections. Every
child supplies its own codec and a `lift` constructor to target that child.
See [Workspace.fl](src/Workspace.fl). Project public JSON data only.

The dev server, panel and message codecs live outside the release workspace.
`just bundle-size` traverses the release imports of a web counter and a
select-only program. `just e2e-js` exercises the browser, CLI and MCP endpoint.

## Preview and hot reload

Run `just preview` from the repository root after `just setup`. Open
[Orders](http://127.0.0.1:4174/preview?story=populated) or
[Counter](http://127.0.0.1:4174/preview?story=counter). The other Orders
links use `loading`, `empty`, `rejected` and `uncertain`. The story is in
the URL. Drafts stay in the tab and never register a preview session with MCP.

1. Type a filter and an order note. Select a few characters in the note.
   Edit the button caption in [Note.fl](src/Note.fl). The selection,
   direction, field identity and drafts survive the next build. Use **Reverse
   editors** to move the two keyed outlets. Composition defers publication.
2. Submit the filter. Pause delivery and click **Deliver response**. Make
   another edit. Resume to deliver one reply. With a populated table, ship
   an order, lose the reply, then use **Check receipt**. The fixture retains
   an unresolved write across owner replacement. It never connects to Orders.
3. Break the syntax and fix it. The alert shows Flick diagnostics while
   the last successful version remains interactive. **Verify replay** folds
   the current segment and compares commands and state without starting effects.
   **Restart preview** discards all local state.

The loopback supervisor outlives each `flick dev` child. It serves immutable
module URLs for each build. The browser stages imports, verifies a typed
snapshot and replays the compatible segment before patching a mounted root.
Counter, the real Orders client plus table, and the private note have separate
owners. An incompatible owner starts a new segment and retires its previous
deliveries. Older segments cannot be inspected. Reloading a stylesheet or
the [size widget](public/preview-widget.mjs) leaves both owners alone.

Compatibility is conservative and specific to Flick 0.5.0 JS output. A
standalone view body can change. Edits to generated helpers, command policies,
types and update code can reset the whole affected outlet. A shared dependency
can reset both. DevTools server edits require a restart. This fixture has two
independent roots and does not migrate arbitrary application state.

`just preview-perf` runs five fresh launches per story and one caption edit
per launch. Set `PREVIEW_ATTEMPTS` to change the count. Chromium is already
running. The project output starts empty and the compiler store stays warm.
Timings include the new text becoming visible and two animation frames.
See `.flick/preview-timings.json` for raw milliseconds, p50, p95 and errors.

### What survived the edit

The [Chromium test](test/preview.test.mjs) edits the generated
[Orders filter](../../packages/ui-web/examples/orders/src/Orders/Filters.fl)
and the note in a temporary project. The filter uses `state` and `bind`.
Both fields keep their DOM identity, the values “Анна” and “Ship later”,
and a backward selection from offset 4 to 1 in the focused note. Changing
the note's update or renaming its model field resets only the note. The
filter and the receipt for an unconfirmed shipment remain available.

For comparison, a local Vue 3.5.48 single-file component used two keyed
`v-model` fields backed by separate refs. In Chromium 161.0.8219.4,
`@vue/compiler-sfc` 3.5.48 and Vue's HMR runtime produced these observations
after the next tick and two animation frames.

| Edit | Vue SFC | Flick preview |
| --- | --- | --- |
| Change the note button text | Same fields, drafts, selection and one mount | Same fields, drafts, selection and two mounted owners |
| Change CSS padding | Same fields and focused selection | Same owners, stylesheet replaced |
| Change behavior | Reloading the SFC script replaced both fields and lost both drafts | The note update started a new segment for that owner |

The Vue probe used `rerender`, stylesheet replacement and `reload` directly.
It omitted Vite and file watching. It compares retained state only. The two
fixtures have different ownership boundaries. A change to a shared Flick
dependency can also invalidate both owners.

### Sample timings

Five launches per story on Apple M4 Max, Darwin 25.6.0 arm64, Flick 0.5.0,
Node 26.15.0 and Chromium 161.0.8219.4. Other builds were active. The
percentiles below use nearest ranks, so p95 is the slowest of five attempts.
Failures count attempts that did not show the requested result. Superseded
compilations also emitted diagnostics during this run.

| Story | Cold p50 / p95 (ms) | Edit p50 / p95 (ms) | Failed attempts |
| --- | --- | --- | --- |
| Counter | 4599 / 9329 | 3929 / 5457 | 0 / 5 |
| Orders, populated | 6096 / 11692 | 5020 / 7641 | 0 / 5 |
