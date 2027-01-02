import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import * as Command from '../../ui-core/dist/Ui/Command.js';
import * as Core from '../../ui-core/dist/Ui/Core.js';
import * as Effects from '../../ui-core/dist/Ui/Effects.js';
import * as Host from '../../ui-core/dist/Ui/Host.js';
import * as Log from '../../ui-core/dist/Ui/Log.js';
import * as Node from '../../ui-core/dist/Ui/Node.js';
import { open } from '../../../tools/devtools/test/browser.mjs';
import { pageServer } from './driver.mjs';
import { createDriver } from '../js/driver.mjs';
import { mountManaged } from '../js/managed.mjs';
import { createTrace } from '../js/trace.mjs';

const secret = 'private-cookie-Анна-operation-1042';
const ids = () => {
  let seq = 0;
  return () => (++seq).toString(16).padStart(32, '0');
};

test('two sessions at sequence zero join a real driver to an independently clocked lost reply', async () => {
  let here = 10, there = 4000;
  const id = ids();
  const server = createTrace({ host: 'server', clock: () => there });
  const a = createTrace({ id, clock: () => here });
  const b = createTrace({ id, clock: () => here });
  const ledger = new Map();
  const browser = trace => createDriver({
    scheduler: Command, trace, describe: () => ['ShipOrder', Core.Exhaust],
    sources: { ShipOrder: { line: 22, runLine: 26, path: secret } },
    execute({ key }, _, run) {
      const correlation = run.ticket.trace;
      trace.record(correlation, 'send', { runId: run.id });
      server.record(correlation, 'receive', { seq: 0 });
      there += 5;
      if (!ledger.has(key)) {
        ledger.set(key, true);
        server.record(correlation, 'committed', { revision: 1 });
      } else server.record(correlation, 'receipt', { revision: 1 });
      here += 2;
      if (trace === a) throw new Error(secret);
      return ledger.get(key);
    },
    reject() { trace.record(trace.current, 'unknown', { result: 'incomplete' }); },
    resolve() { trace.record(trace.current, 'receive', { revision: 1 }); },
  });
  const clients = [a, b].map(trace => {
    const driver = browser(trace);
    trace.with(trace.begin(), () => {
      trace.record(trace.current, 'binding', { seq: 0 });
      driver.submit({ key: secret });
    });
    return driver;
  });
  await Promise.all(clients.map(driver => driver.idle()));
  const [lost, confirmed] = [a, b].map(trace => trace.snapshot().events);
  assert.notEqual(lost[0].trace, confirmed[0].trace);
  assert.deepEqual(lost.map(e => e.stage), [
    'binding', 'requested', 'admitted', 'started', 'service', 'send', 'joined', 'failed', 'unknown',
  ]);
  assert.equal(lost.at(-1).result, 'incomplete');
  assert.equal(confirmed.at(-1).stage, 'receive');
  assert.deepEqual(server.snapshot().events.map(e => [e.trace, e.stage, e.at]), [
    [lost[0].trace, 'receive', 4000], [lost[0].trace, 'committed', 4005],
    [confirmed[0].trace, 'receive', 4005], [confirmed[0].trace, 'receipt', 4010],
  ]);
  assert.ok(lost.every(e => e.trace === lost[0].trace && e.at < 20));
  const service = lost.find(e => e.stage === 'service');
  assert.deepEqual([service.command, service.policy, service.requestId, service.runId, service.line, service.runLine],
    ['ShipOrder', 'Exhaust', 0, 0, 22, 26]);
  assert.equal(ledger.size, 1);
  assert.ok(!JSON.stringify([lost, confirmed, server.snapshot()]).includes(secret));
  await Promise.all(clients.map(driver => driver.close()));
});

test('disabled and head-sampled traces never restart inside a nested scope', async () => {
  const values = [0.8, 0.1];
  const trace = createTrace({ sample: 0.5, random: () => values.shift() });
  const seen = [];
  const driver = createDriver({
    scheduler: Command, trace, describe: () => [secret, Core.Exhaust],
    execute: (_, __, run) => seen.push(run.ticket.trace),
    resolve: () => seen.push(trace.current),
  });
  trace.with(trace.begin(), () => driver.submit(secret));
  await driver.idle();
  assert.deepEqual(seen, ['', '']);
  assert.deepEqual(trace.snapshot().events, []);
  driver.submit(secret);
  await driver.idle();
  assert.equal(seen[2].length, 32);
  assert.equal(seen[2], seen[3]);
  assert.equal(trace.current, undefined);
  assert.deepEqual(values, []);
  const off = createTrace({ sample: 0, sink: assert.fail, id: assert.fail });
  off.record(off.begin(), 'requested');
  off.record(seen[2], 'receive');
  assert.deepEqual(off.snapshot().events, []);
  off.close();
  await driver.close();
});

test('an injected SDK logger observes only sampled records and survives failed emission', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sent = [];
  const draws = [0.9, 0.1];
  const trace = createTrace({ random: () => draws.shift(), sample: 0.5,
    logger: { emit(event) {
      if (event.eventName === 'flick.ui.send') throw new Error(secret);
      sent.push(event);
    } },
  });
  trace.record(trace.begin(), 'requested');
  const id = trace.begin();
  trace.record(id, 'send');
  trace.record(id, 'receive', { bytes: 42, query: secret });
  assert.deepEqual(sent, []);
  t.mock.timers.tick(0);
  assert.deepEqual(sent.map(e => [e.eventName, e.attributes.trace, e.attributes.bytes]), [
    ['flick.ui.receive', id, 42],
  ]);
  assert.equal(trace.snapshot().exportFailures, 1);
  assert.equal(trace.snapshot().exportDrops, 1);
  assert.equal(JSON.stringify(sent).includes(secret), false);
  trace.close();
});

test('the ring, metrics and one delayed export stay bounded under private key churn', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = Promise.withResolvers();
  let signal;
  const batches = [];
  const trace = createTrace({ capacity: 4, id: ids(), sink(batch, scope) {
    signal = scope;
    batches.push(batch);
    if (batches.length === 1) return pending.promise;
    throw new Error(secret);
  } });
  trace.record(trace.begin(), 'send', { path: secret, seq: 0 });
  assert.equal(batches.length, 0);
  t.mock.timers.tick(0);
  for (let seq = 1; seq <= 10000; seq++) {
    const id = trace.begin();
    trace.record(id, 'send', { seq, path: secret + seq, [secret]: seq, command: secret, payload: secret,
      name: secret, source: secret, mode: secret, result: secret, bytes: secret, message: secret });
    trace.record(id, secret + seq);
    trace.record(secret, 'receive');
  }
  assert.equal(batches.length, 1);
  const snapshot = trace.snapshot();
  assert.deepEqual(snapshot.counts, { send: 10001 });
  assert.deepEqual(snapshot.events.map(e => e.seq), [9997, 9998, 9999, 10000]);
  assert.deepEqual([snapshot.dropped, snapshot.exportDrops], [9997, 9996]);
  assert.equal(JSON.stringify(snapshot).includes(secret), false);
  assert.throws(() => { snapshot.events[0].payload = secret; }, TypeError);
  snapshot.events.length = 0;
  assert.equal(trace.snapshot().events.length, 4);
  pending.resolve();
  await setImmediate();
  t.mock.timers.tick(0);
  assert.equal(batches.length, 2);
  assert.equal(JSON.stringify(batches).includes(secret), false);
  assert.equal(trace.snapshot().exportFailures, 1);
  trace.record(trace.begin(), 'send', { seq: 10001 });
  trace.close();
  trace.close();
  t.mock.timers.tick(1);
  assert.equal(signal.aborted, true);
  assert.equal(trace.snapshot().exportDrops, 10001);
  assert.equal(batches.length, 2);
  assert.equal(trace.begin(), '');
});

function workload(policy) {
  let time = 3;
  const trace = createTrace({ id: ids(), clock: () => time });
  const calls = [], results = [], observer = [];
  const driver = createDriver({
    scheduler: Command, trace, describe: () => ['LoadOrders', policy],
    observe: event => observer.push([event.type, event.requestId, event.runId]),
    execute: (value, signal, run) => {
      const task = Promise.withResolvers();
      calls.push({ signal, id: run.id, ...task });
      return task.promise;
    },
    resolve: (_, run) => results.push(run.id),
    reject: () => results.push('failed'),
  });
  return {
    ...driver, calls, results, trace, advance(delta) { time += delta; },
    check() {
      const events = trace.snapshot().events;
      assert.deepEqual(events.filter(e => e.stage !== 'service').map(e => [e.stage, e.requestId, e.runId]), observer);
      assert.deepEqual(events.filter(e => e.stage === 'service').map(e => e.runId), calls.map(c => c.id));
      for (const event of events) assert.equal(event.trace, events.find(e => e.requestId === event.requestId).trace);
      return events;
    },
  };
}

test('queue promotion retains original interaction and measures wait on the host clock', async () => {
  const d = workload(Core.Queue(1));
  d.submit(secret);
  d.submit(secret);
  d.submit(secret);
  d.advance(17);
  d.calls[0].reject(new Error(secret));
  await setImmediate();
  d.calls[1].resolve();
  await d.idle();
  const events = d.check();
  assert.deepEqual(events.filter(e => e.stage === 'started').map(e => [e.requestId, e.runId, e.queueMs]),
    [[0, 0, 0], [1, 1, 17]]);
  assert.equal(events.find(e => e.stage === 'overflow').requestId, 2);
  assert.deepEqual(d.results, ['failed', 1]);
  await d.close();
});

test('Latest rejects the stale result, Exhaust ignores and Concurrent limits actual service starts', async () => {
  const latest = workload(Core.Latest);
  latest.submit(secret);
  latest.submit(secret);
  assert.ok(latest.calls[0].signal.aborted);
  latest.calls[0].resolve(secret);
  await setImmediate();
  latest.calls[1].resolve(secret);
  await latest.idle();
  const events = latest.check();
  assert.deepEqual(events.filter(e => e.stage === 'requested').map(e => e.requestId), [0, 1]);
  assert.deepEqual(latest.results, [1]);
  assert.deepEqual(events.filter(e => e.requestId === 0).map(e => e.stage),
    ['requested', 'admitted', 'started', 'service', 'interrupted', 'stale', 'joined']);
  await latest.close();
  for (const [policy, bound, disposition] of [[Core.Exhaust, 1, 'ignored'], [Core.Concurrent(2), 2, 'overflow']]) {
    const d = workload(policy);
    for (let i = 0; i <= bound; ++i) d.submit(secret);
    const closed = d.close();
    for (const call of d.calls) call.resolve(secret);
    await closed;
    const records = d.check();
    assert.equal(d.calls.length, bound);
    assert.deepEqual(d.results, []);
    assert.equal(records.find(e => e.stage === disposition).requestId, bound);
    assert.equal(records.filter(e => e.stage === 'interrupted').length, bound);
  }
});

test('Ui.Host queue promotion survives an async turn and observation cannot rewrite replay', async () => {
  const first = Promise.withResolvers();
  const trace = createTrace({ id: ids() });
  const program = { name: secret, init: '', view: Node.text,
    update: state => msg => msg.done ? Core.stay(msg.done) : Core.with_cmd(state)(msg.query) };
  const driver = await mountManaged({
    Host, Core, Log, Effects, Command, trace, program,
    describe: () => ['LoadOrders', Core.Queue(1)],
    execute: (value, _, run) => run.id ? { done: value } : first.promise,
  });
  await driver.send({ query: secret });
  await driver.send({ query: 'second' });
  first.resolve({ done: secret });
  await driver.idle();
  const before = await driver.recording();
  const events = trace.snapshot().events;
  const queued = events.find(e => e.stage === 'queued');
  assert.equal(queued.requestId, 1);
  assert.deepEqual(events.filter(e => e.trace === queued.trace).map(e => e.stage),
    ['requested', 'queued', 'admitted', 'started', 'service', 'joined', 'resolved']);
  assert.equal(JSON.stringify(events).includes(secret), false);
  assert.deepEqual(before.receipts.map(([seq, runId]) => [seq, runId]), [[2, 0], [3, 1]]);
  assert.deepEqual(await driver.recording(), before);
  assert.equal(JSON.stringify(before).includes(queued.trace), false);
  assert.deepEqual(Log.replay(program.update)(program.init)(before.log), ['second', [secret, 'second']]);
  assert.deepEqual(trace.snapshot().events, events);
  assert.equal(await driver.model(), 'second');
  await driver.close();
});

test('Chromium observes committed generations, stale emitters and frames without exposing widget props', async t => {
  const page = await open(t, await pageServer(t, new URL('../', import.meta.url), `<!doctype html>
    <script type="importmap">{"imports":{"@flick-lang/runtime/":"/runtime/"}}</script>
    <main data-ui-root="private-cookie-Анна-operation-1042"></main>`));
  const result = await page.evaluate(async secret => {
    const { mount } = await import('/js/dom.mjs');
    const { createTrace } = await import('/js/trace.mjs');
    const { ordersProgress, registerWidgets } = await import('/js/widgets.mjs');
    const { validate } = await import('/dist/Ui/Html.js');
    const { project } = await import('/dist/Ui/Web.js');
    const { root_path } = await import('/dist/Ui/Core.js');
    const N = await import('/dist/Ui/Node.js');
    const P = await import('/dist/Ui/OrdersProgress.js');
    const { some } = await import('@flick-lang/runtime/core/values');
    const trace = createTrace();
    const retired = [];
    const container = document.querySelector('main');
    const widgets = registerWidgets({
      ...ordersProgress,
      mount(context) {
        retired.push(context.emit);
        return ordersProgress.mount(context);
      },
    });
    const app = {
      init: 0, log: [],
      view(n) {
        const node = P.view(P.Web)(P.web)({
          key: secret, props: { total: 9, shipped: n }, on_output: some(() => 'inspect'),
        });
        return N.fragment([N.Boundary({ path: root_path(secret), generation: 1 + (n >> 1) })([node]),
          N.button([N.on_click(secret)])([N.text(secret)])]);
      },
      update: n => () => [n + 1, []],
      record: msg => () => log => [...log, msg],
    };
    const root = mount(container, app, { trace, project, validate, widgets });
    const first = trace.snapshot().metrics;
    container.querySelector('button').click();
    await new Promise(requestAnimationFrame);
    root.setVisible(false);
    const hidden = trace.snapshot().metrics;
    root.setVisible(true);
    root.send(secret);
    const late = retired[0](P.encode_output(P.Inspect));
    const active = trace.snapshot().metrics;
    root.close();
    root.close();
    await new Promise(requestAnimationFrame);
    return { first, hidden, active, late, deliveries: root.log.length, ...trace.snapshot() };
  }, secret);
  assert.equal(result.late, false);
  assert.equal(result.deliveries, 2);
  assert.deepEqual([result.first.widgets, result.first.observers], [1, 4]);
  assert.deepEqual([result.hidden.widgets, result.hidden.observers], [1, 3]);
  assert.deepEqual([result.active.widgets, result.active.observers, result.active.rejectedCallbacks], [1, 4, 1]);
  assert.deepEqual([result.metrics.widgets, result.metrics.observers, result.metrics.wakes], [0, 0, 1]);
  assert.deepEqual(result.events.filter(e => e.stage.startsWith('widget')).map(e => [e.stage, e.generation]), [
    ['widget-mount', 1], ['widget-update', 1], ['widget-hide', 1], ['widget-show', 1],
    ['widget-dispose', 1], ['widget-mount', 2], ['widget-stale', 1], ['widget-dispose', 2],
  ]);
  const observed = result.events.find(e => e.stage === 'frame');
  assert.equal(observed.seq, 0);
  assert.deepEqual(result.events.filter(e => e.trace === observed.trace).map(e => e.stage),
    ['binding', 'update', 'widget-update', 'view', 'dom', 'wake', 'frame']);
  assert.ok(result.events.find(e => e.stage === 'dom').nodes > 0);
  assert.equal(JSON.stringify(result).includes(secret), false);
});

test('managed close discards a queued request exactly once under its original interaction', async () => {
  const held = Promise.withResolvers();
  const trace = createTrace({ id: ids() });
  const calls = [], discarded = [];
  const driver = await mountManaged({
    Host, Core, Log, Effects, Command, trace,
    program: { name: secret, init: '', view: Node.text,
      update: state => msg => Core.with_cmd(state)(msg) },
    describe: () => ['LoadOrders', Core.Queue(1)],
    observe(event) { if (event.type === 'discarded') discarded.push(event.requestId); },
    execute(_, signal, run) {
      calls.push(run.requestId);
      signal.addEventListener('abort', () => held.resolve('late'), { once: true });
      return held.promise;
    },
  });
  await driver.send('first');
  const interaction = trace.begin();
  await trace.with(interaction, () => driver.send(secret));
  await Promise.all([driver.close(), driver.close()]);
  const events = trace.snapshot().events;
  assert.deepEqual(calls, [0]);
  assert.deepEqual(events.filter(e => e.requestId === 1).map(e => [e.trace, e.stage, e.runId]), [
    [interaction, 'requested', undefined], [interaction, 'queued', undefined],
    [interaction, 'discarded', undefined],
  ]);
  assert.deepEqual(discarded, [1]);
  assert.deepEqual((await driver.recording()).receipts, []);
});
