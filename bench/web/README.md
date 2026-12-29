# Keyed rows in Chromium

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

Each release build starts with an empty list. Click Create for 1,000 keyed
buttons, toggle row 500, append ` !` to every tenth label starting at the
first, exchange rows 2 and 999, then clear. After every action the runner
checks all labels and DOM identities outside the timed interval. The swap
also counts distinct reinserted buttons. Mutation counts are observer
records, so one movement can contribute both a removal and an insertion.

Six rounds alternate which application runs first. Each gets a fresh page
per round, three warmup cycles and five measured cycles. Both receive the
same offsets into the frame. The report shows the median and nearest-rank
p95 of 30 samples per operation, plus the size of each minified bundle with
gzip level 9. Smoke mode checks the harness with one warmup and two samples.

- `dom` measures programmatic click to the observer seeing the expected change.
- `layout` extends that interval through a forced layout. Both include
  scheduler delays. They exclude physical input, paint and presentation.
- `thread` measures Chromium renderer-thread CPU time between enclosing
  trace marks. `elapsed` uses the wall clock for the same pair of marks.

Keep the browser version, machine and workload fixed across revisions.
The scripts use the existing DOM host and Elm's keyed, lazy rows. No server
or network calls are involved in the measurements.

## Reading the results

The final lines report the whole workload. Each trial sums the five timed
intervals. The median and p95 are calculated over those sums, excluding
the pauses between clicks. Start with `thread` when comparing the cost of the
two renderers. Elm can wait for an animation frame and Flick paints
synchronously, so the click-to-layout interval depends on scheduling.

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
| Final Flick | 5.74 | 1.04 | 1.54 | 1.37 | 0.99 | 10.74 | 2 |
| Elm 0.19.1 | 5.54 | 0.97 | 1.57 | 1.23 | 1.38 | 10.68 | 2 |

The final build also batches appends and clears and refines the row cache.
Initial cache population costs time. An unchanged row still participates
in the parent list traversal. See [the Flick view](src/Bench.fl) and
[the Elm view](elm/src/Main.elm) for the exact workloads.

The two-build command above ran separately on the same machine and gave
11.13 ms for Flick and 10.82 ms for Elm per cycle. The machine was shared
with other builds. Small differences can vary across runs. These numbers
describe this workload and are not CI thresholds.
