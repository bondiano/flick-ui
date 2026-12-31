import { checkScriptTransfer, staticDeliveryCases } from './static-delivery.test.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { open } from '../../../../tools/devtools/test/browser.mjs';

async function sourceLine(module, text) {
  const file = new URL('./src/Orders/' + module + '.fl', import.meta.url);
  const code = await readFile(file, 'utf8');
  const index = code.split('\n').findIndex(line => line.includes(text));
  assert.notEqual(index, -1, text);
  return index + 1;
}

async function server(t) {
  const child = spawn(fileURLToPath(new URL('host/dist/flick-main', import.meta.url)), {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exit = once(child, 'exit');
  t.after(async () => { child.kill(); await exit; });
  for await (const chunk of child.stdout) {
    const url = chunk.toString().trim();
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
    return url;
  }
  throw new Error('Orders host failed to start');
}

staticDeliveryCases(server);

test('orders on Go and in Chromium', { timeout: 30000 }, async t => {
  const url = await server(t);
  const post = (path, body = '') => fetch(url + path, {
    method: 'POST', headers: { 'X-Orders-Demo': '1' }, body,
  });
  assert.equal((await fetch(url + '/orders/1042/ship', { method: 'POST' })).status, 403);
  assert.equal((await fetch(url + '/Orders/Server.js')).status, 404);
  assert.equal((await fetch(url + '/Orders/Work.js')).status, 404);
  assert.equal((await fetch(url + '/Orders/Explicit.js')).status, 404);
  assert.equal((await fetch(url + '/plugin/component.wasm')).status, 404);
  assert.match(await (await post('/orders/1041/ship', '1041')).text(), /Ожидает оплаты/);
  const page = await open(t, url);
  const input = page.getByRole('textbox', { name: 'Поиск заказов' });
  const sync = page.getByRole('button', { name: 'Синхронизировать' });
  const rows = page.locator('tbody tr');
  const requests = [];
  page.on('request', request => {
    if (request.method() === 'POST') requests.push(new URL(request.url()).pathname);
  });
  await rows.nth(5).waitFor();
  await checkScriptTransfer(page, 'client.mjs');
  requests.length = 0;
  if (process.env.ORDERS_SCREENSHOT) await page.screenshot({ path: process.env.ORDERS_SCREENSHOT });
  await input.fill('Анна');
  assert.equal(await rows.count(), 6);
  assert.deepEqual(requests, []);
  await input.press('Enter');
  await page.getByText('Таблица обновлена. Строк — 1').waitFor();
  assert.match(await rows.innerText(), /Анна Волкова/);
  const edit = page.locator('#trace details').filter({ hasText: 'DraftChanged' }).first();
  await edit.locator('summary').click();
  await edit.locator('pre').filter({ hasText: 'draft' }).waitFor();
  assert.match(await edit.locator('pre').innerText(), /"draft": "Анна"/);
  const bindingLine = await sourceLine('Filters', 'bind = draft');
  assert.equal(await edit.locator('..').locator('.detail').innerText(), 'Filters.fl:' + bindingLine);
  assert.deepEqual(requests, ['/orders/search']);

  // Lose the response after the real server has committed. Recovery only reads.
  await page.route('**/orders/1042/ship', async route => {
    await route.fetch();
    await route.abort();
  });
  const ship = page.getByRole('button', { name: 'Отправить заказ 1042' });
  await ship.click();
  await page.getByText(/Статус отправки неизвестен/).waitFor();
  assert.equal(await ship.isDisabled(), true);
  assert.equal(await page.getByRole('button', { name: 'Сбросить' }).isDisabled(), true);
  await input.fill('Илья');
  await input.press('Enter');
  assert.equal(requests.length, 2);
  await sync.click();
  await rows.getByText('Отправлен').waitFor();
  assert.deepEqual(requests, ['/orders/search', '/orders/1042/ship', '/orders/search']);
  assert.match(await rows.innerText(), /Анна Волкова/);
  assert.equal(await input.inputValue(), 'Илья');

  await page.getByLabel('Без сети').check();
  await input.fill('1039');
  await input.press('Enter');
  await page.getByText(/Нет связи/).waitFor();
  assert.equal(requests.length, 3);
  assert.equal(await input.inputValue(), '1039');
  await page.getByLabel('Без сети').uncheck();
  await sync.click();
  await page.getByRole('button', { name: 'Отправить заказ 1039' }).click();
  await rows.getByText('Отправлен').waitFor();
  assert.match(await rows.innerText(), /Никита Лебедев/);
  await page.getByRole('button', { name: 'Сбросить' }).click();
  await rows.nth(5).waitFor();
  assert.equal(await input.inputValue(), '');
  assert.equal(await input.evaluate(el => el === el.ownerDocument.activeElement), true);
  assert.equal(await rows.getByText('Отправлен').count(), 3);

  const lose = page.getByLabel('Потерять ответ на следующую отправку');
  await lose.check();
  await page.getByRole('button', { name: 'Отправить заказ 1037' }).click();
  await page.getByText(/Статус отправки неизвестен/).waitFor();
  assert.equal(await lose.isChecked(), false);
  await sync.click();
  await rows.getByText('Отправлен').nth(3).waitFor();
  assert.equal(requests.filter(path => path === '/orders/1037/ship').length, 1);
});

test('a later search supersedes a blocked read without freezing the field', { timeout: 30000 }, async t => {
  const page = await open(t, await server(t));
  const input = page.getByRole('textbox', { name: 'Поиск заказов' });
  const rows = page.locator('tbody tr');
  await rows.nth(5).waitFor();
  const queries = [];
  const started = Promise.withResolvers();
  const held = Promise.withResolvers();
  const finished = Promise.withResolvers();
  await page.route('**/orders/search', async route => {
    const query = route.request().postData();
    queries.push(query);
    if (query !== 'Анна') return route.continue();
    const response = await route.fetch();
    started.resolve();
    await held.promise;
    await route.fulfill({ response });
    finished.resolve();
  });
  await input.fill('Анна');
  await page.getByRole('button', { name: 'Найти' }).click();
  await started.promise;
  await input.fill('Илья');
  await input.press('Enter');
  // The unfiltered table already contains Илья. Wait for the new result.
  await page.locator('tbody tr:only-child').getByText(/Илья/).waitFor();
  held.resolve();
  await finished.promise;
  const search = page.locator('#trace li').filter({ has: page.getByText('Search', { exact: true }) });
  assert.equal(await search.count(), 2);
  assert.match(await search.last().textContent(), /interrupted/);
  assert.match(await search.first().textContent(), /LoadOrders · Latest/);
  const declaration = await sourceLine('Requests', 'command LoadOrders');
  const call = await sourceLine('Requests', 'run (LoadOrders');
  const details = await search.first().locator('code').textContent();
  assert.ok(details.startsWith('Requests.fl:' + declaration + ' → run:' + call + ' → requested'));
  assert.match(details, /→ resolved$/);
  assert.equal(await rows.count(), 1);
  assert.match(await rows.innerText(), /Илья/);
  assert.deepEqual(queries, ['Анна', 'Илья']);
});

test('a failed read can be retried and an in-flight write preserves the editor', { timeout: 30000 }, async t => {
  const page = await open(t, await server(t));
  const input = page.getByRole('textbox', { name: 'Поиск заказов' });
  const rows = page.locator('tbody tr');
  await rows.nth(5).waitFor();
  await page.route('**/orders/search', route => route.abort(), { times: 1 });
  await input.fill('Анна');
  await input.press('Enter');
  await page.getByText('Нет ответа от сервера. Синхронизируйте таблицу.').waitFor();
  assert.equal(await rows.count(), 6);
  await page.getByRole('button', { name: 'Синхронизировать' }).click();
  await page.getByText('Таблица обновлена. Строк — 1').waitFor();
  const sent = Promise.withResolvers();
  const release = Promise.withResolvers();
  const requests = [];
  page.on('request', request => {
    if (request.method() === 'POST') requests.push(new URL(request.url()).pathname);
  });
  await page.route('**/orders/1042/ship', async route => {
    const response = await route.fetch();
    sent.resolve();
    await release.promise;
    await route.fulfill({ response });
  });
  const ship = page.getByRole('button', { name: 'Отправить заказ 1042' });
  await ship.click();
  await sent.promise;
  assert.equal(await ship.isDisabled(), true);
  assert.equal(await page.getByRole('button', { name: 'Сбросить' }).isDisabled(), true);
  await input.fill('Илья');
  await input.press('Enter');
  await input.evaluate(el => el.setSelectionRange(1, 3));
  release.resolve();
  await rows.getByText('Отправлен').waitFor();
  assert.equal(await input.inputValue(), 'Илья');
  assert.deepEqual(await input.evaluate(el => [el.selectionStart, el.selectionEnd]), [1, 3]);
  assert.deepEqual(requests, ['/orders/1042/ship']);
  assert.equal(await page.getByRole('button', { name: 'Найти' }).isEnabled(), true);
});

test('the public release omits the private server, receipt keys and server runtime', async () => {
  const root = new URL('./dist/public/', import.meta.url);
  const files = await readdir(root, { recursive: true });
  const assets = ['index.html', 'live.html', 'style.css', 'client.mjs', 'live.mjs'];
  const expected = [...assets, 'br', 'gzip', ...assets.flatMap(file => ['br/' + file, 'gzip/' + file])];
  assert.deepEqual(files.sort(), expected.sort());
  for (const name of ['client.mjs', 'live.mjs']) {
    const meta = JSON.parse(await readFile(new URL('../' + name + '.meta.json', root), 'utf8'));
    const output = meta.outputs['dist/public/' + name];
    assert.deepEqual(output.imports, []);
    if (name === 'live.mjs') assert.ok(output.inputs['dist/modules/Orders/LivePage.js'].bytesInOutput > 0);
    for (const path of Object.keys(meta.inputs)) {
      assert.doesNotMatch(path, /\/(Orders\/(LiveServer|Work|Server|Repository|Feed|Generated)|Ui\/(Live|Life))\.js$/);
    }
  }
  for (const path of files) {
    assert.doesNotMatch(path, /^(Orders\/(LiveServer|Work|Server|Repository|Feed|Generated)|Ui\/(Live|Life)\.js)|\.(map|iface|wasm)$/);
    if (!/\.(js|mjs|html)$/.test(path)) continue;
    const source = await readFile(new URL(path, root), 'utf8');
    assert.equal(source.includes('orders-private-operation:'), false, path);
    if (path.endsWith('.html')) assert.doesNotMatch(source, /importmap/);
  }
});

test('the compiled live page preserves local edits across server push and resume', { timeout: 30000 }, async t => {
  const { exerciseLive } = await import('./live-check.mjs');
  const url = await server(t);
  for (const path of ['Orders/LiveServer.js', 'Ui/Live.js', 'Ui/Life.js', 'Orders/Server.js',
    'Orders/Repository.js', 'Orders/Feed.js', 'plugin/component.wasm']) {
    assert.equal((await fetch(url + '/' + path)).status, 404);
  }
  await exerciseLive(t, url);
});
