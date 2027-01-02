// Run after just orders-build. Redirect stdout to save the raw JSON.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { pressure } from './orders-peers.mjs';

const path = relative => fileURLToPath(new URL(relative, import.meta.url));
const cwd = path('../../packages/ui-web/examples/orders/host/dist/go/main/');
const temporary = mkdtempSync(join(tmpdir(), 'orders-go-'));
const binary = join(temporary, 'orders');
const overlay = join(temporary, 'overlay.json');
const stages = ['baseline', 'idle', 'slow', 'active', 'reconnect', 'detached', 'expired'];

async function profile() {
  const token = randomUUID();
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('FLICK_ORDERS_')));
  const start = performance.now();
  const host = spawn(binary, [], {
    stdio: ['ignore', 'pipe', 'inherit', 'pipe'],
    env: { ...env, FLICK_ORDERS_EDITOR: token, FLICK_ORDERS_READER: randomUUID(), FLICK_ORDERS_FIXTURES: '1' },
    timeout: 90000,
  });
  const exit = once(host, 'exit');
  const channel = host.stdio[3];
  const rows = createInterface({ input: channel })[Symbol.asyncIterator]();
  const samples = [];
  async function sample(stage) {
    channel.write(stage + '\n');
    const line = await rows.next();
    assert.ok(!line.done, 'Go probe stopped before ' + stage);
    const row = JSON.parse(line.value);
    assert.equal(row.stage, stage);
    assert.ok(row.collections >= 1 && row.heapBytes > 0);
    samples.push({ ...row, elapsedMs: performance.now() - start });
  }
  try {
    const { value: url } = await createInterface({ input: host.stdout })[Symbol.asyncIterator]().next();
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
    const { detached, expired, peaks, slowDisconnects, resyncs } = await pressure(url, token, 8, true, sample);
    assert.deepEqual(samples.map(row => row.stage), stages);
    return { samples, detached, expired, peaks, slowDisconnects, resyncs };
  } finally {
    host.kill();
    await exit;
  }
}

try {
  const Replace = { [join(cwd, 'zz_orders_probe.go')]: path('./go-probe.go') };
  writeFileSync(overlay, JSON.stringify({ Replace }));
  execFileSync('go', ['build', '-overlay', overlay, '-o', binary, '.'], { cwd, stdio: 'inherit' });
  const metadata = {
    revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    go: execFileSync('go', ['version'], { encoding: 'utf8' }).trim(),
    cpu: cpus()[0].model, node: process.version, peers: 8, network: 'loopback',
    binary: createHash('sha256').update(readFileSync(binary)).digest('hex'),
    probe: 'ReadMemStats following a forced collection at every phase, baseline includes startup',
  };
  console.log(JSON.stringify({ metadata, ...await profile() }));
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
