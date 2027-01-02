import assert from 'node:assert/strict';
import test from 'node:test';
import { analyze } from './desk.mjs';

const epoch = 1700000000000000001n;
const ca = 10000000000000001n;

function records(index, serial, { skipped = false, cpu = 1000023 } = {}) {
  const offset = BigInt(serial) * 10000000n;
  const time = ca + offset;
  return [
    ['desk.cpu', index, serial, epoch + offset + 23n, cpu, 300000, 700000, 250000, 41000, 13, 4096],
    ['desk.q', serial, epoch + offset, time, 2],
    ['desk.g', serial, time + 5n, time + 15n],
    ['desk.g', serial, time + 30n, time + 55n],
    ['desk.p', serial, skipped ? 0 : time + 3000000n],
  ].map(fields => fields.join(','));
}

test('joins asynchronous Metal records by serial, excluding warmup and unrelated repaints', () => {
  const trace = [
    'startup diagnostic', ...records(0, 1).slice(1),
    ...records(1, 2, { cpu: 100000000 }), ...records(2, 3),
    ...records(3, 4, { skipped: true }), ...records(4, 5),
    ...records(0, 6).slice(1), 'stderr: missing font',
  ].reverse().join('\r\n');
  const result = analyze(trace, 1, 3);
  assert.equal(result.unrelatedFrames, 2);
  assert.equal(result.delivered, 2);
  assert.equal(result.skipped, 1);
  assert.equal(result.missing, 0);
  assert.equal(result.deliveredFps, 50);
  assert.deepEqual(result.raw.map(f => f.serial), [3, 4, 5]);
  assert.deepEqual(result.raw.map(f => f.presentIntervalNs), [null, null, 20000000]);
  assert.deepEqual(result.raw.map(f => f.inputToPresentNs), [4000000, null, 4000000]);
  const frame = JSON.parse(JSON.stringify(result.raw[0]));
  assert.equal(frame.inputEpochNs, String(epoch + 29000000n));
  assert.equal(frame.inputCaNs, String(ca + 29000000n));
  assert.equal(frame.queue.buffers, 2);
  assert.equal(frame.gpu.length, 2);
  assert.equal(frame.gpuStartCaNs, String(ca + 30000005n));
  assert.equal(frame.gpuEndCaNs, String(ca + 30000055n));
  assert.equal(frame.damagePx, 4096);
  assert.equal(frame.drawCalls, 13);
  const expected = {
    inputToProbe: 1.000023, inputToReceipt: 0.3, frame: 0.7, paint: 0.25, acquire: 0.041,
    gpuSpan: 0.00005, gpuBufferSum: 0.000035, inputToGpuEnd: 1.000055, inputToPresent: 4, presentInterval: 20,
  };
  for (const [name, ms] of Object.entries(expected)) {
    const samples = { inputToPresent: 2, presentInterval: 1 }[name] ?? 3;
    assert.deepEqual(result.summary[name], { samples, p50Ms: ms, p99Ms: ms, maxMs: ms });
  }
});

test('nearest ranks preserve slow outliers independently of actual display frequency', () => {
  const trace = Array.from({ length: 100 }, (_, i) =>
    records(i + 1, i + 1, { cpu: (100 - i) * 1000000 })).flat().join('\n');
  const result = analyze(trace, 0, 100);
  assert.deepEqual(result.summary.inputToProbe, { samples: 100, p50Ms: 50, p99Ms: 99, maxMs: 100 });
  assert.equal(result.deliveredFps, 100);
  assert.equal(result.workBudgetMs, 8.3);
});

test('zero display times count as skipped and insufficient presentations have no FPS', () => {
  for (const skipped of [true, false]) {
    const result = analyze(records(1, 1, { skipped }).join('\n'), 0, 1);
    assert.equal(result.skipped, Number(skipped));
    assert.equal(result.deliveredFps, null);
    assert.equal(result.summary.inputToPresent.samples, skipped ? 0 : 1);
    assert.equal(result.summary.inputToPresent.maxMs, skipped ? null : 4);
    assert.equal(result.summary.presentInterval.p50Ms, null);
    assert.equal(result.summary.inputToGpuEnd.samples, 1);
  }
});

test('rejects missing input, queue, GPU and display records, even in warmup', () => {
  for (const [i, reason] of [[0, /CPU inputs/], [1, /Missing present/], [2, /expected 2, got 1/], [4, /Missing present/]]) {
    const lines = [...records(1, 1), ...records(2, 2)];
    lines.splice(i, 1);
    assert.throws(() => analyze(lines.join('\n'), 1, 1), reason);
  }
});

test('rejects duplicate inputs, requests, surplus buffers and duplicate display callbacks', () => {
  const lines = records(1, 1);
  for (const index of [0, 1, 2, 4]) {
    assert.throws(() => analyze([...lines, lines[index]].join('\n'), 0, 1), /Duplicate|expected 2, got 3/);
  }
});

test('rejects corrupted fields, durations, clocks and sequences', () => {
  const trace = records(1, 1).join('\n');
  for (const [from, to, reason] of [
    ['desk.q,1', 'desk.q,1,1', /Malformed/],
    ['desk.p,1', 'desk.p,-1', /Malformed/],
    ['desk.cpu,1', 'desk.cpu,2', /sequence/],
    ['desk.cpu,1', 'desk.cpu,0', /start at one/],
    [',4096', ',9007199254740992', /damagePx/],
    [',300000,', ',3000000,', /CPU durations/],
    [',250000,', ',800000,', /CPU durations/],
    [String(ca + 10000005n), '0', /GPU timestamps/],
    [String(ca + 10000015n), '1', /GPU timestamps/],
    [String(epoch + 10000000n), '0', /clock anchor/],
    [String(ca + 13000000n), '1', /input to display/],
  ]) assert.throws(() => analyze(trace.replace(from, to), 0, 1), reason);
  const later = records(2, 2, { cpu: 20000000 });
  later[4] = 'desk.p,2,' + (ca + 13000000n);
  later[2] = later[3] = 'desk.g,2,' + (ca + 11000000n) + ',' + (ca + 12000000n);
  assert.throws(() => analyze([trace, ...later].join('\n'), 0, 2), /Non-increasing/);
  for (const counts of [[-1, 2], [0, 0], [1, 10000], [0, 1.5]]) {
    assert.throws(() => analyze(trace, ...counts), /frame counts/);
  }
});

test('rejects adjacent-frame handoffs and display before completed drawing', () => {
  const valid = records(1, 1);
  for (const other of [0, 2]) {
    const trace = [...valid];
    trace[1] = records(1, other)[1].replace('desk.q,' + other, 'desk.q,1');
    assert.throws(() => analyze(trace.join('\n'), 0, 1), /handoff outside/);
  }
  valid[4] = 'desk.p,1,' + (ca + 10000015n);
  assert.throws(() => analyze(valid.join('\n'), 0, 1), /before GPU/);
});

test('distinguishes requested refresh, displayed intervals and GPU deadlines', () => {
  const trace = ['desk.clock,display,120', ...records(1, 1, { cpu: 9000000 }),
    ...records(2, 2), ...records(3, 3, { skipped: true }), ...records(4, 4)].join('\n');
  const result = analyze(trace, 0, 4);
  assert.deepEqual(result.clock, { mode: 'display', requestedHz: 120 });
  assert.equal(result.gpuDeadlineMisses, 1);
  assert.equal(result.longIntervals, 1);
  assert.equal(result.deliveredFps, 2e9 / 30000000);
  assert.throws(() => analyze('desk.clock,unpaced,0\n' + trace, 0, 4), /clock record/);
  assert.throws(() => analyze(trace.replace('display,120', 'display,0'), 0, 4), /clock record/);
});
