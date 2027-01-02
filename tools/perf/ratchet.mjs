import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const targets = ['list', 'widgets', 'stream'];

export function summarize(name, frames) {
  if (!Array.isArray(frames) || frames.length === 0) {
    throw new Error('Missing samples for ' + name);
  }
  let allocations = 0;
  const times = [];
  for (const frame of frames) {
    if (!Number.isSafeInteger(frame?.ns) || frame.ns <= 0
      || !Number.isSafeInteger(frame.allocations) || frame.allocations < 0) {
      throw new Error('Invalid sample for ' + name);
    }
    allocations += frame.allocations;
    times.push(frame.ns);
  }
  if (!Number.isSafeInteger(allocations)) throw new Error('Allocation total overflow for ' + name);
  times.sort((a, b) => a - b);
  const samples = times.length;
  const percentile = percent => times[Math.ceil(samples * percent / 100) - 1] / 1e6;
  return {
    samples, p50Ms: percentile(50), p99Ms: percentile(99),
    allocationsPerFrame: allocations / samples,
  };
}

export function check(report, budgets) {
  for (const scenario of targets) {
    const { p99Ms, enforce } = budgets?.[scenario] ?? {};
    if (!Number.isFinite(p99Ms) || p99Ms <= 0 || typeof enforce !== 'boolean') {
      throw new Error('Invalid budget for ' + scenario);
    }
    const measured = summarize(scenario, report?.raw?.[scenario]);
    const summary = report.results?.[scenario];
    // DESKTOP_LIST_FRAMES can override the default count for the slow control.
    if ((scenario !== 'list' && measured.samples !== report.samples)
      || Object.entries(measured).some(([field, value]) => summary?.[field] !== value)) {
      throw new Error('Summary does not match raw samples for ' + scenario);
    }
    if (enforce && (report.profile !== 'release' || report.flickProfile !== 'release'
      || report.executor !== 'vm-int-columns' || report.vmTier !== 'Reference'
      || measured.samples < 100 || measured.p99Ms > p99Ms)) {
      throw new Error(scenario + ' requires 100+ vm-int-columns release samples with p99 <= ' + p99Ms + ' ms');
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = JSON.parse(readFileSync(process.argv[2] ?? 'bench/desktop/dist/results.json'));
  const budgets = JSON.parse(readFileSync(new URL('budgets.json', import.meta.url)));
  check(report, budgets);
  for (const name of targets) {
    console.log(name, report.results[name].p99Ms.toFixed(3), 'ms p99', budgets[name].enforce ? 'enforced' : 'report only');
  }
}
