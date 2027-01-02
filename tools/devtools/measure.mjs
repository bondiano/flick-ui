// Measure from save to the first presented frame in a real, already running
// browser. Each cold attempt starts a fresh compiler and an empty output tree.
import { readFile, writeFile } from 'node:fs/promises';
import { arch, cpus, platform, release } from 'node:os';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { scratch } from './test/project.mjs';

const attempts = Number(process.env.PREVIEW_ATTEMPTS ?? 5);
if (!Number.isSafeInteger(attempts) || attempts < 1) throw Error('Invalid PREVIEW_ATTEMPTS');
const browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: 'chrome' });
const report = {
  system: [platform(), release(), arch(), cpus()[0]?.model],
  compiler: execFileSync('flick', ['--version'], { encoding: 'utf8' }).trim(),
  node: process.version, browser: browser.version(), attempts, stories: {},
};
function summary(raw) {
  const sorted = raw.toSorted((a, b) => a - b);
  const rank = q => sorted[Math.ceil(sorted.length * q) - 1] ?? null;
  return { p50: rank(.5), p95: rank(.95), ms: raw };
}
async function timed(page, label, action) {
  const start = performance.now();
  await action();
  await page.getByText(label, { exact: true }).waitFor();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  return Math.round(performance.now() - start);
}
try {
  for (const [story, file, label] of [['counter', 'Counter', 'Increment'], ['populated', 'Note', 'Clear note']]) {
    const cold = [], edit = [], errors = [];
    for (let i = 0; i < attempts; i++) {
      const session = await scratch();
      const page = await browser.newPage();
      page.setDefaultTimeout(90000);
      try {
        cold.push(await timed(page, label, async () => page.goto(await session.start() + '/preview?story=' + story)));
        const path = resolve(session.project, 'src/' + file + '.fl');
        const source = await readFile(path, 'utf8');
        edit.push(await timed(page, label + '!', () => writeFile(path, source.replace(JSON.stringify(label), JSON.stringify(label + '!')))));
      } catch (error) { errors.push(error.message); }
      finally { await page.close(); await session.close(); }
    }
    report.stories[story] = { cold: summary(cold), edit: summary(edit), errors };
    if (errors.length) process.exitCode = 1;
  }
} finally { await browser.close(); }
await writeFile('.flick/preview-timings.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report));
