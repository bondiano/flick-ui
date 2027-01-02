// Pure update and keyed reconciliation in a release build, excluding DOM,
// projection, log retention and event construction. Compare builds in one VM.
import assert from 'node:assert/strict';
import { arch, cpus } from 'node:os';
import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dirs = process.argv.slice(2);
if (!dirs.length) dirs.push('packages/ui-web/.flick/slots-release');
const builds = await Promise.all(dirs.map(async dir => {
  const load = name => import(pathToFileURL(resolve(dir, 'Ui', name + '.js')));
  const { with_editors } = await load('EditorExample');
  const { owners } = await load('Tree');
  const { project } = await load('Web');
  const render = project({ text: text => ({ text }), element: item => item });
  return { name: basename(dir), with_editors, owners, render };
}));

function prepare({ name, with_editors, owners, render }, count) {
  const keys = Array.from({ length: count }, (_, i) => String(i));
  const app = with_editors(keys);
  let state = app.init;
  const draw = () => render(app.view(state));
  const initial = draw();
  const dispatch = (node, kind, value) =>
    node.events.find(event => event.name === kind).dispatch(value)[1].value;
  const input = initial.at(-1).children[0];
  const edit = ['red', 'blue'].map(value => dispatch(input, 'input', value));
  const reverse = dispatch(initial[0], 'click', '');
  const owner = owners(state).at(-1);
  const change = msg => { [state] = app.update(state)(msg); };
  const draft = row => row.children[0].attrs.find(attr => attr.name === 'value').value;
  // A saved handler must still address the same generation after a move.
  change(edit[0]);
  assert.equal(draft(draw().at(-1)), 'red');
  change(reverse);
  change(edit[1]);
  const rows = draw().filter(row => row.tag === 'form');
  assert.deepEqual(rows.map(row => row.key.value), keys.toReversed());
  assert.equal(draft(rows[0]), 'blue');
  assert.ok(rows.slice(1).every(row => draft(row) === ''));
  assert.deepEqual(owners(state)[1], owner);
  change(reverse);
  return { name, edit: i => change(edit[i % 2]), reverse: () => change(reverse) };
}

const warmup = 10, samples = 41;
console.log(process.version, arch(), cpus()[0].model, { warmup, samples, units: 'ms per operation' });
for (const count of [2, 100, 500, 1000]) {
  const pages = builds.map(build => prepare(build, count));
  for (const action of ['edit', 'reverse']) {
    const batch = count === 2 ? 40 : 1;
    const timings = pages.map(() => []);
    for (let i = 0; i < warmup + samples; i++) {
      for (let j = 0; j < pages.length; j++) {
        const index = (i + j) % pages.length;
        const run = pages[index][action];
        const start = performance.now();
        for (let k = 0; k < batch; k++) run(i * batch + k);
        const duration = (performance.now() - start) / batch;
        if (i >= warmup) timings[index].push(duration);
      }
    }
    for (const [index, values] of timings.entries()) {
      values.sort((a, b) => a - b);
      const percentile = p => values[Math.ceil(p * values.length) - 1].toFixed(4);
      console.log(pages[index].name, count, action, 'p50', percentile(.5), 'p95', percentile(.95));
    }
  }
}
