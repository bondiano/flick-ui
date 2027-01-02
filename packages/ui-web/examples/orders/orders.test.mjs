import { localCases } from './local.test.mjs';
import { checkScriptTransfer, staticDeliveryCases } from './static-delivery.test.mjs';
import { sharingCases } from './sharing.test.mjs';
import { wireCases } from './wire.test.mjs';
import { createInterface } from 'node:readline';
import { traceCases } from './trace-host.test.mjs';
import { test } from 'node:test';
import './driver.test.mjs';
import './live-connection.test.mjs';
import { hostCases } from './live-host.test.mjs';
import { scenarioCases } from './scenario.test.mjs';
import { browserCases } from './live-browser.test.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { open } from '../../../../tools/devtools/test/browser.mjs';

async function sourceLine(module, text) {
  const file = new URL('./src/Orders/' + module + '.fl', import.meta.url);
  const code = await readFile(file, 'utf8');
  const index = code.split('\n').findIndex(line => line.includes(text));
  assert.notEqual(index, -1, text);
  return index + 1;
}

async function server(t, options = {}) {
  const child = spawn(fileURLToPath(new URL('host/dist/flick-main', import.meta.url)), {
    stdio: ['ignore', 'pipe', options.trace ? 'pipe' : 'inherit'],
    env: { ...process.env, FLICK_ORDERS_STORE: options.ledger, ...options.env },
  });
  if (options.trace) {
    const lines = createInterface({ input: child.stderr });
    lines.on('line', line => options.trace(JSON.parse(line)));
  }
  const exit = once(child, 'exit');
  const stop = async () => { child.kill(); await exit; };
  t.after(stop);
  options.stop = stop;
  for await (const chunk of child.stdout) {
    const url = chunk.toString().trim();
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
    return url;
  }
  throw new Error('Orders host failed to start');
}

hostCases(server);
staticDeliveryCases(server);
sharingCases(server);
browserCases(server);
localCases(server);
wireCases(server);
scenarioCases(server);
traceCases(server);

test('orders on Go and in Chromium', { timeout: 30000 }, async t => {
  const url = await server(t);
  const post = (path, body = '') => fetch(url + path, {
    method: 'POST', headers: { Origin: url, 'X-Orders-Demo': '1', 'X-Orders-Operation': 'ineligible', 'X-Orders-Version': '1' }, body,
  });
  assert.equal((await fetch(url + '/orders/1042/ship', { method: 'POST' })).status, 403);
  assert.equal((await fetch(url + '/Orders/Server.js')).status, 404);
  assert.equal((await fetch(url + '/Orders/Work.js')).status, 404);
  assert.equal((await fetch(url + '/Orders/Explicit.js')).status, 404);
  assert.equal((await fetch(url + '/plugin/component.wasm')).status, 404);
  const denied = await post('/orders/1041/ship', '1041');
  assert.equal(denied.status, 422);
  assert.equal(denied.headers.get('x-orders-outcome'), 'rejected');
  assert.match(await (await post('/orders/search', '1041')).text(), /Ожидает оплаты/);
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
  assert.deepEqual(requests, ['/orders/search', '/orders/1042/ship', '/orders/1042/receipt', '/orders/search']);
  assert.match(await rows.innerText(), /Анна Волкова/);
  assert.equal(await input.inputValue(), 'Илья');

  await page.getByLabel('Без сети').check();
  await input.fill('1039');
  await input.press('Enter');
  await page.getByText(/Нет связи/).waitFor();
  assert.equal(requests.length, 4);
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

test('only allowlisted client modules enter the release build', async () => {
  const root = new URL('./dist/modules/', import.meta.url);
  const files = await readdir(root, { recursive: true });
  assert.ok(files.includes('Orders/LivePage.js'));
  assert.ok(files.includes('widgets.mjs'));
  assert.ok(files.includes('Orders/TableView.js'));
  assert.ok(!files.includes('web/trace.mjs'));
  assert.ok(!files.includes('Orders/Scenario.js'));
  assert.ok(!files.some(path => path.startsWith('Ui/Test/')));
  await checkPublicSources(root, files);
});

test('the public release omits the private server, receipt keys and server runtime', async () => {
  const root = new URL('./dist/public/', import.meta.url);
  const assets = ['index.html', 'live.html', 'style.css', 'client.mjs', 'live.mjs'];
  const expected = [...assets, 'br', 'gzip', ...assets.flatMap(file => ['br/' + file, 'gzip/' + file])];
  assert.deepEqual((await readdir(root, { recursive: true })).sort(), expected.sort());
  for (const name of ['index.html', 'live.html']) {
    assert.doesNotMatch(await readFile(new URL(name, root), 'utf8'), /importmap/);
  }
  await checkPublicSources(root, assets);
});

async function checkPublicSources(root, files) {
  for (const path of files) {
    assert.doesNotMatch(path, /^(Orders\/(Authority|Receipts|LiveServer|Work|Server|Window|Repository|Feed|Generated)|Ui\/(Live|Life)\.js)|\.(map|iface|wasm|ir\.json)$/);
    if (!/\.(js|mjs|html)$/.test(path)) continue;
    const source = await readFile(new URL(path, root), 'utf8');
    assert.equal(source.includes('orders-private-operation:'), false, path);
    assert.doesNotMatch(source, /__orders|orders-inspector|x-flick-peer|explain_render|simulate_latency/i, path);
  }
}

test('the compiled live page preserves local edits across server push and resume', { timeout: 30000 }, async t => {
  const { exerciseLive } = await import('./live-check.mjs');
  const url = await server(t);
  for (const path of ['Orders/LiveServer.js', 'Ui/Live.js', 'Ui/Life.js', 'Orders/Server.js',
    'Orders/Repository.js', 'Orders/Feed.js', 'plugin/component.wasm']) {
    assert.equal((await fetch(url + '/' + path)).status, 404);
  }
  await exerciseLive(t, url);
});

test('two tabs racing a shipment leave one durable transition after the host restarts', { timeout: 30000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'flick-orders-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const options = { ledger: join(dir, 'orders.json') };
  const url = await server(t, options);
  const page = await open(t, url);
  const popup = page.waitForEvent('popup');
  await page.evaluate(() => { window.open(location.href); });
  const tab = await popup;
  await Promise.all([page, tab].map(p => p.locator('tbody tr').nth(5).waitFor()));
  const headers = { 'X-Orders-Demo': '1', 'X-Orders-Version': '1', 'X-Orders-Operation': 'same-key' };
  const send = current => current.evaluate(async headers => {
    const reply = await fetch('/orders/1042/ship', { method: 'POST', headers, body: 'Анна' });
    return [reply.status, reply.headers.get('x-orders-outcome'), reply.headers.get('x-orders-revision')];
  }, headers);
  const commits = await Promise.all([send(page), send(tab)]);
  assert.deepEqual(commits, [[200, 'committed', '1'], [200, 'committed', '1']]);
  await options.stop();
  const saved = await readFile(options.ledger, 'utf8');
  assert.equal(JSON.parse(saved).entries.filter(e => e.committed).length, 1);
  const next = await server(t, { ledger: options.ledger });
  const post = (path, extra = {}) => fetch(next + path, {
    method: 'POST', headers: { ...headers, Origin: next, ...extra }, body: 'Илья',
  });
  const receipt = '/orders/1042/receipt';
  assert.equal((await post(receipt, { Origin: 'https://other.invalid' })).status, 403);
  assert.equal((await post(receipt, { 'X-Orders-Operation': 'lost-key' })).status, 404);
  assert.equal((await post('/orders/1039/ship')).status, 409);
  assert.equal((await post('/orders/1042/ship', { 'X-Orders-Version': '2' })).status, 409);
  const proof = await post(receipt);
  assert.equal(proof.status, 204);
  assert.equal(proof.headers.get('x-orders-outcome'), 'committed');
  assert.equal(proof.headers.get('x-orders-revision'), '1');
  assert.equal(await readFile(options.ledger, 'utf8'), saved);
});

test('reload keeps the original operation and draft until a receipt is available', { timeout: 30000 }, async t => {
  const url = await server(t);
  const statuses = [404, 410, 403];
  const page = await open(t, url, {
    expectedHttpErrors: statuses.map(status => [status, url + '/orders/1042/receipt']),
  });
  const input = page.getByRole('textbox');
  const sync = page.getByRole('button', { name: 'Синхронизировать' });
  await page.locator('tbody tr').nth(5).waitFor();
  await input.fill('Анна');
  await input.press('Enter');
  await page.locator('tbody tr:only-child').waitFor();
  const keys = [];
  page.on('request', request => {
    const key = request.headers()['x-orders-operation'];
    if (key) keys.push([request.url().split('/').at(-1), key]);
  });
  await page.locator('#lose').check();
  await page.getByRole('button', { name: 'Отправить заказ 1042' }).click();
  await page.getByText(/Статус отправки неизвестен/).waitFor();
  await input.fill('Илья');
  await page.route('**/orders/1042/receipt', route => route.fulfill({ status: 204 }), { times: 1 });
  await page.reload();
  await page.getByText(/Статус отправки неизвестен/).waitFor();
  assert.equal(await input.inputValue(), 'Илья');
  assert.equal(await page.getByRole('button', { name: 'Найти' }).isDisabled(), true);
  // Neither absence, expiry nor revocation is an authoritative refusal.
  for (const status of statuses) {
    await page.route('**/orders/1042/receipt', route => route.fulfill({ status }), { times: 1 });
    const response = page.waitForResponse(r => r.url().endsWith('/receipt') && r.status() === status);
    await sync.click();
    await response;
    await page.getByText(/Статус отправки неизвестен.*№1042.*оператор/).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Найти' }).isDisabled(), true);
    assert.equal(await input.inputValue(), 'Илья');
  }
  await sync.click();
  await page.getByText('Отправлен', { exact: true }).waitFor();
  assert.equal(await input.inputValue(), 'Илья');
  assert.match(await page.locator('tbody').innerText(), /Анна Волкова/);
  assert.deepEqual(keys.map(([action]) => action), ['ship', ...Array(5).fill('receipt')]);
  assert.ok(keys[0][1]);
  assert.equal(new Set(keys.map(([, key]) => key)).size, 1);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('orders.pending.v1')), null);
});

test('a committed write without HTML reloads only the projection and refuses a lagging replica', { timeout: 30000 }, async t => {
  const page = await open(t, await server(t));
  await page.locator('tbody tr').nth(5).waitFor();
  const requests = [];
  page.on('request', request => {
    if (request.method() === 'POST') requests.push(new URL(request.url()).pathname);
  });
  await page.route('**/orders/1042/ship', async route => {
    const response = await route.fetch();
    assert.equal(response.headers()['x-orders-outcome'], 'committed');
    await route.fulfill({ status: 204, headers: { 'x-orders-outcome': 'committed', 'x-orders-revision': '1' } });
  });
  await page.route('**/orders/search', route => route.fulfill({
    status: 200, contentType: 'text/html', body: '<table><tbody></tbody></table>',
    headers: { 'x-orders-outcome': 'page', 'x-orders-revision': '0' },
  }), { times: 1 });
  const ship = page.getByRole('button', { name: 'Отправить заказ 1042' });
  await ship.click();
  await page.getByText(/старую версию/).waitFor();
  assert.equal(await page.locator('tbody tr').count(), 6);
  assert.equal(await ship.isDisabled(), true);
  await page.locator('#retry').click();
  await page.locator('tbody tr').filter({ hasText: '1042' }).getByText('Отправлен').waitFor();
  assert.deepEqual(requests, ['/orders/1042/ship', '/orders/search', '/orders/search']);
});

test('live receipt recovery across both failure boundaries', { timeout: 30000 }, async t => {
  const { exerciseRecovery } = await import('./live-check.mjs');
  await exerciseRecovery(t, await server(t));
});

test('reload between a commit and its projection retains the revision floor', { timeout: 30000 }, async t => {
  const page = await open(t, await server(t));
  const input = page.getByRole('textbox');
  await page.locator('tbody tr').nth(5).waitFor();
  await input.fill('Анна');
  await input.press('Enter');
  await page.locator('tbody tr:only-child').waitFor();
  const actions = [];
  page.on('request', request => {
    if (request.method() === 'POST') actions.push([new URL(request.url()).pathname, request.postData()]);
  });
  await page.route('**/orders/1042/ship', async route => {
    const response = await route.fetch();
    assert.equal(response.headers()['x-orders-outcome'], 'committed');
    await route.fulfill({ status: 204, headers: { 'x-orders-outcome': 'committed', 'x-orders-revision': '1' } });
  });
  await page.route('**/orders/search', route => route.fulfill({
    status: 200, contentType: 'text/html',
    body: '<table><tbody><tr><td><button data-ship="1042">Повтор</button></td></tr></tbody></table>',
    headers: { 'x-orders-outcome': 'page', 'x-orders-revision': '0' },
  }), { times: 2 });
  await page.getByRole('button', { name: 'Отправить заказ 1042' }).click();
  await page.getByText(/старую версию/).waitFor();
  await input.fill('Илья');
  await page.reload();
  await page.getByText(/старую версию/).waitFor();
  assert.equal(await page.locator('button[data-ship]').count(), 0);
  assert.equal(await input.inputValue(), 'Илья');
  await page.locator('#retry').click();
  await page.getByText('Отправлен', { exact: true }).waitFor();
  assert.deepEqual(actions, [
    ['/orders/1042/ship', 'Анна'], ['/orders/search', 'Анна'],
    ['/orders/search', 'Анна'], ['/orders/search', 'Анна'],
  ]);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('orders.pending.v1')), null);
});
