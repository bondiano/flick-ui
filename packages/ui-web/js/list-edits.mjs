// The same generated module is imported by List.Core and the view compiler.
// Keep old arrays collectable even when a root retains the latest snapshot.
const writes = new WeakMap();

export function trackListSet(set) {
  return (index, value, before) => {
    const after = set(index, value, before);
    if (after !== before) writes.set(after, { parent: new WeakRef(before), index });
    return after;
  };
}

function compare(before, after, index, emit) {
  const value = after[index];
  if (!Object.is(before[index], value)) emit(index, value);
}

// Both lists have the same length. Trust a write only when its chain ends
// at the exact input of this region. A collected intermediate, a replacement
// list or a branch from another snapshot requires ordinary comparison.
export function listChanges(before, after, emit) {
  if (before === after) return;
  let write = writes.get(after);
  if (write?.parent.deref() === before) {
    compare(before, after, write.index, emit);
    return;
  }
  if (write) {
    const indices = new Set();
    for (let steps = 0; write && steps < after.length; steps++) {
      indices.add(write.index);
      const parent = write.parent.deref();
      if (parent === before) {
        for (const index of [...indices].sort((a, b) => a - b)) compare(before, after, index, emit);
        return;
      }
      write = writes.get(parent);
    }
  }
  for (let i = 0; i < after.length; i++) compare(before, after, i, emit);
}
