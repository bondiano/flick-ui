import { changes, visit } from './dependencies.mjs';
import { compatible, siblings } from './projection.mjs';

// Each invocation owns its own projections and dependencies. A model is only
// passed to typed Flick accessors. No message names or model paths enter JS.
export function compileView(plan, render) {
  return plan({
    fixed(build) {
      const items = render(build());
      return () => items;
    },
    read: select => build => {
      let previous;
      let result;
      return model => {
        const value = select(model);
        if (!result || !Object.is(previous, value)) result = render(build(value));
        previous = value;
        return result;
      };
    },
    group: make => parts => {
      const [shell] = render(make([]));
      return model => group(shell, parts.flatMap(part => part(model)));
    },
    each: inspect => make => select => build => {
      const [shell] = render(make([]));
      return region(shell, select, inspect, (i, value) => render(build(i)(value)));
    },
  });
}

function group(shell, items) {
  const children = siblings(items);
  return [{ ...shell, children, controls: children.some(item => item.controls) }];
}

// A region owns the flat projection for one list, separate from the
// immutable model and the committed DOM slots. Retain its identity across
// point changes. Only fragments need an explicit table of DOM offsets.
function region(shell, select, inspect, project) {
  let previous;
  let result;
  let offsets;

  function rebuild(next) {
    const items = [];
    const controlRows = new Set();
    offsets = undefined;
    visit(next, inspect, (i, value) => {
      const row = project(i, value);
      if (row.length !== 1 && !offsets) offsets = Array.from({ length: i }, (_, j) => j);
      if (offsets) offsets.push(items.length);
      for (const item of row) {
        if (item.controls) controlRows.add(items.length);
        items.push(item);
      }
    });
    const output = group(shell, items);
    // Adjacent text merged across row boundaries shares a DOM target.
    if (output[0].children === items) output[0].controlRows = controlRows;
    return output;
  }

  function revise(next, current) {
    const { children, controlRows } = current;
    if (!controlRows || inspect(next).count !== (offsets ?? children).length) return rebuild(next);
    const edits = [];
    let indexed = true;
    let stable = true;
    changes(previous, next, inspect, (i, value) => {
      if (!indexed) return;
      const row = project(i, value);
      const start = offsets ? offsets[i] : i;
      const end = offsets ? offsets[i + 1] ?? children.length : i + 1;
      if (row.length !== end - start) {
        indexed = false;
        return;
      }
      for (let j = start; j < end; j++) {
        const item = row[j - start];
        if (!compatible(children[j], item)) {
          if (item.tag === undefined || children[j].tag === undefined) indexed = false;
          stable = false;
        }
        if (item.controls) controlRows.add(j);
        else controlRows.delete(j);
        edits.push(j);
        children[j] = item;
      }
    });
    if (!indexed) return rebuild(next);
    if (!edits.length) return result;
    if (!stable) siblings(children);
    return [{ ...shell, children, controlRows, controls: controlRows.size > 0,
      edits: stable ? edits : undefined }];
  }

  return model => {
    const next = select(model);
    if (previous !== next) {
      result = result ? revise(next, result[0]) : rebuild(next);
      previous = next;
    }
    return result;
  };
}
