import * as N from '../dist/Ui/Node.js';
import * as Rows from '../dist/Ui/Web/Rows.js';
import { compile, render } from '../dist/Ui/Web/View.js';
import { project } from '../dist/Ui/Web.js';
import { render as html, validate } from '../dist/Ui/Html.js';
import { app } from '../dist/Ui/WebExample.js';
import { mount } from '../js/dom.mjs';
import { projector } from '../js/projection.mjs';
import { bindingsForRoot, patch } from '../js/tree.mjs';
import { compileView } from '../js/view.mjs';

const rows = size => Rows.initialize(size)(i => ({ id: String(i), label: 'row ' + i }));
const edit = index => ({ index });

function update(model) {
  return msg => {
    const { items } = model;
    if ('size' in msg) return [{ ...model, items: rows(msg.size) }, []];
    if ('title' in msg) return [{ ...model, title: msg.title }, []];
    if (msg.swap) {
      const first = Rows.get(1)(items).value;
      const last = Rows.get(30)(items).value;
      return [{ ...model, items: Rows.set(30)(first)(Rows.set(1)(last)(items)) }, []];
    }
    const change = item => msg.duplicate ? { ...item, id: '0' }
      : { ...item, label: item.label + '!', split: msg.split, empty: msg.empty };
    return [{ ...model, items: Rows.modify(msg.index)(change)(items) }, []];
  };
}

function layout(view, count = () => {}) {
  return view.stack([
    view.fixed(() => {
      count('fixed');
      return N.text('Header ');
    }),
    view.read(model => model.title)(title => {
      count('title');
      return N.text(title);
    }),
    view.row([
      view.each(model => model.items)(index => item => {
        count('items');
        if (item.empty) return N.fragment([]);
        const node = item.id === '0' ? N.input(item.label)([])
          : N.button([N.on_click(edit(index))])([N.text(item.label)]);
        const keyed = N.keyed(item.id)(node);
        return item.split ? N.fragment([keyed, N.text(' / ')]) : keyed;
      }),
      view.each(model => model.other)(() => item => {
        count('other');
        return N.button([])([N.text(item.label)]);
      }),
    ]),
  ]);
}

function attach(size, hydrate = false) {
  const parent = document.createElement('section');
  const counts = { fixed: 0, title: 0, items: 0, other: 0 };
  const program = {
    ...app, init: { items: rows(size), other: rows(3), title: 'A' },
    update, view: model => layout(render(model)),
  };
  if (hydrate) parent.innerHTML = html(program.view(program.init)).success;
  const original = parent.firstChild;
  const plan = target => layout(compile(target), key => counts[key]++);
  const root = mount(parent, program, {
    plan, project, validate, hydrate: hydrate && 'markup', onError: ({ error }) => { throw error; },
  });
  const list = parent.firstChild.lastChild.firstChild;
  return { root, parent, program, original, list, counts };
}

function pointEdit(check) {
  const { root, parent, list, counts } = attach(10_000);
  check(counts.items === 10_000 && list.childElementCount === 10_000, 'initial compiled list');
  const field = list.firstChild;
  const target = list.children[5000];
  field.value = 'draft';
  parent.querySelectorAll = () => { throw Error('scanned the entire container on a point edit'); };
  target.click();
  delete parent.querySelectorAll;
  check(target === list.children[5000] && target.textContent === 'row 5000!', 'direct row patch');
  check(counts.items === 10_001 && counts.other === 3, 'one row built across two regions');
  check(field.value === 'row 0', 'restore a skipped controlled row');
  root.send({ title: 'B' });
  check(parent.firstChild.firstChild.data === 'Header B', 'text across the fixed/read boundary');
  check(counts.title === 2 && counts.fixed === 1 && counts.items === 10_001 && counts.other === 3,
    'only the changed read is rebuilt');
  root.close();
}

// A scan that skips every unchanged slot would pass the builder counts.
// Guard reads of both the flat projections and their committed DOM targets.
function sparseReads(check) {
  const index = 504;
  const guard = {
    get(target, key) {
      if (typeof key === 'string' && /^\d+$/.test(key) && Number(key) !== index) {
        throw Error('visited an unchanged sibling at ' + key);
      }
      return target[key];
    },
  };
  const plan = target => compile(target).each(items => items)(() => item =>
    N.keyed(item.id)(N.button([])([N.text(item.label)])));
  const present = compileView(plan, projector(project, validate));
  const before = rows(1000);
  const tree = present(before);
  const parent = document.createElement('section');
  const bindings = bindingsForRoot();
  const slots = patch(parent, [], tree, bindings);
  tree[0].children = new Proxy(tree[0].children, guard);
  slots[0].children = new Proxy(slots[0].children, guard);
  const after = Rows.modify(index)(item => ({ ...item, label: 'changed' }))(before);
  patch(parent, slots, present(after), bindings);
  check(parent.firstChild.children[index].textContent === 'changed', 'only the target slot was read');
}

function modal(check) {
  const parent = document.body.appendChild(document.createElement('section'));
  const button = title => N.button([N.on_click({ title })])([N.text(title)]);
  const layout = view => view.stack([
    view.fixed(() => button('open')),
    view.read(model => model.title)(title => N.element(N.Stack)(title === 'open' ? [
      { name: 'role', value: 'dialog' }, { name: 'aria-modal', value: 'true' },
    ] : [])([])([button('close')])),
  ]);
  const program = { ...app, init: { title: 'closed' }, update, view: model => layout(render(model)) };
  const root = mount(parent, program, { project, validate, plan: target => layout(compile(target)) });
  const [open, close] = parent.querySelectorAll('button');
  open.focus();
  open.click();
  check(open.inert && document.activeElement === close, 'a retained slot becomes a modal');
  close.click();
  check(!open.inert && document.activeElement === open, 'dropping modal attributes restores focus');
  open.click();
  root.close();
  check(!document.querySelector('[inert]'), 'closing the compiled root releases modal isolation');
  parent.remove();
}

function invalidFixed(check, throws) {
  const parent = document.createElement('section');
  parent.dataset.uiRoot = 'invalid';
  parent.textContent = 'old';
  const errors = [];
  const unsafe = () => N.element(N.Html('a'))([{ name: 'href', value: 'javascript:alert(1)' }])([])([]);
  const plan = target => compile(target).fixed(unsafe);
  throws(() => mount(parent, { ...app, view: unsafe }, {
    project, validate, plan, onError: failure => errors.push(failure),
  }), 'unsafe web attribute');
  check(errors.length === 1 && errors[0].root === 'invalid' &&
    errors[0].error.message === 'unsafe web attribute' && !parent.firstChild, 'fixed validation rollback');
  mount(parent, app, { project, validate }).close();
}

export function compiled(check, throws) {
  invalidFixed(check, throws);
  modal(check);
  pointEdit(check);
  sparseReads(check);
  const { root, parent, original, list, program, counts } = attach(32, true);
  const expected = document.createElement('section');
  function compare() {
    expected.innerHTML = html(program.view(root.model)).success;
    check(parent.isEqualNode(expected), 'compiled patch agrees with a full portable render');
  }
  check(parent.firstChild === original, 'adopt the server tree');
  root.send(edit(2), edit(2), edit(31));
  check(root.commits === 2 && root.log.entries.length === 3 && counts.items === 34,
    'a batch keeps all messages and builds each final row once');
  compare();
  const moved = list.children[1];
  root.send({ swap: true });
  check(list.children[30] === moved, 'keyed swap preserves identity');
  moved.click();
  check(moved.textContent === 'row 1!' && list.children[1].textContent === 'row 30',
    'moved handler uses the new index');
  compare();
  for (const msg of [{ size: 17 }, { index: 4, split: true }, { index: 6, empty: true }]) {
    root.send(msg);
    compare();
  }
  const built = counts.items;
  root.send(edit(16), { index: 4, split: true });
  check(counts.items === built + 2, 'empty and multi-node rows preserve sparse updates');
  compare();
  for (const msg of [edit(4), edit(6), { size: 0 }, { size: 3 }]) {
    root.send(msg);
    compare();
  }
  throws(() => root.send({ index: 2, duplicate: true }), 'Duplicate sibling key');
  check(!parent.firstChild, 'invalid compiled edit closes the root');
}
