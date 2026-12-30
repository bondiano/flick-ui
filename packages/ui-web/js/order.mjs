import { compatible } from './projection.mjs';

// The previous siblings already passed key validation. A transposition
// preserves that key set, so checking the two endpoints is sufficient.
export function permutation(children, edits, replacements) {
  if (edits.length !== 2 || replacements.length !== 2) return;
  const left = children[edits[0]];
  const right = children[edits[1]];
  if (left.key === undefined || right.key === undefined || left.key === right.key) return;
  if (compatible(right, replacements[0]) && compatible(left, replacements[1])) return edits;
}

// Atomic same-parent moves retain focus and selection in supporting hosts.
function move(parent, node, anchor) {
  if (typeof parent.moveBefore === 'function') parent.moveBefore(node, anchor);
  else parent.insertBefore(node, anchor);
}

export function applyPermutation(parent, slots, pair) {
  const [i, j] = pair;
  const left = slots[i];
  const right = slots[j];
  // Adjacent nodes reverse in one move. Otherwise each must cross
  // the unchanged interval between them.
  const adjacent = i + 1 === j;
  const anchor = adjacent ? null : right.node.nextSibling;
  move(parent, right.node, left.node);
  if (!adjacent) move(parent, left.node, anchor);
  slots[i] = right;
  slots[j] = left;
}

// Indices of a longest increasing subsequence of old positions in the new
// order. These nodes can stay put. Zero denotes a newly created node.
function stationary(positions) {
  const tails = [];
  const previous = new Int32Array(positions.length);
  for (let i = 0; i < positions.length; i++) {
    if (!positions[i]) continue;
    let high = tails.length;
    let low = high && positions[tails[high - 1]] < positions[i] ? high : 0;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (positions[tails[mid]] < positions[i]) low = mid + 1;
      else high = mid;
    }
    previous[i] = low ? tails[low - 1] : -1;
    tails[low] = i;
  }

  // The smallest tails at different lengths need not belong to one sequence.
  for (let i = tails.length - 1; i > 0; i--) tails[i - 1] = previous[tails[i]];
  return tails;
}

// The prefix before positions already matches. Obsolete siblings are gone.
// Work backwards so the next sibling is already in its final position.
export function reorder(parent, slots, positions, shuffled) {
  const start = slots.length - positions.length;
  let anchor = null;
  const keep = shuffled ? stationary(positions) : null;
  for (let i = positions.length - 1; i >= 0; i--) {
    const node = slots[start + i].node;
    if (!positions[i]) parent.insertBefore(node, anchor);
    else if (keep && keep[keep.length - 1] === i) keep.pop();
    else if (keep) move(parent, node, anchor);
    anchor = node;
  }
}
