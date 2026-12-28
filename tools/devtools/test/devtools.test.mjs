import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { listen } from '../server.mjs';
import { open } from './browser.mjs';

async function dev(t) {
  const child = spawn('flick', ['dev', '--project', 'tools/devtools', '--offline', '--', '--allow-dispatch'],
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
    const match = log.match(/Counter devtools (http:\/\/127\.0\.0\.1:\d+\/) \(dispatch on\)/);
    if (match) return match[1];
  }
  throw new Error(log);
}

function client(url) {
  let seq = 0;
  const post = (body, headers) => fetch(url + 'mcp', {
    method: 'POST', headers: {
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers,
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
  assert.equal((await rpc('tools/list')).tools.length, 13);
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
