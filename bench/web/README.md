# Keyed rows in Chromium

For independently editable child components, see [typed slot benchmarks](slots.md).

For the Go server, real browser clients and subscriber pressure see
[Orders measurements](orders.md) · [На русском](orders.ru.md) · [History and allocation profiles](retention.md).

Run from the repository root after `just setup`. Use Flick 0.5.0, Node 24,
Elm 0.19.1 and esbuild 0.28.2 on PATH. The first Elm build needs package
registry access or a populated ELM_HOME. The runner uses the Playwright
installation in `tools/devtools` and its Chromium. Set `CHROME_BIN` to an
absolute executable path to choose an existing Chromium.

```sh
sh bench/web/build.sh
node bench/web/run.mjs --smoke
RESULTS=bench/web/dist/baseline.json node bench/web/run.mjs
```

Archive the JSON outside `dist` before rebuilding. The Flick compiler replaces
the output directory. With no RESULTS override, the runner writes
`bench/web/dist/results.json` or `bench/web/dist/smoke.json`.

### Release size and transfer

`just bundle-size` includes the application, the Flick runtime, std and DOM
code in each of the last three application measurements. It also checks
that Brotli and gzip decompress to the published files. The keyed example
uses the compiler plan in [web.config.json](web.config.json) and a
`Web.client` root. To exercise that exact release without building Elm, run

```sh
just build-web bench/web
NAMES=main BUNDLES=bench/web/dist/public RESULTS=bench/web/dist/rows.json node bench/web/run.mjs --smoke
```

The initial release measurements used Flick 0.5.0, esbuild 0.28.2,
Node 24.22.3 and Chromium 161 on macOS arm64. Sizes are bytes of JavaScript
for one cold navigation. The two Orders pages are independent.

| Page | Minified | gzip level 9 | Brotli | Previous JS transfer |
| --- | ---: | ---: | ---: | ---: |
| 1,000 keyed rows | 28,741 | 11,620 | 10,595 | 17,807 gzip |
| Orders HTTP | 61,349 | 23,186 | 20,640 | 584,835 uncompressed, 93 requests |
| Orders Live | 88,424 | 30,825 | 27,372 | 676,508 uncompressed, 116 requests |

CI enforces the gzip column above as byte limits for the three releases.
Even one byte over budget or a second script fails `just bundle-size`.
The next targets are 10 KiB for rows, 20 KiB for HTTP and 25 KiB for Live.
The live client retains validation of frames, patches and widget
payloads. The other two releases have no runtime schema code. The Orders
browser tests check the downloaded script count and encoded body bytes
after the first render. HTML, CSS, HTTP headers and WebSocket frames are
measured separately from these scripts. The scale probes in `orders.mjs`
use the standalone module server so they can import the individual renderers.

The default comparison is Flick and Elm. To include [SolidJS](solid.jsx),
point `SOLID_TOOLS` at a separate, absolute project directory containing
`solid-js@1.9.21`, `babel-preset-solid@1.9.19`, `@babel/core@7.29.21` and
`esbuild@0.28.2`. [The builder](build-solid.mjs) compiles JSX with the
Solid preset and selects the production browser runtime. These are external
benchmark tools. They stay outside the Flick packages.

```sh
SOLID_TOOLS=/absolute/path/to/solid-tools sh bench/web/build.sh
NAMES=flick,solid node bench/web/run.mjs
NAMES=flick,solid node bench/web/run.mjs --long
NAMES=flick,solid RESULTS=bench/web/dist/edits.json node bench/web/run.mjs --edits
NAMES=flick,solid RESULTS=bench/web/dist/phases.json node bench/web/run.mjs --phases
NAMES=flick,solid RESULTS=bench/web/dist/contained.json node bench/web/run.mjs --long --contained
NAMES=flick,solid node bench/web/run.mjs --smoke --contained --visible --geometry
NAMES=flick,solid,elm node bench/web/run.mjs
```

For historical comparisons, save each bundle under a separate name such
as `base.js` in a directory outside `dist`. Set `BUNDLES` to that directory
and `NAMES` to comma-separated names without the suffix. Each result
includes the hashes of the scripts executed by Chromium.

Each release build starts with an empty list. Click Create for 1,000 keyed
buttons, toggle row 500, append ` !` to every tenth label starting at the
first, exchange rows 2 and 999, then clear. After every action the runner
checks all labels and DOM identities outside the timed interval. The swap
also counts distinct reinserted buttons. Mutation counts are observer
records, so one movement can contribute both a removal and an insertion.

Six rounds reverse the order every other time. Longer lineups rotate
between pairs of rounds. Each build gets a fresh page per round, three
warmup cycles and five measured cycles. All builds receive the
same offsets into the frame. The report shows the median and nearest-rank
p95 of 30 samples per operation, plus the size of each minified bundle with
gzip level 9. Smoke mode checks the harness with one warmup and two samples.
Long mode runs 18 rounds for 90 samples per operation and build.

Use `--edits` to exercise persistent storage over repeated writes.
Each page creates and verifies one list before tracing. A cycle toggles
row 500 and exchanges rows 2 and 999. The next cycle undoes both edits.
Every click still checks all labels and identities. Six rounds with 12
warmup cycles and 24 measured cycles give 144 samples per operation
per implementation. Compare cycle totals only within the same mode.

Use `--phases` to add a trace mark when the observer sees the expected
change. `threadDom` measures CPU time from the click through that callback,
including the readiness check. `threadLayout` covers the remaining interval
through forced layout. Their sum equals `thread` for each sample. Individual
medians need not add up. The default run omits this extra mark.

The default stylesheet gives all buttons the same 120 × 24 pixel box.
`--contained` loads [the optional row stylesheet](../../packages/ui-web/css/fixed-rows.css)
and applies the same class to the empty list of **every** implementation
before its first action. This confines text layout to the fixed-size row.
Inserting or moving a button can still reflow the list. Compare builds
with matching flags. The result records the stylesheet and flags.

`--visible` centers row 500 before a toggle and a swap. The swapped rows
remain outside the viewport. The default viewport starts at the top.
Use `--geometry` for separate correctness runs. After each timed action
it checks scroll position, document height, list and button rectangles,
computed containment and hit targets for visible buttons. These reads
can affect later samples, so keep them out of timing runs.

- `dom` measures programmatic click to the observer seeing the expected change.
- `layout` extends that interval through a forced layout. Both include
  scheduler delays. They exclude physical input, paint and presentation.
- `thread` measures Chromium renderer-thread CPU time between enclosing
  trace marks. `elapsed` uses the wall clock for the same pair of marks.

Keep the browser version, machine and workload fixed across revisions.
Flick uses [an ordinary view and List.map](src/Bench.fl), Solid
uses per-row signals with `For`, and Elm uses keyed, lazy rows. No server
or network calls are involved in the measurements.

## Input to displayed frame

Use the [headed runner](frames.mjs) with the same release bundles. Keep
the benchmark window visible and focused. Set `FRAME_CHROME` to an
absolute path to a full Chromium executable to override Playwright's
default. The headless shell used for layout tests cannot run this test.

```sh
node --test bench/web/presentation.test.mjs
NAMES=flick,solid RESULTS=bench/web/dist/frames-smoke.json node bench/web/frames.mjs --smoke
NAMES=flick,solid TRACES=.flick/frames/a RESULTS=.flick/frames/a.json node bench/web/frames.mjs --long
NAMES=solid,flick TRACES=.flick/frames/b RESULTS=.flick/frames/b.json node bench/web/frames.mjs --long
```

Each build gets a fresh document in the same window and an identical
1,000-row list. The runner alternates build and operation order by round.
It centers row 500 for edits. For an exchange the Swap control and row 2
are visible at the top, while row 999 is below the viewport. It checks
hit targets before each block. Scrolling and positioning the mouse are
outside the interval. Use `--contained` for the same fixed-row CSS in
both builds. A normal run uses six rounds of 12 samples per action, a
long run uses 18 rounds of 24. Each block starts with four warmups.

Playwright sends mouse press and release via Chromium's input pipeline
at varying offsets from an animation frame. The page checks the trusted
input sequence, button identity, every label and all keyed DOM nodes.
The [trace reader](presentation.mjs) measures milliseconds from
`pointerdown` to the presentation of the frame for the matching `click`.
It uses the trace payload of [Chromium EventTiming](https://chromium.googlesource.com/chromium/src/+/c701061e45c73c8b3669811f8ae8087301ae34a3/third_party/blink/renderer/core/timing/performance_event_timing.cc#350).
It requires a DOM mutation followed by Paint, matching renderer and
display presentation timestamps, and no overlap with the next press.
Unexpected input or missing feedback invalidates the run. There is no
forced layout in the timed path. The endpoint is Chromium's display
feedback. Measuring switch hardware or pixel illumination requires
external equipment.

The console shows median/p95 pairs for `inputToFrame`, `clickToFrame`,
`inputToDom`, `clickDispatch`, `inputDelay` and `paintDuration`.
The last three are the click processing duration, the time from the
release timestamp to the start of click processing and the first Paint
slice after mutation. They are diagnostic and do not sum to total latency.
The results include all measured samples and bundle hashes. Set `TRACES`
to a unique directory per run to keep relevant trace events and warmups.
For a reproducible lead, compare both overall medians and the number of
paired rounds with a lower median on each operation in both run orders.

## Reading the results

The final lines report the whole workload. Each trial sums the five timed
intervals. The median and p95 are calculated over those sums, excluding
the pauses between clicks. Start with `thread` when comparing the cost of the
renderers. Elm can wait for an animation frame and Flick patches the DOM
synchronously, so the click-to-layout interval depends on scheduling.

## Browser layout and fixed-size rows

These paired runs on an Apple M4 Max used Chromium 161.0.8219.4 and SolidJS
1.9.21. Both bundles stayed byte-identical across runs. Median CPU times
in ms include the click, the observed DOM change and forced layout.
N counts measured samples per operation and implementation. The last
column counts rounds in which Flick had a lower median on the paired
pages. The first column identifies the first build in round one.

| First | Options | N | Flick toggle | Solid toggle | Flick swap | Solid swap | Flick round wins, toggle / swap |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| Flick | `--long` | 90 | 0.5690 | 0.5785 | 0.9795 | 1.0380 | 12/18 and 18/18 |
| Solid | `--long --phases` | 90 | 0.5410 | 0.5430 | 0.9210 | 0.9920 | 11/18 and 16/18 |
| Flick | `--edits` | 144 | 0.5325 | 0.5400 | 0.8665 | 0.9640 | 6/6 and 6/6 |
| Flick | `--long --contained` | 90 | 0.1995 | 0.2060 | 0.9750 | 1.0555 | 11/18 and 17/18 |
| Solid | `--long --contained --phases` | 90 | 0.2060 | 0.2180 | 1.0420 | 1.1185 | 15/18 and 16/18 |
| Solid | `--edits --contained` | 144 | 0.1875 | 0.1930 | 0.8955 | 0.9860 | 6/6 and 6/6 |
| Flick | `--contained --visible --phases` | 30 | 0.2910 | 0.3200 | 1.0185 | 1.0825 | 4/6 and 6/6 |

The single-row margin was small on the original CSS. For example, with
Solid first the median difference was 2 µs and the toggle p95 favored
Solid (0.603 vs 0.618 ms). With contained rows and Flick first, toggle
p95 was 0.271 ms for Flick and 0.244 ms for Solid. Compare implementations
within the same row. The CSS optimization helps both.

In a separate Chromium timeline trace of the original Flick build,
changing one label triggered layout in a tree of 2,015 objects.
With size and layout containment the layout root covered two objects.
Median time in Layout events on the renderer thread went from 510 to
105 µs over five measured toggles. Swapping two rows still reflowed the
list and cost more in that trace. The host leaves containment opt-in.
In all paired runs each toggle produced one mutation record and each
swap moved two existing buttons. Flick and Solid bundles were 16,387 and
6,025 bytes respectively after gzip.

Separate geometry runs checked the default and contained profiles.
Full-page Chromium screenshots were byte-identical across both builds
and styles after creation, toggle, bulk update and swap. The last three
captures kept keyboard focus on row 500.

A separate Flick-only trace moved a container with 32 independently
anchored panels. It included the final forced layout and verified every
panel position. After seven warmups the median of 25 moves fell from
33 Layout events to 2, and from 1.076 to 0.345 ms of renderer CPU time.

## Earlier measurements from event to DOM

The browser can dispatch a single compiled click directly. It still calls
the application update and record functions, publishes the model and log
together, and delivers commands with their originating element. Reentrant
events and explicit batches use the queue. A keyed text row shares its
element description with the other rows. A direct edit writes its text
and click payload without rebuilding attributes, events or ancestor groups.

The following paired runs use the same production bundles on an Apple
M4 Max in Chromium 161.0.8219.4. The table shows median renderer-thread
CPU time in milliseconds through forced layout. A round win means that
the median for Flick was lower on that page pair.

| Workload | Samples per operation and build | Flick toggle | Solid toggle | Flick swap | Solid swap | Flick round wins, toggle / swap |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Full cycle, `--long` | 90 | 0.6845 | 0.6965 | 1.1430 | 1.2305 | 10/18 and 16/18 |
| Repeated changes, `--edits` | 144 | 0.6670 | 0.6900 | 1.1005 | 1.2540 | 6/6 and 6/6 |
| Solid first, `--long --phases` | 90 | 0.5935 | 0.5980 | 1.0200 | 1.0885 | 7/18 and 13/18 |

In the last run, CPU time to the observer was 0.0985 ms for Flick and
0.1060 ms for Solid on the toggle. Flick reached that point sooner in
13 of 18 rounds. Including layout, the aggregate median was slightly lower
for Flick but most round medians favored Solid. A consistent lead on
the entire single-row operation remains unconfirmed.

The first five-operation run took 9.1825 ms for Flick and 9.6685 ms for Solid.
The compressed bundles were 16,228 and 6,025 bytes. The single-row
difference is small and varied by round. Compare paired runs on the same
machine. Absolute times in the historical measurements below came from
separate sessions.

### Nine browser builds

A separate `--phases` run used six rounds and 30 samples per operation
per implementation. The table shows median renderer-thread CPU time in
milliseconds. The first column ends when the observer sees the new label.
The next four include layout. Only the swap counts moved buttons.

| Implementation | Toggle to DOM | Toggle | Update 100 | Swap | Cycle | Moves |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Flick UI on Flick 0.5.0 | 0.1165 | 0.7755 | 1.4290 | 1.1920 | 9.5355 | 2 |
| SolidJS 1.9.21 | 0.1360 | 0.7310 | 1.4855 | 1.2095 | 9.6885 | 2 |
| Effect UI 4.2.2 | 0.4195 | 1.0175 | 1.5880 | 1.3605 | 10.3745 | 2 |
| Elm 0.19.1 | 0.4240 | 1.0350 | 1.6725 | 1.2590 | 11.0640 | 2 |
| Svelte 5.63.0 | 0.2460 | 0.8740 | 1.5380 | 1.5100 | 12.1995 | 2 |
| Angular 22.3.4 | 0.4470 | 1.1150 | 1.6455 | 1.4535 | 13.2345 | 2 |
| Vue 3.5.48 | 0.1535 | 0.8300 | 1.9895 | 1.9615 | 16.0100 | 2 |
| React 19.3.1 | 0.5000 | 1.1650 | 1.7875 | 8.6130 | 20.7120 | 997 |
| Lustre 5.8.0 on Gleam | 0.5535 | 1.1385 | 1.8520 | 11.3465 | 23.7095 | 997 |

Flick reached the new label earlier than Solid in all six rounds. Solid
had the lower median toggle cost after layout in four of six rounds.
All nine implementations retained every button across the swap. These
results describe the tested applications on a shared machine. The extra
frameworks were built externally and supplied through `BUNDLES` and
`NAMES`. They add no dependencies to the Flick packages.

## Automatic list storage and sparse moves before event specialization

The [web build](../../packages/ui-web/README.md#automatic-list-storage-in-web-builds)
keeps large lists immutable without copying the entire array on each
`List.set`. The [same Flick source](src/Bench.fl) drives every stage.
The benchmark checks the DOM after each click, including the identity
of all 1,000 buttons. One toggle produced one mutation. Each swap
moved two buttons.

These are paired runs on an Apple M4 Max in Chromium 161.0.8219.4.
Each cell gives the median renderer-thread CPU time in milliseconds,
including forced layout. Compare each Flick stage with the SolidJS
1.9.21 build in the **same row**. The first six runs have 30 samples
per operation and build. The last two use the same pre-specialization bundle.

| Stage | Flick toggle | Solid toggle | Flick swap | Solid swap |
| --- | ---: | ---: | ---: | ---: |
| Flat arrays, b6a70e5 | 0.7450 | 0.6865 | 1.2665 | 1.2370 |
| Shared list storage | 0.7645 | 0.7105 | 1.2430 | 1.2335 |
| Sparse keyed moves | 0.7560 | 0.6710 | 1.1470 | 1.2360 |
| Retained text and direct clicks | 0.7315 | 0.6990 | 1.0905 | 1.2160 |
| Direct indexed mapping and comparison | 0.7110 | 0.6765 | 1.1165 | 1.2340 |
| Retained bindings and static groups | 0.6635 | 0.6540 | 1.0745 | 1.1915 |
| Compiled text and message, `--long`, 90 samples | 0.6230 | 0.6135 | 0.9865 | 1.0810 |
| Same build, `--edits`, 144 samples | 0.6200 | 0.6090 | 1.0145 | 1.0895 |

Flick won the swap in all 18 rounds of the full run and 6 of 6 rounds
on the persistent list. It won the toggle in 8 of 18 and 3 of 6 rounds
respectively. The full five-operation cycle took 8.098 ms at the median
for Flick and 8.373 ms for Solid. Toggle p95 was 0.811 ms and 0.750 ms
respectively. The minified bundles were 16,059 and 6,025 bytes gzipped.
The [list tests](../../packages/ui-web/test/list-edits.test.mjs) check
the absence of a full copy separately from these browser timings.

## Inferred dependencies and SolidJS before storage specialization

The [web build](../../packages/ui-web/README.md#infer-dependencies-from-an-ordinary-view)
compiles the same source used by the plain renderer. The entry point
passes only `project` and `validate` to `mount`. The model uses `List Row`.
Each button sends its current index, which is updated on swap, and keeps
its original key. A toggle uses `List.set`. The following historical
measurements include the original flat array copy.

Five builds ran together on Apple M4 Max and Chromium 161.0.8219.4.
These are median renderer-thread CPU times including forced layout in
milliseconds, with 30 samples per operation per build.

| Build | Create | Toggle | Update 100 | Swap | Clear | Cycle |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Explicit plan and Rows, 93bcf8c | 5.35 | 0.71 | 1.41 | 1.22 | 0.94 | 9.76 |
| Ordinary view without inference | 5.11 | 1.16 | 1.73 | 1.67 | 0.95 | 10.66 |
| Inferred reads and List.set indices | 5.40 | 0.72 | 1.37 | 1.26 | 0.95 | 9.80 |
| Plus direct projection of keyed text elements | 4.91 | 0.77 | 1.36 | 1.21 | 0.93 | 9.20 |
| SolidJS 1.9.21 | 5.16 | 0.66 | 1.40 | 1.19 | 0.95 | 9.43 |

The separate `--long` comparison of the last two bundles recorded 900
operations. Flick had a lower median cycle CPU cost in 17 of 18 rounds.

| Build | Create | Toggle | Update 100 | Swap | Clear | Cycle | Cycle p95 | Gzip, bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Flick | 4.870 | 0.725 | 1.334 | 1.228 | 0.920 | 9.144 | 9.344 | 14,771 |
| SolidJS | 5.140 | 0.649 | 1.422 | 1.187 | 0.959 | 9.365 | 9.692 | 6,025 |

The 2.4% cycle advantage came mostly from creation. Solid was faster
for one toggle and a swap. The wall-clock cycle medians were 9.2 and
9.4 ms respectively. These numbers describe this workload on a shared
machine. The [integration test](../../packages/ui-web/test/auto-view.test.mjs)
also verifies sparse reads independently of timings in both build profiles.

## Previous comparison with explicit layouts and SolidJS

The following cumulative builds ran together on Apple M4 Max with Chromium
161.0.8219.4. Each cell shows median renderer-thread CPU time in milliseconds
including forced layout. Toggle changed exactly one text node and swap moved
two buttons in every build.

| Build | Create | Toggle | Update 100 | Swap | Clear | Cycle |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Flick 6bf99c3 | 5.37 | 1.01 | 1.50 | 1.33 | 0.97 | 10.35 |
| Compiled layout and Rows | 5.32 | 0.75 | 1.38 | 1.15 | 0.92 | 9.50 |
| Direct DOM writes by index | 5.43 | 0.71 | 1.35 | 1.19 | 0.97 | 9.68 |
| Indexed modal candidates | 5.34 | 0.69 | 1.35 | 1.17 | 0.97 | 9.51 |
| Flick with inline text slots and fragment offsets | 5.29 | 0.68 | 1.33 | 1.20 | 0.94 | 9.49 |
| SolidJS 1.9.21 | 4.83 | 0.63 | 1.38 | 1.15 | 0.92 | 8.90 |

In a separate two-build run the final Flick and Solid bundles took 0.69
and 0.70 ms per toggle, and 9.78 and 9.65 ms per cycle. The corresponding
cycle p95s were 10.22 and 10.09 ms. The gzip sizes were 15,289 and 6,025
bytes. These measurements vary on a shared machine. Most of the cycle
difference in the six-build run came from initial creation.

To check the amount of work independently of timing, the
[collection tests](../../packages/ui-web/test/dependencies.test.mjs)
count actual reads for up to 65,537 rows. The
[browser checks](../../packages/ui-web/test/compiled.mjs) count builders
across two lists, verify one rebuild for an edit in 10,000 rows, and
exercise hydration, changed keys, controls, fragments and batched edits.
The browser can still lay out many elements after a single text change.

## Earlier comparison with Elm

A local run on Apple M4 Max with Chromium 161.0.8219.4 compared the
following cumulative builds. Each of the five bundles ran first twice
across ten rotating rounds with three warmups and three measured cycles
per page. These are medians in milliseconds of renderer-thread CPU time.
The last column counts distinct moved buttons for one swap.

| Build | Create | Toggle | Update 100 | Swap | Clear | Cycle | Moves |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Flick 69e6ee0 | 6.36 | 2.40 | 2.79 | 7.29 | 1.42 | 20.33 | 997 |
| Retained DOM targets | 5.43 | 1.22 | 1.74 | 6.14 | 1.50 | 16.06 | 997 |
| Plus memoized rows | 5.80 | 1.04 | 1.66 | 5.86 | 1.42 | 15.72 | 997 |
| Flick 6bf99c3 | 5.74 | 1.04 | 1.54 | 1.37 | 0.99 | 10.74 | 2 |
| Elm 0.19.1 | 5.54 | 0.97 | 1.57 | 1.23 | 1.38 | 10.68 | 2 |

That build also batches appends and clears and refines the row cache.
Initial cache population costs time. An unchanged row still participates
in the parent list traversal. See [the earlier Flick view](https://github.com/bondiano/flick-ui/blob/6bf99c36e9333d43d1376c15561adcfaf1b45071/bench/web/src/Bench.fl) and
[the Elm view](elm/src/Main.elm) for the exact workloads.

A separate run of the earlier two builds on the same machine gave
11.13 ms for Flick and 10.82 ms for Elm per cycle. The machine was shared
with other builds. Small differences can vary across runs. These numbers
describe this workload and are not CI thresholds.
