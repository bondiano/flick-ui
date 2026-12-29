import { some } from '@flick-lang/runtime/core/values';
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
    compute: (dependencies, build) => memo(dependencies, model => render(build(model))),
    project: build => value => render(build(value)),
    textElement(make, build) {
      const [shell] = render(make([]));
      // The compiler verifies a keyed, attribute-free element with plain
      // text and at most one Ui.Node.on_click event. The normal projector
      // validates the shell. Dynamic values never enter an HTML parser.
      return build(function write(key, text, message) {
        const attr = { name: 'data-ui-key', value: key };
        return [{
          tag: shell.tag, key, ui: shell.ui,
          attrs: shell.attrs.length ? [...shell.attrs, attr] : [attr],
          events: arguments.length === 3 ? [{ name: 'click', dispatch: () => [false, some(message)] }] : [],
          children: text === '' ? [] : [{ text }],
          controls: false, modal: false,
        }];
      });
    },
    list(make, select, diff, dependencies, mapper) {
      const [shell] = render(make([]));
      const source = {
        size: items => items.length,
        visit(items, emit) {
          for (let i = 0; i < items.length; i++) emit(i, items[i]);
        },
        diff,
      };
      // Rebind captured values only when the mapper's free variables change.
      const bind = model => {
        const build = mapper(model);
        return region(shell, select, source, (_, value) => build(value));
      };
      if (!dependencies.length) return bind();
      const current = memo(dependencies, bind);
      return model => current(model)(model);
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
      return region(shell, select, {
        size: rows => inspect(rows).count,
        visit: (rows, emit) => visit(rows, inspect, emit),
        diff: (before, after, emit) => changes(before, after, inspect, emit),
      }, (i, value) => render(build(i)(value)));
    },
  });
}

function memo(dependencies, build) {
  let values;
  let result;
  return model => {
    const next = dependencies.map(read => read(model));
    if (!values || next.some((value, i) => !Object.is(value, values[i]))) {
      result = build(model);
      values = next;
    }
    return result;
  };
}

function group(shell, items) {
  const children = siblings(items);
  return [{ ...shell, children, controls: children.some(item => item.controls) }];
}

// A region owns the flat projection for one list, separate from the
// immutable model and the committed DOM slots. Retain its identity across
// point changes. Only fragments need an explicit table of DOM offsets.
function region(shell, select, source, project) {
  let previous;
  let result;
  let offsets;

  function rebuild(next) {
    const items = [];
    const controlRows = new Set();
    offsets = undefined;
    source.visit(next, (i, value) => {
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
    if (!controlRows || source.size(next) !== (offsets ?? children).length) return rebuild(next);
    const edits = [];
    let indexed = true;
    let stable = true;
    source.diff(previous, next, (i, value) => {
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
