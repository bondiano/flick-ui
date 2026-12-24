import * as Root from '../dist/Ui/Web/Root.js';
import { project } from '../dist/Ui/Web.js';
import { validate, render } from '../dist/Ui/Html.js';
import { app, Increment, Edit, SetRows } from '../dist/Ui/WebExample.js';
import { mount } from '../js/dom.mjs';
import { renderRoot } from '../js/server.mjs';
import { snapshot } from '../js/state.mjs';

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

function scenarios() {
  const errors = [];
  const commands = [];
  let restarts = 0;
  const options = {
    project, validate, hydrate: true,
    onError: ({ root, error }) => errors.push([root, error.message]),
    onCommand: (cmd, signal) => commands.push([cmd, signal]),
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

try {
  scenarios();
  document.title = 'PASS';
} catch (error) {
  document.body.textContent = error.stack;
  document.title = 'FAIL';
}
