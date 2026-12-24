import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import * as Root from '../dist/Ui/Web/Root.js';
import { app } from '../dist/Ui/WebExample.js';
import { renderRoot, streamRoot } from '../js/server.mjs';

const model = count => ({ ...app.init, count });
const injection = '</script><img src=x onerror=alert(1)>';

test('state is inert, precedes the markup and round trips through the derived codec', () => {
  const view = { ...app.init, query: injection };
  const [state, markup] = streamRoot(Root, app, 'alpha', view);
  assert.match(state, /^<script type="application\/json" data-ui-state="alpha">/);
  assert.equal(state.includes(injection), false);
  assert.equal(markup.includes(injection), false);
  assert.match(markup, /&lt;\/script&gt;/);
  const envelope = state.slice(state.indexOf('>') + 1, -9);
  assert.deepEqual(app.decode('alpha')(envelope).success, view);
  assert.throws(() => renderRoot(Root, app, '" onload="bad'), /Invalid root/);
});

test('cancelling after state does not evaluate the view or affect another request', () => {
  const first = streamRoot(Root, { ...app, view: assert.fail }, 'first', model(5));
  assert.match(first.next().value, /data-ui-state="first"/);
  first.return();
  assert.equal(first.next().done, true);
  assert.match(renderRoot(Root, app, 'second', model(9)), />9<button/);
});

const root = new URL('../', import.meta.url);

test('a function in the server model fails at derive and application use', async () => {
  const file = 'fixtures/InvalidModel.fl';
  const source = await readFile(new URL(file, root), 'utf8');
  await assert.rejects(promisify(execFile)('flick', [
    'check', '--offline', '--diagnostics', 'json', 'src/Ui/Web.fl', file,
  ], { cwd: root }), error => {
    const diagnostics = error.stderr.trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(diagnostics.map(({ path, code, range }) =>
      [path, code, source.slice(range.start, range.end)]), [
      [file, 'std/D001', 'Schema'],
      [file, 'FLICK-D001', 'Model.schema'],
    ]);
    assert.match(diagnostics[0].message, /Model\.callback/);
    return true;
  });
});

async function serve(goMarkup, request, response) {
  try {
    if (request.url === '/') {
      response.setHeader('content-type', 'text/html; charset=utf-8');
      response.end(`<!doctype html>
        <script type="importmap">{"imports":{"@flick-lang/runtime/":"/runtime/"}}</script>
        <body>${renderRoot(Root, app, 'A', model(5))}${goMarkup}
        <script type="module" src="/test/browser.mjs"></script>`);
      return;
    }
    const path = new URL(request.url, 'http://localhost').pathname;
    if (!/^\/(runtime|dist|js|test)\/[a-zA-Z0-9._/-]+$/.test(path) || path.includes('..')) {
      throw new Error('Unknown asset');
    }
    let file = path.slice(1).replace(/^runtime\//, 'node_modules/@flick-lang/runtime/dist/');
    if (!/\.m?js$/.test(file)) file += '.js';
    const source = await readFile(new URL(file, root));
    response.setHeader('content-type', 'text/javascript');
    response.end(source);
  } catch {
    response.writeHead(404);
    response.end();
  }
}

test('Chromium runs the compiled Flick application against real server markup', async t => {
  const { stdout: pageHtml } = await promisify(execFile)('flick', [
    'run', '--target', 'go', '--warnings-as-errors', '--offline', '--quiet',
  ], { cwd: new URL('fixtures/go/', root), timeout: 120000 });
  const goMarkup = pageHtml.trimEnd();
  assert.equal(goMarkup, renderRoot(Root, app, 'B', model(9)));
  const server = createServer((request, response) => serve(goMarkup, request, response));
  t.after(() => server.close());
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  if (process.env.PLAYWRIGHT_PATH) {
    const { chromium } = await import(process.env.PLAYWRIGHT_PATH);
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.on('pageerror', error => t.diagnostic(error.stack));
    page.on('response', r => { if (!r.ok()) t.diagnostic(`${r.status()} ${r.url()}`); });
    await page.goto(url);
    assert.equal(await page.title(), 'PASS', await page.locator('body').innerText());
    return;
  }
  const profile = await mkdtemp(join(tmpdir(), 'ui-web-'));
  t.after(() => rm(profile, { recursive: true, force: true, maxRetries: 3 }));
  const chrome = process.env.CHROME_BIN || (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
  const { stdout } = await promisify(execFile)(chrome, [
    '--headless', '--disable-gpu', '--no-first-run', '--disable-background-networking',
    `--user-data-dir=${profile}`, '--dump-dom', url,
  ], { timeout: 60000 });
  assert.match(stdout, /<title>PASS<\/title>/);
});
