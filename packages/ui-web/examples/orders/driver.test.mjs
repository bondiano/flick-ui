import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runPromise } from '@flick-lang/runtime/rt/facade';
import { some, none } from '@flick-lang/runtime/core/values';
import { mountManaged } from '../../js/managed.mjs';
import * as Host from './dist/Ui/Host.js';
import * as Core from './dist/Ui/Core.js';
import * as Log from './dist/Ui/Log.js';
import * as Effects from './dist/Ui/Effects.js';
import * as Command from './dist/Ui/Command.js';
import * as Node from './dist/Ui/Node.js';
import * as Replay from './dist/Ui/Test/Replay.js';
import * as Client from './dist/Orders/Client.js';
import * as Filters from './dist/Orders/Filters.js';
import * as Requests from './dist/Orders/Requests.js';
import * as Work from './dist/Orders/Work.js';

const modules = { Host, Core, Log, Effects, Command };
const page = { total: 1, shipped: 0, pages: 1, rows: [] };
const named = {
  program: Client.program,
  describe: cmd => Requests.policy(cmd._0),
  dictionary: Client,
  failure: () => Client.Failed,
  async search(driver, query) {
    await driver.send(Client.Filter(Filters.DraftChanged(query)));
    await driver.send(Client.Filter(Filters.Search));
  },
  query: cmd => cmd._0._0.query,
  result: count => Client.Received(Requests.complete_load_orders({ count, revision: 1 })),
  loading: model => model.phase._tag === Client.Reading('')._tag,
  visible: model => [model.applied, model.count],
};
const explicit = {
  program: { name: 'OrdersTable', init: Work.initial(25), update: Work.update, view: m => Node.text(m.notice) },
  describe: Work.policy,
  dictionary: Work,
  failure: () => Work.Loaded(none),
  search: (driver, query) => driver.send(Work.Search(query)),
  query: cmd => cmd._0.query,
  result: count => Work.Loaded(some({ ...page, total: count })),
  loading: model => model.phase._tag === Work.Loading._tag,
  visible: model => [model.filter.query, model.result.value.total],
};

async function replay(spec, driver) {
  const session = await driver.recording();
  const { $i_Eq_Cmd, $i_Show_Cmd } = spec.dictionary;
  const frames = await runPromise(() => Replay.managed($i_Eq_Cmd, $i_Show_Cmd)
    (spec.program)(spec.describe)(session));
  assert.deepEqual(frames.at(-1).model, await driver.model());
  return session;
}

for (const [label, spec] of Object.entries({ named, explicit })) {
  test(label + ' commands serialize delayed and immediate results through Ui.Host by run ID', async t => {
    const calls = [];
    const events = [];
    const errors = [];
    const old = Promise.withResolvers();
    const current = Promise.withResolvers();
    const started = Promise.withResolvers();
    const driver = await mountManaged({
      ...modules, ...spec, observe: event => events.push(event), onError: error => errors.push(error),
      execute(command, signal, run) {
        const query = spec.query(command);
        calls.push({ query, signal, run });
        if (query === 'Анна') return old.promise;
        started.resolve();
        return current.promise;
      },
    });
    t.after(() => driver.close());
    for (const query of ['Анна', 'Пётр', 'Илья']) await spec.search(driver, query);
    assert.deepEqual(calls.map(c => c.query), ['Анна']);
    assert.equal(calls[0].signal.aborted, true);
    assert.equal(spec.loading(await driver.model()), true);
    old.resolve(spec.result(100));
    await started.promise;
    assert.equal(spec.loading(await driver.model()), true);
    assert.deepEqual((await driver.recording()).receipts, []);
    current.resolve(spec.result(1));
    await driver.idle();
    assert.deepEqual(spec.visible(await driver.model()), ['Илья', 1]);
    const session = await replay(spec, driver);
    assert.deepEqual(session.receipts.map(([, id]) => id), [2]);
    assert.deepEqual(session.log.entries.flatMap(e => e.commands.map(spec.query)), ['Анна', 'Пётр', 'Илья']);
    assert.deepEqual(events.filter(e => e.type === 'requested').map(e => e.requestId), [0, 1, 2]);
    assert.deepEqual(events.filter(e => e.type === 'admitted').map(e => e.runId), [0, 1, 2]);
    assert.deepEqual(events.filter(e => e.type === 'joined').map(e => e.runId), [1, 0, 2]);
    assert.deepEqual(events.filter(e => e.type === 'resolved').map(e => e.runId), [2]);
    assert.deepEqual(calls.map(c => [c.query, c.run.id]), [['Анна', 0], ['Илья', 2]]);
    assert.equal(calls[0].run.request.name, label === 'named' ? 'LoadOrders' : 'load');
    assert.deepEqual(calls[0].run.request.owner.path, Core.root_path(spec.program.name));
    assert.deepEqual(calls[0].run.request.policy, Core.Latest);
    assert.doesNotMatch(JSON.stringify(events), /Анна|Илья|Пётр/);
    assert.deepEqual(errors, []);
  });

  test(label + ' commands reject infrastructure failures and admit an explicit retry', async t => {
    const errors = [];
    const driver = await mountManaged({
      ...modules, ...spec, onError: error => errors.push(error.message),
      execute(_command, _signal, run) {
        if (run.id === 0) throw new Error('private service diagnostic');
        return spec.result(4);
      },
    });
    t.after(() => driver.close());
    await spec.search(driver, 'Анна');
    await driver.idle();
    assert.equal(spec.loading(await driver.model()), false);
    await spec.search(driver, 'Илья');
    await driver.idle();
    assert.deepEqual(spec.visible(await driver.model()), ['Илья', 4]);
    const session = await replay(spec, driver);
    assert.deepEqual(session.receipts.map(([, id, failure]) => [id, failure]), [[0, some('failed')], [1, none]]);
    assert.deepEqual(errors, ['failed']);
    assert.doesNotMatch(JSON.stringify(session), /private service diagnostic/);
  });
}

test('reconciliation after a lost write invokes the receipt service once and replay invokes neither', async t => {
  const op = { id: '1042', operation: 'private-operation', version: 1 };
  const writes = [];
  const lookups = [];
  const names = [];
  const driver = await mountManaged({
    ...modules, ...explicit,
    execute(cmd, _signal, run) {
      names.push(run.request.name);
      if (cmd._tag === Work.ShipOrder(op)._tag) {
        writes.push(cmd._0);
        return Work.Resolved(cmd._0)(Work.Uncertain);
      }
      if (cmd._tag === Work.Receipt(op)._tag) {
        lookups.push(cmd._0);
        return Work.Resolved(cmd._0)(Work.Committed);
      }
      const status = writes.length ? Work.Shipped : Work.Ready(op);
      const rows = [{ id: op.id, customer: 'Анна', amount: '100 ₽', status }];
      return Work.Loaded(some({ ...page, rows, shipped: writes.length }));
    },
  });
  t.after(() => driver.close());
  await driver.send(Work.Search('Анна'));
  await driver.idle();
  await driver.send(Work.Ship(op.id));
  await driver.idle();
  assert.deepEqual((await driver.model()).phase, Work.Unknown(op));
  await driver.send(Work.Ship(op.id));
  await Promise.all([driver.send(Work.Sync), driver.send(Work.Sync)]);
  await driver.idle();
  assert.equal((await driver.model()).result.value.shipped, 1);
  await replay(explicit, driver);
  assert.deepEqual(names, ['load', 'ship', 'receipt', 'load']);
  assert.deepEqual(writes, [op]);
  assert.deepEqual(lookups, [op]);
});

test('two managed owners with run 0 release independently, including close during acquisition', async () => {
  const calls = [];
  const released = [];
  const mount = key => mountManaged({
    ...modules, ...named,
    execute(_cmd, signal, run) {
      const task = Promise.withResolvers();
      calls.push({ key, run, signal, ...task });
      return task.promise;
    },
    release: () => released.push(key),
  });
  const a = await mount('a');
  const b = await mount('b');
  await named.search(a, 'Анна');
  await named.search(b, 'Илья');
  assert.deepEqual(calls.map(call => [call.key, call.run.id]), [['a', 0], ['b', 0]]);
  const first = a.close();
  const second = a.close();
  await a.model(); // Barrier for the close turn, without joining the blocked worker.
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(calls[1].signal.aborted, false);
  assert.deepEqual(released, []);
  calls[1].resolve(named.result(1));
  await b.idle();
  assert.deepEqual(named.visible(await b.model()), ['Илья', 1]);
  calls[0].resolve(named.result(2));
  await Promise.all([first, second]);
  assert.deepEqual((await a.recording()).receipts, []);
  assert.equal(await a.send(Client.Sync), false);
  assert.deepEqual(released, ['a']);
  await b.close();
  assert.deepEqual(released, ['a', 'b']);
  for (const owner of [a, b]) {
    assert.deepEqual(owner.stats(), { closed: true, workers: 0, joining: 0, quarantined: 0 });
  }
});

test('queue promotion keeps its original request while overflow never invokes a service', async t => {
  const events = [];
  const calls = [];
  const errors = [];
  const first = Promise.withResolvers();
  const driver = await mountManaged({
    ...modules,
    program: {
      name: 'Queue', init: '', view: Node.text,
      update: model => msg => msg.done ? Core.stay(msg.done) : Core.with_cmd(model)(msg.request),
    },
    describe: () => ['lookup', Core.Queue(1)],
    observe: event => events.push(event),
    onError: error => errors.push(error.message),
    execute(value, _signal, run) {
      calls.push([value, run.requestId, run.id]);
      return run.id === 0 ? first.promise : { done: value };
    },
  });
  t.after(() => driver.close());
  for (const request of ['a', 'b', 'c']) await driver.send({ request });
  assert.deepEqual(calls, [['a', 0, 0]]);
  first.resolve({ done: 'a' });
  await driver.idle();
  assert.deepEqual(calls, [['a', 0, 0], ['b', 1, 1]]);
  assert.equal(await driver.model(), 'b');
  assert.deepEqual(errors, ['overflow: lookup']);
  assert.deepEqual(events.filter(e => ['queued', 'overflow', 'resolved'].includes(e.type))
    .map(e => [e.type, e.requestId, e.runId]), [
    ['queued', 1, undefined], ['overflow', 2, undefined], ['resolved', 0, 0], ['resolved', 1, 1],
  ]);
  assert.deepEqual((await driver.recording()).receipts.map(([seq, id]) => [seq, id]), [[3, 0], [4, 1]]);
});

test('a failed managed mount releases its provider without starting any service', async () => {
  const calls = [];
  await assert.rejects(mountManaged({
    ...modules, ...named,
    program: { ...named.program, view: () => { throw new Error('invalid view'); } },
    execute: () => calls.push('started'),
    release: () => calls.push('release'),
  }), /invalid view/);
  assert.deepEqual(calls, ['release']);
});

test('a stalled managed read fences the owner and never starts a replacement or releases early', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const held = Promise.withResolvers();
  const released = Promise.withResolvers();
  const calls = [];
  const errors = [];
  const d = await mountManaged({
    ...modules, ...named, joinTimeoutMs: 100,
    execute(cmd) {
      calls.push(named.query(cmd));
      return held.promise;
    },
    release() {
      calls.push('release');
      released.resolve();
    },
    onError: error => errors.push(error.message),
  });
  await named.search(d, 'Анна');
  await named.search(d, 'Илья');
  t.mock.timers.tick(100);
  await d.idle();
  assert.deepEqual(d.stats(), { closed: true, workers: 0, joining: 0, quarantined: 1 });
  assert.deepEqual(calls, ['Анна']);
  assert.deepEqual(errors, ['Command cleanup timed out: LoadOrders']);
  held.resolve(named.result(1));
  await released.promise;
  await d.close();
  assert.deepEqual(calls, ['Анна', 'release']);
  assert.deepEqual((await d.recording()).receipts, []);
});
