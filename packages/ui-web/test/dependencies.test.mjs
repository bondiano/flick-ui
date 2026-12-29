import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as Rows from '../dist/Ui/Web/Rows.js';
import { changes, visit } from '../js/dependencies.mjs';

// Count input reads, not just emitted rows. A full scan with one changed
// output would otherwise pass the same correctness checks.
function compare(before, after) {
  const result = { pages: 0, reads: 0, edits: [] };
  function inspect(tree) {
    result.pages++;
    const page = Rows.inspect(tree);
    const values = new Proxy(page.values, {
      get(target, key) {
        if (typeof key === 'string' && /^\d+$/.test(key)) result.reads++;
        return target[key];
      },
    });
    return { ...page, values };
  }
  changes(before, after, inspect, (index, value) => result.edits.push([index, value]));
  return result;
}

function checkBounds({ pages, reads }, size, edits) {
  // At each split a changed path may inspect both versions and both child
  // counts. A leaf has at most 16 old and 16 new values, plus emitted reads.
  const depth = Math.max(0, Math.ceil(Math.log2(size / 16)));
  assert.ok(pages <= edits * (4 * depth + 2), 'inspected ' + pages + ' pages');
  assert.ok(reads <= edits * (2 * 16 + 1), 'read ' + reads + ' values');
}

for (const size of [1, 10_003, 65_537]) {
  test('one edit in ' + size + ' rows inspects one bounded leaf and a logarithmic path', () => {
    const before = Rows.initialize(size)(i => i + 10);
    const index = Math.floor(size / 2);
    const after = Rows.modify(index)(value => -value)(before);
    const result = compare(before, after);
    assert.deepEqual(result.edits, [[index, -index - 10]]);
    checkBounds(result, size, 1);
    assert.deepEqual(compare(before, before), { pages: 0, reads: 0, edits: [] });
  });
}

test('disjoint edits collapse to final values in index order and agree with a full visit', () => {
  const size = 10_003;
  const before = Rows.initialize(size)(i => i);
  let after = before;
  for (const [index, value] of [[10002, -3], [0, -1], [5000, -8], [5000, -2]]) {
    after = Rows.set(index)(value)(after);
  }
  const result = compare(before, after);
  const expected = [[0, -1], [5000, -2], [10002, -3]];
  assert.deepEqual(result.edits, expected);
  checkBounds(result, size, expected.length);
  const values = Array.from({ length: size }, (_, i) => i);
  for (const [index, value] of expected) values[index] = value;
  let visited = 0;
  visit(after, Rows.inspect, (index, value) => {
    assert.equal(index, visited++);
    assert.equal(value, values[index]);
  });
  assert.equal(visited, size);
});

test('same-value writes produce no edit and resizing needs structural reconciliation', () => {
  const rows = Rows.from_list([2, 4, 6]);
  assert.deepEqual(compare(rows, Rows.set(1)(4)(rows)).edits, []);
  assert.throws(() => compare(rows, Rows.empty), /Rows changed length/);
});
