import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { listen } from '../server.mjs';
import { open } from './browser.mjs';

async function scan(page) {
  const violations = await page.evaluate(async () => (await window.axe.run()).violations
    .map(v => ({ rule: v.id, nodes: v.nodes.map(n => [n.target, n.failureSummary]) })));
  assert.deepEqual(violations, []);
}

test('all kit examples, keyboard navigation, focus and axe', async t => {
  const server = await listen();
  t.after(() => server.close());
  const page = await open(t, 'http://127.0.0.1:' + server.address().port + '/kit');
  assert.equal(await page.locator('[data-ui-root]').count(), 15);
  await page.addScriptTag({ path: createRequire(import.meta.url).resolve('axe-core/axe.min.js') });
  await scan(page);
  const focus = () => page.evaluate(() => document.activeElement.id);
  for (const id of ['dialog', 'alertdialog']) {
    await page.locator('#' + id + '-trigger').press('Enter');
    assert.equal(await focus(), id + '-close');
    await page.keyboard.press('Shift+Tab');
    assert.equal(await focus(), id + '-confirm');
    await page.keyboard.press('Tab');
    assert.equal(await focus(), id + '-close');
    await scan(page);
    await page.keyboard.press('Escape');
    assert.equal(await focus(), id + '-trigger');
  }
  await page.locator('#search').fill('Inst');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('#search').inputValue(), 'Install');
  await page.locator('#tabs-0').press('ArrowRight');
  assert.equal(await focus(), 'tabs-1');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('[role=tabpanel]:visible').innerText(), 'Install');
  await page.locator('#select').press('Enter');
  await scan(page);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('#select').innerText(), 'Русский');
  await page.locator('#menu').press('Enter');
  await page.keyboard.press('p');
  assert.equal(await focus(), 'menu-1');
  await scan(page);
  await page.keyboard.press('Escape');
  assert.equal(await focus(), 'menu');
  await page.locator('#listbox-0').press('b');
  assert.equal(await focus(), 'listbox-1');
  await page.keyboard.press('Space');
  assert.equal(await page.locator('#listbox-1').getAttribute('aria-selected'), 'true');
  await page.locator('#radio-0').press('ArrowLeft');
  assert.equal(await focus(), 'radio-2');
  assert.equal(await page.locator('#radio-2').getAttribute('aria-checked'), 'true');
  for (const id of ['checkbox', 'switch']) {
    await page.locator('#' + id).press('Space');
    assert.equal(await page.locator('#' + id).getAttribute('aria-checked'), 'true');
  }
  await page.locator('#field-input').focus();
  await page.locator('#form-submit').click();
  assert.equal(await focus(), 'form-email');
  assert.equal(await page.locator('#field-input').getAttribute('aria-invalid'), 'true');
  await page.locator('#form-email').fill('reader@example.com');
  await page.keyboard.press('Enter');
  assert.equal(await focus(), 'form-name');
  await page.locator('#popover-trigger').press('Enter');
  assert.equal(await focus(), 'popover-close');
  await scan(page);
  await page.keyboard.press('Escape');
  await page.locator('#toast-trigger').press('Enter');
  await page.locator('#tooltip-trigger').focus();
  await page.locator('#tooltip').waitFor();
  await scan(page);
});
