# Orders history, allocation and ownership

[Browser and transport](orders.md) · [Go heap and subscriber churn](go-profile.md) ·
[Portable recording contract](../../packages/ui-core/retention.md) ·
[DOM and trace limits](../../packages/ui-web/trace.md#lifetimes-and-byte-budgets)

## Reproduction

Use the workspace's pinned Flick 0.5.0 and the existing Node 24, Go and
Chromium installations. Run from the repository root. `just orders-history`
runs all three local profiles. To save raw data for comparison use separate
processes and keep the machine idle during each measurement.

```sh
just orders-build
node --expose-gc bench/web/history.mjs > /tmp/current.json
node bench/web/history-authoring.mjs > /tmp/authoring.json
node bench/web/go-profile.mjs > /tmp/go.json
just orders-bench
just ci
just bundle-size
just model
```

For a before/after comparison, build the earlier checkout with
`just orders-build`, then point `BASELINE` at that checkout's absolute
`packages/ui-web/examples/orders/dist` directory. Keep its runtime modules
resolvable from that directory. Run the same command with the two builds
in reverse order before treating a change as significant. The saved
[Node data](history-results.json) compares builds from the same uncommitted
workspace based on 125de45. The first was captured before the command delta
change. The base commit alone does not reproduce those local edits.

All Node durations use the process monotonic clock. The fixed-size tests
record microseconds per operation in batches. Each history sweep records
microseconds per entire session. Divide by the stated session length to
get the average cost of one delivery. Three warmup batches precede nine
measured batches. The reference counts for `Latest` replacements are one
active run, two scheduler events and three planner events per replacement.
`Host.elements` inspects every element of an already mounted root. A
matching control has the same number of buttons without bindings. The
stale binding invoked after close must leave the model unchanged.

Heap sampling is a separate pass. V8 samples allocation at 8,192-byte
intervals including collected objects. The estimate includes temporary
arrays. Prebuilt input messages are held by the harness throughout both
runs. Heap values cover the entire process after forced collections and
can include caches and compiled code. Serialized bytes count the complete
JSON object, including its envelope. Do not equate any of these measures
with resident process memory.

## Cost by workload

Both builds were measured on a shared Apple M4 Max with Node 24.22.3.
The table reports median elapsed µs and process CPU µs. A process CPU
sample includes all its threads. Large differences between the clocks
indicate scheduling or concurrent work. The unchanged controls show why
elapsed values from different batches cannot establish a release budget.

| Operation | Prior items | Before elapsed / CPU | After elapsed / CPU |
| --- | ---: | ---: | ---: |
| Effects.schedule | 64 | 2.70 / 3.25 | 1.75 / 3.85 |
| Effects.schedule | 256 | 5.43 / 5.45 | 3.24 / 3.27 |
| Effects.schedule | 1,024 | 15.98 / 16.07 | 9.81 / 10.38 |
| Log.record | 128 | 0.22 / 0.27 | 0.25 / 0.25 |
| Log.record | 1,024 | 0.78 / 0.79 | 0.81 / 0.82 |
| Log.record | 8,192 | 4.31 / 4.32 | 4.30 / 4.26 |
| Host.elements | 10 | 13.11 / 13.73 | 16.96 / 14.74 |
| Host.elements with handlers | 10 | 14.70 / 14.98 | 15.30 / 15.30 |
| Host.elements | 100 | 135.82 / 146.05 | 145.18 / 147.05 |
| Host.elements with handlers | 100 | 180.88 / 180.60 | 320.51 / 203.35 |
| Host.elements | 1,000 | 1,403.23 / 1,438.00 | 1,588.06 / 1,493.50 |
| Host.elements with handlers | 1,000 | 7,595.67 / 7,953.50 | 10,702.10 / 9,439.00 |

For a 1,000-button inspection, scanning all bindings for every element
is the largest measured operation. The unbound control performs the same
tree walk. This is a diagnostic traversal and does not run on every browser
keystroke. A binding index is a candidate for a dedicated experiment.
Within a managed delivery, the planner previously reversed both complete
command histories to extract a delta. It now takes exactly the new events
from a reverse list, preserving the original order of interruption and
promotion. The JS runtime still copies arrays on append. Log.record keeps
its full public forward list, so its work increases with prefix length.
The unchanged append and tree controls have no attributed speedup.

| Deliveries | Full elapsed / CPU µs per edit | Bounded elapsed / CPU µs per edit |
| ---: | ---: | ---: |
| 1,024 | 1.60 / 1.01 | 4.25 / 4.20 |
| 8,192 | 5.18 / 3.30 | 6.11 / 4.61 |
| 16,384 | 6.31 / 5.59 | 6.61 / 4.01 |

The opt-in recorder pays for UTF-8 sizing even on short sessions. Its
advantage is bounded storage and bounded work per append. The final session
ends exactly at the 128-entry limit.

| Mode | Entries | JSON bytes | Sampled allocation bytes | Heap before / active / released |
| --- | ---: | ---: | ---: | ---: |
| Full | 16,384 | 3,713,345 | 1,083,365,672 | 11,407,312 / 13,104,600 / 11,246,136 |
| Bounded | 128 | 29,472 | 41,398,992 | 11,249,896 / 11,265,152 / 11,251,944 |

For 120 synthetic slow-read replacements the following µs values are
p50 / p95 / p99. The worker resolves on abort. No transport is involved.

| Interval | µs |
| --- | ---: |
| Request to replacement start | 13.12 / 79.33 / 262.92 |
| Interrupt to join | 10.54 / 67.50 / 254.42 |
| Close through release with work active | 12.33 / 82.08 / 406.54 |

Exactly one current result was delivered in each run, with zero workers,
joins or quarantined providers remaining. Observer cost per record was
0.03, 0.30 and 2.17 µs at zero,
10% and full sampling. Encoding the 129-event full-sampling
window cost 53.45 µs per batch. These timings use a local
16 KiB trace cap. Serializing the 4,566-byte warehouse regression
alone took 14.47 µs. Parsing, source verification, folding
and the fake repository check took 223.14 µs, including a
local read of the staged source map. Neither operation runs on a commit.

Keep CI thresholds on bytes, event counts, one committed write and zero
remaining resources. Repeat independent runs on idle hardware before
selecting any time threshold. The [browser measurements](orders.md)
record per-round medians and the separate high-sample subscriber tails.

## Authoring and command delivery

The [two builds](history-authoring.json) compile equivalent modules under
the same names, with fresh output directories and a shared local compiler
cache. Both use the same Orders.Contract, a local handler record, release
JS and the rt runtime. Compiler time includes process startup and emission.
The sizes exclude the common runtime and helper harness. The generated
declarations omit inspector-only source exports. Each runtime sample has
5,000 cycles. Four warmups precede 15 measured samples in alternating order.

| Form | Build ms | Filters bytes / gzip | Requests bytes / gzip | Edit, search, reset µs | Load, ship, receipt µs |
| --- | ---: | ---: | ---: | ---: | ---: |
| Generated | 449 | 5,413 / 1,622 | 4,741 / 1,034 | 0.0686 | 2.7100 |
| Explicit | 459 | 5,413 / 1,622 | 4,793 / 1,039 | 0.0664 | 2.6968 |

The benchmark checks the edited text, cleared draft, reset intents, all
three command names, policies, completions and revisions. The small runtime
difference does not justify a separate fast path. Build times have one
observation per form. No compile-time threshold is warranted.

## Who releases the last reference

| Data | Live owner and teardown | What a reader may retain |
| --- | --- | --- |
| Local event, binding and widget | A committed slot keeps its handler across a keyed move. Removal revokes the channel, aborts the signal and runs cleanup. Reinsertion gets a new generation. | A stale emitter has no publisher and holds a weak reference to the trace. A diagnostic entry contains numeric identity only. |
| Screen and subscription | The root aborts listeners. The planner closes the ticket. The feed releases its last reader on close or lease expiry. | The schema-1 checkpoint keeps values, generation and next ticket. Replaying a source creates no subscription. |
| Async worker | The supervisor owns the abort controller, joins a cancelled worker and releases the provider after the last settlement. A timed-out worker is quarantined until actual settlement. | The planner can describe a request or receipt. No task, service or controller crosses the checkpoint. |
| Private Orders state | The application owns the receipt ledger. The HTTP client saves its unresolved intent before the driver can issue a write. The live table uses the original versioned operation for lookup. | Browser history eviction, clearing the inspector and reconnect cannot convert uncertainty into another write. |
| Inspector and transport | The inspector bounds interactions and queued projections independently. A pinned view owns a single separate copy. The transport retains its own ACK window and remounts older readers under current authorization. | An expired cursor reports the earliest retained position. A pinned copy cannot authorize an export after eviction. |

The [Chromium soak](../../packages/ui-web/test/history.test.mjs) remounted
a preview 20 times, moved the keyed outlet and replaced its generation
through 1,600 updates. All 220 retired emitters rejected input. After each
close the widget, observer and source gauges were zero. Heap after forced
collection was 1,240,188 bytes before mounting, 1,957,180 with the deliberately
retained callbacks and 1,889,468 after releasing them. This is a teardown
check with a warm browser process. It cannot establish a flat heap over
many hours. The [Go measurements](go-profile.md) likewise show a positive
residual above startup after the queues and listeners reach zero.

## Cross-host scope

The browser covers input, reset, hydration, resize, reorder, visibility,
worker cancellation and teardown. The original baseline predates [local targets](../../packages/ui-web/local.md)
and [resize subscriptions](../../packages/ui-web/widgets.md). A target
ticket holds no DOM reference. The root replaces the ref registry at commit
and clears it on close. A visible progress outlet adds one observer released
on hide, failure or disposal. The mobile
notebook and the VM shader sample do not implement an Orders subscriber.
Keep the following measurements separate when those adapters land.

* On SwiftUI and Compose, use the same 10, 100 and 1,000-row inputs. Record
  callback receipt and UI application with one platform clock, bridge bytes
  and superseded revisions per navigation. Rotate, background and resume
  between samples. Record the platform observer count after disposal.
* On wgpu, keep the pointer stationary, deliver one feed revision and then
  a burst. Record wake, submit and presentation independently. Count
  coalesced revisions, idle redraws, buffer allocations and pipeline builds.
  Verify the wake handle no longer reaches a closed root. `just wgpu-motion`
  exercises rendering and return to idle but cannot measure wake-to-present
  time for a real background feed.

No native frame duration is inferred from a JS callback, simulated clock,
VM update or offscreen readback.
