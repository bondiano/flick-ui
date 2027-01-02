import { execFileSync, spawn } from 'node:child_process';
import { writeFileSync, readFileSync } from 'node:fs';
import { cpus, arch, platform, release } from 'node:os';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { join } from 'node:path';
import { check, summarize } from '../../tools/perf/ratchet.mjs';

const profile = process.argv[2];
const executor = process.env.DESKTOP_EXECUTOR ?? 'vm-int-columns';
if (!['vm-int-columns', 'reference-list'].includes(executor)) throw new Error('Invalid DESKTOP_EXECUTOR');
const warmup = Number(process.env.DESKTOP_WARMUP ?? 5);
const samples = Number(process.env.DESKTOP_FRAMES ?? 120);
const listSamples = Number(process.env.DESKTOP_LIST_FRAMES ?? samples);
if (![samples, warmup, listSamples].every(Number.isSafeInteger) || samples < 1 || listSamples < 1
  || warmup < 0 || Math.max(samples, listSamples) + warmup > 1_000_000) {
  throw new Error('Invalid desktop sample count');
}
const results = {};
const raw = { list: [], widgets: [], stream: [], history: [] };
const info = (exe, ...args) => execFileSync(exe, args, { encoding: 'utf8' }).trim();
const report = {
  profile, flickProfile: 'release', warmup, samples, repetitions: 1, permutationStride: 197, seed: 0, executor, vmTier: 'Reference',
  platform: [platform(), release(), arch(), cpus()[0]?.model],
  compiler: info('flick', '--version'), rust: info('rustc', '--version'),
  dirty: Boolean(info('git', 'status', '--porcelain', '--', 'bench/desktop', 'desktop/runner', 'tools/perf')),
  ui: info('git', 'rev-parse', 'HEAD'), vm: readFileSync('.flick/desktop-lang/.revision', 'utf8').trim(),
  results, raw,
};
const child = spawn(join(process.env.CARGO_TARGET_DIR ?? 'desktop/target', profile, 'desktop-perf'),
  ['bench/desktop/dist/library.fvm', String(warmup), String(samples), 'desktop/runner/examples/dist/library.fvm', String(listSamples), executor], { stdio: ['ignore', 'pipe', 'inherit'] });
const exit = once(child, 'close');
for await (const line of createInterface({ input: child.stdout })) {
  const [name, ns, allocs] = line.split(',');
  if (!Object.hasOwn(raw, name) || !/^\d+$/.test(ns) || !/^\d+$/.test(allocs)) throw new Error('Invalid frame ' + line);
  raw[name].push({ ns: Number(ns), allocations: Number(allocs) });
}
if ((await exit)[0] !== 0) throw new Error('Benchmark failed');
for (const [name, frames] of Object.entries(raw)) {
  const count = name === 'list' ? listSamples : samples;
  if (frames.length !== count) throw new Error('Missing samples for ' + name);
  results[name] = summarize(name, frames);
}
const quarter = Math.max(1, Math.floor(samples / 4));
const mean = rows => rows.reduce((sum, row) => sum + row.ns, 0) / rows.length / 1e6;
report.history = {
  quarter,
  firstMeanMs: mean(raw.history.slice(0, quarter)),
  lastMeanMs: mean(raw.history.slice(-quarter)),
};
console.table(results);
console.log(report.history);
// Controls and debug runs remain available without replacing a release series.
const diagnostic = executor !== 'vm-int-columns' || profile !== 'release';
const file = diagnostic ? 'diagnostic.json' : 'results.json';
writeFileSync('bench/desktop/dist/' + file, JSON.stringify(report, null, 2) + '\n');
console.log(executor, 'bench/desktop/dist/' + file);
if (!diagnostic) check(report, JSON.parse(readFileSync('tools/perf/budgets.json')));
