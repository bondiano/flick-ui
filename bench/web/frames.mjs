import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join } from 'node:path';
import { timings } from './presentation.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_PATH ?? '../../tools/devtools/node_modules/playwright/index.mjs');
const dir = process.env.BUNDLES || join(import.meta.dirname, 'dist');
const output = process.env.RESULTS || join(dir, 'frames.json');
const names = (process.env.NAMES ?? 'flick,solid').split(',');
assert.ok(names.length >= 2 && new Set(names).size === names.length);
const scripts = new Map();
const hashes = {};
for (const name of names) {
  assert.match(name, /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/);
  const bytes = readFileSync(join(dir, name + '.js'));
  scripts.set(name, bytes.toString('utf8'));
  hashes[name] = createHash('sha256').update(bytes).digest('hex');
}
const smoke = process.argv.includes('--smoke');
const long = process.argv.includes('--long');
const rounds = smoke ? 1 : long ? 18 : 6;
const warmups = smoke ? 2 : 4;
const repetitions = smoke ? 4 : long ? 24 : 12;
const contained = process.argv.includes('--contained');
const style = contained ? readFileSync(join(import.meta.dirname, '../../packages/ui-web/css/fixed-rows.css'), 'utf8') : '';
const viewport = { width: 1280, height: 800 };
const keep = new Set(['Display::FrameDisplayed', 'AnimationFrame::Presentation', 'EventTiming', 'Paint', 'rows-mutated']);

async function setup(page, name) {
  await page.setContent(`<!doctype html><meta charset="utf-8">
    <style>body{margin:0}button{width:120px;height:24px;padding:0;vertical-align:top}${style}</style>
    <div id="app"></div>`);
  await page.addScriptTag({ content: scripts.get(name) });
  await page.addScriptTag({ path: join(import.meta.dirname, 'measure.js') });
  await page.evaluate(async fixed => {
    if (fixed) list.classList.add('flick-fixed-rows');
    await action('create');
    verify('create');
    verifyGeometry('create', false, fixed);
    window.inputs = [];
    for (const type of ['pointerdown', 'pointerup', 'click']) {
      document.addEventListener(type, event => {
        inputs.push({ type, trusted: event.isTrusted, target: event.target });
      }, true);
    }
    new MutationObserver(() => performance.mark('rows-mutated'))
      .observe(list, { childList: true, subtree: true, characterData: true });
  }, contained);
}

async function aim(page, op) {
  const pos = await page.evaluate(async op => {
    if (op === 'one') await centerRow();
    else scrollTo(0, 0);
    const target = op === 'one' ? list.children[499] : controls[2];
    const changed = op === 'one' ? target : list.children[1];
    function center(node) {
      const box = node.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      if (document.elementFromPoint(x, y) !== node) throw Error('Target is off screen or obscured');
      return { x, y };
    }
    center(changed);
    return center(target);
  }, op);
  await page.mouse.move(pos.x, pos.y);
  await page.waitForTimeout(75);
  return pos;
}

async function verifyInput(op) {
  const target = op === 'one' ? list.children[499] : controls[2];
  if (inputs.map(e => e.type).join() !== 'pointerdown,pointerup,click' ||
      inputs.some(e => !e.trusted || e.target !== target)) {
    throw Error('Unexpected input for ' + op + ' at scrollY=' + scrollY + ' ' +
      JSON.stringify(inputs.map(e => [e.type, e.trusted, e.target.localName, e.target.textContent.slice(0, 20)])));
  }
  if (document.visibilityState !== 'visible' || !document.hasFocus()) throw Error('Inactive benchmark window');
  inputs.length = 0;
  if (op === 'one') selected = !selected;
  else swapped = !swapped;
  verify(op);
}

async function block(page, session, name, round, op, samples) {
  const pos = await aim(page, op);
  for (let trial = -warmups; trial < repetitions; trial++) {
    const phase = ((trial + warmups + round * repetitions) * 7) % 16;
    await page.evaluate(async ({ op, phase, x, y }) => {
      const target = op === 'one' ? list.children[499] : controls[2];
      if (document.elementFromPoint(x, y) !== target) throw Error('Input position changed');
      await prepare(phase);
    }, { op, phase, ...pos });
    // Send down and up together. No synthetic timestamps, JS click,
    // forced layout or polling for a DOM update during the interval.
    const mouse = { ...pos, button: 'left', clickCount: 1 };
    await Promise.all([
      session.send('Input.dispatchMouseEvent', { ...mouse, type: 'mousePressed', buttons: 1 }),
      session.send('Input.dispatchMouseEvent', { ...mouse, type: 'mouseReleased', buttons: 0 }),
    ]);
    await page.waitForTimeout(75);
    await page.evaluate(verifyInput, op);
    samples.push({ name, round, op, trial, phase });
  }
}

async function measure(page, name, round) {
  const errors = [];
  const onError = e => errors.push(e.message);
  page.on('pageerror', onError);
  await page.goto('data:text/html,<!doctype html>');
  await page.bringToFront();
  await setup(page, name);
  const session = await page.context().newCDPSession(page);
  const events = [];
  const samples = [];
  session.on('Tracing.dataCollected', ({ value }) => events.push(...value.filter(e => keep.has(e.name))));
  await session.send('Tracing.start', { categories: 'devtools.timeline,blink.user_timing,benchmark' });
  try {
    for (const op of round % 2 ? ['swap', 'one'] : ['one', 'swap']) {
      await block(page, session, name, round, op, samples);
    }
    await page.waitForTimeout(100);
  } finally {
    const done = new Promise(resolve => session.once('Tracing.tracingComplete', resolve));
    await session.send('Tracing.end');
    await done;
    await session.detach();
    page.off('pageerror', onError);
    assert.deepEqual(errors, []);
  }
  if (process.env.TRACES) {
    mkdirSync(process.env.TRACES, { recursive: true });
    writeFileSync(join(process.env.TRACES, name + '-' + round + '.json'), JSON.stringify({ samples, events }));
  }
  return timings(events, samples).filter(s => s.trial >= 0);
}

function stats(values) {
  const v = values.toSorted((a, b) => a - b);
  const i = Math.floor(v.length / 2);
  return { median: (v[i] + v[(v.length - 1) >> 1]) / 2, p95: v[Math.ceil(v.length * .95) - 1] };
}

const browser = await chromium.launch({ executablePath: process.env.FRAME_CHROME, headless: false });
try {
  const samples = [];
  const rejected = [];
  const page = await browser.newPage({ viewport });
  for (let round = 0; round < rounds; round++) {
    const start = names.length > 2 ? Math.floor(round / 2) % names.length : 0;
    const order = names.slice(start).concat(names.slice(0, start));
    if (round % 2) order.reverse();
    // Never choose by timing. Re-run the whole pair for interference or
    // missing presentation evidence. DOM or application errors are fatal.
    for (let attempt = 0; ; attempt++) {
      const pair = [];
      try {
        for (const name of order) pair.push(...await measure(page, name, round));
        samples.push(...pair);
        break;
      } catch (error) {
        const reason = error.message.split('\n')[0];
        if (attempt >= 2 || !/^(?:page.evaluate: Error: (?:Input position changed|Unexpected input for|Inactive benchmark window)|missing or mistimed commit|no (?:display feedback|renderer presentation|paint between)|overlapping frames|incomplete input trace)/.test(reason)) throw error;
        rejected.push({ round, attempt, reason });
        console.warn('Invalid pair', round, reason);
      }
    }
    console.log('Round', round + 1, 'of', rounds);
  }
  const summary = [];
  for (const name of names) for (const op of ['one', 'swap']) {
    const rows = samples.filter(r => r.name === name && r.op === op);
    assert.equal(rows.length, repetitions * rounds);
    const row = { name, op };
    for (const key of ['inputToFrame', 'clickToFrame', 'inputToDom', 'clickDispatch', 'inputDelay', 'paintDuration']) {
      row[key] = stats(rows.map(r => r[key]));
    }
    summary.push(row);
    console.log(name, op, ...Object.values(row).slice(2).map(s => s.median.toFixed(3) + '/' + s.p95.toFixed(3)));
  }
  const metadata = { date: new Date().toISOString(), chromium: browser.version(), cpu: cpus()[0]?.model,
    viewport, hashes, contained, style, rounds, warmups, repetitions, rejected };
  writeFileSync(output, JSON.stringify({ ...metadata, samples, summary }, null, 2) + '\n');
} finally {
  await browser.close();
}
