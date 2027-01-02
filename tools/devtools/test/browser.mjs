import { chromium } from 'playwright';
import assert from 'node:assert/strict';

export async function open(t, url, { expectedHttpErrors = [] } = {}) {
  const executablePath = process.env.CHROME_BIN || undefined;
  const browser = await chromium.launch(executablePath ? { executablePath } : { channel: 'chrome' });
  const errors = [];
  const httpErrors = [];
  t.after(async () => {
    await browser.close();
    assert.deepEqual(errors, []);
    assert.deepEqual(httpErrors, expectedHttpErrors);
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(7500);
  page.on('pageerror', e => errors.push(e.stack));
  page.on('response', r => { if (!r.ok()) httpErrors.push([r.status(), r.url()]); });
  await page.goto(url);
  return page;
}
