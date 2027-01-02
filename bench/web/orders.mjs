import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { readdirSync, readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { cpus, arch, platform, release } from 'node:os';
import { createHash } from 'node:crypto';
import { screen } from './orders-browser.mjs';
import { report } from './orders-report.mjs';
import { pressure } from './orders-peers.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_PATH ?? '../../tools/devtools/node_modules/playwright/index.mjs');
const smoke = process.argv.includes('--smoke');
const tails = process.argv.includes('--tails');
assert.ok(!(tails && smoke), 'choose smoke or tails');
const runs = smoke ? 1 : 2;
const warmups = smoke ? 0 : 1;
const repeats = smoke ? 1 : tails ? 25 : 3;
const orders = new URL('../../packages/ui-web/examples/orders/', import.meta.url);
const binary = fileURLToPath(new URL('host/dist/flick-main', orders));
// The scale probes import individual renderers and the wire codec by URL.
const assets = new URL('dist/modules/', orders);
function fingerprint() {
  const hash = createHash('sha256');
  for (const file of readdirSync(assets, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile()).map(entry => entry.parentPath + '/' + entry.name).sort()) {
    hash.update(file.slice(fileURLToPath(assets).length)).update(readFileSync(file));
  }
  return hash.digest('hex');
}
const browser = tails ? null : await chromium.launch(process.env.CHROME_BIN ? { executablePath: realpathSync(process.env.CHROME_BIN) } : { channel: 'chrome' });
const metadata = { revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  assets: tails ? undefined : fingerprint(),
  binary: createHash('sha256').update(readFileSync(binary)).digest('hex'),
  platform: [platform(), release(), arch()], cpu: cpus()[0].model, cores: cpus().length,
  browser: browser?.version(), node: process.version, network: 'loopback', runs, repeats, warmups, smoke, tails,
  build: 'just orders-build (Flick 0.5.0, JS release, Go default)', viewport: [1280, 800] };

async function host(options, task) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('FLICK_ORDERS_')));
  const child = spawn(binary, { env: { ...env, FLICK_ORDERS_MODULES: '1', ...options }, stdio: ['ignore', 'pipe', 'pipe'] });
  const exit = once(child, 'exit');
  const deadline = setTimeout(() => child.kill(), 90000);
  const events = [];
  createInterface({ input: child.stderr }).on('line', line => {
    const batch = JSON.parse(line);
    assert.equal(batch.dropped, 0);
    events.push(...batch.events);
  });
  try {
    for await (const chunk of child.stdout) {
      const url = chunk.toString().trim();
      assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
      return await task({ url, events });
    }
    throw Error('Go host startup failed');
  } finally { clearTimeout(deadline); child.kill(); await exit; }
}

const output = process.env.RESULTS ?? (smoke ? undefined : tails ? 'orders-tails.json' : 'orders.json');
const raw = [];
try {
  for (let run = 0; run < runs; run++) {
    for (let i = 0 - warmups; i < repeats; i++) {
      for (const sample of tails ? [] : [0, 0.1, 1]) {
        for (const mode of ['http', 'live', ...(sample === 1 ? ['page'] : [])]) {
          const counts = sample || mode !== 'live' ? [] : smoke ? [10] : [10, 100, 1000];
          const row = await host({ FLICK_ORDERS_FIXTURES: '1', FLICK_ORDERS_TRACE: sample ? '1' : '0', FLICK_ORDERS_PAGE_SIZE: mode === 'page' ? '2' : '6' },
            server => screen(browser, server, mode, sample, counts, smoke));
          if (i >= 0) raw.push({ run, i, ...row });
        }
      }
      for (const count of smoke ? [2] : [2, 4, 8]) {
        const token = crypto.randomUUID();
        const result = await host({ FLICK_ORDERS_EDITOR: token, FLICK_ORDERS_READER: crypto.randomUUID(), FLICK_ORDERS_FIXTURES: '1' },
          ({ url }) => pressure(url, token, count, !smoke && !tails && count === 8 && i === repeats - 1));
        if (i >= 0) raw.push({ run, i, mode: 'peers', ...result });
      }
      console.log('Orders', { run, i });
    }
  }
  if (!tails) assert.equal(fingerprint(), metadata.assets, 'staged client changed during benchmark');
  if (output) {
    const result = { metadata, raw, errors: [], timeouts: 0, boundViolations: 0 };
    writeFileSync(output, JSON.stringify(result) + '\n');
    console.table(report(result));
  }
  console.log('Orders OK', raw.length);
} catch (error) {
  if (output) {
    const failed = output + '.failed.json';
    const timeouts = /timeout/i.test(error.name + error.message) ? 1 : 0;
    writeFileSync(failed, JSON.stringify({ metadata, raw, errors: [error.name], timeouts, complete: false }) + '\n');
    console.error('Incomplete Orders run saved to', failed);
  }
  throw error;
} finally { await browser?.close(); }
