import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { arch, cpus, platform, release } from 'node:os';
import { pathToFileURL } from 'node:url';

const widths = new Map([['desk.cpu', 10], ['desk.q', 4], ['desk.g', 3], ['desk.p', 2]]);

function integer(value, label) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0) throw new Error('Invalid ' + label);
  return number;
}

function readTrace(trace) {
  const frames = new Map();
  const inputs = new Map();
  let clock = null;
  for (const line of trace.split(/\r?\n/)) {
    const [type, ...fields] = line.split(',');
    if (type === 'desk.clock') {
      const [mode, hz] = fields;
      if (clock || fields.length !== 2 ||
        !(mode === 'display' && /^[1-9]\d{0,2}$/.test(hz) || mode === 'unpaced' && hz === '0')) {
        throw new Error('Invalid or duplicate clock record');
      }
      clock = { mode, requestedHz: Number(hz) || null };
      continue;
    }
    if (!widths.has(type)) continue;
    if (fields.length !== widths.get(type) || fields.some(x => !/^\d{1,20}$/.test(x))) {
      throw new Error('Malformed ' + type + ' record');
    }
    const index = type === 'desk.cpu' ? integer(fields.shift(), 'input index') : null;
    const serial = integer(fields.shift(), 'serial');
    if (!serial || index === 0) throw new Error('Indices and serials start at one');
    const frame = frames.get(serial) ?? { serial, gpu: [] };
    frames.set(serial, frame);
    if (type === 'desk.g') {
      const [startCaNs, endCaNs] = fields;
      if (BigInt(startCaNs) === 0n || BigInt(endCaNs) < BigInt(startCaNs)) {
        throw new Error('Invalid GPU timestamps at serial ' + serial);
      }
      frame.gpu.push({ startCaNs, endCaNs });
    } else if (type === 'desk.q') {
      if (frame.queue) throw new Error('Duplicate present request at serial ' + serial);
      const [epochNs, caNs, buffers] = fields;
      frame.queue = { epochNs, caNs, buffers: integer(buffers, 'buffer count') };
    } else if (type === 'desk.p') {
      if (frame.presentedCaNs !== undefined) throw new Error('Duplicate display callback at serial ' + serial);
      frame.presentedCaNs = fields[0];
    } else {
      if (frame.index || inputs.has(index)) throw new Error('Duplicate CPU input or serial ' + serial);
      frame.index = index;
      frame.endEpochNs = fields.shift();
      const names = ['inputToProbeNs', 'inputToReceiptNs', 'frameNs', 'paintNs', 'acquireNs', 'drawCalls', 'damagePx'];
      names.forEach((name, i) => { frame[name] = integer(fields[i], name); });
      if (!frame.inputToProbeNs || frame.inputToReceiptNs > frame.inputToProbeNs
        || !frame.frameNs || frame.paintNs > frame.frameNs) {
        throw new Error('Invalid CPU durations at input ' + index);
      }
      inputs.set(index, frame);
    }
  }
  return { inputs, frames, clock };
}

// Metal timestamps are in the Core Animation clock. Translate the input
// through the two near-simultaneous clock readings at its present request.
// Keep absolute timestamps as decimal strings in JSON to preserve nanoseconds.
function joinFrame(frame) {
  const { queue, gpu, serial } = frame;
  if (!queue.buffers || gpu.length !== queue.buffers) {
    throw new Error(`GPU buffers at serial ${serial}: expected ${queue.buffers}, got ${gpu.length}`);
  }
  if (!BigInt(queue.caNs) || !BigInt(queue.epochNs) || !BigInt(frame.endEpochNs)) {
    throw new Error('Missing clock anchor at serial ' + serial);
  }
  const inputEpoch = BigInt(frame.endEpochNs) - BigInt(frame.inputToProbeNs);
  // Serial numbers come from independent probes. The synchronous present
  // request must belong to this input, after receipt and before frame_ended.
  const receiptEpoch = inputEpoch + BigInt(frame.inputToReceiptNs);
  if (BigInt(queue.epochNs) + 1000n < receiptEpoch || BigInt(queue.epochNs) > BigInt(frame.endEpochNs)) {
    throw new Error('Metal handoff outside CPU frame at serial ' + serial);
  }
  const input = BigInt(queue.caNs) + (inputEpoch - BigInt(queue.epochNs));
  const starts = gpu.map(g => BigInt(g.startCaNs));
  const ends = gpu.map(g => BigInt(g.endCaNs));
  const start = starts.reduce((a, b) => a < b ? a : b);
  const end = ends.reduce((a, b) => a > b ? a : b);
  const busy = ends.reduce((sum, t, i) => sum + t - starts[i], 0n);
  const presented = BigInt(frame.presentedCaNs);
  if (presented && presented < end) {
    throw new Error('Invalid input to display: presented before GPU completion at serial ' + serial);
  }
  return {
    ...frame, inputEpochNs: String(inputEpoch), inputCaNs: String(input),
    gpuStartCaNs: String(start), gpuEndCaNs: String(end),
    gpuSpanNs: integer(end - start, 'GPU span'),
    gpuBufferSumNs: integer(busy, 'GPU busy sum'),
    inputToGpuEndNs: integer(end - input, 'input to GPU completion'),
    inputToPresentNs: presented ? integer(presented - input, 'input to display') : null,
    presentIntervalNs: null,
  };
}

function summarize(values) {
  const times = values.filter(v => v !== null).sort((a, b) => a - b);
  const samples = times.length;
  const rank = p => samples ? times[Math.ceil(samples * p / 100) - 1] / 1e6 : null;
  return { samples, p50Ms: rank(50), p99Ms: rank(99), maxMs: rank(100) };
}

export function analyze(trace, warmup, samples) {
  const total = warmup + samples;
  if (![warmup, samples].every(Number.isSafeInteger) || warmup < 0 || samples < 1 || total > 10_000) {
    throw new Error('Invalid Desk frame counts');
  }
  const { inputs, frames, clock } = readTrace(trace);
  if (inputs.size !== total) throw new Error(`Expected ${total} CPU inputs, got ${inputs.size}`);
  let previous = 0;
  let missing = 0;
  for (let index = 1; index <= total; index++) {
    const frame = inputs.get(index);
    if (!frame || frame.serial <= previous) throw new Error('Invalid frame sequence at input ' + index);
    previous = frame.serial;
    if (!frame.queue || frame.presentedCaNs === undefined) missing++;
  }
  if (missing) throw new Error(`Missing present request or display callback for ${missing} frame(s)`);
  const raw = [];
  let first;
  let last;
  let delivered = 0;
  for (let index = 1; index <= total; index++) {
    const frame = joinFrame(inputs.get(index));
    if (index <= warmup) continue;
    raw.push(frame);
    const time = BigInt(frame.presentedCaNs);
    if (!time) continue;
    if (last !== undefined) {
      if (time <= last) throw new Error('Non-increasing presentation time at input ' + index);
      frame.presentIntervalNs = integer(time - last, 'presentation interval');
    }
    first ??= time;
    last = time;
    delivered++;
  }
  const deliveredFps = delivered >= 2 ? (delivered - 1) * 1e9 / integer(last - first, 'display duration') : null;
  const metrics = ['inputToProbe', 'inputToReceipt', 'frame', 'paint', 'acquire',
    'gpuSpan', 'gpuBufferSum', 'inputToGpuEnd', 'inputToPresent', 'presentInterval'];
  const summary = Object.fromEntries(metrics.map(name =>
    [name, summarize(raw.map(frame => frame[name + 'Ns']))]));
  return {
    warmup, samples, delivered, skipped: samples - delivered, missing, deliveredFps,
    unrelatedFrames: frames.size - inputs.size,
    clock, workBudgetMs: 8.3,
    gpuDeadlineMisses: raw.filter(f => f.inputToGpuEndNs > 8300000).length,
    longIntervals: raw.filter(f => f.presentIntervalNs > 1.5e9 / 120).length,
    summary, raw,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [trace, output, warmup, samples] = process.argv.slice(2);
  if (process.argv.length !== 6 || !/^\d+$/.test(warmup) || !/^\d+$/.test(samples)) {
    throw new Error('Usage: node tools/perf/desk.mjs TRACE OUTPUT WARMUP SAMPLES');
  }
  const measured = analyze(readFileSync(trace, 'utf8'), Number(warmup), Number(samples));
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  const report = {
    ui: git('rev-parse', 'HEAD'),
    dirty: Boolean(git('status', '--porcelain', '--', 'desktop', 'packages/ui-core', 'examples/flick-desk', 'tools/perf')),
    vm: readFileSync('.flick/desktop-lang/.revision', 'utf8').trim(),
    zgui: git('-C', '.flick/zgui', 'rev-parse', 'HEAD'),
    platform: [platform(), release(), arch(), cpus()[0]?.model],
    ...measured,
  };
  writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
  console.table(report.summary);
  console.log('Clock', report.clock?.mode ?? 'unknown', 'requested Hz', report.clock?.requestedHz ?? 'none',
    'input to GPU over 8.3 ms', report.gpuDeadlineMisses, 'display intervals over 12.5 ms', report.longIntervals);
  console.log('Displayed', report.delivered, 'of', report.samples, 'frames, skipped', report.skipped,
    'missing', report.missing, 'fps', report.deliveredFps?.toFixed(2) ?? 'unavailable');
}
