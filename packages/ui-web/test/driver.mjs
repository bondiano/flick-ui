import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

async function serve(root, body, request, response, fixture) {
  try {
    if (request.url === '/') {
      response.setHeader('content-type', 'text/html; charset=utf-8');
      response.end(body);
      return;
    }
    if (request.url === '/layout.css') {
      response.setHeader('content-type', 'text/css');
      response.end(await readFile(new URL('layout.css', root)));
      return;
    }
    const path = new URL(request.url, 'http://localhost').pathname;
    if (!/^\/(runtime|dist|js|test|web|web-dist)\/[a-zA-Z0-9._/-]+$/.test(path) || path.includes('..')) {
      throw new Error('Unknown asset');
    }
    let file = path.slice(1).replace(/^runtime\//, 'node_modules/@flick-lang/runtime/dist/');
    if (fixture && file.startsWith('dist/')) {
      root = fixture;
      file = file.slice('dist/'.length);
    }
    if (file.startsWith('web/') || file.startsWith('web-dist/')) {
      root = new URL('../', import.meta.url);
      file = file.replace(/^web\//, 'js/').replace(/^web-dist\//, 'dist/');
    }
    if (!/\.m?js$/.test(file)) file += '.js';
    const source = await readFile(new URL(file, root));
    response.setHeader('content-type', 'text/javascript');
    response.end(source);
  } catch {
    response.writeHead(404);
    response.end();
  }
}

export async function pageServer(t, root, body, fixture) {
  const server = createServer((request, response) => serve(root, body, request, response, fixture));
  t.after(() => server.close());
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${server.address().port}/`;
}

export async function runBrowser(t, root, body, fixture) {
  const url = await pageServer(t, root, `<!doctype html>
        <script type="importmap">{"imports":{"@flick-lang/runtime/":"/runtime/"}}</script>
        <body>${body}
        <script type="module" src="/test/${fixture ? 'auto-browser' : 'browser'}.mjs"></script>`, fixture);
  if (process.env.PLAYWRIGHT_PATH) {
    const { chromium } = await import(process.env.PLAYWRIGHT_PATH);
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.on('pageerror', error => t.diagnostic(error.stack));
    page.on('response', r => { if (!r.ok()) t.diagnostic(`${r.status()} ${r.url()}`); });
    await page.goto(url);
    await page.waitForFunction(() => document.title === 'PASS' || document.title === 'FAIL');
    assert.equal(await page.title(), 'PASS', await page.locator('body').innerText());
    return;
  }
  const profile = await mkdtemp(join(tmpdir(), 'ui-web-'));
  t.after(() => rm(profile, { recursive: true, force: true, maxRetries: 3 }));
  const chrome = process.env.CHROME_BIN || (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
  const { stdout } = await promisify(execFile)(chrome, [
    '--headless', '--disable-gpu', '--no-first-run', '--disable-background-networking',
    `--user-data-dir=${profile}`, '--virtual-time-budget=5000', '--dump-dom', url,
  ], { timeout: 60000 });
  assert.match(stdout, /<title>PASS<\/title>/);
}
