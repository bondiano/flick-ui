import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check } from './ratchet.mjs';

function fixtures() {
  const budgets = {};
  const results = {};
  for (const scenario of ['list', 'widgets', 'stream']) {
    budgets[scenario] = { enforce: false, p99Ms: 8.3 };
    results[scenario] = { samples: 120, p50Ms: 3, p99Ms: 8.3, allocationsPerFrame: 42 };
  }
  return { report: { results, samples: 120, profile: 'release' }, budgets };
}

test('report-only targets accept a valid miss and reject corrupt data', () => {
  const { report, budgets } = fixtures();
  report.results.list.p99Ms = 100;
  check(report, budgets);
  report.results.stream.allocationsPerFrame = -1;
  assert.throws(() => check(report, budgets), /stream/);
  delete report.results.widgets;
  assert.throws(() => check(report, budgets), /widgets/);
});

test('enforcement requires a release run with enough samples at or below target', () => {
  const { report, budgets } = fixtures();
  budgets.widgets.enforce = true;
  check(report, budgets);
  report.results.widgets.samples = 99;
  assert.throws(() => check(report, budgets), /widgets/);
  delete report.results.widgets.samples;
  assert.throws(() => check(report, budgets), /widgets/);
  report.results.widgets.samples = 120;
  assert.throws(() => check({ ...report, profile: 'debug' }, budgets), /widgets/);
  report.results.widgets.p99Ms = 8.301;
  assert.throws(() => check(report, budgets), /widgets/);
});
