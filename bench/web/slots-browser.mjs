// just --command node bench/web/slots-browser.mjs packages/ui-web/.flick/slots-{before,after}
// Each argument is a Flick ui-web release directory. Both use the same DOM host.
import assert from 'node:assert/strict';
import { readdir, realpath } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { pageServer } from '../../packages/ui-web/test/driver.mjs';

const builds = process.argv.slice(2);
assert.ok(builds.length === 1 || builds.length === 2, 'Pass one or two ui-web release directories');
const web = new URL('../../packages/ui-web/', import.meta.url);
const files = await readdir(new URL('node_modules/@flick-lang/runtime/dist/', web), { recursive: true });
const imports = Object.fromEntries(files.filter(file => /^(core|rt)\/[\w/.-]+\.js$/.test(file))
  .map(file => ['@flick-lang/runtime/' + file.slice(0, -3), '/runtime/' + file]));
const html = `<!doctype html><script type="importmap">${JSON.stringify({ imports })}</script>
  <main data-ui-root="editors"></main>`;
const { chromium } = await import(process.env.PLAYWRIGHT_PATH ?? '../../tools/devtools/node_modules/playwright/index.mjs');
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined });
const warmup = 5, samples = 20;

async function measure({ count, warmup, samples }) {
  const { mount } = await import('/js/dom.mjs');
  const { project_cached: project } = await import('/dist/Ui/Web.js');
  const { validate } = await import('/dist/Ui/Html.js');
  const { with_editors } = await import('/dist/Ui/EditorExample.js');
  const container = document.querySelector('main');
  const keys = Array.from({ length: count }, (_, i) => i ? String(i) : 'A');
  const root = mount(container, with_editors(keys), { project, validate });
  const original = [...container.querySelectorAll('input')];
  const [field, sibling] = original;
  const button = container.querySelector('button');
  if (original.length !== count || button.textContent !== 'Reverse') throw new Error('Unexpected page');
  const input = [], reverse = [];
  sibling.value = 'untouched';
  sibling.dispatchEvent(new Event('input', { bubbles: true }));
  field.focus();
  function time(action, timings, record) {
    const before = root.commits;
    const start = performance.now();
    action();
    const elapsed = performance.now() - start;
    if (root.commits !== before + 1) throw new Error('Expected one synchronous commit');
    if (record) timings.push(elapsed);
  }
  for (let i = 0; i < warmup + samples; i++) {
    const value = 'draft ' + i;
    field.value = value;
    field.setSelectionRange(1, 4, 'backward');
    const event = new Event('input', { bubbles: true });
    // Measure dispatch through commit, without waiting for layout or the next paint.
    time(() => field.dispatchEvent(event), input, i >= warmup);
    time(() => button.click(), reverse, i >= warmup);
    const current = container.querySelectorAll('input');
    if (current.length !== count || original.some((node, j) => node !== current[i % 2 ? j : count - j - 1])) {
      throw new Error('An editor was replaced or moved to the wrong position');
    }
    if (document.activeElement !== field || field.selectionStart !== 1 || field.selectionEnd !== 4 ||
        field.selectionDirection !== 'backward' || field.value !== value || sibling.value !== 'untouched') {
      throw new Error('Lost selection, focus or draft');
    }
  }
  root.close();
  return { input, reverse };
}

function stats(times) {
  times.sort((a, b) => a - b);
  return [0.5, 0.95].map(q => times[Math.ceil(q * times.length) - 1].toFixed(2)).join('/');
}

const cleanup = [];
try {
  const urls = [];
  for (const dir of builds) {
    const fixture = pathToFileURL(await realpath(dir) + '/');
    urls.push(await pageServer({ after: fn => cleanup.push(fn) }, web, html, fixture));
  }
  console.log('Chromium', browser.version(), process.platform, process.arch,
    '· 2 rounds ×', samples, 'samples after', warmup, 'warmups each · p50/p95 ms');
  for (const count of [2, 100, 500]) {
    const results = builds.map(() => ({ input: [], reverse: [] }));
    // Alternate build order on fresh pages to balance warmup and machine load.
    for (const i of [...builds.keys(), ...[...builds.keys()].reverse()]) {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(urls[i]);
      const { input, reverse } = await page.evaluate(measure, { count, warmup, samples });
      await page.close();
      assert.deepEqual(errors, []);
      results[i].input.push(...input);
      results[i].reverse.push(...reverse);
    }
    for (const [i, row] of results.entries()) {
      console.log(builds[i], count, 'editors · input', stats(row.input), '· reverse', stats(row.reverse));
    }
  }
} finally {
  await browser.close();
  for (const close of cleanup) close();
}
