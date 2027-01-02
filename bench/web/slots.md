# Typing and moving keyed editors

The [editor page](../../packages/ui-web/src/Ui/EditorExample.fl) gives each
form its own draft and a typed output to the parent. Both benchmarks use
`with_editors` to vary only the number of keys. Run from the repository root
after `just setup` with Node 24 and the project's Chromium installation.

```sh
dir=packages/ui-web/.flick/slots-release
just --command flick build -p ui-web --offline --target js --profile release --warnings-as-errors --out-dir "$PWD/$dir"
node bench/web/slots.mjs "$dir"
just --command node bench/web/slots-browser.mjs "$dir"
```

For a comparison, build into two separate directories under
`packages/ui-web/.flick` and pass both paths to each script. Keep the editor
page, runtime and DOM host identical. This run compared the original
full-tree update and uncached component boundaries with indexed matching,
local leaf updates and cached boundaries. Both builds used Flick 0.5.0 on
an Apple M4 Max running macOS arm64. Values are **median / p95 in ms**.
The tables show a run with no concurrent build, passing the optimized
directory first. A second comparison below shows the effect of host load.

## Input event through synchronous DOM commit

The [browser benchmark](slots-browser.mjs) ran two rounds in Chromium
161.0.8219.4 in opposite build order. Each fresh page ran five warmups
and 20 measured input/reverse pairs,
for 40 samples per operation and build. The timer stops when dispatch
returns, before the next paint. Each pair checks one commit per event,
the identity and order of all inputs, focus, selection direction and both
drafts. Both versions use `Web.project_cached`.

| Editors | Input before | Input after | Reverse before | Reverse after |
| ---: | ---: | ---: | ---: | ---: |
| 2 | 0.10 / 0.10 | <0.10 / 0.10 | 0.10 / 0.20 | 0.10 / 0.50 |
| 100 | 0.60 / 0.90 | <0.10 / 0.20 | 0.80 / 1.20 | 0.80 / 1.80 |
| 500 | 4.10 / 4.90 | 0.30 / 0.60 | 9.50 / 10.10 | 7.10 / 10.10 |

Values below the browser timer's 0.1 ms resolution appear as <0.10.
With other builds running and the original directory first, input at 500
editors went from 4.90 / 7.90 to 0.40 / 0.70 and reverse went from
11.50 / 14.80 to 9.20 / 12.70.

We also repeated the browser run with the web compiler's
[list tracking](../../packages/ui-web/compiler/lists.mjs) enabled in both
directories. At 500 editors input went from 4.90 / 6.50 to 0.40 / 0.80.
Reverse went from 10.90 / 12.60 to 9.30 / 14.00. The median improved in
all three runs, while p95 for moves varied in direction.

## Pure application update

The [Node 24.22.3 benchmark](slots.mjs) alternates builds in one process
and times only `app.update`. It excludes message construction, log retention,
web projection and DOM work. It checks a saved handler and its generation
across a move before timing. Each operation has 10 warmups and 41 measured
samples. For two editors each sample averages 40 operations.

| Editors | Edit before | Edit after | Reverse before | Reverse after |
| ---: | ---: | ---: | ---: | ---: |
| 2 | 0.009 / 0.015 | 0.002 / 0.007 | 0.007 / 0.009 | 0.011 / 0.017 |
| 100 | 0.243 / 0.859 | 0.007 / 0.018 | 0.304 / 0.719 | 0.279 / 0.613 |
| 500 | 1.715 / 2.621 | 0.013 / 0.042 | 4.443 / 6.004 | 1.398 / 3.162 |
| 1,000 | 6.354 / 8.145 | 0.028 / 0.062 | 18.017 / 20.614 | 5.443 / 6.655 |

## Where work remains

A direct child with a single content part can replace its own boundary and
retain sibling projections. The tree still scans owners and root nodes and
copies the updated lists. Nested updates, shape changes and failures use
full reconciliation. A parent update refreshes child props, context and
output mappings. Matching by parent generation, program name and key avoids
searching and filtering the remaining list for every child. Building the
index has a cost. At 100 editors the median reverse was unchanged in
Chromium and p95 rose from 1.2 to 1.8 ms. Under load the median went from
1.3 to 1.4 ms. The clearest benefit is typing in one of many editors.
