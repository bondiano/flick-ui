import assert from 'node:assert/strict';
import { open } from '../../../tools/devtools/test/browser.mjs';
import { pageServer } from './driver.mjs';

export async function checkLocal(t, root) {
  const page = await open(t, await pageServer(t, root, `<!doctype html>
    <script type="importmap">{"imports":{"@flick-lang/runtime/":"/runtime/"}}</script>
    <main data-ui-root="alpha"></main><main data-ui-root="beta"></main>`));
  const result = await page.evaluate(async () => {
    const { mount } = await import('/js/dom.mjs');
    const { localActions } = await import('/js/local.mjs');
    const { render, validate } = await import('/dist/Ui/Html.js');
    const { project_cached: project } = await import('/dist/Ui/Web.js');
    const { root_path } = await import('/dist/Ui/Core.js');
    const N = await import('/dist/Ui/Node.js');
    const [a, b] = document.querySelectorAll('main');
    const attr = (name, value) => ({ name, value });
    const target = (name, key = '') => [attr('data-local-ref', name), attr('data-local-key', key)];
    const focus = { op: 'focus', target: 'SearchField' };
    const field = (key, value) => N.element(N.Input)([
      ...target('SearchField', key), attr('value', value),
    ])([])([]);
    const button = (text, msg) => N.button([N.on_click(msg)])([N.text(text)]);
    const shared = field('', 'child');
    const calls = [];
    let ticket, expired;
    const init = { rows: ['A', 'B'], draft: 'before', generation: 1 };
    const app = {
      init, log: [],
      view(model) {
        const row = key => N.keyed(key)(N.stack([field(key, key)]));
        const child = name => N.Boundary({ path: root_path(name), generation: model.generation })([
          N.keyed(name)(N.stack([shared, button(name, { action: focus, later: true })])),
        ]);
        const region = N.element(N.Html('div'))([attr('data-flick-preserve', '')])([])([]);
        return N.fragment([field('', model.draft), button('Reset', { draft: '', action: focus }),
          ...model.rows.map(row), child('first'), child('second'), region]);
      },
      update: model => msg => [{ ...model, ...msg }, msg.action ? [msg] : []],
      record: msg => commands => log => [...log, { msg, commands }],
    };
    function onCommand(command, signal, source, actions) {
      expired = actions;
      if (command.later) ticket = actions.capture(command.action);
      else calls.push(actions.perform(command.action));
    }
    const options = { project, validate, onCommand, local: localActions };
    a.innerHTML = render(app.view(init)).success;
    const adopted = a.firstChild;
    const valuesAtFocus = [];
    adopted.addEventListener('focus', () => valuesAtFocus.push(adopted.value));
    const first = mount(a, app, { ...options, hydrate: 'markup', onError: ({ error }) => { throw error; } });
    const second = mount(b, app, options);
    if (adopted !== a.firstChild || calls.length || valuesAtFocus.length) throw Error('SSR/adoption');
    a.querySelector('button').click();
    const local = first.local;
    const run = request => local.run(local.capture(request));
    const inRow = key => a.querySelector('[data-ui-key="' + key + '"] input');
    const original = inRow('A');
    const move = local.capture({ ...focus, key: 'A' });
    first.send({ rows: ['B', 'A'] });
    calls.push(local.run(move), document.activeElement === original, original === inRow('A'));
    calls.push(local.run(move));
    const other = b.firstChild;
    const keepPeer = () => {
      other.focus();
      other.setSelectionRange(1, 4, 'backward');
    };
    const peerIntact = () => document.activeElement === other && other.selectionStart === 1 &&
      other.selectionEnd === 4 && other.selectionDirection === 'backward' && other.value === 'before';
    keepPeer();
    const removed = local.capture({ ...focus, key: 'A' });
    first.send({ rows: ['B'] });
    const absent = local.capture({ ...focus, key: 'A' });
    first.send({ rows: ['A', 'B'] });
    calls.push(original !== inRow('A'), local.run(removed), local.run(absent), peerIntact());
    const cross = local.capture(focus);
    calls.push(second.local.run(cross), peerIntact());
    a.querySelector('[data-ui-key=second] button').click();
    const child = inRow('second');
    calls.push(local.run(ticket), document.activeElement === child);
    a.querySelector('[data-ui-key=second] button').click();
    keepPeer();
    first.send({ generation: 2 });
    calls.push(child === inRow('second'), local.run(ticket), expired.perform(focus), peerIntact());
    // Even a forged ID and marker in a preserved server island confer no right.
    a.lastChild.innerHTML = '<input id="Other" data-local-ref="Other">';
    calls.push(run({ ...focus, target: 'Other' }), run({ ...focus, op: 'picker' }));
    first.setVisible(false);
    calls.push(run(focus));
    first.setVisible(true);
    a.firstChild.hidden = true;
    calls.push(run(focus), peerIntact());
    a.firstChild.hidden = false;
    const scroller = inRow('B').parentNode;
    scroller.style.cssText = 'height:40px;overflow:auto';
    inRow('B').style.marginTop = '160px';
    calls.push(run({ ...focus, op: 'scroll', key: 'B' }), scroller.scrollTop > 0, peerIntact());
    const afterClose = local.capture(focus);
    first.close();
    first.close();
    const replacement = mount(a, app, options);
    calls.push(local.run(afterClose), replacement.local.run(afterClose), peerIntact());
    replacement.close();
    second.close();
    return { calls, valuesAtFocus };
  });
  assert.deepEqual(result, {
    valuesAtFocus: [''],
    calls: [
      'applied', 'applied', true, true, 'replaced',
      true, 'replaced', 'absent', true, 'replaced', true,
      'applied', true, true, 'replaced', 'replaced', true,
      'absent', 'unsupported', 'hidden', 'hidden', true,
      'applied', true, true, 'replaced', 'replaced', true,
    ],
  });
}

// A trusted click is not transferable to a newly committed purpose, even
// when reconciliation reuses the physical button during the same event.
export async function checkGesture(t, root) {
  const page = await open(t, await pageServer(t, root, `<!doctype html>
    <script type="importmap">{"imports":{"@flick-lang/runtime/":"/runtime/"}}</script>
    <main data-ui-root="local"></main>`));
  await page.evaluate(async () => {
    const { mount } = await import('/js/dom.mjs');
    const { localActions } = await import('/js/local.mjs');
    const { validate } = await import('/dist/Ui/Html.js');
    const { project } = await import('/dist/Ui/Web.js');
    const N = await import('/dist/Ui/Node.js');
    const container = document.querySelector('main');
    const app = {
      init: 'Details', log: [],
      view: name => N.element(N.Button)([{ name: 'data-local-ref', value: name }])(
        [N.on_click('Invoice')])([N.text(name)]),
      update: () => value => [value, []],
      record: msg => () => log => [...log, msg],
    };
    const root = mount(container, app, { project, validate, local: localActions });
    window.result = [];
    window.first = container.firstChild;
    window.detach = root.local.onGesture({ target: 'Invoice' }, current => {
      result.push(current(), navigator.userActivation.isActive);
    });
  });
  const button = page.getByRole('button');
  await button.click();
  assert.equal(await button.textContent(), 'Invoice');
  assert.equal(await button.evaluate(node => node === first), true);
  await button.evaluate(node => node.click());
  assert.deepEqual(await page.evaluate(() => result), []);
  await button.press('Enter');
  assert.deepEqual(await page.evaluate(() => result), ['ready', true]);
  await page.evaluate(() => detach());
  await button.click();
  assert.deepEqual(await page.evaluate(() => result), ['ready', true]);
}
