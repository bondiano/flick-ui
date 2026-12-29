import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { listSet } from '@flick-lang/runtime/core/list';
import { instrumentLists } from '../compiler/lists.mjs';
import { listChanges, trackListSet } from '../js/list-edits.mjs';

const set = trackListSet(listSet);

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
  const after = set(5000, -1, before);
  reads.length = 0; // Flick List.set itself copies the immutable array.
  assert.deepEqual(edits(before, after), [[5000, -1]]);
  assert.deepEqual(edits(before, after), [[5000, -1]]);
  assert.deepEqual(reads, [5000, 5000]);
  assert.equal(set(-1, 0, after), after);
  assert.deepEqual(edits(after, after), []);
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
  await writeFile(file, source);
  await instrumentLists(dir);
  const once = await readFile(file, 'utf8');
  assert.match(once, /\$uiSet\(\$n1\.listSet\)/);
  await instrumentLists(dir);
  assert.equal(await readFile(file, 'utf8'), once);
});
