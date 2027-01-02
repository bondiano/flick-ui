import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { open } from '../../../../tools/devtools/test/browser.mjs';

const at = (page, revision) => page.locator('[data-server][data-revision="' + revision + '"]').waitFor();
const keys = page => page.locator('tbody tr').evaluateAll(rows => rows.map(row => row.dataset.uiKey));
const input = page => page.getByRole('textbox');
const summary = page => page.locator('[data-summary]').innerText();
const restricted = /restricted-amount-1042|Морозова|orders-private-operation:|12 480|18 900|ship:1042/;

async function session(t, url, grant, revoked = false) {
  const expectedHttpErrors = revoked ? [[403, url + '/orders/live/access']] : [];
  const page = await open(t, 'about:blank', { expectedHttpErrors });
  await page.context().addCookies([{ name: 'orders_scope', value: grant, url, httpOnly: true }]);
  const frames = [], diagnostics = [];
  page.on('websocket', socket => socket.on('framereceived', ({ payload }) => frames.push(payload)));
  page.on('console', message => diagnostics.push(message.text()));
  await page.addInitScript(() => {
    window.WebSocket = class extends WebSocket {
      send(raw) {
        if (window.hold && raw.startsWith('{"ack"')) return;
        super.send(raw);
      }
    };
  });
  await page.goto(url + '/live.html');
  await at(page, 0);
  return { page, frames, diagnostics };
}

async function fixture(t, server) {
  const editor = crypto.randomUUID(), reader = crypto.randomUUID();
  const observations = [];
  const url = await server(t, {
    env: { FLICK_ORDERS_EDITOR: editor, FLICK_ORDERS_READER: reader, FLICK_ORDERS_PAGE_SIZE: '2',
      FLICK_ORDERS_FIXTURES: '1', FLICK_ORDERS_TRACE: '1' },
    trace: batch => observations.push(...batch.events),
  });
  const post = (name, token = editor) => fetch(url + '/api/orders/' + name, {
    method: 'POST', headers: { origin: url, cookie: 'orders_scope=' + token },
  });
  async function change(name) { assert.equal((await post(name)).status, 204, name); }
  async function measure() { return (await post('measure')).json(); }
  return { editor, reader, url, observations, post, change, measure };
}

async function refuse(url, token) {
  const headers = { origin: url, cookie: 'orders_scope=' + token };
  const path = url + '/orders/live';
  const probe = await fetch(path + '/access', { method: 'POST', headers });
  assert.equal(probe.status, 403);
  const denied = new WebSocket(path.replace('http:', 'ws:'), { headers });
  const messages = [];
  denied.onmessage = ({ data }) => messages.push(data);
  const error = once(denied, 'error');
  denied.onopen = () => denied.close();
  await error;
  assert.deepEqual(messages, []);
  assert.doesNotMatch(await probe.text(), restricted);
}

export function sharingCases(server) {
  test('sharing: private drafts, filter, counts, actions and receipts converge on scoped updates', { timeout: 30000 }, async t => {
    const { editor, reader, url, observations, post, change, measure } = await fixture(t, server);
    await refuse(url, crypto.randomUUID());
    assert.equal((await post('received', reader)).status, 403);
    assert.equal((await post('measure', reader)).status, 403);
    assert.equal((await fetch(url + '/orders/search', { method: 'POST', headers: { origin: url, 'x-orders-demo': '1' } })).status, 404);
    const writer = await session(t, url, editor);
    const restrictedPeer = await session(t, url, reader);
    const a = writer.page, b = restrictedPeer.page;
    assert.equal(await summary(a), 'Отправлено: 1 из 6');
    assert.equal(await summary(b), 'Отправлено: 1 из 5');
    assert.equal(await b.locator('#receive-order').isDisabled(), true);
    assert.equal(await b.locator('[data-ship]').count(), 0);
    assert.deepEqual(await b.locator('tbody td:nth-child(3)').allTextContents(), ['—', '—']);
    await input(a).fill('Анна');
    await input(a).press('Enter');
    await at(a, 1);
    await input(a).fill('черновик');
    await input(b).fill('не отправлять');
    await input(b).evaluate(node => node.setSelectionRange(2, 6));
    const selected = await input(b).elementHandle();
    await change('update');
    await at(a, 2);
    await at(b, 1);
    assert.match(await a.locator('tbody').innerText(), /restricted-amount-1042/);
    await change('reorder');
    await at(a, 3);
    await at(b, 2);
    assert.deepEqual(await keys(a), ['1042']);
    assert.deepEqual(await keys(b), ['1037', '1042']);
    await change('remove');
    await at(a, 4);
    await at(b, 3);
    assert.deepEqual(await keys(b), ['1042', '1041']);
    await a.getByRole('button', { name: 'Отправить заказ 1042' }).click();
    await at(a, 5);
    await at(b, 4);
    assert.equal(await summary(a), 'Отправлено: 1 из 1');
    assert.equal(await summary(b), 'Отправлено: 2 из 4');
    assert.equal(await input(a).inputValue(), 'черновик');
    assert.deepEqual(await selected.evaluate(node => [
      node.isConnected, document.activeElement === node, node.value, node.selectionStart, node.selectionEnd,
    ]), [true, true, 'не отправлять', 2, 6]);
    assert.equal(JSON.parse(writer.frames.at(-1)).props.settled, '1042');
    assert.ok(restrictedPeer.frames.every(raw => JSON.parse(raw).props.settled === ''));
    assert.doesNotMatch([...restrictedPeer.frames, ...restrictedPeer.diagnostics,
      await b.locator('body').innerText(), JSON.stringify(observations)].join(' '), restricted);
    const stats = await measure();
    assert.deepEqual(stats.feed, { starts: 1, stops: 0, listeners: 2, version: 4, fanout: 7 });
    assert.equal(stats.peaks.length, 2);
    assert.ok(stats.peaks.every(p => p.bytes > 0 && p.bytes <= 32768 && p.frames <= 2));
    t.diagnostic(JSON.stringify(stats));
  });

  test('sharing: revoke a stalled reader with a queued patch and reject its resume', { timeout: 30000 }, async t => {
    const { editor, reader, url, change, measure } = await fixture(t, server);
    const { page: a } = await session(t, url, editor);
    const { page: b, frames } = await session(t, url, reader, true);
    await input(b).fill('мой текст');
    await b.evaluate(() => { window.hold = true; });
    await change('update');
    await at(b, 1);
    await at(a, 1);
    await change('reorder');
    await at(a, 2);
    const stats = await measure();
    assert.deepEqual(stats.peaks.map(p => p.frames).sort(), [1, 2]);
    assert.equal(stats.peaks.find(p => p.frames === 2).lag, 2);
    t.diagnostic(JSON.stringify(stats));
    await change('revoke');
    await change('remove');
    await at(a, 3);
    await b.locator('[data-connection][data-state=expired]').waitFor();
    assert.equal(frames.length, 2);
    assert.doesNotMatch(frames.join(' '), restricted);
    assert.equal(await b.locator('tbody tr, [data-ship], [data-revision], #trace li').count(), 0);
    assert.equal(await summary(b), 'Отправлено: 0 из 0');
    assert.equal(await input(b).inputValue(), 'мой текст');
    await refuse(url, reader);
    const final = await measure();
    assert.deepEqual([final.peers, final.feed.listeners, final.peaks.length, final.feed.starts], [1, 1, 1, 1]);
    assert.equal(await summary(a), 'Отправлено: 1 из 5');
  });
}
