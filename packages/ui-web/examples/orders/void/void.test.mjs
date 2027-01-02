import { peer } from '../peer.test-helper.mjs';
import { staticDeliveryCases } from '../static-delivery.test.mjs';
import { scenarioCases } from '../scenario.test.mjs';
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

scenarioCases(server, { voidHost: true });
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
  const client = peer();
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
    const parsed = client.commit(frame.data);
    socket.send(Wire.ack(parsed.revision));
    return parsed;
  }
  const first = await connect();
  const initial = await roundtrip(first, client.hello());
  assert.equal(initial.props.counts.total, 6);
  const event = () => client.event(Table.Search('Анна'));
  // A blocking adapter would return Илья first. The same reader can admit
  // Анна while the previous Go worker is suspended in a repository read.
  first.send(client.event(Table.SlowSearch('Илья')));
  const searched = await roundtrip(first, event());
  assert.match(searched.rows.map(row => row.customer).join(" "), /Анна Волкова/);
  const repeated = await roundtrip(first, event());
  assert.equal(searched.revision, initial.revision + 1);
  assert.equal(repeated.revision, searched.revision + 1);
  assert.equal(repeated.props.counts.total, 1);
  assert.match(repeated.rows.map(row => row.customer).join(" "), /Анна Волкова/);
  const closed = once(first, 'close');
  first.close();
  await closed;
  const second = await connect();
  const resumed = await roundtrip(second, client.hello());
  assert.equal(resumed.generation, repeated.generation);
  assert.deepEqual(resumed.rows, repeated.rows);
  assert.equal(resumed.revision, repeated.revision);
  const unknown = await roundtrip(second, client.event(Table.ShipAt({ id: '1042', revision: resumed.revision, lose: true })));
  assert.equal(unknown.props.unknown, true);
  const delivered = [];
  second.addEventListener('message', event => delivered.push(event.data));
  const disconnected = once(second, 'close', { signal: AbortSignal.timeout(3000) });
  const logout = await fetch(url + '/api/logout', { method: 'POST', headers: { origin: url, cookie } });
  assert.equal(logout.status, 204);
  // Logout itself closes every lease. No post-logout message or ping is needed.
  if (second.readyState === WebSocket.OPEN) second.send(client.event(Table.Sync(undefined)));
  await disconnected;
  assert.deepEqual(delivered, []);
});

test('Void mounts the Orders page and revokes an existing connection on logout', { timeout: 30000 }, async t => {
  const { exerciseLive } = await import('../live-check.mjs');
  const url = await server(t);
  const page = await exerciseLive(t, url, { expectedHttpErrors: [[401, url + '/orders/live/access']] });
  const input = page.getByRole('textbox', { name: 'Поиск заказов' });
  await input.fill('1042');
  const status = await page.evaluate(async () => (await fetch('/api/logout', { method: 'POST' })).status);
  assert.equal(status, 204);
  await page.locator('[data-connection][data-state=expired]').filter({ hasText: 'Срок сеанса истёк' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Найти' }).isDisabled(), true);
  assert.equal(await input.inputValue(), '1042');
  assert.equal(await page.locator('[data-server] tbody tr, [data-ship], [data-revision]').count(), 0);
  assert.equal(await page.locator('[data-summary]').innerText(), 'Отправлено: 0 из 0');
  assert.equal(await page.locator('#trace li').count(), 0);
  assert.equal(await page.locator('#toggle').isDisabled(), true);
});

test('Void reconciles an unknown warehouse outcome after losing the receipt frame', { timeout: 30000 }, async t => {
  const { exerciseRecovery } = await import('../live-check.mjs');
  await exerciseRecovery(t, await server(t));
});

async function openTable(t, url, Wire) {
  const client = peer();
  const page = await fetch(url + '/live.html');
  const cookie = page.headers.get('set-cookie').split(';')[0];
  const headers = { origin: url, cookie };
  const socket = new WebSocket(url.replace('http:', 'ws:') + '/orders/live', { headers });
  t.after(() => socket.close());
  await once(socket, 'open');
  const next = () => once(socket, 'message', { signal: AbortSignal.timeout(3000) })
    .then(([frame]) => {
      const current = client.commit(frame.data);
      socket.send(Wire.ack(current.revision));
      return current;
    });
  const mounted = next();
  socket.send(client.hello());
  return { headers, socket, next, initial: await mounted, client };
}

test('a different Void session can complete a search during a suspended read', { timeout: 10000 }, async t => {
  const Wire = await import('../dist/Orders/Wire.js');
  const Table = await import('../dist/Orders/Table.js');
  const url = await server(t);
  const [a, b] = await Promise.all([openTable(t, url, Wire), openTable(t, url, Wire)]);
  assert.notEqual(a.headers.cookie, b.headers.cookie);
  // The immediate refusal establishes that the first read was admitted.
  const busy = a.next();
  a.socket.send(a.client.event(Table.SlowSearch('Илья')));
  a.socket.send(a.client.event(Table.ShipAt({ id: '1042', revision: a.initial.revision, lose: false })));
  assert.equal((await busy).props.locked, true);
  const slow = a.next();
  const fast = b.next();
  b.socket.send(b.client.event(Table.Search('Анна')));
  const first = await Promise.race([slow, fast]);
  assert.equal(first.generation, b.initial.generation);
  assert.match(first.rows.map(row => row.customer).join(" "), /Анна Волкова/);
  assert.doesNotMatch(first.rows.map(row => row.customer).join(" "), /Илья Соколов/);
  const last = await slow;
  assert.equal(last.generation, a.initial.generation);
  assert.match(last.rows.map(row => row.customer).join(" "), /Илья Соколов/);
  assert.doesNotMatch(last.rows.map(row => row.customer).join(" "), /Анна Волкова/);
});

test('Void rejects a stale shipment while a read is active and retires revoked work', { timeout: 10000 }, async t => {
  const Wire = await import('../dist/Orders/Wire.js');
  const Table = await import('../dist/Orders/Table.js');
  const url = await server(t);
  const { headers, socket, next, client, initial: { revision } } = await openTable(t, url, Wire);
  const rejected = next();
  socket.send(client.event(Table.SlowSearch('Илья')));
  socket.send(client.event(Table.ShipAt({ id: '1042', revision, lose: false })));
  const refusal = await rejected;
  assert.equal(refusal.props.locked, true);
  assert.equal(refusal.props.settled, '1042');
  assert.equal(refusal.props.issued, revision);
  assert.match(refusal.props.notice, /Отгрузка не выполнялась/);
  const leaked = [];
  socket.addEventListener('message', event => leaked.push(event.data));
  const closed = once(socket, 'close', { signal: AbortSignal.timeout(4000) });
  assert.equal((await fetch(url + '/api/logout', { method: 'POST', headers })).status, 204);
  await closed;
  assert.deepEqual(leaked, []);
});
