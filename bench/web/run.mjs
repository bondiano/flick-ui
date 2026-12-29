import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { arch, cpus, platform, release } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const { chromium } = await import(process.env.PLAYWRIGHT_PATH ?? '../../tools/devtools/node_modules/playwright/index.mjs');
const smoke = process.argv.includes('--smoke');
const edits = process.argv.includes('--edits');
const phases = process.argv.includes('--phases');
const geometry = process.argv.includes('--geometry');
const visible = process.argv.includes('--visible');
const contained = process.argv.includes('--contained');
const rowStyle = contained
  ? readFileSync(join(import.meta.dirname, '../../packages/ui-web/css/fixed-rows.css'), 'utf8')
  : '';
const rounds = smoke ? 1 : process.argv.includes('--long') ? 18 : 6;
const warmups = smoke ? 1 : edits ? 12 : 3;
const repetitions = smoke ? 2 : edits ? 24 : 5;
const ops = edits ? ['one', 'swap'] : ['create', 'one', 'update', 'swap', 'clear'];
const viewport = { width: 1280, height: 800 };
const out = process.env.BUNDLES || join(import.meta.dirname, 'dist');
const results = process.env.RESULTS || join(out, smoke ? 'smoke.json' : 'results.json');
const names = (process.env.NAMES ?? 'flick,elm').split(',').map(name => name.trim());
assert.equal(new Set(names).size, names.length, 'Duplicate bundle name');
const assets = Object.create(null);
const scripts = new Map();
for (const name of names) {
  assert.match(name, /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/, 'Invalid bundle name');
  const code = readFileSync(join(out, name + '.js'));
  // Measure exactly the bytes hashed here, even if a build replaces dist.
  scripts.set(name, code.toString('utf8'));
  assets[name] = {
    bytes: code.length, gzip: gzipSync(code, { level: 9 }).length,
    hash: createHash('sha256').update(code).digest('hex'),
  };
}

// Chromium's tts is the CPU clock of the thread emitting a trace event.
// Use the same two marks for both clocks so animation frame waits stay visible.
function addTiming(rows, marks) {
  marks.sort((a, b) => a.ts - b.ts);
  const stride = phases ? 3 : 2;
  assert.equal(marks.length, stride * rows.length, 'missing trace marks');
  for (const [i, row] of rows.entries()) {
    const start = marks[stride * i];
    const end = marks[stride * i + stride - 1];
    assert.equal(start.name, 'rows-start');
    assert.equal(end.name, 'rows-end');
    assert.equal(start.tid, end.tid);
    assert.ok(end.tts >= start.tts, 'Chromium thread timestamps unavailable');
    if (phases) {
      const dom = marks[stride * i + 1];
      assert.equal(dom.name, 'rows-dom');
      assert.equal(dom.tid, start.tid);
      assert.ok(start.tts <= dom.tts && dom.tts <= end.tts);
      row.threadDom = (dom.tts - start.tts) / 1000;
      row.threadLayout = (end.tts - dom.tts) / 1000;
    }
    row.thread = (end.tts - start.tts) / 1000;
    row.elapsed = (end.ts - start.ts) / 1000;
    assert.ok(Math.abs(row.elapsed - row.layout) < 2, 'trace interval mismatch');
  }
}

async function measure(page, name, round) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setContent(`<!doctype html><meta charset="utf-8">
    <style>body{margin:0}button{width:120px;height:24px;padding:0;vertical-align:top}${rowStyle}</style>
    <div id="app"></div>`);
  await page.addScriptTag({ content: scripts.get(name) });
  await page.waitForFunction(() => document.querySelectorAll('#app button').length === 4);
  await page.addScriptTag({ path: join(import.meta.dirname, 'measure.js') });
  if (contained) await page.evaluate(() => list.classList.add('flick-fixed-rows'));
  if (edits) {
    // Keep a single list alive across both warmup and measurement. Every
    // edit after the first reads a previous version, never a fresh array.
    await page.evaluate(async () => {
      await action('create');
      verify('create');
    });
    if (geometry) await page.evaluate(fixed => verifyGeometry('create', false, fixed), contained);
  }
  const session = await page.context().newCDPSession(page);
  const marks = [];
  session.on('Tracing.dataCollected', ({ value }) => {
    marks.push(...value.filter(x => x.name === 'rows-start' || x.name === 'rows-end' || x.name === 'rows-dom'));
  });
  const rows = [];
  await session.send('Tracing.start', { categories: 'blink.user_timing' });
  for (let trial = -warmups; trial < repetitions; trial++) {
    for (const [index, op] of ops.entries()) {
      // Send matching clicks at different offsets into the frame for every app.
      const offset = ((trial + warmups + round * repetitions) * 7 + index * 3) % 16;
      if (visible && (op === 'one' || op === 'swap')) await page.evaluate(() => centerRow());
      await page.evaluate(ms => prepare(ms), offset);
      const observation = await page.evaluate(([key, trace]) => action(key, trace), [op, phases]);
      await page.evaluate(key => verify(key), op);
      if (geometry) await page.evaluate(([key, centered, fixed]) =>
        verifyGeometry(key, centered, fixed), [op, visible, contained]);
      assert.deepEqual(errors, []);
      rows.push({ name, round, trial, op, ...observation });
    }
  }
  const done = new Promise(resolve => session.once('Tracing.tracingComplete', resolve));
  await session.send('Tracing.end');
  await done;
  addTiming(rows, marks);
  return rows.filter(row => row.trial >= 0);
}

function stats(rows, key) {
  const values = rows.map(row => row[key]).sort((a, b) => a - b);
  const n = values.length;
  const median = (values[Math.floor((n - 1) / 2)] + values[Math.floor(n / 2)]) / 2;
  return { median, p95: values[Math.ceil(n * 0.95) - 1] };
}

// Group the five actions of one trial before taking medians. Summing
// independent percentiles does not measure a real workload.
function cycles(samples) {
  const trials = new Map();
  for (const { name, round, trial, layout, thread } of samples) {
    const key = [name, round, trial].join('/');
    if (!trials.has(key)) trials.set(key, { name, layout: 0, thread: 0 });
    const cycle = trials.get(key);
    cycle.layout += layout;
    cycle.thread += thread;
  }
  return names.map(name => {
    const rows = [...trials.values()].filter(row => row.name === name);
    assert.equal(rows.length, rounds * repetitions);
    return { name, layout: stats(rows, 'layout'), thread: stats(rows, 'thread') };
  });
}

function summarize(samples) {
  const summary = [];
  for (const name of names) {
    for (const op of ops) {
      const rows = samples.filter(row => row.name === name && row.op === op);
      assert.equal(rows.length, rounds * repetitions);
      const metrics = {};
      for (const key of ['layout', 'thread', 'dom', 'mutations', 'moved']) metrics[key] = stats(rows, key);
      if (phases) {
        metrics.threadDom = stats(rows, 'threadDom');
        metrics.threadLayout = stats(rows, 'threadLayout');
      }
      summary.push({ name, op, ...metrics });
    }
  }
  return summary;
}

const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN ? realpathSync(process.env.CHROME_BIN) : undefined,
});
try {
  const samples = [];
  const metadata = {
    date: new Date().toISOString(), os: [platform(), release(), arch()].join(' '),
    cpu: cpus()[0]?.model, node: process.version, chromium: browser.version(), viewport,
    rounds, warmups, repetitions, ops, phases, geometry, visible, contained, rowStyle, assets,
  };
  for (let round = 0; round < rounds; round++) {
    // Reverse each pair of rounds to balance early and late slots. Rotate
    // longer lineups between pairs to vary which implementations run first.
    const start = names.length > 2 ? Math.floor(round / 2) % names.length : 0;
    const order = names.slice(start).concat(names.slice(0, start));
    for (const name of round % 2 ? order.reverse() : order) {
      const page = await browser.newPage({ viewport });
      samples.push(...await measure(page, name, round));
      await page.close();
    }
  }
  const summary = summarize(samples);
  const totals = cycles(samples);
  writeFileSync(results, JSON.stringify({ ...metadata, samples, summary, totals }, null, 2) + '\n');
  const pair = metric => [metric.median, metric.p95].map(x => x.toFixed(2)).join('/');
  console.log(metadata.cpu, 'Chromium', metadata.chromium, 'median/p95, ms');
  console.table(summary.map(row => ({
    name: row.name, op: row.op, layout: pair(row.layout), cpu: pair(row.thread), dom: pair(row.dom),
    ...(phases ? { cpuToDom: pair(row.threadDom), cpuLayout: pair(row.threadLayout) } : {}),
    mutations: row.mutations.median, moved: row.op === 'swap' ? row.moved.median : '-',
  })));
  for (const { name, layout, thread } of totals) {
    console.log(name, 'cycle layout', pair(layout), 'cpu', pair(thread), assets[name].gzip, 'bytes gzip');
  }
  console.log(results);
} finally {
  await browser.close();
}
