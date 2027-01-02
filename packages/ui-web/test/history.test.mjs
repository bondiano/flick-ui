import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boundedHistory, inspectHistory } from '../js/history.mjs';
import { createTrace } from '../js/trace.mjs';
import * as Client from '../examples/orders/dist/Orders/Client.js';
import * as Filters from '../examples/orders/dist/Orders/Filters.js';

function session(app, limits) {
  const recorder = boundedHistory(limits);
  let model = app.init, log = recorder.start(model);
  return {
    send(msg) {
      const [next, commands] = app.update(model)(msg);
      const entry = { ...app.record(msg)(commands)(app.log).entries[0], seq: log.next };
      log = recorder.append(log, entry, model, next);
      model = next;
      return commands;
    },
    get log() { return log; },
    get model() { return model; },
  };
}

test('retained client suffix crosses an unknown write without making the key eligible again', () => {
  const { app } = Client;
  const root = session(app, { entries: 16, bytes: 4096 });
  const edit = text => root.send(Client.Filter(Filters.DraftChanged(text)));
  assert.equal(root.send(Client.Ship('1042')('opaque')).length, 1);
  root.send(Client.Failed);
  assert.equal(Client.uncertain(root.model), true);
  const old = root.log;
  for (let i = 0; i < 10013; i++) edit('Илья ' + i);
  assert.deepEqual(inspectHistory(app, root.log, 1), { error: 'evicted', first: root.log.first });
  assert.equal(Client.uncertain(inspectHistory(app, old, 1).model), true);
  assert.ok(root.log.first >= 10000 && root.log.entries.length <= 16);
  assert.equal(root.log.bytes, root.log.entries.reduce((n, e) => n + Buffer.byteLength(JSON.stringify(e)), 0));
  assert.equal(root.log.checkpointBytes, Buffer.byteLength(JSON.stringify(root.log.checkpoint)));
  assert.ok(root.log.entries.every(entry => !('model' in entry)));
  assert.deepEqual(inspectHistory(app, root.log, 10014).model, root.model);
  assert.equal(root.send(Client.Ship('1042')('another')).length, 0);
  const [lookup] = root.send(Client.Sync);
  assert.equal(lookup._0._0.operation, 'opaque');
  assert.match(lookup._0._tag, /^Receipt#/);
  assert.equal(inspectHistory(app, root.log, root.log.next).error, 'missing');
  const checkpoint = { ...root.log.checkpoint, schema: 99 };
  assert.equal(inspectHistory(app, { ...root.log, checkpoint }, root.log.first).error, 'checkpoint');
  assert.equal(inspectHistory(app, { ...root.log, entries: [] }, root.log.first).error, 'gap');
});

test('one oversized UTF-8 entry has no hidden tail and checkpoint failure stops recording', () => {
  const { app } = Client;
  const root = session(app, { entries: 10, bytes: 300, checkpointBytes: 1200 });
  root.send(Client.Filter(Filters.DraftChanged('Ю'.repeat(240))));
  assert.equal(root.log.first, 1);
  assert.equal(root.log.oversized, 1);
  assert.ok(root.log.lastOversizedBytes > 480);
  assert.deepEqual(root.log.entries, []);
  root.send(Client.Filter(Filters.DraftChanged('ы')));
  assert.equal(root.log.entries[0].seq, 1);
  assert.deepEqual(inspectHistory(app, root.log, 1).model, root.model);
  root.send(Client.Filter(Filters.DraftChanged('Ю'.repeat(1200))));
  root.send(Client.Filter(Filters.DraftChanged('next')));
  assert.equal(root.model.filters.draft, 'next');
  assert.equal(root.log.checkpoint, undefined);
  assert.deepEqual(inspectHistory(app, root.log, 3), { error: 'stopped', first: 4 });
  assert.throws(() => boundedHistory({ entries: 0 }), RangeError);
  const broken = { toJSON() { throw new Error('private'); } };
  assert.equal(boundedHistory().start(broken).stopped, true);
});

test('trace cursor reports byte eviction, oversized gaps and unsent exporter drops', async () => {
  const sent = [];
  const trace = createTrace({ capacity: 20, byteCapacity: 110, clock: () => 1,
    sink: batch => sent.push(...batch) });
  const id = 'a'.repeat(32);
  trace.record(id, 'update');
  const detached = trace.readFrom(0);
  trace.record(id, 'dom');
  assert.deepEqual(trace.readFrom(0), { error: 'evicted', first: 1, next: 2 });
  trace.record(id, 'update', { seq: 10000, action: 'DraftChanged', revision: 128, bytes: 500 });
  assert.deepEqual(trace.readFrom(1), { error: 'evicted', first: 3, next: 3 });
  assert.equal(trace.snapshot().bytes, 0);
  assert.equal(trace.snapshot().oversized, 1);
  assert.ok(trace.snapshot().lastOversizedBytes > 110);
  assert.equal(trace.snapshot().exportDrops, 3);
  assert.equal(detached.events[0].stage, 'update');
  trace.record(id, 'dom');
  assert.deepEqual(trace.readFrom(3).events, trace.snapshot().events);
  assert.equal(trace.readFrom(5).error, 'invalid');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(sent.map(e => e.stage), ['dom']);
  trace.close();
});

test('rebuilding a preview drops revoked widget emitters, DOM bindings and bounded journals', async t => {
  const { open } = await import('../../../tools/devtools/test/browser.mjs');
  const { pageServer } = await import('./driver.mjs');
  const page = await open(t, await pageServer(t, new URL('../', import.meta.url), `<!doctype html>
    <script type="importmap">{"imports":{"@flick-lang/runtime/":"/runtime/"}}</script>
    <main data-ui-root="soak"></main>`));
  const session = await page.context().newCDPSession(page);
  async function heap() {
    await session.send('HeapProfiler.collectGarbage');
    return (await session.send('Runtime.getHeapUsage')).usedSize;
  }
  await page.evaluate(async () => {
    const { mount } = await import('/js/dom.mjs');
    const { boundedHistory, inspectHistory } = await import('/js/history.mjs');
    const { createTrace } = await import('/js/trace.mjs');
    const { ordersProgress, registerWidgets } = await import('/js/widgets.mjs');
    const { validate } = await import('/dist/Ui/Html.js');
    const { project } = await import('/dist/Ui/Web.js');
    const { root_path } = await import('/dist/Ui/Core.js');
    const N = await import('/dist/Ui/Node.js');
    const Log = await import('/dist/Ui/Log.js');
    const P = await import('/dist/Ui/OrdersProgress.js');
    const { some } = await import('@flick-lang/runtime/core/values');
    const trace = createTrace({ capacity: 24, byteCapacity: 3000 });
    const main = document.querySelector('main');
    const retired = [];
    const widgets = registerWidgets({ ...ordersProgress, mount(context) {
      retired.push(context.emit);
      return ordersProgress.mount(context);
    } });
    const app = {
      init: 0, log: Log.empty,
      record: msg => commands => Log.record({ msg, commands, path: [], source: Log.FromHandler }),
      update: n => () => [n + 1, []],
      view(n) {
        const generation = Math.floor(n / 8);
        const row = P.view(P.Web)(P.web)({
          key: '1042', props: { total: 9, shipped: n % 9 }, on_output: some(() => 'inspect'),
        });
        const boundary = N.Boundary({ path: root_path('row'), generation })([row]);
        const button = N.button([N.on_click('edit')])([N.text('Edit')]);
        return N.fragment(n % 2 ? [button, boundary] : [boundary, button]);
      },
    };
    globalThis.rebuild = () => {
      const root = mount(main, app, { project, validate, widgets, trace,
        history: boundedHistory({ entries: 12, bytes: 2048 }) });
      const old = main.querySelector('button');
      for (let i = 0; i < 80; i++) root.send('edit');
      root.setVisible(false);
      root.setVisible(true);
      const { first, next, entries, bytes } = root.log;
      const inspect = inspectHistory(app, root.log, next - 1);
      const active = trace.snapshot().metrics;
      const last = retired.at(-1);
      root.close();
      root.close();
      old.click();
      const revoked = last(P.encode_output(P.Inspect));
      const snapshot = trace.snapshot();
      return { first, next, count: entries.length, bytes, model: root.model, folded: inspect.model,
        released: inspectHistory(app, root.log, 1).error === 'closed', active, revoked, metrics: snapshot.metrics, bytesTrace: snapshot.bytes };
    };
    globalThis.release = () => {
      const accepted = retired.filter(emit => emit(P.encode_output(P.Inspect))).length;
      trace.close();
      return { accepted, handles: retired.length, nodes: main.childNodes.length };
    };
  });
  const before = await heap();
  const totals = [];
  for (let i = 0; i < 20; i++) {
    const row = await page.evaluate(() => globalThis.rebuild());
    assert.equal(row.first + row.count, row.next);
    assert.ok(row.count <= 12 && row.bytes <= 2048 && row.bytesTrace <= 3000);
    assert.deepEqual([row.model, row.folded, row.next, row.released, row.revoked], [80, 80, 80, true, false]);
    assert.deepEqual([row.active.widgets, row.active.observers], [1, 4]);
    const { widgets, observers, sources } = row.metrics;
    totals.push([widgets, observers, sources]);
    assert.deepEqual(totals.at(-1), [0, 0, 0]);
  }
  const retainedCallbacks = await heap();
  const { handles, accepted, nodes } = await page.evaluate(() => globalThis.release());
  assert.ok(handles >= 220);
  assert.deepEqual([accepted, nodes], [0, 0]);
  await page.evaluate(() => { delete globalThis.rebuild; delete globalThis.release; });
  t.diagnostic(JSON.stringify({ previews: totals.length, handles, totals, before, retainedCallbacks, after: await heap() }));
});
