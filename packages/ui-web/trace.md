# Tracing an Orders interaction

Use [the trace tests](examples/orders/trace-host.test.mjs) to follow an HTTP reply
lost after the warehouse commit, then repeat a search and ship over a live
connection. They start a Go process, inject [the recorder](js/trace.mjs) in
Chromium and print separate client and server sequences. Run from the repository
root with the pinned Flick toolchain and Chromium available.

```sh
just orders-trace
```

The command prints the two hosts separately. For a lost HTTP response,
look for one server `committed`, a browser `unknown`, one subsequent
`receipt` and a fresh projection. In the live case an already confirmed server projection
can resume without a receipt query. The HTTP client retains a sampled correlation
ID in memory across the unresolved write and its lookup. A reload starts new
diagnostics and still uses the original private receipt key for recovery.

The [shared scenario](examples/orders/scenario.test.mjs) also verifies both
loss boundaries in Chromium. A live browser which misses a confirmed result
records `unknown`, then `resumed` and the authoritative delivery on the same
trace. Only a missing warehouse response starts a new Receipt worker.
Programmatic messages record updates. For a control outside the Flick tree,
`root.sendEvent(event, message)` records the native event and queue delay.
The DOM event itself stays out of the replay log.

| Question | Where to look |
| --- | --- |
| Did the host accept the click? | Find the browser `binding` and `send`, then the server `receive`. A `rejected` before `handler` identifies an access failure. |
| Was it waiting? | Compare `requested`, `admitted` and `started` for one run. The latter reports `queueMs` when the worker enters. A superseded or cancelled request can end without a start. |
| Did the repository change? | Look for `committed`. The HTTP lookup distinguishes `receipt`, `rejected`, `missing`, `expired` and `conflict`. An absent record leaves the outcome unknown. |
| Did the view update? | Follow the browser `receive`, `dom` and `frame` for the same interaction and final sequence. A `superseded` commit never got its own observed frame. |

## Inspect a local Orders page

Use [the inspector and MCP walkthrough](../../tools/devtools/ORDERS.md) to
compare the same interaction in a page and in a paired client. Each lab
owns a separate ephemeral Go process. The application reports accepted
projections and public counters. The inspector assigns row aliases locally.
Neither the session grant nor order identifiers enter exported records.
A `lifecycle` sample identifies a local observer ticket, generation, input
origin, sequence and ordered action. `Suppressed` marks a sample that did
not produce an edge. A rejected patch with `result=gap` preserves the last
accepted revision. The browser reconnects for a full projection.
[Host support](../ui-core/lifetimes.md) distinguishes these observations
from unavailable native visibility and GPU evidence.

## Connect a local observer

A development entry can import this module before mounting either browser root.
The normal Orders assets omit the module. The tests inject it before page load.
The collector requires no new route, SDK or dependency.

```js
import { createTrace } from './js/trace.mjs';

const trace = createTrace({ sample: 1, capacity: 1024 });
globalThis.ordersTrace = trace;
// Mount the application. In other applications pass trace explicitly to
// mount(container, app, { project, validate, trace }) and createDriver.
const snapshot = trace.snapshot();
console.table(snapshot.events);
```

For the standalone Go host set `FLICK_ORDERS_TRACE=1` before launch. The
[application journal](examples/orders/http/src/Orders/Journal.fl) writes JSON
batches to standard error. A scoped writer drains at 25 ms intervals, admitting
up to 256 records per batch and reporting dropped arrivals. Shutdown can
discard an unfinished batch. The regular example keeps this sink disabled.
An embedding application can supply its own `LiveRoutes.create_observed`
observer. Its callback should only enqueue bounded metadata.

Join observations by `trace`, a fresh 32-character lowercase hexadecimal
interaction ID. The HTTP client adds `X-Orders-Trace` only for sampled work.
A live event uses its separate `trace` field. Never use correlation IDs to
authorize a request, identify a customer, deduplicate a write or look up a
receipt. The transport sequence protects against repeated delivery. A new
click with the same query gets a new identity. The application owns the
business operation and can confirm it without disclosing its key.

| Observation | Evidence |
| --- | --- |
| `binding`, `rejected`, `update` | Root-local delivery sequence, input queue delay for native events, whether update returned the same model reference and the number of requested commands |
| `handler`, `requested` | The generated [Orders declarations](examples/orders/src/Orders/Requests.fl) supply command, policy and absolute declaration and run lines through the HTTP demo's source table |
| `queued`, `ignored`, `overflow`, `admitted` | Decision on a specific request, including a queued request promoted during a later delivery |
| `started`, `service`, `interrupted`, `joined`, `stale`, `resolved`, `failed` | Worker progress, actual service entry, cleanup and completion. A synchronous close in a start observer can prevent service entry |
| `authorized`, `committed`, `receipt` | Decisions at the host and repository. Only the application reports a write. A timeout, a command return or an ACK cannot establish that fact |
| `receive`, `projection`, `ack` | Revision, generation and row count when available. `bytes` measures application UTF-8 bytes, excluding HTTP headers, transport framing and compression |
| `view`, `skipped`, `dom`, `frame` | Full render, point patch, adoption or deferred paint. DOM records count descendant elements. A frame records the next animation callback after commit. This does not establish physical display |
| `widget-mount`, `widget-update`, `widget-hide`, `widget-show`, `widget-dispose`, `widget-stale` | Owner generation and resource acquisition index, with a stale callback attributed to the old owner even after key reuse |

A worker ticket remains with the original request in the host, separate
from the replay log. `trace.with(id, fn)` scopes synchronous work. Pass
`run.ticket.trace` explicitly across asynchronous boundaries. An empty ID
preserves the head-sampling decision. The host implementation never tries to
reconstruct missing outcomes from the final UI.

## Timing, retention and privacy

- Read `at` in monotonic milliseconds on each host. Compare durations only
  within that clock domain. The browser measures the synchronous update,
  the render through commit hooks and the delay to the next animation frame.
  A newer commit before that callback supersedes the older observation.
- There is at most one scheduled frame observation per root. Closing cancels
  it. `metrics.wakes` counts those observed browser callbacks. `observers`
  counts active resize, scroll and widget visibility listeners. `widgets`
  tracks acquired resources and `rejectedCallbacks` counts dropped widget
  deliveries. The host calls `trace.resource('source-open', { generation })`
  and the matching `source-close` for the source it owns. A retained server
  instance can outlive a browser connection. `live.inspect().sources` counts
  retained OrdersFeed listeners. Server observations report subscription
  counts for just the addressed generation. Ship moves from one at authorization
  to zero while writing, then back to one on confirmation. Fields with `-1`
  carry no observation. Native screen observers and GPU window wakes require
  their own host evidence.
- Resource gauges cover all observed lifetimes. Stage counts, total
  `queueMs` for command admission through start, and `inputQueueMs` cover
  sampled interactions. Metric keys come from a fixed vocabulary. Request
  IDs, generations and line numbers are record fields only. Raw messages,
  paths, operation IDs, cookies, query text and user-defined names are
  excluded by the allowlist. Keep the existing local model inspector private.
- Omit `trace` to skip collection. `sample` is a probability from 0 to 1,
  default 1. The local ring retains 1024 records by default, configurable from
  1 to 65536. `dropped` counts evictions. Reading a frozen event or copying a
  snapshot cannot affect the interaction, log, replay or command admission.
- A custom `sink(batch, signal)` runs in a later task. At most one batch of
  up to 64 records is in flight. A slow sink loses overwritten unconsumed
  records. Failures increment `exportFailures`. `exportDrops` counts missed
  and failed records. `trace.close()` stops intake, cancels timers, signals
  the in-flight exporter and discards queued exports without waiting. The
  final snapshot remains readable. Close the root first to capture cleanup.
  Run CPU-intensive export in a worker. Synchronous JavaScript still shares
  the browser event loop.

## OpenTelemetry and local checks

Pass `createTrace({ logger })` with an application-supplied
[OpenTelemetry Logs logger](https://github.com/open-telemetry/opentelemetry-js/blob/main/api/src/logs/Logger.ts).
The adapter calls `logger.emit` with an event name such as
`flick.ui.admitted` and sanitized [attributes](https://github.com/open-telemetry/opentelemetry-js/blob/main/api/src/logs/LogRecord.ts).
It leaves [wall-clock timestamps](https://opentelemetry.io/docs/specs/otel/logs/data-model/)
to the SDK. The correlation ID is a log attribute. For distributed spans let
the host propagate its existing request context and attach the correlation
ID to the active span. Keep high-cardinality values out of metric labels.
The tests supply a recording and failing logger at the SDK boundary.
No external collector is needed.

After `just build`, run `node --test packages/ui-web/test/trace.test.mjs`
for independent clocks, scheduler policies, replay, exporter failure and
Chromium cleanup. `just trace-bench` measures six rotated runs of
5000 identical sequential commands per mode after warm-up, checking starts,
deliveries and ring bounds on every run. On Node 24.22.3, macOS arm64, one
local run gave the following microseconds per command.

| Collection | Median | Minimum | Maximum |
| --- | ---: | ---: | ---: |
| Disabled | 5.92 | 5.64 | 6.42 |
| Enabled | 12.11 | 11.42 | 13.20 |
| Sampled at 10% | 7.03 | 6.58 | 7.24 |

This measures the scheduler plus a trivial service with a local recorder.
It excludes network, browser paint and external exporter costs. Re-run on
the target machine before setting a performance budget.

## Lifetimes and byte budgets

`createTrace({ capacity, byteCapacity })` defaults to 1,024 events and
1,024 bytes per slot pooled across the ring. An event is charged by the
serialized size of its allowlisted ASCII fields. `readFrom(cursor)` returns
the retained suffix and the absolute next cursor. An expired position
returns `{ error: 'evicted', first, next }`. `snapshot()` reports
`earliest`, `next`, `bytes`, `oversized`, `lastOversizedBytes` and cumulative
drops. A single oversized event consumes a position and evicts the prefix.
The exporter skips the gap and counts unsent records. Its in-flight batch
is a separate allocation of at most 64 already sanitized events.

Use `history: boundedHistory()` from [history.mjs](js/history.mjs) with
a generated `Ui.Web` application to bound **local inspection**. The DOM
default remains the complete application log. Pass immutable JSON data
only. A bounded root keeps a schema-1 checkpoint separate from at most
128 entries and 65,536 bytes of UTF-8 entry JSON. The checkpoint has
its own 65,536 byte limit. Limits are configurable as `entries`, `bytes`
and `checkpointBytes`. Rollover starts a new interval at the pre-update
Model. A single oversized entry advances the interval past its result.
Snapshots from hydration or a stream start a fresh interval. Any failed
checkpoint stops local recording. The committed message is still available
to the synchronous `onCommit(model, delivery)` callback. For a batch this is
the last delivery. No command sink runs during `inspectHistory(app, log, seq)`.

The interval is `[log.first, log.next)`. A retained position returns a Model.
A gap, a bad checkpoint, an expired position or a closed root returns an
explicit error. Closing clears the bounded log. Revocation uses
`root.forgetHistory()` after the clearing update. A previous diagnostic
view belongs to its reader and cannot be used to resume a root. The
[portable scheduler checkpoint](../ui-core/retention.md) is server-only.
