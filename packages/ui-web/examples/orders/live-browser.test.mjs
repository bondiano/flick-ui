import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open } from '../../../../tools/devtools/test/browser.mjs';

const at = (page, revision) => page.locator('[data-server="main"][data-revision="' + revision + '"]').waitFor();
const inputOf = page => page.getByRole('textbox', { name: 'Поиск заказов' });
const ship = page => page.getByRole('button', { name: 'Отправить заказ 1042' });
const connected = page => page.locator('[data-connection][data-online]').waitFor();

async function browser(t, url, init) {
  const page = await open(t, 'about:blank');
  if (init) await page.addInitScript(init);
  const sent = [], received = [];
  page.on('websocket', ws => {
    ws.on('framesent', ({ payload }) => sent.push(payload));
    ws.on('framereceived', ({ payload }) => received.push(payload));
  });
  await page.goto(url + '/live.html');
  await at(page, 0);
  return { page, sent, received };
}

export function browserCases(server) {
  test('a one-row push retains other nodes, scroll, composition and the progress resource', { timeout: 30000 }, async t => {
    const url = await server(t);
    const { page, sent, received } = await browser(t, url);
    const other = await open(t, url + '/live.html');
    await at(other, 0);
    const input = inputOf(page);
    const field = await input.elementHandle();
    const progress = await page.getByRole('progressbar').elementHandle();
    assert.deepEqual(await progress.evaluate(node => [node.value, node.max]), [1, 6]);
    const stable = await page.locator('tbody tr[data-ui-key="1041"]').elementHandle();
    const offset = await page.locator('[data-server]').evaluate(node => {
      node.style.height = '180px';
      node.scrollTop = 90;
      return node.scrollTop;
    });
    assert.ok(offset > 0);
    const before = sent.length;
    await input.fill('Илья');
    await input.evaluate(node => {
      node.setSelectionRange(1, 3);
      node.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      node.form.requestSubmit();
    });
    assert.equal(sent.length, before);
    await ship(other).click();
    await at(page, 1);
    assert.deepEqual(await field.evaluate(node => [
      node.isConnected, document.activeElement === node, node.value, node.selectionStart, node.selectionEnd,
    ]), [true, true, 'Илья', 1, 3]);
    assert.deepEqual(await progress.evaluate(node => [node.isConnected, node.value, node.max,
      node.getAttribute('aria-valuetext')]), [true, 2, 6, 'Отправлено: 2 из 6']);
    assert.equal(await stable.evaluate(node => node === document.querySelector('tbody tr[data-ui-key="1041"]')), true);
    assert.equal(await page.locator('[data-server]').evaluate(node => node.scrollTop), offset);
    await input.evaluate(node => {
      node.form.requestSubmit();
      node.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    });
    assert.equal(await page.locator('#trace strong', { hasText: 'Search' }).count(), 0);
    const patch = JSON.parse(received.at(-1));
    assert.deepEqual([patch.base, patch.revision, patch.version, patch.widget], [0, 1, 1, 1]);
    assert.deepEqual(patch.rows.map(row => [row.id, row.status, row.binding]), [['1042', 'shipped', '']]);
    assert.deepEqual(patch.order, ['1042', '1041', '1040', '1039', '1038', '1037']);
    assert.doesNotMatch(received.at(-1), /Илья Соколов|<table|"html"/);
    assert.deepEqual(JSON.parse(sent.at(-1)), { ack: 1 });
    const http = await fetch(url + '/orders/1042/ship', {
      method: 'POST', headers: { Origin: url, 'X-Orders-Demo': '1',
        'X-Orders-Version': '1', 'X-Orders-Operation': 'relative-cost' },
    });
    assert.equal(http.status, 200);
    const html = await http.text();
    assert.equal(await page.locator('[data-server]').evaluate((node, source) => {
      const expected = document.createElement('template');
      expected.innerHTML = source;
      return node.firstElementChild.isEqualNode(expected.content.firstElementChild);
    }, html), true);
    const bytes = Buffer.byteLength(received.at(-1));
    t.diagnostic('One shipped order, UTF-8 bytes including live metadata and excluding HTTP headers. Live ' +
      bytes + ', HTTP ' + Buffer.byteLength(html));
    assert.ok(bytes < Buffer.byteLength(html));
  });

  test('paging and reconnect preserve exactly one input handler and acknowledge committed DOM', { timeout: 30000 }, async t => {
    const url = await server(t, { env: { FLICK_ORDERS_PAGE_SIZE: '2' } });
    const { page, sent } = await browser(t, url, () => {
      window.committed = [];
      window.WebSocket = class extends WebSocket {
        send(data) {
          if (data !== 'ping' && 'ack' in JSON.parse(data)) {
            const region = document.querySelector('[data-server]');
            window.committed.push([JSON.parse(data).ack, Number(region.dataset.revision),
              document.querySelector('#current').textContent, region.querySelector('tbody td')?.textContent]);
          }
          super.send(data);
        }
      };
    });
    const input = inputOf(page);
    const original = await input.elementHandle();
    assert.equal(await page.locator('tbody tr').count(), 2);
    await page.getByRole('button', { name: 'Вперёд' }).click();
    await at(page, 1);
    assert.equal(await page.locator('#current').innerText(), '2 / 3');
    await input.fill('Анна');
    for (let i = 1; i <= 2; i++) {
      await page.getByRole('button', { name: 'Отключиться' }).click();
      await page.getByRole('button', { name: 'Подключиться' }).click();
      await connected(page);
      assert.equal(await page.locator('#trace strong', { hasText: 'Resumed' }).count(), i);
      assert.equal(await page.locator('#current').innerText(), '2 / 3');
    }
    await input.press('Enter');
    await at(page, 2);
    assert.equal(await original.evaluate(node => node === document.activeElement), true);
    assert.deepEqual(await page.evaluate(() => committed), [
      [0, 0, '1 / 3', '#1042'], [1, 1, '2 / 3', '#1040'], [1, 1, '2 / 3', '#1040'],
      [1, 1, '2 / 3', '#1040'], [2, 2, '1 / 1', '#1042'],
    ]);
    const frames = sent.map(text => JSON.parse(text));
    assert.deepEqual(frames.filter(frame => frame.tab).map(frame => frame.revision), [-1, 1, 1]);
    assert.equal(frames.filter(frame => !frame.tab && !('ack' in frame)).length, 2);
    assert.equal(await page.locator('#trace strong', { hasText: 'Search' }).count(), 1);
  });

  test('resume during a slow search keeps the displayed rows, counts and page together', { timeout: 30000 }, async t => {
    const url = await server(t, { env: { FLICK_ORDERS_PAGE_SIZE: '2' } });
    const { page, received } = await browser(t, url, () => {
      window.committed = [];
      window.WebSocket = class extends WebSocket {
        send(data) {
          if (data.includes('"Search"')) {
            this.addEventListener('message', event => { if (event.data === 'pong') window.admitted = true; });
            super.send(data.replace('"Search"', '"SlowSearch"'));
            // A pong fences admission of the preceding read before disconnect.
            super.send('ping');
            return;
          }
          if (data !== 'ping' && JSON.parse(data).ack === 1) {
            const progress = document.querySelector('progress');
            const region = document.querySelector('[data-server]');
            window.committed.push([region.querySelector('tbody td').textContent,
              document.querySelector('#current').textContent, progress.value, progress.max, region.inert]);
          }
          super.send(data);
        }
      };
    });
    await page.locator('#next').click();
    await at(page, 1);
    await inputOf(page).fill('Анна');
    await inputOf(page).press('Enter');
    await page.waitForFunction(() => window.admitted);
    await page.locator('#toggle').click();
    await page.locator('#toggle').click();
    await at(page, 2);
    assert.ok(received.some(text => text.includes('"present":false')));
    assert.deepEqual(await page.evaluate(() => committed), [
      ['#1040', '2 / 3', 1, 6, false], ['#1040', '2 / 3', 1, 6, true],
    ]);
    assert.equal(await page.locator('#current').innerText(), '1 / 1');
    assert.equal(await page.locator('tbody td').first().textContent(), '#1042');
  });

  test('a synchronous pre-send loss permits a deliberate attempt after reconnect', { timeout: 30000 }, async t => {
    const { page, sent } = await browser(t, await server(t), () => {
      let once = true;
      window.WebSocket = class extends WebSocket {
        send(data) {
          if (once && data.includes('ShipAt')) {
            once = false;
            this.close();
            throw new DOMException('Connection closed before send', 'InvalidStateError');
          }
          super.send(data);
        }
      };
    });
    await ship(page).click();
    await page.getByText(/Запрос не ушёл/).waitFor();
    await page.locator('#trace strong', { hasText: 'Resumed' }).waitFor();
    assert.equal(sent.filter(text => text.includes('ShipAt')).length, 0);
    assert.equal(await ship(page).isEnabled(), true);
    await ship(page).click();
    await at(page, 1);
    assert.equal(sent.filter(text => text.includes('ShipAt')).length, 1);
    assert.equal(await page.locator('[data-summary]').innerText(), 'Отправлено: 2 из 6');
  });

  test('loss of a committed shipment frame resumes once with the draft and no second action', { timeout: 30000 }, async t => {
    const url = await server(t);
    const page = await open(t, 'about:blank');
    const sent = [];
    let dropped = false;
    await page.routeWebSocket('**/orders/live', client => {
      const host = client.connectToServer();
      client.onMessage(msg => { sent.push(msg); host.send(msg); });
      host.onMessage(async msg => {
        if (!dropped && JSON.parse(msg).props?.settled === '1042') {
          dropped = true;
          await host.close();
          await client.close();
        } else client.send(msg);
      });
    });
    await page.goto(url + '/live.html');
    await at(page, 0);
    const input = inputOf(page);
    await input.fill('Анна');
    await input.press('Enter');
    await at(page, 1);
    await ship(page).click();
    await input.fill('Илья');
    await at(page, 2);
    assert.ok(dropped);
    assert.equal(await input.inputValue(), 'Илья');
    assert.match(await page.locator('tbody').innerText(), /Анна Волкова[\s\S]*Отправлен/);
    assert.equal(await page.locator('[data-summary]').innerText(), 'Отправлено: 1 из 1');
    assert.equal(await page.locator('[data-server]').evaluate(node => node.inert), false);
    assert.equal(await page.locator('#trace strong', { hasText: 'Resumed' }).count(), 1);
    assert.equal(sent.filter(text => text.includes('ShipAt')).length, 1);
    assert.deepEqual(sent.map(msg => JSON.parse(msg)).filter(m => m.tab).map(m => m.revision), [-1, 1]);
  });

  test('a second loss during resume defers receipt lookup until the unknown result commits', { timeout: 30000 }, async t => {
    const url = await server(t);
    const page = await open(t, 'about:blank');
    const sent = [];
    const confirmed = Promise.withResolvers();
    let losses = 0;
    await page.routeWebSocket('**/orders/live', client => {
      const host = client.connectToServer();
      client.onMessage(msg => {
        const frame = JSON.parse(msg);
        sent.push(frame);
        host.send(msg);
        if (frame.ack === 2) confirmed.resolve();
      });
      host.onMessage(async msg => {
        // Lose the first unknown result and the first attempt at resuming it.
        if (losses < 2 && JSON.parse(msg).props.unknown) {
          losses++;
          await host.close();
          await client.close();
        } else client.send(msg);
      });
    });
    await page.goto(url + '/live.html');
    await at(page, 0);
    await page.locator('#lose-external').check();
    await ship(page).click();
    await inputOf(page).fill('Илья');
    await at(page, 2);
    await confirmed.promise;
    assert.equal(losses, 2);
    assert.deepEqual(sent.map(frame => frame.tab ? ['hello', frame.revision] : frame.input?._tag ?? frame), [
      ['hello', -1], { ack: 0 }, 'ShipAt', ['hello', 0], ['hello', 0], { ack: 1 }, 'Sync', { ack: 2 },
    ]);
    assert.equal(await inputOf(page).inputValue(), 'Илья');
    assert.equal(await page.locator('[data-server]').evaluate(node => node.inert), false);
    assert.match(await page.locator('tbody tr[data-ui-key="1042"]').innerText(), /Отправлен/);
    assert.equal(await page.locator('[data-summary]').innerText(), 'Отправлено: 2 из 6');
    assert.equal(await page.locator('#notice').innerText(), 'Заказ отправлен');
  });

  test('a new host epoch cannot acknowledge a still uncertain operation in the old one', { timeout: 30000 }, async t => {
    const options = {};
    const url = await server(t, options);
    const { page, sent } = await browser(t, url);
    await page.locator('#lose-external').check();
    await ship(page).click();
    await page.getByText('Исход отгрузки неизвестен', { exact: true }).waitFor();
    await inputOf(page).fill('Илья');
    await options.stop();
    const restarted = await server(t, { env: { FLICK_ORDERS_PORT: new URL(url).port } });
    assert.equal(restarted, url);
    await page.locator('#trace strong', { hasText: 'Remount' }).waitFor();
    await connected(page);
    assert.match(await page.locator('#notice').innerText(), /№1042.*оператора/);
    assert.equal(await page.locator('[data-server]').evaluate(node => node.inert), true);
    assert.equal(await inputOf(page).inputValue(), 'Илья');
    assert.equal(await page.locator('#sync').isHidden(), true);
    assert.equal(sent.filter(text => text.includes('ShipAt')).length, 1);
    assert.equal(sent.filter(text => text.includes('Sync')).length, 0);
    assert.deepEqual(sent.map(text => JSON.parse(text)).filter(m => m.tab).map(m => m.revision), [-1, 1, -1]);
  });

  test('screen: hidden, frozen and offline overlap, then one receipt catches up without resending', { timeout: 30000 }, async t => {
    const url = await server(t);
    const { page, sent } = await browser(t, url);
    const other = await browser(t, url);
    await page.locator('#lose-external').check();
    await ship(page).click();
    await page.getByText('Исход отгрузки неизвестен', { exact: true }).waitFor();
    await at(other.page, 1);
    await inputOf(page).fill('остался здесь');
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      document.dispatchEvent(new Event('freeze'));
      dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      dispatchEvent(new Event('offline'));
    });
    await page.locator('[data-connection][data-state=offline]').waitFor();
    await other.page.locator('#receive-order').click();
    await at(other.page, 2);
    assert.equal(await other.page.locator('[data-summary]').innerText(), 'Отправлено: 2 из 7');
    await page.evaluate(() => {
      dispatchEvent(new Event('online'));
      dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      document.dispatchEvent(new Event('resume'));
    });
    assert.equal(await page.locator('[data-connection]').getAttribute('data-state'), 'offline');
    await page.evaluate(() => {
      delete document.hidden;
      for (let i = 0; i < 2; i++) {
        document.dispatchEvent(new Event('visibilitychange'));
        dispatchEvent(new Event('online'));
        dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      }
    });
    await page.locator('#notice').getByText('Заказ отправлен').waitFor();
    assert.equal(await inputOf(page).inputValue(), 'остался здесь');
    assert.equal(await page.locator('[data-summary]').innerText(), 'Отправлено: 2 из 7');
    const events = sent.map(raw => JSON.parse(raw));
    assert.deepEqual(events.filter(e => e.input).map(e => e.binding), ['ship:1042', 'sync']);
    assert.deepEqual(events.filter(e => e.tab).map(e => e.revision), [-1, 1]);
    assert.equal(other.sent.filter(raw => JSON.parse(raw).tab).length, 1);
    await page.evaluate(() => {
      for (let i = 0; i < 2; i++) dispatchEvent(new PageTransitionEvent('pagehide'));
      dispatchEvent(new Event('online'));
      dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
    assert.equal(await page.locator('tbody tr').count(), 0);
    assert.equal(await other.page.locator('tbody tr').count(), 7);
  });

  test('screen: a missing initial HTTP projection retries the applied query only', { timeout: 30000 }, async t => {
    const page = await open(t, 'about:blank');
    await page.route('**/orders/search', route => route.abort(), { times: 1 });
    await page.goto(await server(t));
    await page.getByText(/Нет ответа от сервера/).waitFor();
    await inputOf(page).fill('Анна');
    await page.evaluate(() => {
      dispatchEvent(new Event('offline'));
      dispatchEvent(new Event('online'));
    });
    await page.locator('tbody tr').nth(5).waitFor();
    assert.equal(await inputOf(page).inputValue(), 'Анна');
  });

  test('screen: HTTP resume checks unknown once, retries a stale read and leaves current data alone', { timeout: 30000 }, async t => {
    const page = await open(t, await server(t));
    const rows = page.locator('tbody tr');
    await rows.nth(5).waitFor();
    const requests = [];
    page.on('request', request => {
      if (request.method() === 'POST') requests.push(new URL(request.url()).pathname);
    });
    const resume = () => page.evaluate(() => {
      dispatchEvent(new Event('offline'));
      dispatchEvent(new Event('online'));
      dispatchEvent(new Event('online'));
    });
    await page.locator('#lose').check();
    await ship(page).click();
    await page.getByText(/Статус отправки неизвестен/).waitFor();
    await inputOf(page).fill('другой фильтр');
    await page.route('**/orders/search', route => route.abort(), { times: 1 });
    await resume();
    await page.getByText(/Нет ответа от сервера/).waitFor();
    await resume();
    await rows.getByText('Отправлен').nth(1).waitFor();
    await resume();
    assert.equal(await inputOf(page).inputValue(), 'другой фильтр');
    assert.equal(await rows.count(), 6);
    assert.deepEqual(requests, ['/orders/1042/ship', '/orders/1042/receipt', '/orders/search', '/orders/search']);
  });
}
