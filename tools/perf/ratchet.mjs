import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function check(report, budgets) {
  for (const scenario of ['list', 'widgets', 'stream']) {
    const { p99Ms, enforce } = budgets[scenario];
    const sample = report.results[scenario];
    if (!Number.isFinite(p99Ms) || p99Ms <= 0 || typeof enforce !== 'boolean'
      || !Number.isFinite(sample?.p99Ms) || sample.p99Ms <= 0
      || !Number.isFinite(sample.p50Ms) || sample.p50Ms <= 0 || sample.p50Ms > sample.p99Ms
      || !Number.isFinite(sample.allocationsPerFrame) || sample.allocationsPerFrame < 0) {
      throw new Error('Invalid measurement or budget for ' + scenario);
    }
    if (enforce && (report.profile !== 'release' || !Number.isSafeInteger(sample.samples) || sample.samples < 100 || sample.p99Ms > p99Ms)) {
      throw new Error(scenario + ' requires 100+ release samples with p99 <= ' + p99Ms + ' ms');
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = JSON.parse(readFileSync(process.argv[2] ?? 'bench/desktop/dist/results.json'));
  const budgets = JSON.parse(readFileSync(new URL('budgets.json', import.meta.url)));
  check(report, budgets);
  for (const [name, budget] of Object.entries(budgets)) {
    console.log(name, report.results[name].p99Ms.toFixed(3), 'ms p99', budget.enforce ? 'enforced' : 'report only');
  }
}
