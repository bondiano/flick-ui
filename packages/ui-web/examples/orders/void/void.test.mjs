import { staticDeliveryCases } from '../static-delivery.test.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

async function server(t) {
  const child = spawn(fileURLToPath(new URL('dist/flick-main', import.meta.url)), {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exit = once(child, 'exit');
  t.after(async () => { child.kill(); await exit; });
  for await (const chunk of child.stdout) {
    const url = chunk.toString().trim();
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
    return url;
  }
  throw new Error('Void host failed to start');
}

staticDeliveryCases(server, { voidHost: true });

test('Void owns the API, headers, session issuance and revocation', { timeout: 10000 }, async t => {
  const url = await server(t);
  const api = await fetch(url + '/api/health');
  assert.equal(api.status, 200);
  assert.equal(await api.text(), 'void');
  assert.equal(api.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(api.headers.get('set-cookie'), null);

  const page = await fetch(url + '/');
  assert.equal(page.url, url + '/live.html');
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  assert.equal(page.headers.get('cache-control'), 'private, no-store');
  const issued = page.headers.get('set-cookie');
  assert.match(issued, /^orders_void=/);
  assert.match(issued, /HttpOnly/i);
  assert.match(issued, /SameSite=Strict/i);
  const cookie = issued.split(';')[0];
  const again = await fetch(url + '/live.html', { headers: { cookie } });
  assert.equal(again.headers.get('set-cookie'), null);

  const handshake = headers => fetch(url + '/orders/live', { headers });
  assert.equal((await handshake({ origin: url })).status, 401);
  assert.equal((await handshake({ cookie })).status, 403);
  assert.equal((await handshake({ origin: 'https://other.invalid', cookie })).status, 403);
  const receive = headers => fetch(url + '/api/orders/received', { method: 'POST', headers });
  assert.equal((await receive({ origin: url })).status, 401);
  assert.equal((await receive({ origin: 'https://other.invalid', cookie })).status, 403);
  assert.equal((await receive({ origin: url, cookie })).status, 204);
  assert.equal((await receive({ origin: url, cookie })).status, 204);
  const logout = headers => fetch(url + '/api/logout', { method: 'POST', headers });
  const rejected = await logout({ origin: 'https://other.invalid', cookie });
  assert.equal(rejected.status, 403);
  assert.equal(rejected.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await logout({ origin: url })).status, 401);
  const revoked = await logout({ origin: url, cookie });
  assert.equal(revoked.status, 204);
  assert.match(revoked.headers.get('set-cookie'), /^orders_void=;/);
  assert.equal((await logout({ origin: url, cookie })).status, 401);
  assert.equal((await handshake({ origin: url, cookie })).status, 401);
  assert.equal((await receive({ origin: url, cookie })).status, 401);
});

test('Void receives ordered events and resumes the same table with the same session', { timeout: 15000 }, async t => {
  const Wire = await import('../dist/Orders/Wire.js');
  const Table = await import('../dist/Orders/Table.js');
  const url = await server(t);
  const page = await fetch(url + '/live.html');
  const cookie = page.headers.get('set-cookie').split(';')[0];
  const tab = crypto.randomUUID();
  async function connect() {
    const socket = new WebSocket(url.replace('http:', 'ws:') + '/orders/live', {
      headers: { origin: url, cookie },
    });
    t.after(() => socket.close());
    await once(socket, 'open');
    return socket;
  }
  async function roundtrip(socket, text) {
    const response = once(socket, 'message', { signal: AbortSignal.timeout(3000) });
    socket.send(text);
    const [frame] = await response;
    assert.doesNotMatch(frame.data, /orders-private-operation:|viewer-|orders_void/);
    return JSON.parse(frame.data);
  }
  const hello = ({ epoch = '', generation = 0 }) => Wire.hello({ key: 'main', tab, epoch, generation });
  const first = await connect();
  const initial = await roundtrip(first, hello({}));
  assert.equal(initial.props.counts.total, 6);
  const event = Wire.event(Table.Search('Анна'));
  const searched = await roundtrip(first, event);
  const repeated = await roundtrip(first, event);
  assert.equal(searched.revision, initial.revision + 1);
  assert.equal(repeated.revision, searched.revision + 1);
  assert.equal(repeated.props.counts.total, 1);
  assert.match(repeated.html, /Анна Волкова/);
  const closed = once(first, 'close');
  first.close();
  await closed;
  const resumed = await roundtrip(await connect(), hello(repeated));
  assert.equal(resumed.generation, repeated.generation);
  assert.equal(resumed.html, repeated.html);
  assert.equal(resumed.revision, repeated.revision);
});

test('Void mounts the Orders page and revokes an existing connection on logout', { timeout: 30000 }, async t => {
  const { exerciseLive } = await import('../live-check.mjs');
  const url = await server(t);
  const page = await exerciseLive(t, url);
  const status = await page.evaluate(async () => (await fetch('/api/logout', { method: 'POST' })).status);
  assert.equal(status, 204);
  const input = page.getByRole('textbox', { name: 'Поиск заказов' });
  await input.fill('1042');
  await input.press('Enter');
  await page.locator('[data-connection]').filter({ hasText: 'Нет связи' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Найти' }).isDisabled(), true);
  assert.equal(await input.inputValue(), '1042');
});
