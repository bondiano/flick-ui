import { listSet } from '@flick-lang/runtime/core/list';
import * as N from '../dist/Ui/Node.js';
import * as Rows from '../dist/Ui/Web/Rows.js';
import { compile, render } from '../dist/Ui/Web/View.js';
import { project } from '../dist/Ui/Web.js';
import { render as html, validate } from '../dist/Ui/Html.js';
import { app } from '../dist/Ui/WebExample.js';
import { mount } from '../js/dom.mjs';
import { listChanges, trackListSet } from '../js/list-edits.mjs';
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

function singleText(check) {
  const parent = document.createElement('section');
  const set = trackListSet(listSet);
  const update = rows => label => [set(0, label, rows), []];
  const plan = ui => ui.list(N.stack, rows => rows, listChanges, [], () => ui.project(N.text));
  const root = mount(parent, { ...app, init: ['first'], update }, { plan, project, validate });
  const text = parent.firstChild.firstChild;
  root.send('second');
  check(text === parent.firstChild.firstChild && text.data === 'second', 'one text row uses the parent hole');
  root.send('');
  check(!parent.firstChild.firstChild, 'one empty row leaves no text');
  root.send('third');
  check(parent.textContent === 'third', 'a lone text row can reappear');
  root.close();
}

function singleList(check, throws, hydrate = false) {
  const parent = document.createElement('section');
  const set = trackListSet(listSet);
  const init = Array.from({ length: 64 }, (_, index) => ({ index, id: String(index), label: 'row ' + index }));
  const update = items => ({ index, swap, empty, duplicate, redirect, two }) => {
    if (swap) return [set(62, { ...items[1], index: 62 }, set(1, { ...items[62], index: 1 }, items)), []];
    if (two) return [set(1, { ...items[1], label: 'a' }, set(62, { ...items[62], label: 'b' }, items)), []];
    const item = items[index];
    if (redirect !== undefined) return [set(index, { ...item, index: redirect }, items), []];
    const label = empty ? '' : item.label + '!';
    return [set(index, { ...item, label, id: duplicate ? '0' : item.id }, items), []];
  };
  let diffs = 0;
  const diff = (...args) => {
    diffs++;
    listChanges(...args);
  };
  diff.point = listChanges.point;
  diff.pair = listChanges.pair;
  const plan = ui => ui.group(N.stack)([
    ui.fixed(() => N.text('A')), ui.fixed(() => N.text('B')),
    ui.list(N.stack, items => items, diff, [], () =>
      ui.textElement(N.button([]), write => item => write(item.id, item.label, edit(item.index)))),
  ]);
  if (hydrate) {
    const buttons = init.map(item =>
      N.keyed(item.id)(N.button([N.on_click(edit(item.index))])([N.text(item.label)])));
    parent.innerHTML = html(N.stack([N.text('AB'), N.stack(buttons)])).success;
  }
  const serverRow = parent.firstChild?.lastChild.children[1];
  const serverText = serverRow?.firstChild;
  const root = mount(parent, { ...app, init, update }, {
    plan, project, validate, hydrate: hydrate && 'markup', onError: ({ error }) => { throw error; },
  });
  const list = parent.firstChild.lastChild;
  const left = list.children[1];
  const right = list.children[62];
  const text = left.firstChild;
  if (hydrate) check(left === serverRow && text === serverText, 'adopt the server button and its text hole');
  left.click();
  left.click();
  check(parent.firstChild.firstChild.data === 'AB' && left.firstChild === text && text.data === 'row 1!!',
    'direct edits reuse the text node after merged fixed siblings');
  check(diffs === 0, 'single writes bypass the region diff');
  root.send({ swap: true });
  check(list.children[62] === left && list.children[1] === right && diffs === 0,
    'two writes exchange the original keyed nodes without a region diff');
  left.click();
  check(left.textContent === 'row 1!!!' && right.textContent === 'row 62' && diffs === 0,
    'moved inline handler targets the new index through the direct path');
  root.send({ index: 62, empty: true });
  check(!left.firstChild, 'an empty label releases the text target');
  left.click();
  check(left.textContent === '!' && root.log.entries.length === 6, 'the binding survives text recreation');
  const restored = left.firstChild;
  const before = diffs;
  left.click();
  check(list.children[62] === left && left.firstChild === restored && restored.data === '!!',
    'the next edit reuses the recreated text node on the moved button');
  check(diffs === before && root.log.entries.length === 7, 'direct edits resume after an empty label');
  root.send({ index: 3, redirect: 4 });
  list.children[3].click();
  check(list.children[3].textContent === 'row 3' && list.children[4].textContent === 'row 4!',
    'a message-only edit updates the handler without changing the label');
  const prior = diffs;
  root.send({ two: true });
  check(diffs === prior + 1 && list.children[1] === right && right.textContent === 'a' &&
    list.children[62] === left && left.textContent === 'b', 'two label edits are not a permutation');
  root.send({ swap: true });
  check(diffs === prior + 1 && list.children[1] === left && left.textContent === 'b' &&
    list.children[62] === right && right.textContent === 'a', 'direct exchange resumes after ordinary diff');
  throws(() => root.send({ index: 62, duplicate: true }), 'Duplicate sibling key');
  check(!parent.firstChild, 'a changed key falls back to sibling validation and closes the invalid root');
}

function queuedClicks(check) {
  const parent = document.createElement('section');
  const set = trackListSet(listSet);
  const trace = [];
  const init = ['a', 'b', 'c'].map((label, index) => ({ index, label }));
  const plan = ui => ui.list(N.stack, items => items, listChanges, [], () =>
    ui.textElement(N.button([]), write => item => write(String(item.index), item.label, edit(item.index))));
  const update = items => ({ index }) => {
    trace.push('update' + index);
    return [set(index, { index, label: items[index].label.toUpperCase() }, items), [index]];
  };
  const record = msg => commands => log => {
    trace.push('record' + msg.index);
    return app.record(msg)(commands)(log);
  };
  let root;
  root = mount(parent, { ...app, init, update, record }, {
    plan, project, validate,
    onCommit(model) {
      if (!root) return;
      const logged = root.log.entries.map(entry => entry.msg.index).join();
      check(root.model === model && logged === (root.commits === 2 ? '0' : '0,1,2'),
        'publish the model and log before notifying the commit listener');
      trace.push(parent.textContent);
      if (root.commits === 2) parent.firstChild.children[1].click();
    },
    onCommand(index, signal, source) {
      const expected = index === 2 ? undefined : parent.firstChild.children[index];
      check(!signal.aborted && source === expected, 'queued commands retain the originating element');
      trace.push('command' + index);
      if (index === 0) root.send(edit(2));
      if (index === 2) {
        root.send(edit(0));
        root.close();
      }
    },
  });
  const first = parent.firstChild.firstChild;
  first.click();
  first.click();
  check(!parent.firstChild && root.commits === 3 && trace.join() ===
    'update0,record0,Abc,command0,update1,record1,update2,record2,ABC,command1,command2',
    'nested clicks and sends share a batch, and close drops pending and late messages');
}

function changingEvents(check) {
  const parent = document.body.appendChild(document.createElement('section'));
  const update = mode => msg => [msg === 'next' ? (mode + 1) % 3 : mode, []];
  const view = mode => {
    const actions = [N.on_click('next')];
    if (mode) actions.push(N.on_enter('enter' + mode));
    const field = mode ? [
      N.on_focus('focus' + mode), N.on_input(value => value + mode), N.on_blur('blur' + mode),
    ] : [];
    return N.stack([
      N.button(actions)([N.element(N.Html('span'))([])([])([N.text('Next')])]),
      N.input('')(field),
    ]);
  };
  const plan = ui => ui.read(mode => mode)(view);
  const root = mount(parent, { ...app, init: 0, update, view }, { plan, project, validate });
  const label = parent.querySelector('span');
  const input = parent.querySelector('input');
  function exercise() {
    label.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
    input.focus();
    input.value = 'draft';
    input.dispatchEvent(new InputEvent('input', { bubbles: true }));
    input.blur();
  }
  const messages = () => root.log.entries.map(entry => entry.msg).join();
  exercise();
  check(root.commits === 1, 'initial click-only view ignores other events');
  label.click();
  exercise();
  check(messages() === 'next,enter1,focus1,draft1,blur1',
    'a nested click enables new event types on retained elements');
  label.click();
  exercise();
  check(messages() === 'next,enter1,focus1,draft1,blur1,next,enter2,focus2,draft2,blur2',
    'each event uses the latest binding exactly once');
  label.click();
  const commits = root.commits;
  exercise();
  check(root.model === 0 && root.commits === commits && parent.contains(label) && parent.contains(input),
    'removing handlers keeps the same elements and revokes their old actions');
  root.close();
  parent.remove();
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
  singleText(check);
  singleList(check, throws);
  singleList(check, throws, true);
  queuedClicks(check);
  changingEvents(check);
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
