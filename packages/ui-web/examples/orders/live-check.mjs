import assert from 'node:assert/strict';
import { open } from '../../../../tools/devtools/test/browser.mjs';
import { checkScriptTransfer } from './static-delivery.test.mjs';

const search = page => page.getByRole('textbox', { name: 'Поиск заказов' });
const at = (page, revision) => page.locator('[data-server="main"][data-revision="' + revision + '"]').waitFor();

// Same browser contract for both the standalone Go server and the Void host.
export async function exerciseLive(t, url, options) {
  const page = await open(t, url + '/live.html', options);
  await at(page, 0);
  await checkScriptTransfer(page, 'live.mjs');
  assert.match(await page.locator('#trace').innerText(), /Life\.mounted/);
  assert.equal(await page.locator('tbody tr').count(), 6);
  assert.equal(await page.locator('[data-summary]').innerText(), 'Отправлено: 1 из 6');
  const second = await open(t, url + '/live.html');
  await at(second, 0);
  const input = search(page);
  const original = await input.elementHandle();
  await input.fill('Анна');
  await input.evaluate(node => {
    node.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    node.form.requestSubmit();
    node.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
  });
  assert.equal(await page.locator('#trace strong', { hasText: 'Search' }).count(), 0);
  assert.equal(await page.locator('tbody tr').count(), 6);
  for (const id of [1, 2]) {
    await input.press('Enter');
    await at(page, id);
    assert.equal(await page.locator('tbody tr').count(), 1);
    assert.match(await page.locator('tbody').innerText(), /Анна Волкова/);
    assert.equal(await page.locator('[data-summary]').innerText(), 'Отправлено: 0 из 1');
  }
  assert.equal(await second.locator('tbody tr').count(), 6);
  await input.fill('Илья');
  await input.evaluate(node => node.setSelectionRange(1, 3));
  await second.getByRole('button', { name: 'Отправить заказ 1042' }).click();
  await at(page, 3);
  await at(second, 1);
  assert.equal(await page.locator('[data-summary]').innerText(), 'Отправлено: 1 из 1');
  assert.equal(await second.locator('[data-summary]').innerText(), 'Отправлено: 2 из 6');
  assert.match(await page.locator('tbody').innerText(), /Анна Волкова[\s\S]*Отправлен/);
  assert.deepEqual(await original.evaluate(node => [
    node === document.activeElement, node.value, node.selectionStart, node.selectionEnd,
  ]), [true, 'Илья', 1, 3]);

  await page.getByRole('button', { name: 'Отключиться' }).click();
  assert.equal(await page.locator('#receive-order').isDisabled(), true);
  assert.equal(await page.getByRole('button', { name: 'Найти' }).isDisabled(), true);
  await input.fill('1041');
  const frames = [];
  page.on('websocket', ws => {
    ws.on('framereceived', ({ payload }) => frames.push(payload));
  });
  await page.getByRole('button', { name: 'Подключиться' }).click();
  await page.locator('strong', { hasText: 'Resumed' }).waitFor();
  assert.equal(await page.locator('#trace strong', { hasText: 'Mounted' }).count(), 1);
  assert.equal(await input.inputValue(), '1041');
  assert.match(await page.locator('tbody').innerText(), /Анна Волкова/);
  await input.press('Enter');
  await at(page, 4);
  assert.match(await page.locator('tbody').innerText(), /Илья Соколов/);
  assert.equal(frames.length, 2);
  for (const text of frames) {
    assert.doesNotMatch(text, /orders-private-operation:|viewer-|loopback|orders_void|Loaded|Resolved/);
    const frame = JSON.parse(text);
    const fields = ['epoch', 'generation', 'present', 'props', 'revision', 'root', 'rows', 'trace', 'version', 'widget'];
    if ('base' in frame) fields.push('base', 'order');
    assert.deepEqual(Object.keys(frame).sort(), fields.sort());
    assert.deepEqual([frame.version, frame.widget], [1, 1]);
  }
  await page.getByRole('button', { name: 'Сбросить' }).click();
  await at(page, 5);
  assert.equal(await input.inputValue(), '');
  assert.equal(await original.evaluate(node => node === document.activeElement), true);

  // A warehouse event is independent of the public table inputs. Only the
  // committed filter is applied, even when the browser has a different draft.
  await input.fill('Зайцева');
  await input.press('Enter');
  await at(page, 6);
  assert.equal(await page.locator('tbody tr').count(), 0);
  await input.fill('Илья');
  await input.evaluate(node => node.setSelectionRange(1, 3));
  await second.getByRole('button', { name: 'Добавить заказ №1043' }).click();
  await at(page, 7);
  await at(second, 2);
  await second.locator('#trace strong', { hasText: 'OrdersFeed' }).waitFor();
  assert.equal(await second.locator('#receive-order').isDisabled(), true);
  assert.equal(await second.locator('tbody tr').count(), 7);
  assert.equal(await second.locator('[data-summary]').innerText(), 'Отправлено: 2 из 7');
  assert.equal(await page.locator('tbody tr').count(), 1);
  assert.match(await page.locator('tbody').innerText(), /1043[\s\S]*Елена Зайцева/);
  assert.equal(await page.locator('[data-summary]').innerText(), 'Отправлено: 0 из 1');
  assert.deepEqual(await original.evaluate(node => [
    node === document.activeElement, node.value, node.selectionStart, node.selectionEnd,
  ]), [true, 'Илья', 1, 3]);
  return page;
}

// Let the warehouse commit before losing its acknowledgement. Then lose the
// server's successful receipt projection before the browser can apply it.
export async function exerciseRecovery(t, url) {
  const page = await open(t, 'about:blank');
  const sent = [];
  let dropped = false;
  await page.routeWebSocket('**/orders/live', client => {
    const server = client.connectToServer();
    client.onMessage(message => {
      sent.push(message);
      server.send(message);
    });
    server.onMessage(async message => {
      const frame = JSON.parse(message);
      if (!dropped && frame.props.settled === '1042') {
        dropped = true;
        await server.close();
        await client.close();
        return;
      }
      client.send(message);
    });
  });
  await page.goto(url + '/live.html');
  await at(page, 0);
  const input = search(page);
  const editor = await input.elementHandle();
  await input.fill('Анна');
  await input.press('Enter');
  await at(page, 1);
  await page.getByLabel('Потерять ответ склада на следующую отправку').check();
  await page.getByRole('button', { name: 'Отправить заказ 1042' }).click();
  await page.getByText('Исход отгрузки неизвестен', { exact: true }).waitFor();
  assert.equal(await page.locator('[data-server]').evaluate(node => node.inert), true);
  await input.fill('Илья');
  await input.press('Enter');
  assert.equal(await page.getByRole('button', { name: 'Найти' }).isDisabled(), true);
  await page.getByRole('button', { name: 'Проверить отгрузку' }).click();
  await page.locator('[data-connection]').filter({ hasText: 'Нет связи' }).waitFor();
  assert.equal(dropped, true);
  assert.match(await page.locator('#notice').innerText(), /Нет подтверждения отгрузки №1042/);
  // Unexpected loss reconnects without a manual action or another write.
  await at(page, 3);
  assert.match(await page.locator('#trace').innerText(), /Resumed/);
  assert.equal(await page.locator('#notice').innerText(), 'Заказ отправлен');
  assert.match(await page.locator('tbody').innerText(), /Анна Волкова[\s\S]*Отправлен/);
  assert.equal(await page.locator('[data-summary]').innerText(), 'Отправлено: 1 из 1');
  assert.equal(await editor.evaluate(node => node.isConnected && node.value), 'Илья');
  assert.equal(await page.locator('#sync').isHidden(), true);
  assert.equal(await page.getByRole('button', { name: 'Найти' }).isEnabled(), true);
  await input.press('Enter');
  await at(page, 4);
  assert.match(await page.locator('tbody').innerText(), /Илья Соколов/);
  const Wire = await import('./dist/Orders/Wire.js');
  const Table = await import('./dist/Orders/Table.js');
  const envelopes = sent.map(text => JSON.parse(text));
  assert.deepEqual(envelopes.filter(value => value.tab).map(value => value.revision), [-1, 2]);
  assert.deepEqual(envelopes.filter(value => 'ack' in value).map(value => value.ack), [0, 1, 2, 3, 4]);
  const events = envelopes.filter(value => !value.tab && !('ack' in value));
  assert.deepEqual(events.map(event => event.eventId), [1, 2, 3, 4]);
  assert.deepEqual(events.map(event => event.binding), ['search', 'ship:1042', 'sync', 'search']);
  assert.deepEqual(events.map(event => JSON.stringify(event.input)), [
    Wire.event(Table.Search('Анна')),
    Wire.event(Table.ShipAt({ id: '1042', revision: 1, lose: true })),
    Wire.event(Table.Sync(undefined)),
    Wire.event(Table.Search('Илья')),
  ]);
}
