import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check, summarize } from './ratchet.mjs';

function fixtures(samples = 120) {
  const budgets = {};
  const results = {};
  const raw = {};
  for (const scenario of ['list', 'widgets', 'stream']) {
    budgets[scenario] = { enforce: false, p99Ms: 8.3 };
    // Two slow frames reach p99 at 100 and 120 samples, regardless of input order.
    raw[scenario] = Array.from({ length: samples }, (_, i) => ({
      ns: i < 2 ? 8_300_000 : 3_000_000, allocations: 41 + (i % 2) * 2,
    }));
    results[scenario] = { samples, p50Ms: 3, p99Ms: 8.3, allocationsPerFrame: 42 };
  }
  return {
    report: { results, raw, samples, profile: 'release', flickProfile: 'release', executor: 'vm-int-columns', vmTier: 'Reference' },
    budgets,
  };
}

test('nearest ranks and mean allocations preserve raw frame order', () => {
  const frames = Array.from({ length: 101 }, (_, i) => ({ ns: (101 - i) * 1000, allocations: i }));
  assert.deepEqual(summarize('list', frames), {
    samples: 101, p50Ms: 0.051, p99Ms: 0.1, allocationsPerFrame: 50,
  });
  assert.equal(frames[0].ns, 101000);
});

test('report-only accepts slow control runs and an independent list count', () => {
  const { report, budgets } = fixtures();
  report.profile = 'debug';
  report.executor = 'reference-list';
  report.raw.list = [{ ns: 100_000_000, allocations: 0 }];
  report.results.list = { samples: 1, p50Ms: 100, p99Ms: 100, allocationsPerFrame: 0 };
  check(report, budgets);
  report.results.stream.allocationsPerFrame = -1;
  assert.throws(() => check(report, budgets), /stream/);
  delete report.results.widgets;
  assert.throws(() => check(report, budgets), /widgets/);
});

test('rejects missing data, invalid timings and corrupt allocation counts even outside p99', () => {
  const { report, budgets } = fixtures();
  for (const value of [null, [], {}, [null], [{ ns: 0, allocations: 0 }]]) {
    report.raw.list = value;
    assert.throws(() => check(report, budgets), /list/);
  }
  for (const frame of [
    { ns: Infinity }, { ns: -1 }, { ns: 1.5 }, { ns: '3000000' }, { ns: 2 ** 53 },
    { allocations: NaN }, { allocations: -1 }, { allocations: 1.5 },
    { allocations: Number.MAX_SAFE_INTEGER },
  ]) {
    const { report, budgets } = fixtures();
    Object.assign(report.raw.widgets[0], frame);
    assert.throws(() => check(report, budgets), /widgets/);
  }
});

test('rejects missing budgets and summaries inconsistent with raw frames', () => {
  for (const budget of [undefined, { enforce: true, p99Ms: 0 }, { enforce: 'false', p99Ms: 8.3 }]) {
    const { report, budgets } = fixtures();
    budgets.stream = budget;
    assert.throws(() => check(report, budgets), /stream/);
  }
  for (const field of ['samples', 'p50Ms', 'p99Ms', 'allocationsPerFrame']) {
    const { report, budgets } = fixtures();
    report.results.widgets[field] -= 1;
    assert.throws(() => check(report, budgets), /widgets/);
    delete report.results.widgets[field];
    assert.throws(() => check(report, budgets), /widgets/);
  }
  const { report, budgets } = fixtures();
  report.samples = 121;
  assert.throws(() => check(report, budgets), /widgets/);
  report.raw.list.pop();
  assert.throws(() => check(report, budgets), /list/);
});

test('enforcement requires both release profiles, the measured executor and 100+ samples', () => {
  const { report, budgets } = fixtures(100);
  budgets.widgets.enforce = true;
  check(report, budgets);
  for (const changes of [
    { profile: 'debug' }, { flickProfile: 'debug' }, { flickProfile: undefined },
    { executor: 'reference-list' }, { executor: undefined }, { vmTier: 'Engine' }, { vmTier: undefined },
  ]) {
    assert.throws(() => check({ ...report, ...changes }, budgets), /widgets/);
  }
  report.raw.widgets[0].ns = 8_300_001;
  report.raw.widgets[1].ns = 8_300_001;
  report.results.widgets.p99Ms = 8.300001;
  assert.throws(() => check(report, budgets), /widgets requires/);
  const short = fixtures();
  short.budgets.list.enforce = true;
  short.report.raw.list.length = 99;
  short.report.results.list = summarize('list', short.report.raw.list);
  assert.throws(() => check(short.report, short.budgets), /list requires/);
});

test('the published budgets trace each worst p99 to one of three complete release reports', () => {
  const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
  const budgets = read('./budgets.json');
  const reports = [1, 2, 3].map(n => {
    const path = `bench/desktop/linux-x64/${n}.json`;
    const report = read('../../' + path);
    check(report, budgets);
    assert.equal(report.dirty, false);
    return { path, report };
  });
  for (const { report } of reports) {
    for (const key of ['ui', 'vm', 'platform', 'warmup', 'samples', 'compiler', 'rust']) {
      assert.deepEqual(report[key], reports[0].report[key]);
    }
  }
  for (const name of ['list', 'widgets', 'stream']) {
    const budget = budgets[name];
    const worst = reports.reduce((a, b) =>
      a.report.results[name].p99Ms >= b.report.results[name].p99Ms ? a : b);
    assert.equal(budget.enforce, true);
    assert.equal(budget.p99Ms, 8.3);
    assert.equal(budget.report, worst.path);
    assert.deepEqual(budget.observed, worst.report.results[name]);
  }
});
