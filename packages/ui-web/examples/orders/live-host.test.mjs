import { peer } from './peer.test-helper.mjs';
import { test } from 'node:test';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import * as Wire from './dist/Orders/Wire.js';
import * as Table from './dist/Orders/Table.js';

async function connect(t, url) {
  const socket = new WebSocket(url.replace('http:', 'ws:') + '/orders/live', { headers: { origin: url } });
  t.after(() => socket.close());
  const messages = [];
  let closes = 0;
  let client;
  const closed = once(socket, 'close').then(() => { closes++; });
  const reader = new ReadableStream({
    start(stream) {
      socket.onmessage = ({ data }) => { messages.push(data); stream.enqueue(data); };
      socket.onclose = () => stream.close();
    },
  }).getReader();
  await once(socket, 'open');
  async function next() {
    const { done, value } = await reader.read();
    assert.equal(done, false, 'socket closed before reply');
    return value;
  }
  return {
    socket, closed, messages, next,
    get closes() { return closes; },
    async mount(tab, { epoch = '', generation = 0, revision = -1 } = {}, sequence = 0) {
      socket.send(Wire.hello({ key: 'main', tab, epoch, generation, revision }));
      client = peer(tab, sequence);
      return client.commit(await next());
    },
    ack(frame) { socket.send(Wire.ack(frame.revision)); },
    packet(event, trace) { return client.event(event, trace); },
    action(event) { return this.exchange(client.event(event)); },
    async exchange(packet) {
      socket.send(packet);
      const raw = await next();
      this.received = JSON.parse(raw);
      const frame = client.commit(raw);
      this.ack(frame);
      return frame;
    },
  };
}

export function hostCases(server) {
  test('wire v1: equal searches are fresh, retransmits stay inert across a real resume', { timeout: 10000 }, async t => {
    const events = [], observed = Promise.withResolvers();
    const url = await server(t, {
      env: { FLICK_ORDERS_TRACE: '1' },
      trace(batch) {
        events.push(...batch.events);
        if (events.filter(e => e.stage === 'ignored').length === 3) observed.resolve();
      },
    });
    const tab = crypto.randomUUID();
    const first = await connect(t, url);
    first.ack(await first.mount(tab));
    const query = Table.Search('Анна');
    const original = first.packet(query, 'a'.repeat(32));
    const one = await first.exchange(original);
    assert.deepEqual(one.rows.map(r => r.id), ['1042']);
    first.socket.send(original);
    const two = await first.exchange(first.packet(query, 'b'.repeat(32)));
    assert.equal(two.revision, 2);
    const ship = first.packet(Table.ShipAt({ id: '1042', revision: 2, lose: false }), 'c'.repeat(32));
    first.socket.send(ship);
    first.socket.send(ship);
    const delivery = JSON.parse(await first.next());
    assert.equal(delivery.revision, 3);
    assert.equal(delivery.props.settled, '1042');
    // Disconnect before ACK. The new lease has the original stream's cursor.
    first.socket.close();
    await first.closed;
    const second = await connect(t, url);
    const resumed = await second.mount(tab, two, 3);
    second.ack(resumed);
    assert.deepEqual([resumed.revision, resumed.rows[0].status], [3, 'shipped']);
    second.socket.send(ship);
    second.socket.send('ping');
    assert.equal(await second.next(), 'pong');
    await observed.promise;
    const ids = stage => events.filter(e => e.stage === stage).map(e => e.fields.eventId);
    assert.deepEqual(ids('started'), [1, 2, 3]);
    assert.deepEqual(ids('ignored'), [1, 3, 3]);
    assert.deepEqual(ids('committed'), [3]);
    assert.doesNotMatch(JSON.stringify(events), /Анна|orders-private-operation:|loopback/);
  });

  test('wire v1: the Go host refuses an incompatible peer, raw inputs and forged capabilities', { timeout: 10000 }, async t => {
    const url = await server(t);
    const incompatible = await connect(t, url);
    const greeting = JSON.parse(peer().hello());
    incompatible.socket.send(JSON.stringify({ ...greeting, widget: 2 }));
    await incompatible.closed;
    assert.deepEqual(incompatible.messages, []);
    const attempts = [
      () => Wire.event(Table.Ship('1042')),
      packet => ({ ...packet, root: crypto.randomUUID() }),
      packet => ({ ...packet, generation: packet.generation + 1 }),
      packet => ({ ...packet, binding: 'ship:1041' }),
      packet => ({ ...packet, input: { _tag: 'Loaded', _0: 'private' } }),
    ];
    for (const change of attempts) {
      const bad = await connect(t, url);
      const frame = await bad.mount(crypto.randomUUID());
      bad.ack(frame);
      const valid = bad.packet(Table.ShipAt({ id: '1042', revision: 0, lose: false }));
      const forged = change(JSON.parse(valid));
      bad.socket.send(typeof forged === 'string' ? forged : JSON.stringify(forged));
      await bad.closed;
      assert.equal(bad.messages.length, 1);
    }
    const healthy = await connect(t, url);
    const frame = await healthy.mount(crypto.randomUUID());
    healthy.ack(frame);
    assert.equal(frame.props.counts.shipped, 1);
    assert.equal(frame.rows.find(row => row.id === '1042').status, 'ready');
  });

  test('sharing: a warehouse change before the initial ACK is delivered after the first commit', { timeout: 10000 }, async t => {
    const url = await server(t);
    const held = await connect(t, url);
    const initial = await held.mount(crypto.randomUUID());
    assert.equal(initial.props.counts.total, 6);
    const change = await fetch(url + '/api/orders/received', { method: 'POST', headers: { origin: url } });
    assert.equal(change.status, 204);
    assert.equal(held.messages.length, 1);
    held.ack(initial);
    const updated = JSON.parse(await held.next());
    assert.equal(updated.generation, initial.generation);
    assert.equal(updated.props.counts.total, 7);
    assert.ok(updated.rows.some(row => row.id === '1043'));
    assert.equal(updated.trace, '');
    assert.equal(updated.props.settled, '');
    assert.equal(updated.revision, 1);
    held.ack(updated);
  });

  test('a held ACK bounds a real peer while a healthy subscriber advances and the slow one resumes', { timeout: 10000 }, async t => {
    const url = await server(t);
    const tab = crypto.randomUUID();
    const held = await connect(t, url);
    const initial = await held.mount(tab);
    assert.ok(Buffer.byteLength(held.messages[0]) <= 16384);
    const fast = await connect(t, url);
    const current = await fast.mount(crypto.randomUUID());
    fast.ack(current);
    // Initial projection is outstanding. One new revision fits behind it.
    const ship = (id, revision) => fast.action(Table.ShipAt({ id, revision, lose: false }));
    const first = await ship('1042', 0);
    assert.deepEqual([fast.received.base, first.revision, first.props.counts.shipped], [0, 1, 2]);
    const second = await ship('1039', 1);
    assert.deepEqual([fast.received.base, second.revision, second.props.counts.shipped], [1, 2, 3]);
    assert.equal(await held.next(), 'slow');
    await held.closed;
    assert.equal(held.messages.length, 2);
    assert.equal(held.closes, 1);
    const newer = await fast.action(Table.Search('Илья'));
    assert.deepEqual(newer.rows.map(r => r.customer), ['Илья Соколов']);
    const resumed = await connect(t, url);
    const complete = await resumed.mount(tab, initial);
    assert.equal(complete.generation, initial.generation);
    assert.equal(complete.revision, 2);
    assert.equal(complete.props.counts.shipped, 3);
    assert.equal('base' in complete, false);
    assert.equal(complete.rows.filter(row => row.status === 'shipped').length, 3);
    resumed.ack(complete);
  });

  test('taking over a live tab fences the old socket and its late release', { timeout: 10000 }, async t => {
    const url = await server(t);
    const tab = crypto.randomUUID();
    const old = await connect(t, url);
    const initial = await old.mount(tab);
    old.ack(initial);
    const searched = await old.action(Table.Search('Анна'));
    const next = await connect(t, url);
    const restored = await next.mount(tab, searched, 1);
    assert.deepEqual(restored, searched);
    next.ack(restored);
    await old.closed;
    assert.equal(old.closes, 1);
    assert.equal(old.messages.length, 2);
    const response = await next.action(Table.Search('Илья'));
    assert.equal(response.revision, searched.revision + 1);
    assert.equal(response.generation, initial.generation);
    assert.deepEqual(response.rows.map(r => r.customer), ['Илья Соколов']);
    next.socket.send('ping');
    assert.equal(await next.next(), 'pong');
    next.socket.send(Wire.ack(10000));
    await next.closed;
    assert.equal(next.messages.length, 3);
  });

  test('a delayed hello cannot reclaim a tab after its newer owner disconnects', { timeout: 10000 }, async t => {
    const url = await server(t);
    const tab = crypto.randomUUID();
    const late = await connect(t, url);
    const active = await connect(t, url);
    active.ack(await active.mount(tab));
    const last = await active.action(Table.Search('Анна'));
    active.socket.close();
    await active.closed;
    late.socket.send(Wire.hello({ key: 'main', tab, epoch: '', generation: 0, revision: -1 }));
    await late.closed;
    assert.deepEqual(late.messages, []);
    const current = await connect(t, url);
    const resumed = await current.mount(tab, last);
    assert.deepEqual(resumed, last);
    current.ack(resumed);
  });

  test('quota includes handshakes, idle reservations expire and input is bounded by UTF-8 bytes', { timeout: 10000 }, async t => {
    const url = await server(t, { env: { FLICK_ORDERS_CONNECTIONS: '1', FLICK_ORDERS_IDLE_MS: '500' } });
    const waiting = await connect(t, url);
    const refused = await connect(t, url);
    assert.equal(await refused.next(), 'limit');
    await refused.closed;
    assert.equal(await waiting.next(), 'idle');
    await waiting.closed;
    const large = await connect(t, url);
    large.socket.send('ё'.repeat(2049));
    assert.equal(await large.next(), 'oversize');
    await large.closed;
    const active = await connect(t, url);
    active.ack(await active.mount(crypto.randomUUID()));
    assert.equal(await active.next(), 'idle');
    await active.closed;
    assert.equal(active.closes, 1);
  });

  test('parent shutdown closes the active subscription and its one listener', { timeout: 10000 }, async t => {
    const options = {};
    const url = await server(t, options);
    const active = await connect(t, url);
    active.ack(await active.mount(crypto.randomUUID()));
    active.socket.send(active.packet(Table.SlowSearch('Илья')));
    active.socket.send('ping');
    assert.equal(await active.next(), 'pong');
    await options.stop();
    await active.closed;
    assert.equal(active.messages.length, 2);
    assert.equal(active.closes, 1);
    await assert.rejects(fetch(url + '/live.html'), /fetch failed/);
  });
}
