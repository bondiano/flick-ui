import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { listMapIndexed, listSet } from '@flick-lang/runtime/core/list';
import { compileViews } from '../compiler/compile.mjs';
import { instrumentLists } from '../compiler/lists.mjs';
import { listChanges, mapIndexed, trackListSet } from '../js/list-edits.mjs';

const set = trackListSet(listSet);

test('mapping visits each element once in order, including overridden values', () => {
  const map = mapIndexed(listMapIndexed);
  const base = Array.from({ length: 2050 }, (_, i) => i * 3);
  const version = set(2049, -4, set(19, -5, base));
  for (const items of [base, version, set(1, -3, [0, 1])]) {
    let calls = 0;
    const mapped = map((index, value) => {
      assert.equal(index, calls++);
      return value - index;
    }, items);
    assert.equal(calls, items.length);
    assert.deepEqual(mapped, Array.from(items, (value, index) => value - index));
  }
});

function edits(before, after) {
  const result = [];
  listChanges(before, after, (i, value) => result.push([i, value]));
  return result;
}

test('a point edit visits only its target and can be consumed by independent regions', () => {
  const reads = [];
  const before = new Proxy(Array.from({ length: 10_000 }, (_, i) => i), {
    get(target, key) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads.push(Number(key));
      return target[key];
    },
  });
  const sparseSet = trackListSet(() => assert.fail('unexpected flat array copy'));
  const after = sparseSet(5000, -1, before);
  const next = sparseSet(42, -2, after);
  assert.deepEqual(reads, []);
  assert.deepEqual(edits(before, after), [[5000, -1]]);
  assert.deepEqual(edits(before, after), [[5000, -1]]);
  assert.deepEqual(reads, [5000, 5000]);
  assert.deepEqual(listChanges.pair(before, next), [{ index: 42, value: -2 }, { index: 5000, value: -1 }]);
  assert.deepEqual(reads, [5000, 5000], 'pair recognition needs no reads from the base');
  assert.deepEqual(edits(before, next), [[42, -2], [5000, -1]]);
  assert.deepEqual(reads, [5000, 5000, 42, 5000]);
  assert.equal(set(-1, 0, after), after);
  assert.deepEqual(edits(after, after), []);
});

test('only two distinct writes from the exact snapshot qualify as a pair', () => {
  for (const size of [2, 32, 33, 1000]) {
    const base = Array.from({ length: size }, (_, i) => i);
    const before = set(0, -1, base);
    const first = set(0, -0, before);
    const after = set(size - 1, NaN, first);
    const pair = [{ index: 0, value: -0 }, { index: size - 1, value: NaN }];
    assert.deepEqual(listChanges.pair(before, after), pair);
    assert.deepEqual(listChanges.pair(before, set(0, -0, set(size - 1, NaN, before))), pair);
    assert.equal(listChanges.pair(base, after), undefined, 'three writes');
    assert.equal(listChanges.pair(first, after), undefined, 'one write');
    assert.equal(listChanges.pair(set(0, -1, base), after), undefined, 'sibling version');
    assert.equal(listChanges.pair(before, Array.from(after)), undefined, 'foreign array');
    const repeated = set(0, -2, first);
    assert.equal(listChanges.pair(before, repeated), undefined);
    assert.deepEqual(edits(before, repeated), [[0, -2]]);
    assert.deepEqual(edits(after, set(0, 0, set(size - 1, NaN, after))), [[0, 0]]);
  }
});

test('a missing intermediate prevents a pair but leaves both values readable', t => {
  for (const size of [32, 33]) {
    const before = Array.from({ length: size }, (_, i) => i);
    const middle = set(5, 65, before);
    const after = set(1, 21, middle);
    const last = listChanges.point(middle, after);
    t.mock.method(last.parent, 'deref', () => undefined);
    assert.equal(listChanges.pair(before, after), undefined);
    assert.deepEqual(edits(before, after), [[1, 21], [5, 65]]);
  }
});

test('only single-leaf lists use native set, including at radix boundaries', () => {
  const copies = [];
  const write = trackListSet((i, value, xs) => {
    copies.push(xs.length);
    return listSet(i, value, xs);
  });
  for (const length of [1, 32, 33, 1024, 1025, 32768, 32769, 65536]) {
    const base = Object.freeze(Array.from({ length }, (_, i) => i));
    const first = write(0, -1, base);
    const last = write(length - 1, -2, first);
    const middle = write(length >>> 1, -3, last);
    assert.equal(first[0], -1);
    assert.equal(last.at(-1), -2);
    assert.equal(middle[length >>> 1], -3);
    if (length > 1) {
      assert.equal(first.at(-1), length - 1);
      assert.equal(middle[0], -1);
      assert.equal(middle.at(-1), -2);
    }
    assert.equal(set(length, 0, middle), middle);
    assert.equal(set(-1, 0, middle), middle);
  }
  assert.deepEqual(copies, [1, 1, 1, 32, 32, 32]);
});

test('seeded edits preserve historical snapshots and independent branches', () => {
  const base = Array.from({ length: 2051 }, (_, i) => ({ i }));
  let actual = base;
  let expected = base;
  let seed = 127;
  const history = [];
  for (let step = 0; step < 3000; step++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const i = step % 4 < 2 ? 1024 : seed % base.length;
    const value = { step };
    actual = set(i, value, actual);
    expected = expected.with(i, value);
    if (step % 500 === 0) history.push([actual, expected]);
  }
  history.push([actual, expected]);
  for (const [snapshot, reference] of history) {
    const branch = set(32, null, set(31, undefined, snapshot));
    assert.deepEqual(edits(snapshot, branch), [[31, undefined], [32, null]]);
    for (let i = 0; i < base.length; i++) {
      assert.equal(snapshot[i], reference[i]);
      if (i !== 31 && i !== 32) assert.equal(branch[i], reference[i]);
    }
  }
});

test('a large snapshot supports array readers and codecs but rejects mutation', () => {
  const base = Array.from({ length: 65 }, (_, i) => i);
  const snapshot = set(64, 99, set(32, undefined, base));
  const expected = base.with(32, undefined).with(64, 99);
  assert.ok(Array.isArray(snapshot));
  assert.deepEqual(Object.keys(snapshot), Object.keys(expected));
  assert.equal(Object.getOwnPropertyDescriptor(snapshot, 'length').value, 65);
  assert.equal(Object.getOwnPropertyDescriptor(snapshot, '32').value, undefined);
  assert.equal(Object.getOwnPropertyDescriptor(snapshot, '64').value, 99);
  assert.ok(32 in snapshot);
  assert.equal(65 in snapshot, false);
  assert.equal(snapshot['01'], undefined);
  assert.deepEqual(snapshot.slice(30), expected.slice(30));
  assert.deepEqual(snapshot.map(String), expected.map(String));
  assert.deepEqual([0].concat(snapshot), [0].concat(expected));
  assert.equal(JSON.stringify(snapshot), JSON.stringify(expected));
  assert.throws(() => { snapshot[1] = -1; }, TypeError);
  assert.throws(() => { delete snapshot[32]; }, TypeError);
  assert.throws(() => snapshot.push(0), TypeError);
  assert.throws(() => Object.defineProperty(snapshot, '0', { value: 0 }), TypeError);
  assert.deepEqual([...snapshot], expected);
});

test('a batch compares final values once, in index order, including Object.is edge cases', () => {
  const before = [0, NaN, 2, 3, 4, 5];
  const after = set(1, NaN, set(2, 2, set(0, -0, set(2, 8, set(5, 6, before)))));
  assert.deepEqual(edits(before, after), [[0, -0], [5, 6]]);
});

test('foreign arrays, divergent histories and long chains fall back to complete comparison', () => {
  const start = [1, 2, 3];
  const left = set(0, 10, start);
  const right = set(1, 20, start);
  assert.deepEqual(edits(left, right), [[0, 1], [1, 20]]);
  assert.deepEqual(edits(start, [1, 10, 4]), [[1, 10], [2, 4]]);
  const last = set(2, 6, set(2, 5, set(2, 4, left)));
  assert.deepEqual(edits(start, last), [[0, 10], [2, 6]]);
});

test('the compiler wraps only the native List.set binding and is idempotent', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ui-lists-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await instrumentLists(dir);
  const file = join(dir, '_flick', 'List', 'Core.js');
  await mkdir(join(dir, '_flick', 'List'));
  const source = 'import * as $n1 from "@flick-lang/runtime/core/list";\nconst $f_set = $n1.listSet;\n';
  const foreign = source.replace('core/list', 'core/other');
  await writeFile(file, foreign);
  await instrumentLists(dir);
  assert.equal(await readFile(file, 'utf8'), foreign);
  // Storage also specializes when no application has an inferred list plan.
  await writeFile(join(dir, 'program.ir.json'), JSON.stringify({
    compiler: 'flick 0.5.0', ir_version: '0.35.0', modules: [],
  }));
  await writeFile(file, source + 'const $f_map_indexed = $n1.listMapIndexed;\n');
  assert.deepEqual(await compileViews(dir), []);
  const once = await readFile(file, 'utf8');
  assert.match(once, /\$uiSet\(\$n1\.listSet\)/);
  assert.match(once, /\$uiMapIndexed\(\$n1\.listMapIndexed\)/);
  await instrumentLists(dir);
  assert.equal(await readFile(file, 'utf8'), once);

  // Match Flick's release manifest. A dependency can use List.set even
  // when the browser entry never calls it.
  await writeFile(join(dir, 'package.json'), JSON.stringify({ type: 'module', sideEffects: false }));
  for (const used of [false, true]) {
    const result = await build({
      stdin: {
        contents: used ? once + 'export { $f_set };' : once,
        resolveDir: join(dir, '_flick', 'List'),
      },
      nodePaths: [join(import.meta.dirname, '../node_modules')],
      format: 'esm', bundle: true, minify: true, write: false, metafile: true,
    });
    const { inputs } = Object.values(result.metafile.outputs)[0];
    const retained = Object.entries(inputs).some(([path, info]) =>
      path.endsWith('ui-list-edits.mjs') && info.bytesInOutput > 0);
    assert.equal(retained, used);
  }
});
