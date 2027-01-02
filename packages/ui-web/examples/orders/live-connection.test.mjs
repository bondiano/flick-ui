import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Wire from './dist/Orders/Wire.js';
import * as Table from './dist/Orders/Table.js';
import { connection } from './live-connection.mjs';

const projection = (revision, extra) => ({
  epoch: 'one', generation: 1, revision, root: 'my-tab', version: 1, widget: 1,
  present: true, rows: [], trace: '',
  props: { ...Table.initial, locked: false }, ...extra,
});

function harness(options = {}) {
  const timers = new Map(), peers = [], events = [];
  let serial = 0;
  const clock = {
    setTimeout(run, delay) {
      timers.set(++serial, { run, delay });
      return serial;
    },
    clearTimeout(id) { timers.delete(id); },
  };
  const advance = async delay => {
    assert.equal(timers.size, 1);
    const [[id, timer]] = timers;
    assert.equal(timer.delay, delay);
    timers.delete(id);
    await timer.run();
  };
  const channel = connection({
    Wire, tab: 'my-tab', key: 'main', clock,
    access: async () => 204,
    apply(frame) { events.push(['commit', frame.revision]); return true; },
    state(name, detail) { events.push([name, detail]); },
    open() {
      const peer = {
        closed: 0, readyState: 1, sent: [],
        send(text) {
          this.sent.push(text);
          events.push(['send', text]);
        },
        close() { this.closed++; },
        receive(data) { this.onmessage({ data }); },
      };
      peers.push(peer);
      return peer;
    },
    ...options,
  });
  channel.start();
  return { channel, peers, events, advance, timers };
}

test('commit precedes ACK, old peers have no authority and payloads are never replayed', async () => {
  const { channel, peers, events, advance, timers } = harness();
  const old = peers[0];
  old.onopen();
  assert.equal(JSON.parse(old.sent[0]).revision, -1);
  old.receive(Wire.encode(projection(5, {
    rows: [{ id: '1042', customer: 'A', amount: '1', status: 'ready', binding: 'ship:1042' }],
    props: { ...Table.initial, locked: false, counts: { total: 1, shipped: 0 } },
  })));
  assert.deepEqual(events.slice(-3), [['commit', 5], ['send', Wire.ack(5)], ['online', 'Mounted']]);
  const write = Wire.event(Table.ShipAt({ id: '1042', revision: 5, lose: false }));
  assert.equal(channel.send(write), true);
  assert.equal(channel.send(Wire.event(Table.ShipAt({ id: '1039', revision: 5, lose: false }))), false);
  const stale = { close: old.onclose, message: old.onmessage, open: old.onopen };
  old.onclose();
  assert.equal(channel.send(write), false);
  await advance(500);
  const current = peers[1];
  current.onopen();
  assert.deepEqual(JSON.parse(current.sent[0]), { epoch: 'one', generation: 1, key: 'main', tab: 'my-tab', revision: 5, version: 1, widget: 1 });
  current.receive(Wire.encode(projection(6)));
  stale.message({ data: Wire.encode(projection(12)) });
  stale.close();
  stale.open();
  current.receive(Wire.encode(projection(5)));
  assert.equal(channel.ready, true);
  assert.deepEqual(events.filter(([tag]) => tag === 'commit'), [['commit', 5], ['commit', 6]]);
  const accepted = peers.flatMap(p => p.sent).map(JSON.parse).filter(e => e.input);
  assert.deepEqual(accepted, [{
    input: JSON.parse(write), binding: 'ship:1042', eventId: 1, root: 'my-tab',
    version: 1, epoch: 'one', generation: 1, revision: 5, trace: '',
  }]);
  assert.equal(old.closed, 1);
  channel.close();
  channel.close();
  assert.equal(current.closed, 1);
  assert.equal(timers.size, 0);
});

test('wrong bases and invalid projections cannot advance the acknowledged revision', async () => {
  const { peers, advance, channel } = harness({ apply: frame => frame.revision !== 9 });
  peers[0].onopen();
  peers[0].receive(Wire.encode(projection(3)));
  peers[0].receive(Wire.patch(projection(5, { base: 4, order: [] })));
  assert.deepEqual(peers[0].sent.slice(1), [Wire.ack(3)]);
  await advance(500);
  peers[1].onopen();
  assert.equal(JSON.parse(peers[1].sent[0]).revision, 3);
  peers[1].receive(Wire.encode(projection(9)));
  assert.equal(peers[1].sent.length, 1);
  await advance(1000);
  peers[2].onopen();
  assert.equal(JSON.parse(peers[2].sent[0]).revision, 3);
  peers[2].receive('remount');
  peers[3].onopen();
  assert.equal(JSON.parse(peers[3].sent[0]).revision, -1);
  peers[3].receive(Wire.encode(projection(0, { epoch: 'two' })));
  assert.deepEqual(peers[3].sent.slice(1), [Wire.ack(0)]);
  channel.close();
});

test('bounded retry stops, respects manual pause and cancels a stale authorization probe', async () => {
  const { channel, peers, advance, events, timers } = harness({ access: async () => 503 });
  peers[0].onclose();
  for (const delay of [500, 1000, 2000, 4000, 8000, 10000]) await advance(delay);
  assert.deepEqual(events.at(-1), ['stopped', 'network']);
  assert.equal(timers.size, 0);
  channel.start();
  channel.suspend();
  channel.suspend();
  channel.resume();
  channel.resume();
  assert.equal(peers.length, 3);
  channel.stop();
  channel.suspend();
  channel.resume();
  assert.equal(peers.length, 3);
  assert.equal(timers.size, 0);
  channel.close();

  const pending = Promise.withResolvers();
  let active;
  const next = harness({ access: signal => { active = signal; return pending.promise; } });
  next.peers[0].onclose();
  const checking = next.advance(500);
  next.channel.close();
  pending.resolve(204);
  await checking;
  assert.equal(active.aborted, true);
  assert.equal(next.timers.size, 0);
  assert.equal(next.peers.length, 1);
});

test('heartbeat, handshake and expiry leave no timers after a terminal close', async () => {
  const { peers, channel, advance, events, timers } = harness({ access: async () => 401 });
  const peer = peers[0];
  peer.onopen();
  peer.receive(Wire.encode(projection(0)));
  await advance(20000);
  assert.equal(peer.sent.at(-1), 'ping');
  peer.receive('pong');
  await advance(20000);
  await advance(10000);
  assert.equal(peer.closed, 1);
  await advance(500);
  assert.equal(events.at(-1)[0], 'expired');
  assert.equal(timers.size, 0);
  channel.close();
  const cold = harness();
  await cold.advance(8000);
  cold.channel.close();
  assert.equal(cold.timers.size, 0);
  assert.equal(cold.peers[0].closed, 1);
});

test('a failed DOM commit retires the transport without acknowledging or retrying', () => {
  const failure = new Error('render failed');
  const { channel, peers, events, timers } = harness({ apply() { throw failure; } });
  peers[0].onopen();
  peers[0].receive(Wire.encode(projection(1)));
  assert.deepEqual(events.at(-1), ['failed', failure]);
  assert.equal(peers[0].sent.length, 1);
  assert.equal(peers[0].closed, 1);
  assert.equal(timers.size, 0);
  channel.start();
  assert.equal(peers.length, 1);
});

test('unsampled interactions stay unsampled during delivery and when resuming after loss', async () => {
  let sampled = 0;
  const trace = {
    begin() { sampled++; return 'f'.repeat(32); },
    current: '', record() {}, resource() {}, with(id, run) { return run(); },
  };
  const { channel, peers, advance } = harness({ trace });
  peers[0].onopen();
  peers[0].receive(Wire.encode(projection(0)));
  const query = Wire.event(Table.Search('private'));
  assert.ok(channel.send(query));
  peers[0].receive(Wire.encode(projection(1)));
  assert.ok(channel.send(query));
  peers[0].onclose();
  await advance(500);
  peers[1].onopen();
  peers[1].receive(Wire.encode(projection(2)));
  assert.equal(sampled, 1, 'only the initial mount makes a sampling decision');
  channel.close();
});
