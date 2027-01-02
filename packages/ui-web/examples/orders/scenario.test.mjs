import assert from 'node:assert/strict';
import { test } from 'node:test';
import { open } from '../../../../tools/devtools/test/browser.mjs';
import { installRecorder } from './trace-host.test.mjs';
import { browser } from './dist/Orders/Scenario.js';

// Use the same typed schedule as Work.update and the mounted pair. Real
// Chromium waits for observable commits instead of simulating elapsed time.
export function scenarioCases(server, { voidHost = false } = {}) {
  for (const warehouse of [true, false]) {
    const boundary = warehouse ? 'warehouse' : 'browser';
    const hostName = voidHost ? 'Void' : 'Go';
    test('Orders scenario in Chromium loses the ' + boundary + ' reply on ' + hostName, { timeout: 30000 }, async t => {
      const records = [];
      const observed = Promise.withResolvers();
      const url = voidHost ? await server(t) : await server(t, {
        env: { FLICK_ORDERS_TRACE: '1' },
        trace(batch) {
          assert.equal(batch.dropped, 0);
          records.push(...batch.events);
          const sends = records.filter(event => event.stage === 'send');
          if (sends.length >= (warehouse ? 3 : 2)) observed.resolve();
        },
      });
      const page = await open(t, 'about:blank');
      if (!voidHost) await installRecorder(page);
      const events = [];
      let lost = 0;
      await page.routeWebSocket('**/orders/live', client => {
        const host = client.connectToServer();
        client.onMessage(raw => {
          if (raw !== 'ping') {
            const frame = JSON.parse(raw);
            if (frame.input) events.push(frame.input._tag);
          }
          host.send(raw);
        });
        host.onMessage(async raw => {
          if (!warehouse && !lost && raw.startsWith('{') && JSON.parse(raw).props?.settled === '1042') {
            lost++;
            await host.close();
            await client.close();
          } else client.send(raw);
        });
      });
      await page.goto(url + '/live.html');
      await page.locator('[data-server][data-revision="0"]').waitFor();
      const input = page.getByRole('textbox', { name: 'Поиск заказов' });
      const field = await input.elementHandle();
      const row = page.locator('tbody tr[data-ui-key="1042"]');
      const twice = button => button.evaluate(node => { node.click(); node.click(); });
      for (const { action, value } of browser(warehouse)) {
        switch (action) {
          case 'edit':
            await input.fill(value);
            break;
          case 'enter':
            assert.deepEqual(events, []);
            await input.press('Enter');
            break;
          case 'ready':
            await page.locator('[data-server][data-revision="1"]').waitFor();
            assert.deepEqual(events, ['Search']);
            assert.equal(await page.locator('tbody tr').count(), 1);
            assert.match(await row.innerText(), /Анна Волкова[\s\S]*К отправке/);
            break;
          case 'ship':
            if (warehouse) await page.locator('#lose-external').check();
            await twice(page.getByRole('button', { name: 'Отправить заказ ' + value }));
            break;
          case 'unknown':
            await page.getByText('Исход отгрузки неизвестен', { exact: true }).waitFor();
            assert.equal(await page.locator('[data-server]').evaluate(el => el.inert), true);
            assert.equal(await input.isEditable(), true);
            assert.deepEqual(events, ['Search', 'ShipAt']);
            break;
          case 'sync':
            await twice(page.getByRole('button', { name: 'Проверить отгрузку' }));
            break;
          case 'resume':
            await page.locator('#trace strong', { hasText: 'Resumed' }).waitFor();
            break;
          case 'confirmed':
            await page.getByText('Заказ отправлен', { exact: true }).waitFor();
            assert.match(await row.innerText(), /Анна Волкова[\s\S]*Отправлен/);
            assert.equal(await page.locator('[data-summary]').innerText(), 'Отправлено: 1 из 1');
            assert.equal(await field.evaluate(node => node.isConnected && node.value), 'Илья');
            assert.equal(await page.locator('[data-server]').evaluate(el => el.inert), false);
            break;
          default:
            assert.fail('unknown scripted action ' + action);
        }
      }
      assert.equal(lost, warehouse ? 0 : 1);
      assert.deepEqual(events, warehouse ? ['Search', 'ShipAt', 'Sync'] : ['Search', 'ShipAt']);
      // Only the standalone Go fixture exposes the private trace collector.
      if (voidHost) return;
      await observed.promise;
      const commits = records.filter(event => event.stage === 'committed');
      assert.equal(commits.length, 1);
      const id = commits[0].trace;
      const snapshot = await page.evaluate(() => ordersTrace.snapshot());
      const stages = snapshot.events.filter(event => event.trace === id).map(event => event.stage);
      const related = records.filter(event => event.trace === id);
      assert.equal(related.filter(e => e.stage === 'started' && e.fields.command === 'Receipt').length,
        warehouse ? 1 : 0);
      assert.ok(stages.includes('send') && stages.includes('ack'));
      if (warehouse) {
        assert.equal(stages.filter(stage => stage === 'receive').length, 2);
        assert.equal(stages.includes('resumed'), false);
      } else {
        assert.ok(stages.indexOf('unknown') > stages.indexOf('send'));
        assert.ok(stages.indexOf('resumed') > stages.indexOf('unknown'));
        assert.ok(stages.indexOf('receive') > stages.indexOf('resumed'));
      }
      assert.doesNotMatch(JSON.stringify({ records, snapshot }), /Анна|Илья|orders-private-operation:|loopback/);
      const starts = records.filter(event => event.stage === 'started').map(event => event.fields.command);
      assert.deepEqual(starts, warehouse ? ['LoadOrders', 'ShipOrder', 'Receipt'] : ['LoadOrders', 'ShipOrder']);
    });
  }
}
