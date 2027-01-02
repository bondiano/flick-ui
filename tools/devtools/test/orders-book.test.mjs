import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ordersBook } from '../public/orders-book.mjs';

const root = () => ordersBook({
  live: true, sources: {}, notify() {}, fault() { assert.fail('Unexpected fault'); },
});
const id = n => n.toString(16).padStart(32, '0');
const event = (stage, fields = {}) => ({ trace: id(1), host: 'browser', stage, ...fields });

test('explanations distinguish incomplete transport, scheduler decisions and a stale widget', () => {
  for (const [stage, advice] of [
    ['ignored', /policy/], ['queued', /admission/], ['discarded', /suppressed/],
    ['interrupted', /newer/], ['stale', /generation/], ['rejected', /binding/],
    ['widget-stale', /callback/], ['skipped', /update result/],
  ]) {
    const book = root();
    book.append([event(stage)]);
    assert.match(book.call('explain_command').nextStep, advice);
  }
  const book = root();
  book.append([event('send'), event('widget-update', { generation: 4, instance: 8 }),
    event('projection', { revision: 3 }), event('wake')]);
  const render = book.call('explain_render');
  assert.equal(render.widget.revision, 3);
  assert.equal(render.widget.generation, 4);
  assert.match(render.draw, /No frame/);
  assert.equal(book.call('explain_command').acknowledgement, 'missing');
  assert.match(render.gaps.join(' '), /offline.*acknowledgement/);
  book.append([event('rejected', { result: 'gap' })]);
  assert.match(book.call('explain_command').nextStep, /fresh projection/);
});

test('server journal allowlists fields, history is bounded and a new generation retires the cursor', () => {
  const book = root();
  const project = (trace, generation) => {
    book.projection(trace, { generation, revision: 0 }, { rows: [] });
    book.append([event('projection', { trace })]);
  };
  project(id(1), 1);
  book.journal({ events: [
    { trace: id(1), stage: 'private', at: 0, fields: {} },
    { trace: id(1), stage: 'requested', at: 1, fields: { command: 'secret', operation: 'private', bytes: -1 } },
    { trace: id(2), stage: 'committed', at: 2, fields: {} },
  ] });
  assert.deepEqual(book.call('get_chain', { seq: 0 }).at(-1),
    { trace: id(1), stage: 'requested', at: 1, host: 'server' });
  assert.equal(book.call('explain_command').repository, 'unknown');
  book.call('show_entry', { seq: 0 });
  for (let i = 2; i <= 130; i++) book.append([event('send', { trace: id(i) })]);
  assert.equal(book.call('get_trace').total, 128);
  assert.equal(book.call('get_trace').dropped, 2);
  assert.deepEqual(book.call('get_state'), { generation: 1, revision: 0 });
  assert.throws(() => book.call('get_entry', { seq: 0 }), /expired/);
  assert.throws(() => book.call('disconnect'), /read-only/);
  project(id(131), 2);
  assert.equal(book.selected, undefined);
  assert.equal(book.call('get_trace').total, 1);
  assert.throws(() => book.call('get_trace', { trace: id(1) }), /expired/);
  book.close();
  assert.throws(() => book.call('get_state'), /Closed instance/);
});

test('two projections of one write show only observed revisions and independent certainty', () => {
  const book = root();
  const patch = { rows: [] };
  book.projection(id(1), { generation: 1, revision: 3, props: { unknown: true } }, patch);
  book.projection(id(1), { generation: 1, revision: 4, props: { unknown: false } }, patch, true);
  book.append([event('handler', { action: 'Ship' }), event('projection', { revision: 3 }), event('ack')]);
  book.journal({ events: [{ trace: id(1), stage: 'committed', at: 4 }] });
  assert.equal(book.call('get_state').revision, 3);
  assert.equal(book.call('explain_command').repository, 'committed');
  assert.equal(book.call('explain_command').certainty, 'unknown');
  assert.match(book.call('explain_command').nextStep, /receipt/);
  book.append([event('projection', { revision: 4 })]);
  assert.equal(book.call('explain_command').acknowledgement, 'missing');
  book.append([event('ack')]);
  assert.equal(book.call('get_state').revision, 4);
  assert.equal(book.call('explain_command').certainty, 'settled');
  book.call('show_entry', { seq: 0 });
  book.projection(id(2), { generation: 1, revision: 0 }, patch, false, true);
  book.append([event('projection', { trace: id(2), revision: 0 })]);
  assert.equal(book.selected, undefined);
  assert.throws(() => book.call('get_entry', { seq: 0 }), /expired/);
  assert.equal(book.call('get_state').revision, 0);
});

test('a permission rejection does not establish a repository result', () => {
  const book = root();
  book.append([event('send')]);
  book.journal({ events: [{ trace: id(1), stage: 'rejected', at: 0 }] });
  assert.equal(book.call('explain_command').repository, 'unknown');
  assert.equal(book.call('explain_command').decision, 'rejected');
  book.journal({ events: ['handler', 'rejected'].map((stage, at) => ({ stage, at, trace: id(1) })) });
  assert.equal(book.call('explain_command').repository, 'rejected');
});

test('byte and entry budgets preserve absolute cursors and one detached paused frame', () => {
  const book = ordersBook({ live: true, sources: {}, capacity: 4, maxBytes: 720, notify() {},
    preview() { assert.fail('Expired copy cannot authorize an export'); } });
  book.append([event('send')]);
  book.call('show_entry', { seq: 0 });
  for (let n = 2; n < 800; n++) {
    book.append([event('send', { trace: id(n), generation: 1, revision: n })]);
    const window = book.call('get_trace');
    assert.ok(window.bytes <= window.maxBytes && window.total <= window.capacity);
  }
  const window = book.call('get_trace');
  assert.equal(window.nextSeq, 799);
  assert.equal(window.earliest, window.items.at(-1).seq);
  assert.ok(window.earliest > 795 && window.pinnedBytes > 0);
  const gap = book.call('get_trace', { startSeq: 0 });
  assert.equal(gap.evicted, true);
  assert.deepEqual(gap.items, []);
  assert.equal(gap.next, window.earliest);
  const page = book.call('get_trace', { startSeq: gap.next, limit: 1 });
  assert.equal(page.evicted, false);
  assert.equal(page.items[0].seq, window.earliest);
  assert.equal(page.next, window.earliest + 1);
  assert.equal(book.selected.seq, 0);
  assert.throws(() => book.call('get_entry', { seq: 0 }), new RegExp('Earliest available #' + window.earliest));
  assert.throws(() => book.call('export_regression'), /expired/);
  book.append([event('ack')]);
  assert.throws(() => book.call('export_regression'), /expired/);
  book.call('resume');
  assert.equal(book.call('get_trace').pinnedBytes, 0);
  book.projection(id(802), { revision: 1 }, { rows: Array(200).fill({ status: 'ready' }) });
  assert.equal(book.call('get_trace').queuedBytes, 0);
  assert.equal(book.call('get_trace').oversized, 1);
  const tiny = ordersBook({ live: true, sources: {}, maxBytes: 1, notify() {} });
  tiny.append([event('send')]);
  assert.equal(tiny.call('get_trace').bytes, 0);
  assert.equal(tiny.call('get_trace').earliest, 1);
  assert.equal(tiny.call('get_trace').oversized, 1);
});

test('checked-in exports replay in fresh offline processes without a live command driver', async () => {
  const { spawnSync } = await import('node:child_process');
  for (const [name, loss] of [['warehouse', 'WarehouseReply'], ['browser', 'BrowserReply'], ['http', 'HttpReply']]) {
    const child = spawnSync(process.execPath, ['tools/devtools/replay-orders.mjs', 'tools/devtools/fixtures/' + name + '.json'],
      { encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    const result = JSON.parse(child.stdout);
    assert.equal(result.scenario.loss, loss);
    assert.equal(result.draft, 'Ilya');
    assert.equal(result.applied, 'Anna');
    assert.equal(result.writes, 1);
    assert.equal(result.executions, 1);
    assert.equal(result.effects, 0);
    assert.equal(result.status, 'shipped');
  }
});

test('the offline oracle detects a duplicate with identical HTML and rejects unsafe or incomplete histories', async () => {
  const { readFileSync } = await import('node:fs');
  const { replay, fakeRepository } = await import('../orders-offline.mjs');
  const load = name => JSON.parse(readFileSync(new URL('../fixtures/' + name + '.json', import.meta.url)));
  const one = fakeRepository('Анна', ['ShipOrder']);
  const two = fakeRepository('Анна', ['ShipOrder', 'ShipOrder']);
  assert.match(one.html, /1042/);
  assert.equal(one.html, two.html);
  assert.equal(two.executions, 2);
  assert.throws(() => replay(load('warehouse'), (query, commands) => fakeRepository(query, [...commands, 'ShipOrder'])),
    /Repository expected one shipment execution, observed duplicate/);
  for (const [name, change, reason] of [
    ['warehouse', f => f.deliveries.find(e => e.type === 'Projected').generation++, /Projected expected ordered current generation/],
    ['browser', f => f.sources.handlers[0].message = 'Renamed', /DraftChanged expected generated bind/],
    ['http', f => f.checkpoint.schema++, /compatible checkpoint/],
    ['browser', f => f.server = f.server.filter(e => e.stage !== 'result'), /ShipOrder expected one admitted run/],
    ['warehouse', f => f.deliveries.pop(), /confirmed projection/],
    ['http', f => f.deliveries.find(e => e.type === 'Checked').operation = 'different', /public delivery data/],
    ['http', f => f.browser.find(e => e.stage === 'resolved').runId++, /matching completion/],
    ['warehouse', f => f.server.find(e => e.stage === 'started').eventId++, /original sender/],
    ['browser', f => { f.server.push({ ...f.server.at(-1), command: 'ShipOrder', stage: 'committed' }); f.scenario.writes++; },
      /one repository transition/],
    ['warehouse', f => f.server.find(e => e.stage === 'result').generation = 900, /live run lineage/],
    ['browser', f => f.server.find(e => e.stage === 'committed').runId = 7878, /live run lineage/],
    ['warehouse', f => f.server.find(e => e.stage === 'projection').generation = 55, /live run lineage/],
    ['warehouse', f => f.server.find(e => e.stage === 'projection').revision = f.deliveries.at(-1).revision, /live run lineage/],
    ['warehouse', f => f.server.find(e => e.stage === 'admitted').eventId++, /live run lineage/],
    ['warehouse', f => f.deliveries.at(-1).props.total = 1000, /projected rows/],
    ['browser', f => f.deliveries.at(-1).props.total = 1000, /projected rows/],
    ['warehouse', f => f.deliveries.find(e => e.type === 'Projected').props.shipped++, /projected rows/],
    ['warehouse', f => f.checkpoint.props.shipped++, /idle demo projection/],
    ['browser', f => f.resources = f.resources.filter(e => !e.stage.startsWith('source-')), /ordered disconnect/],
    ['http', f => f.browser.find(e => e.stage === 'lost').runId++, /matching HTTP loss/],
    ['http', f => f.browser.find(e => e.stage === 'send').runId++, /HTTP run lineage/],
    ['http', f => f.server.find(e => e.stage === 'receipt').command = 'ShipOrder', /matching HTTP service/],
    ['warehouse', f => f.expect.writes = 2, /independent shipment assertions/],
    ['browser', f => f.scenario.private = 'private-sentinel', /public fixture fields/],
    ['http', f => f.checkpoint.draft = 'private-sentinel', /compatible checkpoint/],
    ['http', f => f.deliveries[0].type = 'private-sentinel', /Delivery expected/],
    ['browser', f => f.resources.at(-1).stage = 'widget-private-sentinel', /resource intent/],
    ['browser', f => f.signals[0].value = false, /matching lifecycle decision/],
    ['browser', f => f.resources = f.resources.filter(e => e.stage !== 'widget-update'), /one summary update/],
  ]) {
    const fixture = load(name);
    change(fixture);
    assert.throws(() => replay(fixture), error => {
      assert.match(error.message, /^Orders(Client|Page)\/OrdersTable\[main\] #\d+ \w+ expected .*, observed /);
      assert.match(error.message, reason);
      assert.doesNotMatch(error.message, /private-sentinel/);
      return true;
    });
  }
});

test('oversized middle entries retire the entire prefix and advertise an absolute recovery cursor', () => {
  const book = ordersBook({ live: true, sources: {}, maxBytes: 1200, notify() {} });
  for (const n of [1, 2, 3]) book.append([event('send', { trace: id(n) })]);
  assert.equal(book.call('get_trace').total, 3);
  book.journal({ events: Array.from({ length: 20 }, (_, at) => ({ trace: id(2), stage: 'started', at })) });
  const gap = book.call('get_trace', { startSeq: 1 });
  assert.equal(gap.evicted, true);
  assert.equal(gap.next, 2);
  assert.equal(gap.earliest, 2);
  assert.deepEqual(gap.items, []);
  assert.deepEqual(book.call('get_trace', { startSeq: 2 }).items.map(e => e.seq), [2]);
  assert.equal(book.call('get_trace').oversized, 1);
});

test('missing server prefixes block only the affected interaction', () => {
  const book = root();
  for (const n of [1, 2]) book.append([event('handler', { trace: id(n), action: 'Ship' })]);
  const server = (n, stage) => ({ trace: id(n), stage, at: 1, fields: { command: 'ShipOrder' } });
  book.journal({ dropped: 145, events: [server(1, 'started'), server(2, 'receive'), server(2, 'started')] });
  assert.ok(book.call('get_trace', { seq: 0 }).gaps.includes('Earlier records evicted'));
  assert.ok(!book.call('get_trace', { seq: 1 }).gaps.includes('Earlier records evicted'));
});

test('a later safe idle checkpoint supersedes a refused private candidate', async () => {
  const { recording } = await import('../public/orders-fixture.mjs');
  const tape = recording(false, {});
  const model = { applied: '', phase: { _tag: 'Idle' }, count: 6, revision: 0 };
  const draft = (seq, draft) => tape.capture(id(seq), { seq, name: 'DraftChanged', model: { ...model, filters: { draft } } });
  const ship = seq => tape.capture(id(seq), { seq, name: 'Ship', msg: { _0: '1042' },
    model: { ...model, filters: { draft: '' }, phase: { _tag: 'Writing', _0: {} } } });
  draft(1, 'private-sentinel');
  ship(2);
  assert.throws(() => tape.preview({ tag: 'Ship', trace: id(2) }), /safe fixture replacement/);
  draft(3, '');
  ship(4);
  assert.throws(() => tape.preview({ tag: 'Ship', trace: id(4) }), /Missing application receipt/);
});

test('a late journal snapshot cannot confirm a receipt from admission or a different run', () => {
  const book = root();
  book.projection(id(1), { generation: 1, revision: 4, props: { unknown: false } }, { rows: [] }, true);
  book.append([event('handler', { action: 'Ship' }), event('projection', { revision: 4 }), event('ack')]);
  const certify = records => {
    book.journal({ events: records.map(([stage, fields], at) => ({ stage, fields, at, trace: id(1) })) });
    return book.call('explain_command').certainty;
  };
  const lookup = { command: 'Receipt', requestId: 3, runId: 3, generation: 1 };
  const opened = [['committed', { command: 'ShipOrder' }], ['receive', lookup], ['requested', lookup]];
  assert.equal(certify(opened), 'settled');
  const started = [...opened, ['admitted', lookup], ['started', lookup]];
  const projection = ['projection', { ...lookup, revision: 4 }];
  assert.equal(certify([...started, ['result', { ...lookup, runId: 2 }], projection]), 'settled');
  assert.equal(certify([...started, ['result', lookup]]), 'settled');
  assert.equal(certify([...started, ['result', lookup], projection]), 'receipt confirmed');
});
