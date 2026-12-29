import { none, some } from '@flick-lang/runtime/core/values';
import * as N from '../dist/Ui/Node.js';
import { attachCommands, hostCommand } from '../js/commands.mjs';
import * as Root from '../dist/Ui/Web/Root.js';
import { project } from '../dist/Ui/Web.js';
import { validate, render } from '../dist/Ui/Html.js';
import { app, Increment, Edit, Select, SetRows } from '../dist/Ui/WebExample.js';
import { mount } from '../js/dom.mjs';
import { renderRoot } from '../js/server.mjs';
import { snapshot } from '../js/state.mjs';
import { retained } from './retained.mjs';
import { templates } from './template.mjs';
import { compiled } from './compiled.mjs';

function check(value, reason) {
  if (!value) throw new Error(reason);
}

function throws(action, expected) {
  try {
    action();
  } catch (error) {
    check(error.message === expected, 'Unexpected failure: ' + error.message);
    return;
  }
  throw new Error('Expected failure: ' + expected);
}

function fixture(id) {
  const parent = document.createElement('section');
  parent.innerHTML = renderRoot(Root, app, id);
  document.body.append(parent);
  return parent.lastElementChild;
}

function portableMarkup() {
  const parent = document.createElement('section');
  document.body.append(parent);
  const element = (tag, attrs = [], events = [], children = []) =>
    N.element(N.Html(tag))(attrs)(events)(children);
  const view = model => element('form', [], [N.on_submit(Increment)], [
    element('textarea', [{ name: 'value', value: model.query }], [N.on_input(Edit)]),
    element('svg', [{ name: 'viewBox', value: '0 0 16 16' }], [], [
      element('path', [{ name: 'd', value: 'M1 1L4 4' }]),
    ]),
    element('div', [{ name: 'data-flick-preserve', value: '' }]),
    element('canvas', [{ name: 'data-flick-preserve', value: '' }]),
  ]);
  const init = { ...app.init, query: '\n</textarea> & draft' };
  const page = { ...app, init, view };
  parent.innerHTML = render(view(init)).success;
  const [field, icon, island, bitmap] = parent.firstChild.children;
  bitmap.width = 500;
  const canvas = island.appendChild(document.createElement('canvas'));
  check(field.defaultValue === init.query, 'escaped textarea with leading newline');
  field.value = 'early typing';
  const root = mount(parent, page, { project, validate, hydrate: 'markup', onError: ({ error }) => { throw error; } });
  check(root.model.query === 'early typing' && parent.querySelector('textarea') === field, 'adopt textarea');
  check(icon.firstChild instanceof SVGPathElement && parent.querySelector('svg') === icon, 'adopt SVG');
  check(!parent.firstChild.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) &&
    root.model.count === init.count + 1, 'submit updates once and cancels native navigation');
  field.value = 'new text';
  field.dispatchEvent(new Event('input', { bubbles: true }));
  check(root.model.query === 'new text', 'textarea binding survives a patch');
  root.send(Edit('reset'));
  check(bitmap.width === 500, 'preserve drawing buffer');
  check(field.value === 'reset' && island.firstChild === canvas, 'preserve editor and update textarea');
  root.close();
  const client = mount(parent, page, { project, validate });
  check(parent.querySelector('path') instanceof SVGPathElement, 'create SVG with namespace');
  client.close();
  parent.remove();
}

function deferredInput() {
  const parent = document.body.appendChild(document.createElement('section'));
  const init = { ...app.init, query: 'abcd' };
  // The event starts a job. Its eventual result updates the model separately.
  const update = model => msg => msg._tag === Edit('')._tag
    ? [model, [msg._0]]
    : app.update(model)(msg);
  for (const deferCommandPaint of [false, true]) {
    const jobs = [];
    const root = mount(parent, { ...app, init, update }, {
      project, validate, deferCommandPaint,
      onCommand: (value, signal, source) => jobs.push({ value, source, signal }),
    });
    const field = parent.querySelector('input');
    field.focus();
    field.setSelectionRange(1, 1);
    field.setRangeText('X', 1, 1, 'end');
    field.dispatchEvent(new Event('input', { bubbles: true }));
    check(jobs.length === 1 && jobs[0].value === 'aXbcd' && jobs[0].source === field, 'dispatch edit once');
    check(root.model === init, 'command has not yet changed the model');
    if (deferCommandPaint) {
      check(field.value === 'aXbcd' && field.selectionStart === 2, 'keep pending input and caret');
      field.setRangeText('Y', field.selectionStart, field.selectionEnd, 'end');
      field.dispatchEvent(new Event('input', { bubbles: true }));
      check(jobs[1].value === 'aXYbcd', 'a second edit sees the pending input');
    } else {
      check(field.value === 'abcd', 'controlled fields reset by default');
    }
    root.send(Increment);
    check(root.model.count === init.count + 1 && field.value === 'abcd', 'changed model still paints');
    root.close();
    check(jobs.every(job => job.signal.aborted), 'close cancels deferred commands');
  }
  parent.remove();
}

function scenarios() {
  portableMarkup();
  deferredInput();
  const errors = [];
  const commands = [];
  let restarts = 0;
  const options = {
    project, validate, hydrate: true,
    onError: ({ root, error }) => errors.push([root, error.message]),
    onCommand: (cmd, signal, source) => commands.push([cmd, signal, source]),
    onRestart: () => restarts++,
  };
  const a = document.querySelector('[data-ui-root="A"]');
  const b = document.querySelector('[data-ui-root="B"]');
  const beforeA = a.firstChild;
  const beforeB = b.firstChild;
  beforeA.firstChild.data = 'unexpected';
  const input = b.querySelector('input');
  input.focus();
  input.value = 'early';
  input.setSelectionRange(1, 3);

  const first = mount(a, app, options);
  const second = mount(b, app, options);
  check(a.firstChild !== beforeA && a.firstChild.firstChild.data === '5', 'A recovers with server model');
  check(errors.length === 1 && errors[0][0] === 'A' && restarts === 1, 'one scoped mismatch');
  check(b.firstChild === beforeB && second.model.count === 9, 'B adopts original nodes');
  check(second.model.query === 'early' && document.activeElement === input &&
    input.selectionStart === 1 && input.selectionEnd === 3, 'pre-boot input, focus and selection');
  check(first.commits === 1 && !first.log.entries.length, 'mount is silent');
  check(!first.applyChunk(snapshot(app, 'A', app.init)), 'late chunk ignored after remount');

  const button = a.querySelector('button');
  const observer = new MutationObserver(() => {});
  observer.observe(a, { attributes: true, subtree: true, childList: true, characterData: true });
  const click = new MouseEvent('click', { bubbles: true, cancelable: true });
  check(!button.dispatchEvent(click), 'prevent_default is synchronous');
  const records = observer.takeRecords();
  observer.disconnect();
  check(records.length === 1 && records[0].type === 'characterData' &&
    records[0].target === a.firstChild.firstChild, 'exactly one text mutation');
  check(first.model.count === 6 && first.commits === 2 && first.log.entries.length === 1 &&
    !commands.length, 'innermost binding fired once');

  input.value = 'after';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  check(second.model.query === 'after', 'copy controlled input');
  second.send(Edit('reset'));
  check(input.value === 'reset', 'write controlled input');
  check(second.applyChunk(snapshot(app, 'B', { ...app.init, count: 11 })), 'live state accepted');
  const bad = JSON.stringify({ version: 1, name: app.name, root: 'B', state: { count: 12, rows: [] } });
  check(!second.applyChunk(bad) && second.model.count === 11 && restarts === 2, 'reject entire chunk');
  check(!second.applyChunk(snapshot(app, 'B', app.init)), 'failed stream stays closed');

  const rows = a.querySelector('[data-ui="row"]');
  const [left, right] = rows.children;
  first.send(SetRows(['b', 'a']), Edit('edited'));
  check(first.commits === 3 && rows.firstChild === right && rows.lastChild === left, 'one keyed flush');
  first.send(SetRows(['b']));
  left.click();
  check(!commands.length, 'no messages from detached nodes');
  first.send(SetRows(['a', 'b']));
  check(rows.firstChild !== left && rows.lastChild === right, 'removed key has a fresh identity');
  right.click();
  check(commands.length === 1 && commands[0][0] === 'b', 'current handler starts command once');
  check(commands[0][2] === right, 'command identifies the bound row after a keyed reorder');
  first.send(Select('a'));
  check(commands[1][0] === 'a' && commands[1][2] === undefined, 'send does not inherit a DOM source');

  for (let n = 0; n < 64; n++) {
    const keys = Array.from({ length: n % 7 }, (_, index) => String((n + index) % 9));
    first.send(Increment, Edit(n % 2 ? '<&"😀' : ''), SetRows(keys));
    const expected = document.createElement('div');
    expected.innerHTML = render(app.view(first.model)).success;
    check(expected.innerHTML === a.innerHTML, 'full render differs at ' + n);
  }
  first.close();
  first.close();
  button.click();
  first.send(Increment);
  check(!a.childNodes.length && commands[0][1].aborted && first.model.count === 70, 'idempotent close');
  second.close();

  const invalid = fixture('invalid');
  invalid.previousElementSibling.textContent = '{';
  const fresh = mount(invalid, app, options);
  check(fresh.model.count === 0 && restarts === 3 && errors.at(-1)[0] === 'invalid', 'invalid snapshot resets');
  fresh.close();
  const foreign = fixture('other');
  const foreignState = foreign.previousElementSibling;
  foreignState.dataset.uiState = 'owner';
  mount(foreign, app, options).close();
  check(foreignState.isConnected, 'snapshot belonging to another root stays in place');

  const failed = fixture('failed');
  const listener = failed.addEventListener.bind(failed);
  let attached;
  failed.addEventListener = (name, handler, init) => {
    if (name === 'input') throw new Error('Simulated attach failure');
    attached = init.signal;
    listener(name, handler, init);
    failed.querySelector('button').click();
  };
  throws(() => mount(failed, app, options), 'Simulated attach failure');
  check(attached.aborted && !failed.childNodes.length && errors.at(-1)[0] === 'failed', 'attach rollback');

  const retry = fixture('retry');
  retry.firstChild.remove();
  let attempts = 0;
  retry.addEventListener = () => {
    attempts++;
    throw new Error('Remount failed');
  };
  throws(() => mount(retry, app, options), 'Remount failed');
  check(attempts === 1 && !retry.childNodes.length && errors.at(-1)[0] === 'retry', 'one failed remount');

  const duplicate = fixture('duplicate');
  const root = mount(duplicate, app, options);
  throws(() => mount(duplicate, app, options), 'Root already mounted');
  const stale = duplicate.querySelector('button');
  throws(() => root.send(SetRows(['a', 'a'])), 'Duplicate sibling key');
  check(!root.log.entries.length && !root.model.count, 'a rejected render publishes no messages');
  check(!duplicate.childNodes.length && errors.at(-1)[0] === 'duplicate', 'failed patch ends the root');
  const replacement = mount(duplicate, app, { ...options, hydrate: false });
  stale.click();
  check(!replacement.log.entries.length && !replacement.model.count, 'stale event cannot reach replacement');
  replacement.close();
}

function interactions() {
  const parent = document.createElement('section');
  document.body.append(parent);
  const attr = (name, value) => ({ name, value });
  const button = name => N.element(N.Button)([attr('id', name)])([])([N.text(name)]);
  const key = (node, name, shiftKey = false) => node.dispatchEvent(new KeyboardEvent('keydown', {
    key: name, shiftKey, bubbles: true, cancelable: true,
  }));
  const trigger = N.element(N.Button)([attr('id', 'open')])([
    N.on_click(Edit('open')), N.on_key(k => k === 'Shift+Tab' ? some(Increment) : none),
  ])([N.text('Open')]);
  const dialog = N.element(N.Stack)([
    attr('role', 'alertdialog'), attr('aria-modal', 'true'), attr('id', 'modal'),
  ])([N.on_key(k => k === 'Escape' ? some(Edit('closed')) : none)])([
    button('cancel'), button('accept'),
  ]);
  const input = N.element(N.Input)([
    attr('role', 'combobox'), attr('aria-controls', 'values'), attr('id', 'combo'),
  ])([])([]);
  const list = N.element(N.Stack)([attr('role', 'listbox'), attr('id', 'values')])([])([
    N.element(N.Stack)([attr('role', 'option')])([])([N.text('A')]),
  ]);
  const area = N.element(N.Stack)([])([
    N.on_focus(Edit('focused')), N.on_blur(Edit('blurred')),
    N.on_enter(Edit('entered')), N.on_leave(Edit('left')),
  ])([input, list, button('another')]);
  const view = model => N.stack([trigger, area, model.query === 'open' ? dialog : N.empty]);
  const root = mount(parent, { ...app, view }, { project, validate });
  const opener = parent.querySelector('#open');
  opener.focus();
  check(!key(opener, 'Tab', true) && root.model.count === 1, 'Shift+Tab copied and consumed');
  check(key(opener, 'Q') && root.model.count === 1, 'unhandled key preserves default');
  opener.click();
  const first = parent.querySelector('#cancel');
  const last = parent.querySelector('#accept');
  check(opener.inert && document.activeElement === first, 'modal owns focus and isolates background');
  check(!key(first, 'Tab', true) && document.activeElement === last, 'reverse wrap');
  check(!key(last, 'Tab') && document.activeElement === first, 'forward wrap');
  check(!key(first, 'Escape') && document.activeElement === opener && !opener.inert,
    'Escape bubbles and restores focus');
  const command = (op, target, value = '') => hostCommand(parent, { op, target, value });
  check(command('focus', 'combo') && root.model.query === 'focused', 'focus enters subtree');
  const option = parent.querySelector('[role="option"]');
  check(!option.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })),
    'combobox option retains text focus');
  const before = root.commits;
  check(command('focus', 'another') && root.commits === before, 'internal focus transfer');
  opener.focus();
  check(root.model.query === 'blurred', 'focus leaves subtree');
  option.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
  check(root.model.query === 'entered', 'pointer enters subtree');
  option.dispatchEvent(new PointerEvent('pointerout', { bubbles: true }));
  check(root.model.query === 'left', 'pointer leaves subtree');
  check(command('position', 'values', 'open'), 'position command accepted');
  const popup = parent.querySelector('#values');
  root.send(Increment);
  check(popup.style.position === 'fixed' &&
    popup.getBoundingClientRect().top === opener.getBoundingClientRect().bottom, 'anchor survives patch');
  check(!command('focus', 'missing') && !command('emit', 'open'), 'unknown target or operation');
  opener.click();
  root.close();
  check(!document.querySelector('[inert]') && !command('focus', 'open'), 'closing releases modal');
}

function positioning() {
  const parent = document.createElement('section');
  parent.style.cssText = 'position:fixed;left:12px;top:12px;width:100px';
  parent.innerHTML = `
    <div id="first" style="width:60px;height:20px"><div id="inside" style="height:8px"></div></div>
    <div id="a" style="height:10px"></div><div id="b" style="height:10px"></div>
    <div id="second" style="width:20px;height:20px"></div>
    <div id="nested" style="width:20px;height:20px"></div>`;
  document.body.append(parent);
  const scope = new AbortController();
  const sync = attachCommands(parent, scope.signal);
  const [first, a, b, second, nested] = parent.children;
  const position = (target, value) => hostCommand(parent, { op: 'position', target, value });
  position('first', 'a');
  check(first.getBoundingClientRect().top === a.getBoundingClientRect().bottom,
    'first placement measures the anchor after removing the popup from flow');
  position('second', 'b');
  position('nested', 'inside');

  const previous = first.style.left;
  const read = b.getBoundingClientRect.bind(b);
  let batched = false;
  b.getBoundingClientRect = () => {
    batched = first.style.left === previous;
    return read();
  };
  parent.style.left = '40px';
  sync();
  check(batched && first.style.left === '40px' && second.style.left === '40px',
    'independent anchors are measured before either popup moves');
  check(nested.style.left === '40px' && nested.style.top === first.firstElementChild.getBoundingClientRect().bottom + 'px',
    'nested anchor sees the preceding popup move synchronously');

  first.style.position = 'static';
  sync();
  check(first.style.position === 'fixed' && first.getBoundingClientRect().top === a.getBoundingClientRect().bottom,
    'reposition measures after restoring fixed positioning');
  b.remove();
  parent.style.left = '60px';
  sync();
  check(second.style.left === '40px' && first.style.left === '60px', 'detached anchors stop tracking');
  scope.abort();
  parent.remove();
}

try {
  scenarios();
  retained(check);
  templates(check);
  compiled(check, throws);
  interactions();
  positioning();
  document.title = 'PASS';
} catch (error) {
  document.body.textContent = error.stack;
  document.title = 'FAIL';
}
