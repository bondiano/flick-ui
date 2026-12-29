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

The default comparison is Flick and Elm. To include [SolidJS](solid.jsx),
point `SOLID_TOOLS` at a separate, absolute project directory containing
`solid-js@1.9.21`, `babel-preset-solid@1.9.19`, `@babel/core@7.29.21` and
`esbuild@0.28.2`. [The builder](build-solid.mjs) compiles JSX with the
Solid preset and selects the production browser runtime. These are external
benchmark tools. They stay outside the Flick packages.

```sh
SOLID_TOOLS=/absolute/path/to/solid-tools sh bench/web/build.sh
NAMES=flick,solid node bench/web/run.mjs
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

- `dom` measures programmatic click to the observer seeing the expected change.
- `layout` extends that interval through a forced layout. Both include
  scheduler delays. They exclude physical input, paint and presentation.
- `thread` measures Chromium renderer-thread CPU time between enclosing
  trace marks. `elapsed` uses the wall clock for the same pair of marks.

Keep the browser version, machine and workload fixed across revisions.
Flick uses [a compiled layout and persistent rows](src/Bench.fl), Solid
uses per-row signals with `For`, and Elm uses keyed, lazy rows. No server
or network calls are involved in the measurements.

## Reading the results

The final lines report the whole workload. Each trial sums the five timed
intervals. The median and p95 are calculated over those sums, excluding
the pauses between clicks. Start with `thread` when comparing the cost of the
renderers. Elm can wait for an animation frame and Flick patches the DOM
synchronously, so the click-to-layout interval depends on scheduling.

## Dependency compilation and SolidJS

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
