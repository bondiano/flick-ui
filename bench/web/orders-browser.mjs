import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { scale } from './orders-scale.mjs';

const recorder = readFileSync(new URL('../../packages/ui-web/js/trace.mjs', import.meta.url), 'utf8')
  .replace('export function createTrace', 'function createTrace');
const keys = ['1042', '1041', '1040', '1039', '1038', '1037'];

async function interact({ action, value, expected }) {
  const selector = 'tbody tr';
  const rows = () => [...document.querySelectorAll(selector)];
  const before = rows();
  const field = document.querySelector('input[type=search],input[type=text],input:not([type])');
  const start = performance.now();
  if (action === 'draft') {
    field.focus();
    field.value = value;
    field.dispatchEvent(new InputEvent('input', { bubbles: true }));
  } else if (action === 'ship') {
    const button = document.querySelector('[data-ship="1042"]');
    button.click();
    button.click();
  } else if (action === 'search') field.form.requestSubmit();
  else document.querySelector('#' + action).click();
  const ready = () => {
    if (action === 'draft') return field.value === value && field.selectionStart === value.length;
    return rows().map(node => node.dataset.uiKey).join() === expected.join() &&
      (action !== 'ship' || rows()[0].querySelector('.shipped'));
  };
  if (!ready()) await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { observer.disconnect(); reject(Error('timeout ' + action)); }, 10000);
    const observer = new MutationObserver(() => {
      if (!ready()) return;
      clearTimeout(timer);
      observer.disconnect();
      resolve();
    });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  });
  const commitMs = performance.now() - start;
  await new Promise(requestAnimationFrame);
  const frameMs = performance.now() - start;
  const after = rows();
  if (action === 'draft' && (document.activeElement !== field || field.selectionEnd !== value.length)) {
    throw Error('draft caret lost');
  }
  return { action, commitMs, frameMs, retained: after.filter(row => before.includes(row)).length,
    replaced: before.filter(row => !row.isConnected).length };
}

// A fresh tab after the write sees the same table as the incremental patch.
async function compareMount(context, page, url, rows) {
  const second = await context.newPage();
  second.setDefaultTimeout(10000);
  const frames = [];
  second.on('websocket', socket => socket.on('framereceived', ({ payload }) => frames.push(payload)));
  await second.addInitScript(() => {
    const observer = new MutationObserver(() => {
      if (!document.querySelector('[data-revision="0"]')) return;
      window.firstRowsMs = performance.now();
      observer.disconnect();
    });
    observer.observe(document, { subtree: true, childList: true, attributes: true });
  });
  await second.goto(url + '/live.html');
  await second.locator('[data-revision="0"]').waitFor();
  const full = JSON.parse(frames[0]);
  assert.equal('base' in full, false);
  assert.equal(full.rows.length, 6);
  assert.equal(full.rows[0].status, 'shipped');
  const table = tab => tab.locator('table').evaluate(node => node.outerHTML);
  assert.equal(await table(second), await table(page));
  const navigationToRowsMs = await second.evaluate(() => window.firstRowsMs);
  assert.ok(Number.isFinite(navigationToRowsMs));
  const tabs = [page, second];
  for (const tab of tabs) await tab.evaluate(() => { window.stable = document.querySelectorAll('tbody tr')[1]; });
  const start = performance.now();
  const result = await fetch(url + '/api/orders/reorder', { method: 'POST', headers: { origin: url } });
  assert.equal(result.status, 204);
  await Promise.all(tabs.map((tab, i) => tab.locator('[data-revision="' + [4, 1][i] + '"]').waitFor()));
  const fixtureToObservationMs = performance.now() - start;
  assert.deepEqual(await rows.evaluateAll(rr => rr.map(row => row.dataset.uiKey)), ['1037', ...keys.slice(0, 5)]);
  for (const tab of tabs) assert.ok(await tab.evaluate(() => stable === document.querySelectorAll('tbody tr')[2]));
  assert.equal(await table(second), await table(page));
  await second.close();
  await page.bringToFront();
  return { fixtureToObservationMs, navigationToRowsMs, fullBytes: Buffer.byteLength(frames[0]) };
}

async function editWhileBusy(page, run, rows, requests, received, events, smoke) {
  // Switch exactly one normal search to the fixture's real delayed worker.
  await page.evaluate(async () => {
    const Wire = await import('/Orders/Wire.js');
    const Table = await import('/Orders/Table.js');
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function(raw) {
      const event = Wire.read_event(raw).value;
      if (event?.binding === 'search') {
        WebSocket.prototype.send = send;
        return send.call(this, Wire.envelope({ ...event, input: Table.SlowSearch('Илья') }));
      }
      return send.call(this, raw);
    };
  });
  await run('draft', null, 'Илья');
  const startSearch = requests();
  await page.evaluate(() => document.querySelector('form').requestSubmit());
  // The smoke case checks correctness even when CI stalls for the entire
  // delay. Only a measured sample needs evidence that work overlapped.
  if (!smoke) {
    await journal(() => events.some(e => e.stage === 'started' && e.fields.eventId === 4));
  }
  for (const draft of ['Илья1', 'Илья12', 'Илья123']) {
    const row = await run('draft', null, draft);
    if (!smoke) {
      row.action = 'busyDraft';
      assert.equal(received.length, 5, 'delayed search ended during measurement');
    }
  }
  await page.locator('[data-revision="5"]').waitFor();
  assert.equal(requests(), startSearch + 1);
  assert.deepEqual(await rows.evaluateAll(rr => rr.map(row => row.dataset.uiKey)), ['1041']);
  assert.equal(await page.getByRole('textbox').inputValue(), 'Илья123');
}

async function journal(ready) {
  const deadline = performance.now() + 10000;
  while (!ready()) {
    if (performance.now() > deadline) throw Error('timeout waiting for server evidence');
    await sleep(20);
  }
}

export async function screen(browser, server, mode, sample, counts, smoke) {
  const { url, events } = server;
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [], sent = [], received = [], posts = [], bodySizes = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', r => { if (r.method() === 'POST') posts.push(new URL(r.url()).pathname); });
  page.on('response', r => {
    if (!r.ok()) errors.push(r.status());
    if (r.request().method() === 'POST') bodySizes.push(r.body().then(b => b.length));
  });
  page.on('websocket', socket => {
    socket.on('framesent', ({ payload }) => sent.push(payload));
    socket.on('framereceived', ({ payload }) => received.push(payload));
  });
  if (sample) await page.addInitScript({ content: recorder + '\nwindow.ordersTrace = createTrace({sample:' + sample + '});' });
  const live = mode !== 'http';
  const paged = mode === 'page';
  const initial = paged ? keys.slice(0, 2) : keys;
  let push;
  try {
    await page.goto(url + (live ? '/live.html' : '/'));
    const rows = page.locator('tbody tr');
    await rows.nth(initial.length - 1).waitFor();
    assert.deepEqual(await rows.evaluateAll(rr => rr.map(row => row.dataset.uiKey)), initial);
    const actions = [];
    async function run(action, expected, value) {
      const row = await page.evaluate(interact, { action, value, expected });
      actions.push(row);
      return row;
    }
    const requests = () => posts.length + sent.filter(s => s.includes('"eventId"')).length;
    if (paged) {
      await run('next', keys.slice(2, 4));
      await run('prev', initial);
      assert.equal(await page.locator('#current').textContent(), '1 / 3');
    } else {
      const before = requests();
      for (const draft of ['А', 'Ан', 'Анн', 'Анна']) await run('draft', null, draft);
      assert.equal(requests(), before, 'network on draft');
      await run('search', ['1042']);
      await run('draft', null, '');
      await run('search', keys);
      const ship = await run('ship', keys);
      assert.equal(ship.retained, live ? 6 : 0);
      assert.deepEqual(await rows.evaluateAll(rr => rr.map(row => row.querySelector('.badge').textContent)),
        ['Отправлен', 'Ожидает оплаты', 'Отправлен', 'К отправке', 'Ожидает оплаты', 'К отправке']);
      assert.equal(await rows.locator('.shipped').count(), 2);
      if (live) {
        const last = JSON.parse(received.at(-1));
        assert.deepEqual([last.revision, last.base, last.rows.length, last.rows[0].status], [3, 2, 1, 'shipped']);
        assert.equal(sent.filter(s => s.includes('ship:1042')).length, 1);
        if (sample === 1) {
          push = await compareMount(context, page, url, rows);
          await editWhileBusy(page, run, rows, requests, received, events, smoke);
        }
      } else assert.equal(posts.filter(p => p.endsWith('/ship')).length, 1);
    }
    const scales = [];
    for (const count of counts) scales.push(await page.evaluate(scale, count));
    const trace = await page.evaluate(() => {
      const active = window.ordersTrace?.snapshot();
      dispatchEvent(new PageTransitionEvent('pagehide'));
      dispatchEvent(new PageTransitionEvent('pagehide'));
      const closed = window.ordersTrace?.snapshot();
      return active && { events: active.events, active: active.metrics, closed: closed.metrics, dropped: active.dropped };
    });
    let joined;
    if (trace) {
      assert.equal(trace.dropped, 0);
      for (const k of ['sources', 'widgets', 'observers']) assert.equal(trace.closed[k], 0);
      if (live && sample === 1) assert.deepEqual([trace.active.sources, trace.active.widgets], [1, 1]);
      if (!paged) {
        const id = trace.events.find(e => e.stage === 'handler' && e.action === 'Ship')?.trace;
        if (sample === 1) assert.ok(id, 'observable Ship handler');
        if (id) {
          const terminal = live ? 'send' : 'result';
          await journal(() => events.some(e => e.trace === id && e.stage === terminal));
          const chain = events.filter(e => e.trace === id);
          for (const stage of [live ? 'started' : 'handler', 'committed', 'result']) {
            const observed = chain.filter(e => e.stage === stage);
            assert.equal(observed.length, 1, 'one ' + stage + ' for shipment');
            assert.equal(observed[0].fields.command, 'ShipOrder');
          }
          if (live) assert.equal(chain.filter(e => e.stage === 'projection').length, 1);
          assert.equal(events.filter(e => e.stage === 'committed').length, 1);
          const client = trace.events.filter(e => e.trace === id);
          assert.ok(client.some(e => e.stage === 'receive'));
          joined = { browser: client.map(({ stage, at, durationMs, queueMs }) => ({ stage, at, durationMs, queueMs })),
            server: chain.map(({ stage, at, fields }) => ({ stage, at, queueMs: fields.queueMs })) };
        }
      }
    }
    const httpBytes = await Promise.all(bodySizes);
    assert.deepEqual(errors, []);
    return { mode, sample, actions, scales, push, httpBytes, liveBytes: received.map(s => Buffer.byteLength(s)),
      transfer: await page.evaluate(() => performance.getEntriesByType('resource').filter(r => r.initiatorType === 'fetch')
        .map(r => ({ encodedBody: r.encodedBodySize, transfer: r.transferSize }))),
      active: trace?.active, closed: trace?.closed, joined };
  } finally { await page.context().close(); }
}
