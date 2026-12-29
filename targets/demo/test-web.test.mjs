import { test } from 'node:test';
import { runBrowser } from '../../packages/ui-web/test/driver.mjs';

test('Chromium runs the same two-screen notebook against the portable view', t =>
  runBrowser(t, new URL('./', import.meta.url), '<main data-ui-root="notebook"></main>'));
