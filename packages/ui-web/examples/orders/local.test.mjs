import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { open } from '../../../../tools/devtools/test/browser.mjs';

export function localCases(server) {
  test('local: live Reset focuses the committed value before a server reply', { timeout: 30000 }, async t => {
    const page = await open(t, await server(t) + '/live.html');
    await page.locator('[data-connection][data-online]').waitFor();
    const search = page.getByRole('textbox', { name: 'Поиск заказов' });
    await search.fill('Анна');
    await search.evaluate(node => {
      window.seen = [];
      node.addEventListener('focus', () => seen.push(node.value));
    });
    await page.getByRole('button', { name: 'Сбросить' }).click();
    assert.deepEqual(await search.evaluate(node => [seen, node.value, node === document.activeElement]), [[''], '', true]);
  });

  // The actual Chromium picker rejects a cross-origin child before opening
  // any OS dialog. This exercises the native permission failure without a
  // file handle, injected exceptions or writes to the filesystem.
  test('local: Chromium denies a real picker in a cross-origin frame and permits retry', { timeout: 30000 }, async t => {
    const child = await server(t, { env: { FLICK_ORDERS_MODULES: '1' } });
    const parent = await server(t);
    assert.notEqual(parent, child);
    const page = await open(t, 'about:blank');
    const html = await readFile(new URL('dist/modules/live.html', import.meta.url), 'utf8');
    const imports = html.match(/<script type="importmap">.*?<\/script>/)[0];
    await page.route(child + '/example', route => route.fulfill({
      contentType: 'text/html',
      body: imports + '<section id="invoice"></section><script type="module">' +
        'import { mountInvoice } from "/invoice.mjs"; mountInvoice(document.querySelector("#invoice"));</script>',
    }));
    await page.route(parent + '/frame', route => route.fulfill({
      contentType: 'text/html',
      body: '<iframe width="960" height="700" src="' + child + '/example"></iframe>',
    }));
    await page.goto(parent + '/frame');
    const frame = page.frameLocator('iframe');
    const save = frame.locator('#invoice button');
    const status = frame.locator('#invoice [role=status]');
    await save.waitFor();
    assert.equal(await save.evaluate(() => typeof window.showSaveFilePicker), 'function');
    await save.evaluate(node => {
      window.changes = [];
      new MutationObserver(records => {
        for (const record of records) changes.push(record.oldValue);
      }).observe(node, { attributes: true, attributeOldValue: true, attributeFilter: ['disabled'] });
    });
    for (let attempt = 0; attempt < 2; attempt++) {
      await save.click();
      await status.filter({ hasText: 'Нет доступа' }).waitFor();
      assert.equal(await save.isEnabled(), true);
      assert.deepEqual(await save.evaluate(() => changes.splice(0)), [null, '']);
    }
  });

  test('local: only a real click can start an invoice, denial and cancellation allow a fresh attempt',
    { timeout: 30000 }, async t => {
      const url = await server(t, { env: { FLICK_ORDERS_MODULES: '1' } });
      const page = await open(t, 'about:blank');
      await page.addInitScript(() => {
        window.calls = [];
        window.showSaveFilePicker = async ({ suggestedName }) => {
          calls.push([suggestedName, navigator.userActivation.isActive, document.querySelector('#invoice button').disabled]);
          if (calls.length === 1) throw new DOMException('secret-path', 'NotAllowedError');
          if (calls.length === 2) throw new DOMException('secret-path', 'AbortError');
          return {
            createWritable: async () => ({
              write: async value => calls.push(value),
              close: async () => calls.push('closed'),
              abort: async () => calls.push('aborted'),
            }),
          };
        };
      });
      const frames = [];
      page.on('websocket', ws => ws.on('framesent', ({ payload }) => frames.push(payload)));
      await page.goto(url + '/live.html');
      await page.locator('[data-server][data-revision="0"]').waitFor();
      const save = page.getByRole('button', { name: 'Сохранить пример счёта №1042' });
      const status = page.locator('#invoice [role=status]');
      const before = frames.length;
      await save.evaluate(node => node.click());
      assert.deepEqual(await page.evaluate(() => calls), []);
      for (const text of ['Нет доступа', 'Сохранение отменено', 'Счёт сохранён']) {
        await save.click();
        await status.filter({ hasText: text }).waitFor();
        assert.equal(await save.isEnabled(), true);
        assert.doesNotMatch(await status.textContent(), /secret-path/);
      }
      const attempt = ['invoice-1042.txt', true, true];
      assert.deepEqual(await page.evaluate(() => calls), [
        attempt, attempt, attempt, 'Учебный пример · Счёт №1042\nЗаказ №1042\nНе для оплаты.\n', 'closed',
      ]);
      await page.evaluate(() => { window.showSaveFilePicker = undefined; });
      await save.click();
      await status.filter({ hasText: 'недоступен' }).waitFor();
      assert.equal(await save.isEnabled(), true);
      assert.equal(frames.length, before);

      // A server update or a synthetic click with residual activation cannot
      // invoke the picker. Folding the actual history is equally inert.
      await page.evaluate(() => { window.showSaveFilePicker = () => calls.push('unexpected'); });
      await page.locator('#receive-order').click();
      await page.locator('[data-server][data-revision="1"]').waitFor();
      await save.evaluate(node => new Promise(resolve => setTimeout(() => { node.click(); resolve(); }, 0)));
      const replay = await page.evaluate(async () => {
        const { mountInvoice } = await import('/invoice.mjs');
        const { app, Begin, finished } = await import('/Orders/Invoice.js');
        const { inspectHistory } = await import('/web/history.mjs');
        const { render } = await import('/Ui/Html.js');
        const fixture = document.createElement('section');
        document.body.append(fixture);
        const root = mountInvoice(fixture);
        root.send(Begin);
        root.send(finished(1)('cancelled'));
        const snapshot = inspectHistory(app, root.log, 1);
        const markup = render(app.view(snapshot.model)).success;
        root.close();
        fixture.remove();
        return [snapshot.model.status, markup.includes('Сохранение отменено'), calls.length];
      });
      assert.deepEqual(replay, ['cancelled', true, 5]);
    });

  test('local: an old picker result cannot write after a retry or a hidden page', { timeout: 30000 }, async t => {
    const page = await open(t, await server(t, { env: { FLICK_ORDERS_MODULES: '1' } }) + '/live.html');
    await page.evaluate(async () => {
      const fixture = document.createElement('section');
      fixture.id = 'fixture';
      document.body.append(fixture);
      const { mountInvoice } = await import('/invoice.mjs');
      window.fixture = mountInvoice(fixture);
      window.writes = 0;
      window.pickers = [];
      window.showSaveFilePicker = () => new Promise(resolve => {
        pickers.push(() => resolve({ createWritable: () => { writes++; } }));
      });
    });
    const button = page.locator('#fixture button');
    await button.click();
    await page.evaluate(async () => {
      const { finished } = await import('/Orders/Invoice.js');
      fixture.send(finished(1)('cancelled'));
    });
    await button.click();
    assert.deepEqual(await page.evaluate(async () => {
      pickers[0]();
      await new Promise(resolve => setTimeout(resolve, 0));
      return [writes, fixture.model.busy, fixture.model.request];
    }), [0, true, 2]);
    await page.evaluate(() => { fixture.close(); pickers[1](); });
    const live = page.locator('#invoice button');
    await live.click();
    await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      pickers[2]();
    });
    await page.locator('#invoice button:enabled').waitFor();
    assert.equal(await page.evaluate(() => writes), 0);
    await page.evaluate(() => { Object.defineProperty(navigator, 'userActivation', { value: undefined }); });
    await live.click();
    await page.locator('#invoice [role=status]').filter({ hasText: 'недоступен' }).waitFor();
    assert.equal(await page.evaluate(() => pickers.length), 3);
  });

  test('local: closing while the picker is pending never creates a writable stream', { timeout: 30000 }, async t => {
    const page = await open(t, await server(t) + '/live.html');
    await page.evaluate(() => {
      window.writes = 0;
      window.showSaveFilePicker = () => new Promise(resolve => {
        window.reply = () => resolve({ createWritable: () => { writes++; } });
      });
    });
    const button = page.locator('#invoice button');
    await button.click();
    assert.equal(await button.isDisabled(), true);
    assert.deepEqual(await page.evaluate(async () => {
      window.dispatchEvent(new PageTransitionEvent('pagehide'));
      reply();
      await new Promise(resolve => setTimeout(resolve, 0));
      return [writes, document.querySelector('#invoice').childElementCount];
    }), [0, 0]);
  });
}
