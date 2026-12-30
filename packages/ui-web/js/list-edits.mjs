// List.Core and the application import the same copy of this module.
// Only a flat base and a bounded-depth tree of overrides are retained.
// A weak predecessor is a hint for diffing, never needed to read a version.
const writes = new WeakMap();

// Five bits per level. Each update copies at most 32 entries per level,
// independent of the number of earlier edits. The base is never sliced.
function insert(branch, shift, index, value) {
  const copy = branch ? branch.slice() : [];
  const slot = index >>> shift & 31;
  copy[slot] = shift ? insert(copy[slot], shift - 5, index, value) : value;
  return copy;
}

function read(version, index) {
  if (index === version.index) return version.value;
  let branch = version.tree;
  for (let shift = version.shift; branch && shift; shift -= 5) {
    branch = branch[index >>> shift & 31];
  }
  const slot = index & 31;
  return branch && Object.hasOwn(branch, slot) ? branch[slot] : version.base[index];
}

function subscript(key, length) {
  if (typeof key !== 'string') return -1;
  const i = key >>> 0;
  return i < length && String(i) === key ? i : -1;
}

// Release code inlines xs[i]. The codec also uses Array.isArray, length
// and own data descriptors. A shared empty Array supplies the array brand
// without allocating a length-sized backing store for each snapshot.
const target = [];
class Version {
  constructor(before, index, value, prior) {
    this.base = prior?.base ?? before;
    this.shift = prior?.shift ?? 5 * Math.floor((31 - Math.clz32(before.length - 1)) / 5);
    this.index = index;
    this.value = value;
    // The first write already retains its flat predecessor as the base.
    this.parent = prior ? new WeakRef(before) : null;
    // Keep the most recent write inline. Repeated edits to the same
    // index can share the entire tree.
    this.tree = prior && prior.index !== index
      ? insert(prior.tree, this.shift, prior.index, prior.value)
      : prior?.tree;
  }

  get(array, key, receiver) {
    if (key === 'length') return this.base.length;
    const i = subscript(key, this.base.length);
    return i < 0 ? Reflect.get(array, key, receiver) : read(this, i);
  }

  has(array, key) {
    return subscript(key, this.base.length) >= 0 || Reflect.has(array, key);
  }

  ownKeys() {
    const keys = Array.from({ length: this.base.length }, (_, i) => String(i));
    keys.push('length');
    return keys;
  }

  getOwnPropertyDescriptor(array, key) {
    if (key === 'length') return { ...Object.getOwnPropertyDescriptor(array, key), value: this.base.length };
    const i = subscript(key, this.base.length);
    if (i >= 0) return { configurable: true, enumerable: true, value: read(this, i) };
  }

  set() { return false; }
  deleteProperty() { return false; }
  defineProperty() { return false; }
  preventExtensions() { return false; }
  setPrototypeOf() { return false; }
}

export function trackListSet(set) {
  return (index, value, before) => {
    if (before.length <= 32) {
      const after = set(index, value, before);
      if (after !== before) writes.set(after, { parent: new WeakRef(before), index, value });
      return after;
    }
    if (!Number.isInteger(index) || index < 0 || index >= before.length) return before;
    const version = new Version(before, index, value, writes.get(before));
    const after = new Proxy(target, version);
    writes.set(after, version);
    return after;
  };
}

// Bulk mapping must read every value, but it needn't go through the
// array facade for every subscript. The result is a new flat base.
export function mapIndexed(map) {
  return (fn, items) => {
    const version = writes.get(items);
    if (!version?.base) return map(fn, items);
    const result = new Array(version.base.length);
    for (let i = 0; i < result.length; i++) result[i] = fn(i, read(version, i));
    return result;
  };
}

function predecessor(write) {
  return write.parent ? write.parent.deref() : write.base;
}

listChanges.point = (before, after) => {
  const write = writes.get(after);
  if (write && predecessor(write) === before) return write;
};

// Two distinct writes can be read straight from their records. Require
// both links: sharing a base array alone does not prove a common history.
function pair(before, last, parent) {
  const first = writes.get(parent);
  if (!first || first.index === last.index || predecessor(first) !== before) return;
  const a = { index: first.index, value: first.value };
  const b = { index: last.index, value: last.value };
  return a.index < b.index ? [a, b] : [b, a];
}

listChanges.pair = (before, after) => {
  const last = writes.get(after);
  if (last) return pair(before, last, predecessor(last));
};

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
  if (write) {
    const parent = predecessor(write);
    if (parent === before) {
      if (!Object.is(before[write.index], write.value)) emit(write.index, write.value);
      return;
    }
    const ordered = pair(before, write, parent);
    if (ordered) {
      for (const { index, value } of ordered) if (!Object.is(before[index], value)) emit(index, value);
      return;
    }
    const indices = new Set();
    for (let steps = 0; write && steps < after.length; steps++) {
      indices.add(write.index);
      const parent = predecessor(write);
      if (parent === before) {
        for (const index of [...indices].sort((a, b) => a - b)) compare(before, after, index, emit);
        return;
      }
      write = writes.get(parent);
    }
  }
  const left = writes.get(before);
  const right = writes.get(after);
  const count = after.length;
  for (let i = 0; i < count; i++) {
    const a = left?.base ? read(left, i) : before[i];
    const b = right?.base ? read(right, i) : after[i];
    if (!Object.is(a, b)) emit(i, b);
  }
}
