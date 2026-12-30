import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bindingsForRoot, patch } from '../js/tree.mjs';
import { applyPermutation, permutation } from '../js/order.mjs';

function check(before, after, moves, atomic = false, edits) {
  const children = [];
  const nodes = new Map();
  function node(id) {
    if (!nodes.has(id)) nodes.set(id, {
      id,
      get nextSibling() { return children[children.indexOf(this) + 1] ?? null; },
      remove() {
        const index = children.indexOf(this);
        assert.notEqual(index, -1);
        children.splice(index, 1);
      },
    });
    return nodes.get(id);
  }

  const old = Array.from(before, node);
  const next = Array.from(after, node);
  children.push(...old);
  const inserted = [];
  const moved = [];
  const parent = {
    ownerDocument: {
      createTextNode: node,
      createDocumentFragment: () => ({ nodes: [], appendChild(item) { this.nodes.push(item); } }),
    },
    appendChild(item) {
      for (const child of item.nodes ?? [item]) this.insertBefore(child, null);
    },
    replaceChildren() { children.length = 0; },
    insertBefore(item, anchor) {
      if (children.includes(item)) {
        assert.ok(!atomic, 'a retained node should use moveBefore when available');
        moved.push(item);
        item.remove();
      } else {
        inserted.push(item);
      }
      place(item, anchor);
    },
  };
  if (atomic) parent.moveBefore = (item, anchor) => {
    moved.push(item);
    item.remove();
    place(item, anchor);
  };
  function place(item, anchor) {
    const index = anchor === null ? children.length : children.indexOf(anchor);
    assert.notEqual(index, -1, 'anchor must already be a child');
    children.splice(index, 0, item);
  }

  // Keyed text fixtures isolate matching and ordering from HTML creation.
  const item = node => ({ key: node.id, text: node.id });
  const slots = old.map(node => ({ node, item: item(node), children: [] }));
  let result;
  if (edits) {
    const guard = {
      get(values, key) {
        if (typeof key === 'string' && /^\d+$/.test(key)) {
          assert.ok(edits.includes(Number(key)), 'unexpected sibling read at ' + key);
        }
        return values[key];
      },
    };
    const pair = permutation(new Proxy(old.map(item), guard), edits, edits.map(i => item(next[i])));
    assert.deepEqual(pair, edits);
    applyPermutation(parent, new Proxy(slots, guard), pair);
    result = slots;
  } else result = patch(parent, slots, next.map(item), bindingsForRoot());
  assert.deepEqual(result.map(slot => slot.node), next);
  assert.deepEqual(children.map(item => item.id), Array.from(after));
  const existing = new Set(old);
  assert.deepEqual(new Set(inserted), new Set(next.filter(item => !existing.has(item))));
  assert.equal(inserted.length, new Set(inserted).size);
  assert.equal(moved.length, moves, 'minimal moves for ' + after);
}

// Breadth-first search over all possible single-node moves gives the true
// minimum independently of the algorithm for choosing stationary siblings.
function distances(start) {
  const result = new Map([[start, 0]]);
  for (const [order, count] of result) {
    for (let from = 0; from < order.length; from++) {
      const rest = order.slice(0, from) + order.slice(from + 1);
      for (let to = 0; to < order.length; to++) {
        const next = rest.slice(0, to) + order[from] + rest.slice(to);
        if (!result.has(next)) result.set(next, count + 1);
      }
    }
  }
  return result;
}

test('every permutation of up to six siblings takes the minimum number of moves', () => {
  let checked = 0;
  for (let size = 0; size <= 6; size++) {
    const start = 'abcdef'.slice(0, size);
    for (const [order, moves] of distances(start)) {
      check(start, order, moves);
      checked++;
    }
  }
  assert.equal(checked, 874);
});

test('swapping the second and penultimate rows moves only the two displaced nodes', () => {
  const ids = Array.from({ length: 1000 }, (_, i) => i);
  check(ids, ids.with(1, 998).with(998, 1), 2, true);
});

test('new and deleted siblings do not count as moves', () => {
  for (const atomic of [false, true]) {
    check('', 'abc', 0, atomic);
    check('abc', '', 0, atomic);
    check('abc', 'abzc', 0, atomic);
    check('abcd', 'ad', 0, atomic);
    check('abcd', 'xbydz', 0, atomic);
    check('abcdef', 'axebycf', 1, atomic);
    check('abcdef', 'xfdcyba', 4, atomic);
  }
});

test('sparse swaps touch only the edited slots and move the minimum number of nodes', () => {
  for (const atomic of [false, true]) {
    const ids = Array.from({ length: 10_000 }, (_, i) => i);
    for (const [i, j] of [[1, 9998], [0, 9999], [0, 1], [9998, 9999]]) {
      check(ids, ids.with(i, j).with(j, i), i + 1 === j ? 1 : 2, atomic, [i, j]);
    }
  }
});

test('sparse swaps require an exact compatible transposition of two distinct keys', () => {
  const a = { key: 'a', tag: 'button' };
  const b = { key: 'b', tag: 'div', ui: 'stack' };
  const c = { key: 'c', tag: 'div' };
  assert.deepEqual(permutation([a, b], [0, 1], [{ ...b }, { ...a }]), [0, 1]);
  assert.equal(permutation([a, b], [0, 1], [b, b]), undefined);
  assert.equal(permutation([a, b], [0, 1], [c, a]), undefined);
  assert.equal(permutation([a, b], [0, 1], [{ ...b, ui: 'row' }, a]), undefined);
  assert.equal(permutation([a, b], [0, 1], [b, { ...a, tag: 'div' }]), undefined);
  assert.equal(permutation([a, {}], [0, 1], [{}, a]), undefined);
  assert.equal(permutation([a, b, c], [0, 1, 2], [b, c, a]), undefined);
});
