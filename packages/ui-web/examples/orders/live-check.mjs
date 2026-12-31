import { checkScriptTransfer } from './static-delivery.test.mjs';
import assert from 'node:assert/strict';
import { open } from '../../../../tools/devtools/test/browser.mjs';

const search = page => page.getByRole('textbox', { name: 'Поиск заказов' });
const at = (page, revision) => page.locator('[data-server="main"][data-revision="' + revision + '"]').waitFor();

// Same browser contract for both the standalone Go server and the Void host.
export async function exerciseLive(t, url) {
  const page = await open(t, url + '/live.html');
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
    assert.deepEqual(Object.keys(JSON.parse(text)).sort(), ['epoch', 'generation', 'html', 'props', 'revision']);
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
