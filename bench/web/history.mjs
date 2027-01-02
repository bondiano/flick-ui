// Run from the repository root with node --expose-gc. Time one kind of work
// per batch. Assertions and forced collections are outside the timed interval.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpus, platform, release, arch } from 'node:os';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Session } from 'node:inspector/promises';
import { setImmediate } from 'node:timers/promises';
import { boundedHistory, inspectHistory } from '../../packages/ui-web/js/history.mjs';
import { createDriver } from '../../packages/ui-web/js/driver.mjs';
import { createTrace } from '../../packages/ui-web/js/trace.mjs';
import { replay } from '../../tools/devtools/orders-offline.mjs';

const orders = 'packages/ui-web/examples/orders/dist';
const smoke = process.argv.includes('--smoke');
const count = smoke ? 2 : 9;
const warmup = smoke ? 1 : 3;
const distributions = [];
const runtime = await import('../../packages/ui-web/node_modules/@flick-lang/runtime/dist/rt/facade.js');
const run = runtime.runPromise;
const now = () => performance.now();
const us = n => +((now() - n) * 1000).toFixed(3);
const heap = () => { global.gc(); return process.memoryUsage().heapUsed; };

function batch(n, work, check) {
  const values = [], cpuUs = [];
  for (let i = -warmup; i < count; i++) {
    let last;
    const cpu = process.cpuUsage();
    const start = now();
    for (let j = 0; j < n; j++) last = work();
    const duration = us(start);
    const cost = process.cpuUsage(cpu);
    check(last);
    if (i >= 0) {
      values.push(+(duration / n).toFixed(3));
      cpuUs.push(+((cost.user + cost.system) / n).toFixed(3));
    }
  }
  return { operations: n, us: values, cpuUs };
}

async function micro(path, label) {
  const mod = name => import(pathToFileURL(resolve(path, 'Ui', name + '.js')));
  const [Log, Core, Fx, Cmd, Host, N] = await Promise.all(['Log', 'Core', 'Effects', 'Command', 'Host', 'Node'].map(mod));
  const owner = { generation: 1, path: Core.root_path('Profile') };
  const entry = { source: Log.FromHandler, path: owner.path, msg: 1, commands: [] };
  const request = { owner, value: 1, name: 'LoadOrders', policy: Core.Latest };
  let fx = Fx.reconcile(0)([owner])([])(Fx.empty);
  const rows = [];
  for (let n = 1; n <= (smoke ? 64 : 1024); n++) {
    fx = Fx.schedule(n)(request)(fx);
    if (![64, 256, 1024].includes(n)) continue;
    const result = batch(smoke ? 5 : 200, () => Fx.schedule(n + 1)(request)(fx), x => {
      assert.equal(Fx.timeline(x).length, n * 3 + 1);
      assert.equal(Cmd.history(Fx.commands(x)).length, n * 2 + 1);
      assert.equal(Cmd.active(Fx.commands(x))[0].id, n);
    });
    rows.push({ name: 'Effects.schedule', n, ...result });
  }
  for (const n of smoke ? [128] : [128, 1024, 8192]) {
    const log = { entries: Array.from({ length: n }, (_, seq) => ({ ...entry, seq })) };
    rows.push({ name: 'Log.record', n, ...batch(smoke ? 5 : 250, () => Log.record(entry)(log), x => {
      assert.equal(x.entries.at(-1).seq, n);
      assert.equal(log.entries.length, n);
    }) });
  }
  for (const n of smoke ? [10] : [10, 100, 1000]) {
    for (const bound of [false, true]) {
      const tree = N.fragment(Array.from({ length: n }, (_, i) =>
        N.button(bound ? [N.on_click(i)] : [])([N.text(String(i))])));
      const root = await run(() => Host.mount({ name: 'Profile', init: 0,
        update: model => () => Core.stay(model + 1), view: () => tree }));
      const timed = batch(smoke ? 2 : Math.max(2, Math.floor(2000 / n)), () => Host.elements(root), elements => {
        assert.equal(elements.length, n);
        assert.equal(elements.at(-1).events.length, Number(bound));
      });
      const binding = Host.elements(root).at(-1).events[0]?.[1];
      await run(() => Host.close(root));
      if (bound) await run(() => Host.dispatch(root)(binding)(N.ClickEvent));
      assert.equal(Host.model(root), 0);
      assert.equal(Host.stats(root).live_bindings, 0);
      assert.equal(Host.stats(root).live_nodes, 0);
      rows.push({ name: 'Host.elements', n, bound, ...timed });
    }
  }
  distributions.push({ label, rows });
  return { Cmd, Core };
}

// Same generated record method and app update in both lanes. The only
// difference is how much history remains after each commit.
const { app, Filter } = await import('../../' + orders + '/Orders/Client.js');
const { DraftChanged } = await import('../../' + orders + '/Orders/Filters.js');
const messages = Array.from({ length: smoke ? 512 : 16384 }, (_, i) => Filter(DraftChanged('Илья ' + i)));
function soak(limited, length) {
  const history = limited && boundedHistory();
  let model = app.init, log = limited ? history.start(model) : app.log;
  for (let i = 0; i < length; i++) {
    const msg = messages[i];
    const [next, commands] = app.update(model)(msg);
    const add = app.record(msg)(commands);
    log = limited ? history.append(log, { ...add(app.log).entries[0], seq: log.next }, model, next) : add(log);
    model = next;
  }
  return { log, model };
}
function verify(result, limited, length) {
  const { log, model } = result;
  assert.equal(model.filters.draft, 'Илья ' + (length - 1));
  assert.equal(log.entries.at(-1).seq, length - 1);
  if (!limited) return assert.equal(log.entries.length, length);
  assert.ok(log.entries.length <= 128 && log.bytes <= 65536 && !log.stopped);
  assert.deepEqual(inspectHistory(app, log, length - 1).model, model);
}

async function histories() {
  const rows = [];
  for (const limited of [false, true]) {
    for (const n of smoke ? [512] : [1024, 8192, 16384]) {
      rows.push({ limited, n, ...batch(1, () => soak(limited, n), x => verify(x, limited, n)) });
    }
  }
  for (const limited of [false, true]) {
    const sampledAllocationBytes = await allocations(limited);
    await setImmediate();
    rows.push({ limited, sampledAllocationBytes, ...await retained(limited) });
  }
  return rows;
}

async function allocations(limited) {
  const session = new Session();
  session.connect();
  try {
    await session.post('HeapProfiler.startSampling', { samplingInterval: 8192,
      includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
    const result = soak(limited, messages.length);
    const { profile } = await session.post('HeapProfiler.stopSampling');
    verify(result, limited, messages.length);
    return profile.samples.reduce((sum, item) => sum + item.size, 0);
  } finally { session.disconnect(); }
}

// Compare live and released bytes in a separate run. Do not retain an
// inspector profile or a serialized copy of the active log between samples.
async function retained(limited) {
  const before = heap();
  let result = soak(limited, messages.length);
  const active = heap();
  verify(result, limited, messages.length);
  const entries = result.log.entries.length;
  const bytes = Buffer.byteLength(JSON.stringify(result.log));
  result = undefined;
  await setImmediate();
  return { entries, bytes, before, active, released: heap() };
}

async function asyncDriver({ Core, Cmd }) {
  const admission = [], cleanup = [], closed = [];
  for (let i = -warmup; i < (smoke ? 2 : 120); i++) {
    const at = new Map(), deliveries = [];
    const driver = createDriver({ scheduler: Cmd, describe: () => ['LoadOrders', Core.Latest],
      execute: (value, signal) => value === 1 ? value :
        new Promise(resolve => signal.addEventListener('abort', () => resolve(value), { once: true })),
      observe: ({ type, requestId }) => at.set(type + requestId, now()),
      resolve: value => deliveries.push(value), reject: assert.fail, onError: assert.fail });
    driver.submit(0);
    driver.submit(1);
    await driver.idle();
    driver.submit(2);
    const start = now();
    await driver.close();
    const took = us(start);
    assert.deepEqual(deliveries, [1]);
    assert.deepEqual(driver.stats(), { closed: true, workers: 0, joining: 0, quarantined: 0 });
    const delta = (a, b) => +((at.get(b) - at.get(a)) * 1000).toFixed(3);
    const lag = delta('requested1', 'started1'), join = delta('interrupted0', 'joined0');
    assert.ok(lag >= 0 && join >= 0);
    if (i >= 0) { admission.push(lag); cleanup.push(join); closed.push(took); }
  }
  return { admission, cleanup, closed, remainingWorkers: 0 };
}

function observer() {
  const rows = [];
  for (const sample of [0, 0.1, 1]) {
    let i = 0;
    const trace = createTrace({ sample, random: () => i++ % 10 / 10, capacity: 256, byteCapacity: 16384 });
    const n = smoke ? 200 : 10000;
    const result = batch(n, () => trace.record(trace.begin(), 'update', { seq: i, action: 'DraftChanged' }), () => {});
    const snapshot = trace.snapshot();
    assert.equal(snapshot.counts.update ?? 0, (count + warmup) * n * sample);
    assert.ok(snapshot.bytes <= 16384 && snapshot.events.length <= 256);
    const encode = batch(smoke ? 2 : 100, () => JSON.stringify(trace.snapshot().events), JSON.parse);
    rows.push({ sample, record: result, encode, events: snapshot.events.length, bytes: snapshot.bytes });
    trace.close();
  }
  return rows;
}

function exportCost() {
  const fixture = JSON.parse(readFileSync('tools/devtools/fixtures/warehouse.json', 'utf8'));
  const rounded = JSON.stringify(fixture);
  const encode = batch(smoke ? 2 : 200, () => JSON.stringify(fixture), value => assert.equal(value, rounded));
  const offline = batch(smoke ? 1 : 25, () => replay(JSON.parse(rounded)), value => {
    assert.deepEqual([value.status, value.writes, value.executions, value.effects], ['shipped', 1, 1, 0]);
  });
  return { bytes: Buffer.byteLength(rounded), encode, offline };
}

const baseline = process.env.BASELINE;
if (baseline) await micro(baseline, 'before');
const portable = await micro(orders, 'current');
const report = { revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  dirty: !!execFileSync('git', ['status', '--porcelain']).length, node: process.version,
  cpu: cpus()[0].model, host: [platform(), release(), arch()], flags: 'release JS rt / Node --expose-gc',
  clock: 'Node performance.now, microseconds per operation', warmup, count, smoke,
  distributions, history: await histories(), asyncDriver: await asyncDriver(portable), observer: observer(), fixture: exportCost() };
console.log(JSON.stringify(report, null, 2));
