import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { peer } from '../../packages/ui-web/examples/orders/peer.test-helper.mjs';
import { ack } from '../../packages/ui-web/examples/orders/dist/Orders/Wire.js';

const now = () => performance.now();

async function attach(url, headers, client, hold) {
  const socket = new WebSocket(url.replace('http:', 'ws:') + '/orders/live', { headers });
  const closed = once(socket, 'close');
  const queue = new ReadableStream({
    start(stream) {
      socket.onmessage = ({ data }) => stream.enqueue(data);
      socket.onclose = () => stream.close();
    },
  }).getReader();
  async function next() {
    const { done, value } = await queue.read();
    assert.equal(done, false, 'premature peer close');
    return value;
  }
  async function commit() {
    const raw = await next();
    const frame = client.commit(raw);
    assert.ok(Buffer.byteLength(raw) <= 16384);
    if (!hold) socket.send(ack(frame.revision));
    return frame;
  }
  await once(socket, 'open');
  socket.send(client.hello());
  const frame = await commit();
  return { frame, next, commit, close() { socket.close(); return closed; }, closed };
}

export async function pressure(url, token, count, expire, sample) {
  const headers = { origin: url, cookie: 'orders_scope=' + token };
  const clients = Array.from({ length: count }, () => peer());
  const connect = held => Promise.all(clients.map((client, i) => attach(url, headers, client, held && i === 0)));
  async function post(name) {
    const response = await fetch(url + '/api/orders/' + name, { method: 'POST', headers });
    assert.equal(response.status, name === 'measure' ? 200 : 204);
    if (name === 'measure') return response.json();
  }
  async function waitFor(done) {
    const end = now() + 45000;
    do {
      const stats = await post('measure');
      if (done(stats)) return stats;
      await sleep(200);
    } while (now() < end);
    assert.fail('subscriber cleanup timeout');
  }
  const baseline = await post('measure');
  assert.deepEqual([baseline.peers, baseline.feed.listeners, baseline.peaks.length], [0, 0, 0]);
  await sample?.('baseline');
  const [held, ...healthy] = await connect(true);
  assert.equal(held.frame.revision, 0);
  await sample?.('idle');
  const clientsMs = healthy.map(() => []);
  const start = now();
  for (const [seq, change] of ['update', 'reorder'].entries()) {
    const sent = now();
    await Promise.all([post(change), ...healthy.map(async (connection, i) => {
      const frame = await connection.commit();
      clientsMs[i].push(now() - sent);
      assert.equal(frame.revision, seq + 1);
      assert.equal(frame.rows.length, 6);
      assert.equal(frame.rows.find(row => row.id === '1042').amount, 'restricted-amount-1042');
      assert.equal(frame.rows[0].id, seq ? '1037' : '1042');
    })]);
    if (!seq) await sample?.('slow');
  }
  const deliveriesPerSecond = healthy.length * 2000 / (now() - start);
  assert.equal(await held.next(), 'slow');
  await held.closed;
  await sample?.('active');
  const stats = await post('measure');
  assert.equal(stats.peaks.length, count);
  assert.ok(stats.peaks.every(p => p.bytes > 0 && p.bytes <= 32768 && p.frames <= 2));
  assert.equal(Math.max(...stats.peaks.map(p => p.frames)), 2);
  await Promise.all(healthy.map(c => c.close()));
  await waitFor(s => s.peers === 0);
  const reconnect = now();
  const resumed = await connect(false);
  const convergenceMs = now() - reconnect;
  await sample?.('reconnect');
  for (const { frame } of resumed) {
    assert.equal(frame.revision, 2);
    assert.deepEqual(frame.rows.map(r => r.id), ['1037', '1042', '1041', '1040', '1039', '1038']);
    assert.equal(frame.rows[1].amount, 'restricted-amount-1042');
  }
  await Promise.all(resumed.map(c => c.close()));
  const detached = await waitFor(s => s.peers === 0);
  await sample?.('detached');
  const expired = expire ? await waitFor(s => s.peaks.length === 0 && s.feed.listeners === 0) : null;
  if (expired) assert.equal(expired.feed.starts, expired.feed.stops);
  if (expired) await sample?.('expired');
  return { count, clientsMs, deliveriesPerSecond, convergenceMs, slowDisconnects: 1,
    resyncs: resumed.length, missedHealthy: 0, peaks: stats.peaks, detached, expired };
}
