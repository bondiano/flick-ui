# Troubleshoot Orders in Flick DevTools

[Русский](ORDERS.ru.md) · [Local inspector and MCP setup](README.md)

Run `just dev --allow-faults` after workspace setup. Open **Orders HTTP** and
**Orders live** from <http://127.0.0.1:4174/>. Each page owns a fresh local
Orders host and its own ledger. Changes in one page cannot reach the other.
Reloading starts a new ledger and clears pending intents for this lab.
The standalone HTTP example keeps its normal session recovery. At most
eight lab processes can run at once. Each expires after 15 minutes.
Plain `just dev` leaves fault controls disabled. Neither command enables MCP
message dispatch. These pages and their local inspector are development entries.

## Did Ship commit?

1. In **Orders HTTP**, press **Pick element**, then **Отправить** on order
   1042. The picker consumes that click. Check the owning path, generation,
   row alias, and shared `Orders.TableView` binding. Return to live.
2. Check **Потерять ответ на следующую отправку** and press **Отправить**
   for real. Wait for the unknown-status notice. Select **Ship** in the
   inspector. The row is outlined if it still exists. In **What happened
   to the command?**, follow the declaration and run lines in `Orders.Requests`,
   `ShipOrder`, `Exhaust`, admission and start. Inspect the browser and
   server events under the same interaction ID. Host clocks are independent.
3. Server `committed` and browser `lost` can both be true. The client's
   certainty stays unknown until reconciliation. Do not send Ship again.
   While the inspector shows its snapshot, press **Синхронизировать** in
   the app. The table updates independently. **Return to live** and reselect
   Ship to see the receipt. An absent server sample proves nothing.

For an ignored or queued command, check the policy and active run. For a
discarded result or rejected binding, compare generations and revisions.
After a revision gap or missing ACK, inspect the fresh projection on resume.
The suggested next step never resends a command.

## Why did the table change?

1. In **Orders live**, type a letter and inspect **DraftChanged**. The
   binding links to `bind = draft`. Clear the field and press Enter twice,
   waiting for the revision to advance each time. The two **Search**
   interactions have distinct IDs and route Apply to `orders.search`.
2. Choose **Why did it render?**. The root can run its ordinary view while
   a table row keeps its DOM identity and has no subtree edits (`skip`).
   Compare the retained header, changed public props, revision, and observed
   DOM commits. A full view does not imply a DOM rebuild. Store reads and
   compiler holes are unavailable for this page.
3. Return to live and press **Move last order first** on the unfiltered
   fixture. Select the new projection. Order 1037 is outlined. **Network
   and rows** shows its alias moving from index 5 to 0. Check bytes, queue
   delay and frame timing in **Bytes and timing**. A browser frame is not
   evidence that a particular widget painted.
4. Use **Latency**, **Drop next reply** or **Disconnect** to test recovery.
   A dropped live frame closes that socket. Look for **resumed** and the
   latest projection. For repeated lifecycle signals compare `origin`,
   `ticket`, `seq`, `generation`, and `Suppressed`. For the progress chart,
   compare accepted props revision, widget generation, stale callbacks and
   wake observations. Native drawing evidence is unavailable here.

## Pair an MCP client

Expand **Pair MCP**. Configure the local MCP client to send the displayed
value in the `X-Flick-Inspect` HTTP header on each POST to `/mcp`. Keep it
private. `list_sessions` then includes that page's `orders-live` or
`orders-http` session. A session ID alone grants no Orders access. Closing
the page, losing the inspector connection, revocation or 15 minutes ends
inspection. Open a fresh page to pair again.

Pass `session` to each tool. Start with `get_trace` for recent interactions.
Supply one `trace` or `seq` to read events. `explain_render`, `explain_command`,
`get_network_patches` and `get_performance` accept the same selectors and
default to the selected snapshot or current interaction. For all five tools,
pass `limit` (1–32, default 16) and the previous page's `next` as `cursor`
until it is null. Offsets refer to the current list. Use a fixed trace
when comparing a snapshot. Each page keeps 128 interactions with up to 64
records per host each. Missing or evicted evidence is marked. Public
projections omit draft and customer text, raw order and operation IDs, and
credentials.

`get_chain` and `diff_state` accept interaction sequence numbers.
`show_entry` freezes an inspector copy. The app keeps processing events.
`resume` reads its latest state. The local counter still pauses on replay.
With `--allow-faults`, `simulate_latency` accepts `ms` from 0 to 3000,
`simulate_loss` drops the next response, and `disconnect` closes the live
socket. All three are disabled in history. `--allow-dispatch` is separate.

[LiveDebugger](https://live-debugger.hexdocs.pm/features.html) links
components to the DOM and traces callbacks. Here the inspector exposes
only the authorized projection and redacted events. [LiveView latency
simulation](https://phoenix-live-view.hexdocs.pm/js-interop.html#simulating-latency)
delays both directions across a browser session. This lab delays incoming
deliveries on one page only.

## Export a shipment regression

Build once with `just orders-build`. Run the following from the repository
root, offline, with the same compiler and dependencies. No running Orders
host, Chromium, database or credentials are needed for replay.

```sh
node tools/devtools/replay-orders.mjs tools/devtools/fixtures/warehouse.json
node tools/devtools/replay-orders.mjs tools/devtools/fixtures/browser.json
node tools/devtools/replay-orders.mjs tools/devtools/fixtures/http.json
node --test tools/devtools/test/orders-book.test.mjs
```

The three files are recordings from separate isolated Chromium pages. To
record one, search for **Анна**, wait for the single ready row and choose
one loss point. Edit the draft to **Илья** while the outcome is pending.
For a lost live projection use **Latency** to leave time for the edit
during recovery.

| Page | Before shipping 1042 | Recovery |
| --- | --- | --- |
| Orders live | Check **Потерять ответ склада на следующую отправку** | Observe unknown status and press **Синхронизировать** once. |
| Orders live | **Drop next reply** | The socket reconnects and receives the confirmed projection. No receipt command is needed. |
| Orders HTTP | Check **Потерять ответ на следующую отправку** | Synchronize once. The application receipt triggers the refresh. |

Wait for **Отправлен** and the server evidence, then select **Ship**.
Open **Preview offline regression**. Review the proposed `expect` block.
**Download JSON** saves the preview explicitly. For a paired MCP client,
`export_regression` accepts `session` and an optional `seq` or `trace`.
It returns the JSON as tool content. It cannot take a filename, resume
a page or dispatch a message. An early pinned snapshot stays incomplete.
Return to live and reselect Ship after recovery. Run the first command
above with the downloaded path in place of the sample file.

The recorder keeps one candidate for order 1042, starting from the last
idle commit before Ship. Version 1 accepts the empty string, Анна, Илья
and 1042 as synthetic field values, encoded by fixed aliases. Use a single
paste or field replacement for an edit inside the recording. Intermediate
arbitrary drafts, unsupported actions, missing callbacks, lost history,
stale generations and changed source mappings can make export unavailable.
Earlier unrelated edits can already have been evicted. The operation alias
is local to this recording. The HTTP adapter checks object identity with a
weak set. Live settlement must match the generation and issued revision.
An ACK only reports transport progress.

`checkpoint` is separate from the absolute delivery sequence. Browser
timestamps order the delivery, signal and resource streams. Server times
belong to a separate monotonic clock. The runner folds compiled pure
updates once per delivery, checks emitted command intents against observed
starts and completions, and replays lifecycle samples through
`Ui.Lifecycle.step`. The resource adapter records widget and source intents.
The in-memory repository counts executions before applying each transition.
A duplicate fails even when both generated HTML strings are identical.
The proposed oracle requires one write, one shipment execution, the shipped
row and zero real effects. Changing the recording cannot relax the oracle.
A schema or decision mismatch reports a path, absolute position and reason
without quoting the offending value.

## Diagnostic retention

The inspector keeps up to 128 interactions and 512 KiB of serialized UTF-8
evidence. Each host contributes at most 64 events per interaction. Pending
projection joins have a separate 128-item, 512 KiB cap. One paused copy and
the latest public projection are separate. A single oversized item is dropped
and counted. The server bridge retains at most 512 journal entries per peer.
`get_trace` returns `earliest`, `nextSeq`, `bytes`, `queuedBytes`, `pinnedBytes`,
`dropped` and `oversized`. For stable polling, pass `startSeq` instead of a list offset.
Results are oldest first, starting at that absolute position. An evicted
cursor returns no items, `evicted: true` and the earliest available `next`.
An expired absolute sequence fails with the earliest
available position. A paused copy remains visible after eviction but cannot
authorize an export. Closing a page clears the book and candidate. Neither
retention nor export changes the application's unresolved shipment intent.

A regression has its own 32 KiB compact JSON limit and at most 64 deliveries,
64 screen samples and 64 resource observations. Missing required evidence
blocks export. The canonical application recording and transport resend
buffer have independent policies.

### Run a downloaded case on every portable target

Run `just orders-replay /absolute/path/to/fixture.json` or `just orders-replay`
to check all three recordings in this checkout. With the tools and dependencies
already installed, the runner uses only local files. It validates the whole
recording, including command metadata, receipt identity, lifecycle and resource
intents, in a fresh Node process. Only checked aliases, literals and a closed
set of constructors can enter a temporary Flick test. VM, JS and Go each
fold the exact delivery order from the recorded checkpoint with absolute
sequence checks and no driver. A second witness exercises the independent
[virtual repository scenario](../../packages/ui-web/examples/orders/test/Orders/Export.fl).
The three targets share the application update and expected single shipment.
Temporary sources are removed at exit. No file is written to the source
session or to an MCP-supplied path.
