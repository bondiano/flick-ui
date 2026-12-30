import { some } from '@flick-lang/runtime/core/values';
import { changes, visit } from './dependencies.mjs';
import { permutation } from './order.mjs';
import { compatible, siblings } from './projection.mjs';

// Shared projection shape for keyed text. The generic projector can still
// inspect events and attributes, but retaining a row needs no closure.
class Inline {
  constructor(shell, key, text, click, message) {
    this.shell = shell;
    this.tag = shell.tag;
    this.ui = shell.ui;
    this.key = key;
    this.children = text === '' ? [] : [{ text }];
    this.inline = true;
    this.click = click;
    this.message = message;
  }

  get attrs() {
    return [...this.shell.attrs, { name: 'data-ui-key', value: this.key }];
  }

  get events() {
    return this.click ? [{ name: 'click', dispatch: () => [false, some(this.message)] }] : [];
  }
}

// Each invocation owns its own projections and dependencies. A model is only
// passed to typed Flick accessors. No message names or model paths enter JS.
export function compileView(plan, render) {
  return plan({
    fixed(build) {
      const items = render(build());
      const fixed = () => items;
      fixed.constant = true;
      return fixed;
    },
    compute: (dependencies, build) => memo(dependencies, model => render(build(model))),
    project: build => value => render(build(value)),
    textElement(make, build) {
      const [shell] = render(make([]));
      // The compiler verifies a keyed, attribute-free element with plain
      // text and at most one Ui.Node.on_click event. The normal projector
      // validates the shell. Dynamic values never enter an HTML parser.
      const renderItem = build(function write(key, text, message) {
        return [new Inline(shell, key, text, arguments.length === 3, message)];
      });
      // Lower the same mapper for a retained slot. Only the key and two
      // dynamic values are needed, without rebuilding the element.
      renderItem.point = build((key, text, message) => ({ key, text, message }));
      return renderItem;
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
        return region(shell, select, source, (_, value) => build(value), build.point);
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
      const dynamic = parts.filter(part => !part.constant);
      if (dynamic.length !== 1 || !dynamic[0].point) {
        return model => group(shell, parts.flatMap(part => part(model)));
      }
      // Only one descendant depends on the model. Resolve its DOM offset
      // after fragment flattening and adjacent-text merging.
      const child = dynamic[0];
      let offset;
      const present = model => {
        const items = child(model);
        const result = group(shell, parts.flatMap(part => part === child ? items : part(model)));
        offset = result[0].children.indexOf(items[0]);
        return result;
      };
      present.point = (model, slot, write) => child.point(model, slot.children[offset], write);
      return present;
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
function region(shell, select, source, project, point) {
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
    // Merged text shares a DOM target. A lone text child belongs to its
    // parent slot, which needs the old projection to compare the label.
    const loneText = items.length === 1 && items[0].tag === undefined;
    if (!loneText && output[0].children === items) output[0].controlRows = controlRows;
    return output;
  }

  function revise(next, current) {
    const { children, controlRows } = current;
    if (!controlRows || source.size(next) !== (offsets ?? children).length) return rebuild(next);
    const edits = [];
    const replacements = [];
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
        replacements.push(item);
      }
    });
    if (!indexed) return rebuild(next);
    if (!edits.length) return result;
    const pair = stable ? undefined : permutation(children, edits, replacements);
    for (let k = 0; k < edits.length; k++) children[edits[k]] = replacements[k];
    if (!stable && !pair) siblings(children);
    return [{ ...shell, children, controlRows, controls: controlRows.size > 0,
      edits: stable || pair ? edits : undefined, pair }];
  }

  function present(model) {
    const next = select(model);
    if (previous !== next) {
      result = result ? revise(next, result[0]) : rebuild(next);
      previous = next;
    }
    return result;
  }
  // Validate both endpoints before moving either one. Two unrelated
  // changes or an empty text hole still use normal reconciliation.
  function exchange(next, slot, apply) {
    const pair = source.diff.pair?.(previous, next);
    if (!pair) return;
    const [a, b] = pair;
    const left = slot.children[a.index];
    const right = slot.children[b.index];
    if (!left.text || !right.text) return;
    const first = point(a.value);
    const second = point(b.value);
    if (first.key !== right.item.key || second.key !== left.item.key ||
        first.text === '' || second.text === '') return;
    previous = next;
    apply.exchange(slot, a.index, b.index, first, second);
    return true;
  }

  // One edit or an exchange can reuse every enclosing static group.
  if (point && source.diff.point) present.point = (model, slot, apply) => {
    if (offsets || slot.item !== result[0] || !result[0].controlRows) return;
    const next = select(model);
    const write = source.diff.point(previous, next);
    if (!write) return exchange(next, slot, apply);
    const target = slot.children[write.index];
    if (!target.text) return;
    const value = point(write.value);
    if (value.text === '' || value.key !== target.item.key) return;
    previous = next;
    apply.write(target, value);
    return true;
  };
  return present;
}
