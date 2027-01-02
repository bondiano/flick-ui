# Orders on Chromium and Go

[Русский](orders.ru.md) · [Browser data](orders-baseline.json) · [Subscriber data](orders-tails.json)

From the repository root with Flick 0.5.0, Node 24 and the existing Playwright
installation, run the following. Set `CHROME_BIN` to an absolute executable
path to use a specific Chromium. Otherwise the runner uses Chrome.

```sh
just orders-build
node bench/web/orders.mjs --smoke
RESULTS=/tmp/orders.json node bench/web/orders.mjs
RESULTS=/tmp/subscribers.json node bench/web/orders.mjs --tails
node bench/web/orders-report.mjs /tmp/orders.json
node bench/web/orders-report.mjs /tmp/subscribers.json
```

The build uses JS release with JSON IR and the default Go profile, both with
warnings as errors. Each case starts a fresh Go process on loopback with an
in-memory ledger. No database or production proxy participates. Browser cases
use a fresh context at 1280 × 800. The full run uses two rounds, each with
one discarded warmup and three measured repetitions per case. The separate
subscriber run uses 25 repetitions per round. Each healthy client position
therefore has 100 measurements across the two rounds. The nearest-rank
report includes p95 from 20 samples and p99 from 100. `runP50` retains both
round medians. Keep raw files alongside the report when comparing changes.

## Reading the clocks

- Chromium measures synchronous input dispatch through the resulting value
  and caret check, or dispatch through the first matching DOM mutation, then
  the next animation-frame callback. This is a frame observation. It cannot
  establish physical display latency. Page navigation includes asset loading.
- Traced shipments join browser and Go events by the same #47 interaction
  before removing identifiers. The report subtracts timestamps only within
  one process. Browser send to receive includes transport and server work.
  Reply to DOM includes client projection. Go records queue, runner,
  result to projection and projection to send. The last span combines diff,
  encoding and scheduling. There is no separate per-codec timer.
- Node measures the fixture POST through both tabs observing a reorder, and
  separately through each WebSocket peer decoding and acknowledging an update.
  Throughput counts healthy deliveries per second over two serial changes.
  The client, loopback and Go process all contribute.
- HTTP response lengths and WebSocket frames are serialized UTF-8 bytes.
  HTTP Resource Timing separately reports encoded body size and browser
  transfer size. No estimate of compressed WebSocket or TCP bytes is made.
- The browser trace is off, sampled at 10%, or on. Go emits only correlated
  events to a separate stderr consumer. Browser snapshots are taken after
  actions. Collector export is outside the measured browser action. Short
  sampled cases can legitimately contain no sampled shipment.

## Contracts and limits

A double click sends one shipment. The fully traced run requires one server
commit. The test verifies ordered keys, six statuses and the retained row
count. Draft edits send no search and preserve the caret. For a busy input
the browser substitutes one typed SlowSearch, waits for Go to start work
and types before the response. A fresh live tab after shipment must match
the incremental table. Both tabs retain an unaffected node across a push.
The live-only pager shows two of six orders. No sort control is available.

The separate local table uses the staged Orders.TableView, HTML writer,
DOM adoption and live region with deterministic 10, 100 and 1,000-row inputs.
It checks matching trees, focus, resize, a keyed swap, reset, revocation of
the original button and final disposal. These are local rendering costs.
SwiftUI, Compose and wgpu require their own platform measurements.

One subscriber withholds its first ACK. Every healthy peer must decode both
revisions, the slow peer must disconnect, and all peers resume concurrently
to revision 2. A frame is limited to 16 KiB, a queue to two frames and
32 KiB. The final eight-peer case per round waits for real lease expiry and
requires zero listeners, peers and retained leases with balanced feed starts
and stops. Double pagehide must restore source, widget and observer counts
to zero. Smoke skips the expiry wait and large table sizes. A protocol error,
timeout or bound violation fails execution before publishing a baseline. With an output path, a failed run writes
a separate `.failed.json` file with partial observations and the error type.
Smoke validates the final search and request count even if the CI scheduler
delays an edit past the response. A measured busy edit requires the worker
to have started and its reply to be outstanding through the frame sample.

For comparison, rebuild both revisions with the same flags and browser,
alternate their run order on an idle host and inspect each round separately.
Run `just ci` and `just bundle-size` alongside them. Keep correctness gates
independent of timings. The small browser sample cannot justify a latency
threshold.

## Local baseline

Apple M4 Max, Darwin arm64, Chromium 161.0.8219.4 and Node 24.22.3.
The metadata contains the base Git revision of this working tree, SHA-256
of the tested Go executable and a fingerprint of staged browser files.
These measurements used a shared development machine. Other work could
affect scheduling. They describe this host and this payload.

| Peers incl. one slow | Healthy pushes | p50 / p95 / p99, ms | Median deliveries/s | Median reconnect, ms |
| --- | ---: | --- | ---: | ---: |
| 2 | 100 | 1.551 / 3.964 / 4.805 | 605 | 2.326 |
| 4 | 300 | 1.829 / 7.173 / 8.721 | 1,444 | 3.129 |
| 8 | 700 | 2.634 / 6.666 / 10.648 | 2,174 | 5.176 |

All 1,100 healthy deliveries arrived. The eight-peer median changed from
3.142 to 2.336 ms across rounds. Each slow queue peaked at two frames and
1,466 bytes. See the [Go allocation profile](go-profile.md) for separate
forced-GC snapshots at idle, under pressure, on reconnect and after expiry.

For the same shipped table, HTTP returned 1,453 bytes, a fresh public mount
962 bytes, and the live patch 510 bytes without tracing or 542 with the
interaction ID. HTTP replaced six rows and the patch retained all six.
Untraced shipment to useful DOM took a median 4.0 ms over HTTP and 3.5 ms
live. Opening the second tab took 86.8 ms through first rows including
navigation. Each of these medians has six samples. In the fully observed
live case the round medians for shipment were 6.6 and 3.1 ms. The spread
precludes a claim that either transport or sampling is faster.

While Go processed a delayed search, the 18 edits took a median 0.4 ms
to the caret check and 6.3 ms to the next frame callback. The live page had
four observers, one widget and one source before close, then zero of each.
At 1,000 local rows adoption took 10.3 ms, swapping keys 10.0 ms and a reset
56.3 ms. Retaining compatible rows is the clearest optimization to preserve.
No timeouts, errors or queue violations occurred in either saved run.
