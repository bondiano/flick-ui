import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { listen } from '../server.mjs';
import { open } from './browser.mjs';

async function dev(t, flag = '--allow-dispatch') {
  const child = spawn('flick', ['dev', '--project', 'tools/devtools', '--offline', '--', flag],
    { env: { ...process.env, FLICK_UI_PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const exit = once(child, 'exit');
  t.after(async () => {
    child.kill('SIGINT');
    await exit;
  });
  let log = '';
  child.stderr.on('data', chunk => { log += chunk; });
  for await (const chunk of child.stdout) {
    log += chunk;
    const match = log.match(/Counter devtools (http:\/\/127\.0\.0\.1:\d+\/) \(dispatch (?:on|off)\)/);
    if (match) return match[1];
  }
  throw new Error(log);
}

function client(url, pair) {
  let seq = 0;
  const post = (body, headers) => fetch(url + 'mcp', {
    method: 'POST', headers: {
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(pair && { 'X-Flick-Inspect': pair }), ...headers,
    }, body: JSON.stringify({ jsonrpc: '2.0', ...body }),
  });
  async function rpc(method, params) {
    const id = seq++;
    const response = await post({ id, method, params });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.jsonrpc, '2.0');
    assert.equal(result.id, id);
    if (result.error) throw new Error(result.error.message);
    return result.result;
  }
  async function call(name, args) {
    const result = await rpc('tools/call', { name, arguments: args });
    const text = result.content[0].text;
    if (result.isError) throw new Error(text);
    return JSON.parse(text);
  }
  async function attach() {
    for (let attempt = 0; attempt < 100; attempt++) {
      const sessions = await call('list_sessions');
      if (sessions.length) {
        const [{ session, root }] = sessions;
        assert.equal(root, 'counter');
        return (name, args) => call(name, { session, ...args });
      }
      await delay(25);
    }
    assert.fail('No session');
  }
  return { post, rpc, attach, call };
}

const increment = { message: { _tag: 'Increment' } };

test('stateless MCP rejects Origin, validates arguments and disables dispatch by default', async t => {
  const server = await listen();
  t.after(() => server.close());
  assert.equal(server.address().address, '127.0.0.1');
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  const { post, rpc, attach, call } = client(url);
  for (const Origin of ['https://example.com', url.slice(0, -1), 'null', '']) {
    assert.equal((await post({ id: 1, method: 'ping' }, { Origin })).status, 403);
  }
  assert.equal((await fetch(url + 'mcp')).status, 405);
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {},
    clientInfo: { name: 'test', version: '1' } });
  assert.equal(init.protocolVersion, '2025-06-18');
  assert.deepEqual(init.capabilities, { tools: {} });
  assert.equal((await post({ method: 'notifications/initialized' })).status, 202);
  assert.deepEqual((await rpc('tools/list')).tools.map(tool => tool.name).sort(), [
    'list_sessions', 'list_instances', 'list_entries', 'count_entries', 'get_entry', 'get_chain', 'get_state',
    'diff_state', 'show_entry', 'resume', 'message_schema', 'wait_commands', 'dispatch',
    'export_regression', 'get_trace', 'explain_render', 'explain_command', 'get_network_patches', 'get_performance',
    'simulate_latency', 'simulate_loss', 'disconnect',
  ].sort());
  assert.deepEqual(await call('list_sessions'), []);
  const page = await open(t, url);
  const tool = await attach();
  await assert.rejects(tool('dispatch', increment), /Dispatch disabled/);
  await assert.rejects(tool('get_entry', { seq: '0' }), /invalid arguments/);
  await assert.rejects(tool('wait_commands', { since: -1, timeout: 25 }), /Timed out/);
  assert.equal(await tool('count_entries'), 0);
  assert.equal(await page.locator('#status').innerText(), 'Live');
});

test('flick dev shares the live log, inert replay, causal chain and dispatch with MCP', { timeout: 90000 }, async t => {
  const url = await dev(t);
  const page = await open(t, url);
  const tool = await client(url).attach();
  assert.deepEqual(await tool('list_instances'), ['Counter']);
  assert.deepEqual(await tool('get_state'), { model: { count: 0, saved: 0 }, props: {}, stores: {} });
  const schema = await tool('message_schema', { path: 'Counter' });
  assert.deepEqual(schema.oneOf.map(c => c.properties._tag.const), ['Increment', 'Saved']);
  assert.equal(schema.oneOf[1].properties._0.type, 'integer');
  await assert.rejects(tool('dispatch', { message: { _tag: 'Saved', _0: 'invalid' } }), /schema/);
  await assert.rejects(tool('dispatch', { message: { _tag: 'Increment', extra: 1 } }), /schema/);
  const click = page.getByRole('button', { name: 'Increment', exact: true });
  const count = () => page.locator('[data-ui-root]').evaluate(node => node.firstChild.firstChild.data);
  const waiting = tool('wait_commands', { since: -1 });
  await click.click();
  const [first] = await waiting;
  assert.equal(first.status, 'completed');
  assert.deepEqual(first.command, { name: 'Save', count: 1 });
  await click.click();
  assert.equal(await count(), '2');
  const rows = await tool('list_entries');
  assert.deepEqual(rows.map(row => row.tag), ['Increment', 'Saved', 'Increment', 'Saved']);
  assert.ok(rows.every(row => !('model' in row)));
  assert.equal(await tool('count_entries', { path: 'Counter', tag: 'Increment' }), 2);
  assert.deepEqual((await tool('get_chain', { seq: 1 })).map(e => e.seq), [0, 1]);
  assert.equal((await tool('get_entry', { seq: 0 })).runs[0].result, 1);
  assert.deepEqual((await tool('get_state', { seq: 0 })).model, { count: 1, saved: 0 });
  assert.deepEqual(await tool('diff_state', { seq: 0 }), [{ path: ['model', 'count'], before: 0, after: 1 }]);
  await page.locator('#tag').fill('Increment');
  assert.equal(await page.locator('#log button').count(), 2);
  await page.locator('#log button').first().click();
  assert.equal(await count(), '1');
  assert.match(await page.locator('#state').innerText(), /"saved": 0/);
  await page.locator('#resume').click();
  assert.equal(await count(), '2');
  await tool('show_entry', { seq: 1 });
  await click.click();
  assert.equal(await count(), '1');
  assert.equal(await tool('count_entries'), 4);
  assert.deepEqual(await tool('dispatch', increment), { held: true });
  assert.match(await page.locator('#status').innerText(), /2 held/);
  await tool('resume');
  assert.equal(await count(), '4');
  assert.equal(await tool('count_entries'), 8);
  assert.deepEqual(await tool('dispatch', increment), { held: false });
  assert.deepEqual((await tool('get_state')).model, { count: 5, saved: 5 });
  assert.equal(await count(), '5');
});

test('child paths lift dispatch and project props and store reads across lifetimes', async t => {
  const server = await listen({ allowDispatch: true });
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  const page = await open(t, url + '?workspace');
  const { call } = client(url);
  let sessions = [];
  for (let i = 0; i < 100 && sessions.length !== 2; i++) {
    sessions = await call('list_sessions');
    if (sessions.length !== 2) await delay(25);
  }
  assert.equal(sessions.length, 2);
  const { session } = sessions.find(item => item.root === 'workspace');
  const tool = (name, args) => call(name, { session, ...args });
  const left = 'Workspace/Counter[left]';
  const right = 'Workspace/Counter[right]';
  await page.selectOption('#root', 'workspace');
  const toggle = page.getByText('Toggle right counter');
  await toggle.click();
  const initial = { model: { count: 0, saved: 0 }, props: { label: 'right' }, stores: { total: 0 } };
  assert.deepEqual(await tool('diff_state', { seq: 0, path: right }), [{ path: [], after: initial }]);
  assert.deepEqual(await tool('list_instances'), ['Workspace', left, right]);
  await page.selectOption('#instance', right);
  await tool('dispatch', { path: right, ...increment });
  assert.equal(await page.locator('#log button').count(), 2);
  assert.deepEqual((await tool('get_state', { path: left })).model, { count: 0, saved: 0 });
  assert.deepEqual(await tool('get_state', { path: right, seq: 1 }),
    { ...initial, model: { count: 1, saved: 0 }, stores: { total: 1 } });
  assert.deepEqual(await tool('diff_state', { path: left, seq: 1 }),
    [{ path: ['stores', 'total'], before: 0, after: 1 }]);
  await toggle.click();
  assert.deepEqual(await tool('list_instances'), ['Workspace', left]);
  const [removed] = await tool('diff_state', { seq: 3, path: right });
  assert.equal(removed.before.model.saved, 1);
  assert.equal('after' in removed, false);
  await assert.rejects(tool('dispatch', { path: right, ...increment }), /Unknown instance/);
  await tool('show_entry', { seq: 1 });
  assert.equal(await page.locator('[data-ui-root=workspace] button').count(), 3);
  await tool('resume');
  assert.equal(await page.locator('[data-ui-root=workspace] button').count(), 2);
  assert.equal(await call('count_entries', { session: sessions.find(s => s.root === 'counter').session }), 0);
});

test('editor and review paths follow typed owners through moves, replay and replacement',
  { timeout: 90000 }, async t => {
    const server = await listen({ allowDispatch: true });
    t.after(() => server.close());
    const url = 'http://127.0.0.1:' + server.address().port + '/';
    const page = await open(t, url + '?editors');
    const { call } = client(url);
    const sessions = await waitFor(() => call('list_sessions'), list => list.some(s => s.root === 'editors'));
    const { session } = sessions.find(s => s.root === 'editors');
    const tool = (name, args) => call(name, { session, ...args });
    const a = 'Orders/Editor[A]';
    const b = 'Orders/Editor[B]';
    const review = 'Orders/Review[A]';
    const dispatch = (path, tag) => tool('dispatch', { path, message: { _tag: tag } });
    await page.selectOption('#root', 'editors');
    assert.deepEqual(await tool('list_instances'), ['Orders', a, b]);
    const original = await tool('get_state', { path: a });
    assert.deepEqual(original, { model: { generation: 0 }, props: {}, stores: {} });
    const field = page.getByRole('textbox', { name: 'Order A' });
    await field.fill('Private draft');
    await dispatch('Orders', 'Reverse');
    assert.deepEqual(await tool('list_instances'), ['Orders', b, a]);
    assert.deepEqual(await tool('get_state', { path: a }), original);
    await page.selectOption('#instance', a);
    assert.match(await page.locator('#log button').innerText(), /^#0\s+Orders\/Editor\[A\] \/ Change$/);
    await assert.rejects(dispatch(a, 'Confirm'), /schema/);
    await field.press('Enter');
    assert.deepEqual(await tool('list_instances'), ['Orders', b, a, review]);
    await dispatch(review, 'Details');
    await dispatch(review, 'Confirm');
    const rows = await tool('list_entries');
    assert.deepEqual(rows.map(row => [row.path, row.tag]), [
      [a, 'Change'], ['Orders', 'Reverse'], [a, 'Submit'], [review, 'Details'], [review, 'Confirm'],
    ]);
    assert.deepEqual(rows.map(row => row.message), rows.map(row => ({ _tag: row.tag })));
    assert.deepEqual(await tool('list_instances', { seq: 2 }), ['Orders', b, a, review]);
    await assert.rejects(dispatch(review, 'Confirm'), /Unknown instance/);
    await dispatch('Orders', 'Toggle');
    await assert.rejects(dispatch(a, 'Clear'), /Unknown instance/);
    await dispatch('Orders', 'Toggle');
    const fresh = await tool('get_state', { path: a });
    assert.ok(fresh.model.generation > original.model.generation);
    assert.equal(await field.inputValue(), '');
  });

test('a late command result queues behind earlier inputs without restarting the run', async t => {
  const server = await listen();
  t.after(() => server.close());
  const page = await open(t, 'http://127.0.0.1:' + server.address().port + '/');
  const result = await page.evaluate(async () => {
    const { inspectRoot } = await import('/public/session.mjs');
    const { project } = await import('/dist/Ui/Web.js');
    const counter = await import('/dist/Counter.js');
    const container = document.createElement('div');
    document.body.append(container);
    const pending = Promise.withResolvers();
    let starts = 0;
    const root = inspectRoot(container, counter.app, {
      project, validate: counter.validate, codec: counter.messages,
      run() { starts++; return pending.promise; },
    });
    container.querySelector('button').click();
    root.call('show_entry', { seq: 0 });
    root.send(counter.Saved(9), 'store');
    const settled = root.call('wait_commands', { since: -1 });
    pending.resolve(counter.Saved(1));
    await settled;
    const held = root.pending;
    const paused = root.call('get_state').model;
    root.call('resume');
    const live = root.call('get_state').model;
    const sources = root.call('list_entries').map(entry => entry.source.type);
    const chain = root.call('get_chain', { seq: 2 }).map(entry => entry.seq);
    root.close();
    return { starts, held, paused, live, sources, chain };
  });
  assert.deepEqual(result, {
    starts: 1, held: 2, paused: { count: 1, saved: 0 }, live: { count: 1, saved: 1 },
    sources: ['handler', 'store', 'command'], chain: [0, 2],
  });
});

async function waitFor(read, accept) {
  for (let i = 0; i < 100; i++) {
    const value = await read();
    if (accept(value)) return value;
    await delay(35);
  }
  assert.fail('Expected inspection evidence did not arrive');
}

async function pairPage(url, page, root) {
  const grant = await page.locator('#pairing-code').inputValue();
  const api = client(url, grant);
  const sessions = await waitFor(() => api.call('list_sessions'), list => list.some(s => s.root === root));
  const [{ session }] = sessions.filter(s => s.root === root);
  const call = (name, args) => api.call(name, { session, ...args });
  return { call, session, grant, api };
}

test('flick dev pairs Orders HTTP and live independently, diagnoses a lost write and a keyed reorder',
  { timeout: 90000 }, async t => {
    const url = await dev(t, '--allow-faults');
    const page = await open(t, url + 'orders-http.html');
    await page.locator('tbody tr').nth(5).waitFor();
    const http = await pairPage(url, page, 'orders-http');
    assert.deepEqual(await client(url).call('list_sessions'), []);
    await assert.rejects(http.call('dispatch', increment), /Dispatch disabled/);
    await assert.rejects(http.call('get_trace', { limit: 33 }), /invalid arguments/);
    await assert.rejects(http.call('simulate_latency', { ms: -1 }), /invalid arguments/);
    await page.locator('#pick').click();
    await page.locator('[data-ship="1042"]').click();
    assert.match(await page.locator('#picked-source').innerText(), /OrdersTable.*server.*row-1.*Orders.TableView:31/);
    assert.equal(await page.locator('tr[data-inspected] [data-ship="1042"]').count(), 1);
    assert.equal(await page.locator('tbody tr').count(), 6);
    await http.call('resume');
    await page.locator('#lose').check();
    await page.locator('[data-ship="1042"]').click();
    await page.locator('#notice').filter({ hasText: 'Статус отправки неизвестен' }).waitFor();
    const log = await waitFor(() => http.call('get_trace'), log => log.items.some(e => e.tag === 'Ship'));
    const ship = log.items.find(e => e.tag === 'Ship');
    const { trace, seq } = ship;
    assert.equal(ship.key, 'row-1');
    const facts = await waitFor(() => http.call('explain_command', { trace }), c => c.repository === 'committed');
    assert.equal(facts.response, 'lost');
    await assert.rejects(http.call('export_regression', { seq }), /Missing application receipt/);
    assert.equal(facts.certainty, 'unknown');
    assert.match(facts.nextStep, /receipt/);
    const chain = await http.call('get_chain', { seq });
    assert.ok(chain.some(e => e.stage === 'started' && e.command === 'ShipOrder' && e.policy === 'Exhaust' && e.line > 0));
    assert.ok(chain.some(e => e.stage === 'committed' && e.host === 'server'));
    assert.doesNotMatch(JSON.stringify({ facts, chain }), /Анна|Илья|1042|private|operation|cookie|file:|flick-peer/);
    assert.ok(!JSON.stringify(chain).includes(http.grant));
    const first = await http.call('get_trace', { trace, limit: 1 });
    const second = await http.call('get_trace', { trace, cursor: first.next, limit: 1 });
    assert.equal(first.next, 1);
    assert.deepEqual([...first.items, ...second.items], chain.slice(0, 2));
    await page.locator('#interactions button').filter({ hasText: 'Ship ·' }).first().click();
    await page.locator('#inspection-tool').selectOption('explain_command');
    assert.deepEqual(JSON.parse(await page.locator('#inspection-evidence').innerText()), await http.call('explain_command'));
    assert.match(await page.locator('#interaction-source').innerText(), /Orders.TableView:31/);
    assert.equal(await page.locator('tr[data-inspected] [data-ship="1042"]').count(), 1);
    await assert.rejects(http.call('simulate_loss'), /read-only/);
    const snapshot = await http.call('get_state');
    await page.locator('#retry').click();
    await page.locator('tbody').getByText('Отправлен', { exact: true }).first().waitFor();
    await waitFor(() => http.call('get_chain', { seq }), events => events.some(e => e.stage === 'receipt'));
    assert.deepEqual(await http.call('get_state'), snapshot);
    await http.call('resume');
    await waitFor(() => http.call('get_state'), state => state.rows?.some(r => r.key === 'row-1' && r.status === 'shipped'));

    const exported = await waitFor(() => http.call('export_regression', { seq }).catch(() => undefined), Boolean);
    assert.equal(exported.scenario.loss, 'HttpReply');
    assert.equal(exported.expect.writes, 1);
    assert.equal(exported.deliveries.find(d => d.type === 'Checked').operation, exported.deliveries[0].operation);
    const livePage = await open(t, url + 'orders.html');
    await livePage.locator('[data-revision="0"]').waitFor();
    const live = await pairPage(url, livePage, 'orders-live');
    assert.deepEqual(await live.api.call('list_sessions'), [{ session: live.session, root: 'orders-live' }]);
    await assert.rejects(http.api.call('get_trace', { session: live.session }), /Unknown session/);
    await assert.rejects(live.api.call('get_trace', { session: http.session }), /Unknown session/);
    const input = livePage.getByRole('textbox', { name: 'Поиск заказов' });
    await input.fill('Анна');
    const typing = await waitFor(() => live.call('get_trace'), log => log.items.some(e => e.tag === 'DraftChanged'));
    const edit = typing.items.find(e => e.tag === 'DraftChanged');
    const editTrace = await live.call('get_trace', { trace: edit.trace });
    const filters = await readFile(new URL('../../../packages/ui-web/examples/orders/src/Orders/Filters.fl',
      import.meta.url), 'utf8');
    const binding = filters.split('\n').findIndex(line => line.trim() === 'bind = draft');
    assert.ok(binding >= 0);
    assert.equal(editTrace.source.line, binding + 1);
    assert.equal(editTrace.source.binding, 'bind = draft');
    assert.doesNotMatch(JSON.stringify(editTrace), /Анна/);
    await input.fill('');
    for (const rev of [1, 2]) {
      await input.press('Enter');
      await livePage.locator('[data-revision="' + rev + '"]').waitFor();
    }
    const searches = (await live.call('get_trace', { limit: 32 })).items.filter(e => e.tag === 'Search');
    assert.equal(searches.length, 2);
    assert.notEqual(searches[0].trace, searches[1].trace);
    const search = await live.call('explain_command', { seq: searches[0].seq });
    assert.equal(search.target, 'Apply → orders.search');
    const stable = await livePage.locator('tr[data-ui-key="1041"]').elementHandle();
    const skipped = await live.call('explain_render', { seq: searches[0].seq });
    assert.ok(skipped.items.some(row => row.kind === 'skip' && row.key === 'row-2'));
    assert.match(skipped.view, /Ordinary full view/);
    assert.equal(skipped.staticHeader, 'retained');
    assert.ok(await stable.evaluate(node => node === document.querySelector('tr[data-ui-key="1041"]')));
    const compare = await live.call('diff_state', { seq: searches[0].seq, from: searches[1].seq });
    assert.ok(compare.some(item => item.key === 'revision' && item.before === 1 && item.after === 2));
    assert.equal((await live.call('simulate_latency', { ms: 250 })).latencyMs, 250);
    await livePage.locator('#reorder').click();
    await livePage.locator('tbody tr:first-child[data-ui-key="1037"]').waitFor();
    const moved = await waitFor(() => live.call('get_trace'), list => list.items.some(item => item.revision === 3));
    const reorder = moved.items.find(item => item.revision === 3);
    const changes = await live.call('get_network_patches', { seq: reorder.seq, limit: 32 });
    assert.ok(changes.items.some(e => e.kind === 'move' && e.from === 5 && e.to === 0));
    await live.call('show_entry', { seq: reorder.seq });
    assert.equal(await livePage.locator('tr[data-inspected][data-ui-key="1037"]').count(), 1);
    assert.match(await livePage.locator('#interaction-source').innerText(), /Orders.TableView:38/);
    const perf = await live.call('get_performance', { seq: searches[0].seq, limit: 32 });
    assert.ok(perf.items.some(e => e.bytes > 0));
    assert.ok(perf.items.some(e => e.queueMs >= 0));
    assert.ok(perf.items.some(e => e.stage === 'frame' && e.durationMs >= 0));
    await live.call('resume');
    await live.call('simulate_latency', { ms: 0 });
    await livePage.locator('#lose-external').check();
    await livePage.locator('[data-ship="1042"]').click();
    await livePage.locator('#sync').waitFor();
    const writes = await waitFor(() => live.call('list_entries', { tag: 'Ship' }), rows => rows.length > 0);
    const inspect = () => live.call('explain_command', { seq: writes[0].seq });
    const unresolved = await waitFor(inspect, result => result.repository === 'committed' && result.certainty === 'unknown');
    assert.equal(unresolved.acknowledgement, 'sent');
    await assert.rejects(live.call('export_regression', { seq: writes[0].seq }), /Missing application receipt/);
    assert.match(unresolved.nextStep, /receipt/);
    await livePage.locator('#sync').click();
    await waitFor(inspect, result => result.certainty === 'receipt confirmed');
    const warehouse = await live.call('export_regression', { seq: writes[0].seq });
    assert.equal(warehouse.scenario.loss, 'WarehouseReply');
    assert.equal(warehouse.deliveries.filter(e => e.type === 'Reconcile').length, 1);
    assert.equal(warehouse.scenario.writes, 1);
    assert.equal((await live.call('simulate_loss')).lossArmed, true);
    await input.press('Enter');
    await waitFor(() => live.call('list_entries'), items => items.some(item => item.tag === 'resumed'));
    assert.equal((await live.call('disconnect')).disconnected, true);
    await livePage.evaluate(() => window.dispatchEvent(new Event('online')));
    const suppressed = await waitFor(() => live.call('list_entries', { tag: 'Suppressed' }), list => list.length);
    const signal = await live.call('explain_render', { seq: suppressed.at(-1).seq });
    assert.equal(signal.lifecycle.origin, 'online');
    assert.ok(signal.lifecycle.ticket > 0);
    await livePage.evaluate(() => {
      dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
    const edges = await waitFor(() => live.call('list_entries', { tag: 'Visible' }), rows => rows.length);
    assert.ok((await live.call('get_chain', { seq: edges.at(-1).seq }))
      .some(e => e.stage === 'lifecycle' && e.action === 'Resumed' && e.origin === 'pageshow'));
    await livePage.evaluate(() => ordersTrace.revoked());
    await waitFor(() => live.api.call('list_sessions'), list => !list.length);
    await assert.rejects(live.call('get_trace'), /Unknown session/);
    await page.close();
    await waitFor(() => http.api.call('list_sessions'), list => !list.length);
    await assert.rejects(http.call('get_trace'), /Unknown session/);
  });

test('Orders pairing expires without reattachment and dispatch cannot enable network faults', async t => {
  const server = await listen({ sessionTTL: 1500, allowDispatch: true });
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  const page = await open(t, url + 'orders-http.html');
  const { call, api } = await pairPage(url, page, 'orders-http');
  assert.equal(await page.locator('#laboratory').isVisible(), false);
  for (const [tool, args] of [['simulate_loss'], ['simulate_latency', { ms: 200 }], ['disconnect']]) {
    await assert.rejects(call(tool, args), /Faults disabled/);
  }
  assert.equal((await fetch(url + '__orders/journal')).status, 403);
  await page.getByText('Inspection closed.', { exact: false }).waitFor();
  assert.deepEqual(await api.call('list_sessions'), []);
  await assert.rejects(call('get_state'), /Unknown session/);
  assert.equal(await page.locator('#pairing-code').count(), 0);
  assert.equal(await page.locator('tbody tr').count(), 6);
});

test('Orders labs do not recover a previous ledger or attach another origin to a peer', async t => {
  const server = await listen();
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  const page = await open(t, url + 'orders-http.html');
  await page.locator('[data-ship="1042"]').waitFor();
  await page.locator('#lose').check();
  await page.getByRole('textbox', { name: 'Поиск заказов' }).fill('temporary private edit');
  await page.locator('[data-ship="1042"]').click();
  await page.locator('#notice').filter({ hasText: 'Статус отправки неизвестен' }).waitFor();
  assert.equal(await page.evaluate(() => sessionStorage.getItem('orders.pending.v1')), null);
  const { call } = await pairPage(url, page, 'orders-http');
  const [ship] = await waitFor(() => call('list_entries', { tag: 'Ship' }), rows => rows.length > 0);
  await assert.rejects(call('export_regression', { seq: ship.seq }), error => {
    assert.match(error.message, /safe fixture replacement/);
    assert.doesNotMatch(error.message, /temporary private edit/);
    return true;
  });
  assert.equal(await page.evaluate(() => !!ordersPending.getItem('orders.pending.v1')), true);
  const requests = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/orders/')) requests.push(new URL(request.url()).pathname);
  });
  await page.reload();
  await page.locator('[data-ship="1042"]').waitFor();
  assert.equal(await page.getByRole('textbox', { name: 'Поиск заказов' }).inputValue(), '');
  assert.deepEqual(requests, ['/orders/search']);
  assert.equal((await fetch(url + '__orders/journal', { headers: { 'X-Flick-Peer': crypto.randomUUID() } })).status, 403);
  assert.equal((await fetch(url + 'orders.html', { headers: { origin: 'https://other.invalid' } })).status, 403);
});

test('concurrent requests cannot overbook the eight isolated Orders hosts', async t => {
  const server = await listen();
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const responses = await Promise.all(Array.from({ length: 10 }, () => fetch(origin + '/orders.html')));
  assert.equal(responses.filter(reply => reply.status === 200).length, 8);
  assert.equal(responses.filter(reply => reply.status === 429).length, 2);
  for (const response of responses.filter(reply => reply.ok)) {
    const key = (await response.text()).match(/name="flick-peer" content="([^"]+)"/)[1];
    const headers = { origin, 'X-Flick-Peer': key };
    assert.equal((await fetch(origin + '/api/orders/reorder', { method: 'POST', headers })).status, 403);
    assert.equal((await fetch(origin + '/__orders/close', { method: 'POST', headers })).status, 204);
    assert.equal((await fetch(origin + '/__orders/journal', { headers })).status, 403);
  }
});

test('export after eviction keeps absolute delivery positions and a lost confirmed projection', { timeout: 90000 }, async t => {
  const server = await listen({ allowFaults: true });
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  const page = await open(t, url + 'orders.html');
  await page.locator('[data-ship="1042"]').waitFor();
  const live = await pairPage(url, page, 'orders-live');
  const input = page.getByRole('textbox', { name: 'Поиск заказов' });
  await input.evaluate(node => {
    for (let i = 0; i < 145; i++) {
      node.value = 'private-sentinel-' + i;
      node.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
  await input.fill('Анна');
  await input.press('Enter');
  await page.locator('tbody tr:nth-child(2)').waitFor({ state: 'detached' });
  await live.call('simulate_loss');
  await input.evaluate(node => {
    document.querySelector('[data-ship="1042"]').click();
    dispatchEvent(new Event('online'));
    node.value = 'Илья';
    node.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.locator('tbody .shipped').waitFor();
  const window = await waitFor(() => live.call('get_trace'), log => log.items.some(row => row.tag === 'Ship'));
  const { seq } = window.items.find(row => row.tag === 'Ship');
  assert.ok(window.earliest > 0 && seq > 128);
  const gap = await live.call('get_trace', { startSeq: 0 });
  assert.equal(gap.evicted, true);
  assert.ok(gap.next > 0);
  await assert.rejects(live.call('get_trace', { startSeq: 0, seq }), /absolute startSeq/);
  const fixture = await waitFor(() => live.call('export_regression', { seq }).catch(() => undefined), Boolean);
  assert.equal(fixture.scenario.loss, 'BrowserReply');
  assert.ok(fixture.resources.some(e => e.stage === 'lifecycle' && e.origin === 'online'));
  assert.ok(fixture.resources.some(e => e.stage === 'source-close'));
  assert.equal(fixture.scenario.applied, 'Anna');
  assert.equal(fixture.scenario.draft, 'Ilya');
  assert.ok(fixture.checkpoint.seq > 140);
  assert.equal(fixture.deliveries[0].seq, fixture.checkpoint.seq + 1);
  assert.equal(fixture.deliveries.filter(d => d.type === 'Disconnected').length, 1);
  assert.equal(fixture.deliveries.filter(d => d.type === 'Reconcile').length, 0);
  assert.doesNotMatch(JSON.stringify(fixture), /private-sentinel|Анна|Илья|cookie|file:|flick-peer|bearer/i);
  assert.ok(!JSON.stringify(fixture).includes(live.grant));
  await assert.rejects(client(url).call('export_regression', { session: live.session, seq }), /Unknown session/);
  await assert.rejects(live.call('export_regression', { seq, path: 'output' }), /invalid arguments/);
  await live.call('show_entry', { seq });
  await page.locator('#regression summary').click();
  await page.locator('#regression-preview').filter({ hasText: 'BrowserReply' }).waitFor();
  assert.deepEqual(JSON.parse(await page.locator('#regression-preview').innerText()), fixture);
  const download = page.waitForEvent('download');
  await page.locator('#regression-download').click();
  const saved = await download;
  assert.equal(saved.suggestedFilename(), 'orders-regression.json');
  const content = await (await saved.createReadStream()).toArray();
  assert.deepEqual(JSON.parse(Buffer.concat(content)), fixture);
  const snapshot = await live.call('get_state');
  const before = await live.call('count_entries');
  // A second tab on the same ledger can search while the first inspector
  // exports its pinned selection. Its replies must not enter this trace.
  const [other, exported] = await Promise.all([
    page.evaluate(async () => {
      const Wire = await import('/Orders/Wire.js');
      const Table = await import('/Orders/Table.js');
      const { action, candidate } = await import('/live-protocol.mjs');
      const tab = crypto.randomUUID();
      const peer = ordersTrace.openSocket(new URL('/orders/live', location.href.replace('http:', 'ws:')));
      let frame;
      try {
        return await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(Error('Second subscriber timed out')), 5000);
          peer.onopen = () => peer.send(Wire.hello({ key: 'main', tab, epoch: '', generation: 0, revision: -1 }));
          peer.onmessage = event => {
            try {
              const { frame: next } = candidate(Wire, event.data, tab, frame, !!frame);
              peer.send(Wire.ack(next.revision));
              if (frame) {
                clearTimeout(timer);
                resolve({ revision: next.revision, rows: next.rows.map(row => row.status) });
              } else {
                frame = next;
                peer.send(action(Wire, frame, 1, Table.Search('Илья')));
              }
            } catch (error) { reject(error); }
          };
        });
      } finally { peer.close(); }
    }),
    live.call('export_regression'),
  ]);
  assert.deepEqual(other, { revision: 1, rows: ['pending'] });
  assert.deepEqual(exported, fixture);
  assert.equal(await live.call('count_entries'), before);
  assert.deepEqual(await live.call('get_state'), snapshot);
  await input.fill('');
  await input.press('Enter');
  await page.locator('tbody tr').nth(5).waitFor();
  assert.deepEqual(await live.call('get_state'), snapshot);
  assert.deepEqual(await live.call('export_regression'), fixture);
  await live.call('resume');
  await waitFor(() => live.call('get_state'), state => state.props.total === 6);
});
