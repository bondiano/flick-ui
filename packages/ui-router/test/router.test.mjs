import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runBrowser } from '../../ui-web/test/driver.mjs';
import { server } from '../dist/Ui/RouterExample.js';

test('hydrate a typed profile form, submit, navigate and traverse browser history', async t => {
  const page = server('/profile/ada');
  assert.equal(page._tag, 'Success');
  assert.match(page.success, /href="\/profile\/ada\/favorites"/);
  await runBrowser(t, new URL('../', import.meta.url), `<form novalidate>${page.success}</form>`);
});
