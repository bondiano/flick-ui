import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { open } from '../../../../tools/devtools/test/browser.mjs';

export async function installRecorder(page) {
  const source = await readFile(new URL('../../js/trace.mjs', import.meta.url), 'utf8');
  await page.addInitScript({ content: source.replace('export function createTrace', 'function createTrace') +
    '\nwindow.ordersTrace = createTrace();' });
}

// Inject an application-owned recorder before the client imports. The normal
// release has no collector, inspection endpoint or instrumentation dependency.
async function instrument(t, server, path, goal) {
  const events = [];
  const ready = Promise.withResolvers();
  const url = await server(t, {
    env: { FLICK_ORDERS_TRACE: '1' },
    trace(batch) {
      assert.equal(batch.dropped, 0);
      events.push(...batch.events);
      if (goal(events)) ready.resolve();
    },
  });
  const page = await open(t, 'about:blank');
  await installRecorder(page);
  await page.goto(url + path);
  return { page, events, ready: ready.promise };
}

const stages = list => list.map(e => e.stage);
const secret = /Анна|Илья|["/:#]1042["/]|orders-private-operation:|loopback|orders_void|private-cookie|@example/;
function inspect(t, client, server, id) {
  assert.match(id, /^[a-f0-9]{32}$/);
  assert.doesNotMatch(JSON.stringify({ client, server }), secret);
  const local = client.events.filter(e => e.trace === id);
  const remote = server.filter(e => e.trace === id);
  for (const [host, events] of [['browser', local], ['server', remote]]) {
    assert.ok(events.length > 0);
    assert.ok(events.every(e => e.host === host && Number.isFinite(e.at)));
    t.diagnostic(host + ' · ' + stages(events).join(' → '));
  }
  return { local, remote };
}

export function traceCases(server) {
  test('trace: no evidence of a write from a missing lookup, a rejection or an unauthorized call', { timeout: 10000 }, async t => {
    const events = [], observed = Promise.withResolvers();
    const url = await server(t, {
      env: { FLICK_ORDERS_TRACE: '1' },
      trace(batch) {
        events.push(...batch.events);
        if (events.some(e => e.stage === 'rejected' && e.trace === 'd'.repeat(32))) observed.resolve();
      },
    });
    const post = async (label, operation, origin = url) => {
      const result = await fetch(url + '/orders/1042/' + operation, {
        method: 'POST', body: 'Илья', headers: {
          origin, 'X-Orders-Demo': '1', 'X-Orders-Version': '1',
          'X-Orders-Operation': 'orders-private-operation:1042',
          'X-Orders-Trace': label.repeat(32),
        },
      });
      return result.status;
    };
    assert.equal(await post('a', 'receipt'), 404);
    assert.equal(await post('b', 'ship'), 422);
    assert.equal(await post('c', 'receipt'), 422);
    assert.equal(await post('d', 'receipt', 'https://wrong.invalid'), 403);
    await observed.promise;
    const steps = label => stages(events.filter(e => e.trace === label.repeat(32)));
    assert.deepEqual(steps('a'), ['receive', 'authorized', 'handler', 'missing']);
    assert.deepEqual(steps('b'), ['receive', 'authorized', 'handler', 'rejected']);
    assert.deepEqual(steps('c'), ['receive', 'authorized', 'handler', 'rejected']);
    assert.deepEqual(steps('d'), ['receive', 'rejected']);
    assert.doesNotMatch(JSON.stringify(events), secret);
  });

  test('trace: lost HTTP reply keeps a committed server fact and a separate receipt', { timeout: 30000 }, async t => {
    const { page, events, ready } = await instrument(t, server, '/', es => es.some(e => e.stage === 'receipt'));
    await page.locator('tbody tr').nth(5).waitFor();
    const input = page.getByRole('textbox', { name: 'Поиск заказов' });
    await input.fill('Анна');
    await input.press('Enter');
    await page.getByText('Таблица обновлена. Строк — 1').waitFor();
    let interaction, operation;
    await page.route('**/orders/1042/ship', async route => {
      const headers = route.request().headers();
      interaction = headers['x-orders-trace'];
      operation = headers['x-orders-operation'];
      await route.fetch();
      await route.abort();
    });
    await page.locator('[data-ship="1042"]').click();
    await page.getByText(/Статус отправки неизвестен/).waitFor();
    await input.fill('Илья');
    await page.locator('#retry').click();
    await page.locator('tbody').getByText('Отправлен').waitFor();
    await ready;
    const client = await page.evaluate(() => ordersTrace.snapshot());
    assert.ok(operation && interaction && operation !== interaction);
    assert.ok(!JSON.stringify({ client, events }).includes(operation));
    const { local, remote } = inspect(t, client, events, interaction);
    assert.equal(remote.filter(e => e.stage === 'committed').length, 1);
    assert.equal(remote.filter(e => e.stage === 'receipt').length, 1);
    assert.ok(stages(local).includes('unknown'));
    const service = local.find(e => e.command === 'ShipOrder' && e.stage === 'service');
    assert.equal(service.policy, 'Exhaust');
    assert.ok(service.line > 0 && service.runLine > 0);
    assert.equal(await input.inputValue(), 'Илья');
  });

  test('trace: live action correlates server admission, application commit, DOM and observed frame', { timeout: 30000 }, async t => {
    const { page, events, ready } = await instrument(t, server, '/live.html',
      es => es.some(e => e.stage === 'committed') && es.filter(e => e.stage === 'send').length === 3);
    await page.locator('[data-revision="0"]').waitFor();
    const input = page.getByRole('textbox', { name: 'Поиск заказов' });
    await input.fill('Анна');
    for (const rev of [1, 2]) {
      await input.press('Enter');
      await page.locator('[data-revision="' + rev + '"]').waitFor();
    }
    await page.locator('[data-ship="1042"]').click();
    await page.locator('[data-revision="3"]').waitFor();
    await ready;
    const interaction = events.find(e => e.stage === 'committed').trace;
    await page.waitForFunction(id => {
      const events = ordersTrace.snapshot().events.filter(e => e.trace === id);
      const after = events.findLastIndex(e => e.stage === 'dom');
      return after > events.findIndex(e => e.stage === 'receive') &&
        events.slice(after).some(e => e.stage === 'frame');
    }, interaction);
    const client = await page.evaluate(() => ordersTrace.snapshot());
    const { local, remote } = inspect(t, client, events, interaction);
    assert.equal(new Set(events.filter(e => e.stage === 'admitted').map(e => e.trace)).size, 3);
    assert.deepEqual(stages(remote), ['receive', 'authorized', 'requested', 'admitted',
      'started', 'committed', 'result', 'projection', 'send']);
    const bindings = local.filter(e => e.stage === 'binding');
    assert.equal(bindings.length, 1);
    assert.ok(bindings[0].queueMs >= 0);
    assert.deepEqual(remote.filter(e => ['authorized', 'admitted', 'result'].includes(e.stage))
      .map(e => e.fields.sources), [1, 0, 1]);
    const start = remote.find(e => e.stage === 'started').fields;
    assert.ok(start.requestId >= 0 && start.runId >= 0 && start.queueMs >= 0);
    assert.deepEqual([start.policy, start.command, start.eventId], ['Exhaust', 'ShipOrder', 3]);
    const delivery = local.find(e => e.stage === 'receive');
    assert.equal(delivery.bytes, remote.at(-1).fields.bytes);
    assert.ok(delivery.revision === 3 && delivery.generation === start.generation);
    const committed = stages(local).lastIndexOf('dom');
    assert.ok(committed > stages(local).indexOf('receive'));
    assert.ok(stages(local).indexOf('ack') > committed);
    assert.ok(stages(local).lastIndexOf('frame') > committed);
    assert.equal(client.metrics.sources, 1);
    assert.equal(client.metrics.widgets, 1);
    const closed = await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pagehide'));
      return ordersTrace.snapshot();
    });
    assert.equal(closed.metrics.sources, 0);
    assert.equal(closed.metrics.widgets, 0);
  });
}
