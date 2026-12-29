// The compiler supplies the reader for the opaque collection. Matching
// references cover the same range of indices and can be skipped as a unit.
export function visit(tree, inspect, emit, offset = 0) {
  const page = inspect(tree);
  for (const child of page.children) offset = visit(child, inspect, emit, offset);
  for (const value of page.values) emit(offset++, value);
  return offset;
}

// Equal lengths have a canonical subdivision. An edit copies a root-to-leaf
// path and at most one bounded leaf. Multiple edits compose without a log.
export function changes(before, after, inspect, emit, offset = 0) {
  if (before === after) return;
  const left = inspect(before);
  const right = inspect(after);
  if (left.count !== right.count) throw new Error('Rows changed length');
  for (let i = 0; i < right.children.length; i++) {
    const child = right.children[i];
    changes(left.children[i], child, inspect, emit, offset);
    if (i + 1 < right.children.length) offset += inspect(child).count;
  }
  for (let i = 0; i < right.values.length; i++) {
    const value = right.values[i];
    if (!Object.is(left.values[i], value)) emit(offset + i, value);
  }
}
