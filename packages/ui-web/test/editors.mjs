import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { test } from 'node:test';
import { open } from '../../../tools/devtools/test/browser.mjs';
import { render, validate } from '../dist/Ui/Html.js';
import { app } from '../dist/Ui/EditorExample.js';
import { project_cached } from '../dist/Ui/Web.js';
import { projector } from '../js/projection.mjs';
import { pageServer } from './driver.mjs';

test('a local edit retains sibling projections and never mutates a previous snapshot', () => {
  const project = projector(project_cached, validate);
  const draw = model => project(app.view(model));
  const rows = model => draw(model).filter(item => item.tag === 'form');
  const input = row => row.children[0];
  const value = row => input(row).attrs.find(attr => attr.name === 'value').value;
  const send = (state, node, event, data = '') => {
    const [, msg] = node.events.find(binding => binding.name === event).dispatch(data);
    const [next, work] = app.update(state)(msg.value);
    assert.deepEqual(work, []);
    return next;
  };
  const [a, b] = rows(app.init);
  const draft = send(app.init, input(a), 'input', 'draft');
  const [edited, retained] = rows(draft);
  assert.equal(value(edited), 'draft');
  assert.equal(value(a), '');
  assert.equal(value(rows(app.init)[0]), '');
  assert.equal(retained === b, true, 'unchanged B must reuse its projection');
  const reversed = send(draft, draw(draft)[0], 'click');
  const [first, second] = rows(reversed);
  assert.deepEqual([first.key, second.key], ['B', 'A']);
  const changed = send(reversed, input(first), 'input', 'other');
  const [newB, sameA] = rows(changed);
  assert.equal(sameA === second, true, 'retention follows the key after a move');
  assert.deepEqual([value(newB), value(sameA)], ['other', 'draft']);
});

export async function checkEditors(t, root) {
  // Match DevTools. Generated bare imports and relative runtime imports must
  // share one module identity for the active context and its handlers.
  const files = await readdir(new URL('node_modules/@flick-lang/runtime/dist/', root), { recursive: true });
  const imports = Object.fromEntries(files.filter(file => /^(core|rt)\/[\w/.-]+\.js$/.test(file))
    .map(file => ['@flick-lang/runtime/' + file.slice(0, -3), '/runtime/' + file]));
  const markup = render(app.view(app.init)).success;
  const page = await open(t, await pageServer(t, root, `<!doctype html>
    <script type="importmap">${JSON.stringify({ imports })}</script>
    <main data-ui-root="editors">${markup}</main>`));
  const field = key => page.getByRole('textbox', { name: 'Order ' + key });
  const button = name => page.getByRole('button', { name });
  const a = field('A');
  const b = field('B');
  await a.fill('Анна');
  await b.fill('Илья');
  await page.evaluate(async () => {
    const { mount } = await import('/js/dom.mjs');
    const { project_cached: project } = await import('/dist/Ui/Web.js');
    const { validate } = await import('/dist/Ui/Html.js');
    const { app } = await import('/dist/Ui/EditorExample.js');
    const [left, right] = document.querySelectorAll('input');
    // Chromium's default caret direction varies by platform.
    left.setSelectionRange(2, 2, 'forward');
    right.setSelectionRange(1, 3, 'backward');
    window.original = [left, right];
    window.editors = mount(document.querySelector('main'), app, {
      project, validate, hydrate: 'markup', onError: ({ error }) => { throw error; },
    });
  });
  const state = () => page.locator('input').evaluateAll(nodes => nodes.map(node => [
    window.original.indexOf(node), node.value, node === document.activeElement,
    node.selectionStart, node.selectionEnd, node.selectionDirection,
  ]));
  const first = [0, 'Анна', false, 2, 2, 'forward'];
  const second = [1, 'Илья', true, 1, 3, 'backward'];
  assert.deepEqual(await state(), [first, second]);
  assert.equal(await page.evaluate(() => editors.log.entries.length), 2);
  // The host reorders the list while editing. A real pointer click would take focus.
  await button('Reverse').evaluate(node => node.click());
  assert.deepEqual(await state(), [second, first]);

  const session = await page.context().newCDPSession(page);
  await session.send('Input.imeSetComposition', { text: '山', selectionStart: 1, selectionEnd: 1 });
  assert.equal(await b.inputValue(), 'И山я');
  const before = await page.evaluate(() => editors.commits);
  await b.dispatchEvent('keydown', { key: 'Escape', isComposing: true, cancelable: true });
  assert.equal(await page.evaluate(() => editors.commits), before);
  await session.send('Input.insertText', { text: '山田' });
  assert.equal(await b.inputValue(), 'И山田я');
  await b.press('Escape');
  assert.equal(await b.inputValue(), '');
  assert.equal(await a.inputValue(), 'Анна');

  const commits = await page.evaluate(() => editors.commits);
  await a.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Review A' });
  assert.equal(await dialog.getByText('Анна', { exact: true }).count(), 1);
  assert.equal(await page.evaluate(() => editors.commits), commits + 1);
  await page.evaluate(() => { window.oldSubmit = editors.log.entries.at(-1).msg; });
  assert.ok(await page.locator('form').evaluateAll(nodes => nodes.every(node => node.inert)));
  assert.ok(await button('Confirm').evaluate(node => document.activeElement === node));
  await page.keyboard.press('Shift+Tab');
  assert.ok(await button('Details').evaluate(node => document.activeElement === node));
  await button('Details').click();
  assert.ok((await dialog.innerText()).includes('Order A'));
  await button('Confirm').click();
  assert.equal(await page.getByRole('status').innerText(), 'Confirmed A');
  assert.equal(await dialog.count(), 0);
  assert.ok(await a.evaluate(node => document.activeElement === node));

  await b.fill('Draft B');
  await button('Toggle A').click();
  assert.equal(await a.count(), 0);
  await button('Toggle A').click();
  assert.deepEqual(await page.locator('input').evaluateAll(nodes =>
    nodes.map(node => [window.original.indexOf(node), node.value])), [[1, 'Draft B'], [-1, '']]);
  await page.evaluate(() => editors.send(window.oldSubmit));
  assert.equal(await dialog.count(), 0, 'a stale Submit cannot reach a new editor with the same key');
  await button('Review B').click();
  const next = page.getByRole('dialog', { name: 'Review B' });
  assert.equal(await next.getByText('Draft B', { exact: true }).count(), 1);
  assert.ok(!(await next.innerText()).includes('Order B'));
  await button('Confirm').click();
  assert.equal(await page.getByRole('status').innerText(), 'Confirmed B');
  await page.evaluate(() => editors.close());
  assert.equal(await page.locator('main > *').count(), 0);
}
