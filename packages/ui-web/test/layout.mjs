import assert from 'node:assert/strict';
import { open } from '../../../tools/devtools/test/browser.mjs';
import * as Root from '../dist/Ui/Web/Root.js';
import { app } from '../dist/Ui/ToolbarExample.js';
import { pageServer } from './driver.mjs';

const geometry = root => {
  const { x, y } = root.getBoundingClientRect();
  return [...root.querySelectorAll('[data-ui="row"], input, button, [role=status]')].map(node => {
    const rect = node.getBoundingClientRect();
    return [rect.x - x, rect.y - y, rect.width, rect.height];
  });
};

export async function checkLayout(t, root, markup) {
  assert.deepEqual(markup, [Root.render_layout(app)('wide')(app.init).success,
    Root.render(app)('legacy')(app.init).success]);
  const page = await open(t, await pageServer(t, root, `<!doctype html>
    <script type="importmap">{"imports":{"@flick-lang/runtime/":"/runtime/"}}</script>
    <link rel="stylesheet" href="/layout.css">
    <body style="width:400px">${markup.join('\n')}`));
  const wide = page.locator('[data-ui-root="wide"]');
  const legacy = page.locator('[data-ui-root="legacy"]');
  const field = wide.getByRole('textbox', { name: 'Поиск заказов по номеру или имени клиента' });
  const expected = [[8, 8, 384, 40], [12, 12, 160, 32], [180, 14, 96, 28], [284, 14, 96, 28]];
  const before = await wide.evaluate(geometry);
  assert.deepEqual(before.slice(0, 4), expected);
  assert.equal(before[4][1], 60);
  assert.equal(await wide.getByRole('status').innerText(), 'Отправлено: 0 из 0');
  const progress = wide.getByRole('group', { name: 'Отправлено: 0 из 0' });
  assert.equal(await progress.getAttribute('data-widget'), 'OrdersProgress');
  assert.equal(await progress.getAttribute('data-widget-fallback'), 'text');
  const initialProgress = await progress.elementHandle();
  const untouched = await legacy.evaluate(geometry);
  assert.equal(await legacy.locator('[data-ui=row]').evaluate(el => getComputedStyle(el).display), 'block');
  await field.focus();
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.innerText), 'Найти');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.innerText), 'Сбросить');
  await field.fill('Илья');
  await field.evaluate(input => {
    input.setSelectionRange(1, 3);
    window.original = input;
  });
  await page.evaluate(async () => {
    const { mount } = await import('/js/dom.mjs');
    const { project } = await import('/dist/Ui/Web.js');
    const { validate, render } = await import('/dist/Ui/Html.js');
    const { app, Reorder, Spacing } = await import('/dist/Ui/ToolbarExample.js');
    const options = { project, validate, hydrate: true, onError: ({ error }) => { throw error; } };
    const [a, b] = document.querySelectorAll('[data-ui-root]');
    const left = mount(a, app, options);
    const right = mount(b, app, options);
    window.testLayout = { left, right, Reorder, Spacing, fresh: () => render(app.view(left.model)).success };
  });
  const selection = () => field.evaluate(input =>
    [input === window.original, document.activeElement === input, input.value, input.selectionStart, input.selectionEnd]);
  assert.deepEqual(await selection(), [true, true, 'Илья', 1, 3]);
  assert.deepEqual(await wide.evaluate(geometry), before);
  await page.evaluate(() => testLayout.left.send(testLayout.Spacing(12)));
  assert.equal((await wide.evaluate(geometry))[2][0], 184);
  assert.deepEqual(await selection(), [true, true, 'Илья', 1, 3]);
  await page.evaluate(() => testLayout.left.send(testLayout.Reorder));
  assert.deepEqual(await selection(), [true, true, 'Илья', 1, 3]);
  assert.deepEqual(await wide.locator('[data-ui-key]').evaluateAll(nodes => nodes.map(n => n.dataset.uiKey)),
    ['search', 'reset', 'query', 'progress', 'progress']);
  assert.ok(await wide.evaluate(root => {
    const full = document.createElement('div');
    full.innerHTML = testLayout.fresh();
    // A live input's current value is a property. Compare it to the full render separately.
    const actual = root.cloneNode(true);
    const input = actual.querySelector('input');
    input.setAttribute('value', input.value);
    return actual.firstChild.isEqualNode(full.firstChild);
  }));
  assert.deepEqual(await legacy.evaluate(geometry), untouched);
  await field.press('Shift+Tab');
  assert.equal(await page.evaluate(() => document.activeElement.innerText), 'Сбросить');
  await page.evaluate(() => testLayout.left.send(testLayout.Reorder, testLayout.Spacing(8)));
  await wide.evaluate(root => { root.style.width = '228px'; });
  const narrow = await wide.evaluate(geometry);
  assert.deepEqual(narrow.slice(0, 4), [[8, 8, 212, 76], [12, 12, 160, 32], [12, 52, 96, 28], [116, 52, 96, 28]]);
  assert.equal(narrow[4][1], 96);
  const label = wide.getByText('Поиск заказов по номеру или имени клиента');
  const height = await label.evaluate(node => node.clientHeight);
  await wide.evaluate(root => { root.style.fontSize = '200%'; });
  assert.ok(await label.evaluate((node, previous) =>
    node.scrollWidth === node.clientWidth && node.clientHeight > previous, height));
  await legacy.evaluate(root => { root.setAttribute('data-ui-layout', ''); });
  assert.deepEqual((await legacy.evaluate(geometry)).slice(0, 4), expected);
  assert.equal(await page.locator('link[rel=stylesheet],style').count(), 1);
  await field.press('Enter');
  assert.equal(await wide.getByRole('status').innerText(), 'Отправлено: 0 из 1');
  assert.equal(await initialProgress.evaluate(node => node.isConnected), true);
  assert.deepEqual(JSON.parse(await initialProgress.getAttribute('data-widget-props')), { shipped: 0, total: 1 });
  await wide.getByRole('button', { name: 'Сбросить' }).click();
  assert.equal(await wide.getByRole('status').innerText(), 'Отправлено: 0 из 0');
  assert.equal(await field.inputValue(), '');
  await page.evaluate(() => { testLayout.left.close(); testLayout.right.close(); });
  await assert.rejects(wide.evaluate(async container => {
    document.querySelector('link').remove();
    const { mount } = await import('/js/dom.mjs');
    const { app } = await import('/dist/Ui/ToolbarExample.js');
    mount(container, app, {});
  }), /Root wide requires layout.css/);
}
