// Compile the two spellings with identical module identities and public API.
// Import from separate output directories to avoid the Node module cache.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { cpus } from 'node:os';

const root = resolve('packages/ui-web/examples/orders');
const explicit = { Filters: join(root, 'test/Orders/Explicit.fl'), Requests: resolve('bench/web/authoring/Requests.fl') };
const flags = ['--offline', '--profile', 'release', '--target', 'js', '--warnings-as-errors'];
const summary = { compiler: execFileSync('flick', ['--version'], { encoding: 'utf8' }).trim(),
  revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  cpu: cpus()[0].model, node: process.version, flags, warmup: 4, runs: 15, cycles: 5000, samples: [] };

async function build(dir, form) {
  await mkdir(join(dir, 'src/Orders'), { recursive: true });
  for (const name of ['flick.toml', 'flick.lock', 'src/Orders/Contract.fl']) {
    await cp(join(root, name), join(dir, name));
  }
  await symlink(resolve('packages/ui-web/node_modules'), join(dir, 'node_modules'));
  await writeFile(join(dir, 'package.json'), '{"type":"module"}');
  await cp('bench/web/authoring/Run.fl', join(dir, 'src/Orders/Run.fl'));
  const results = { form, modules: {} };
  for (const name of ['Filters', 'Requests']) {
    const file = 'src/Orders/' + name + '.fl';
    const body = await readFile(form === 'generated' ? join(root, file) : explicit[name], 'utf8');
    await writeFile(join(dir, file), body.replace('module Orders.Explicit', 'module Orders.Filters')
      .replace('  ui_sources,\n', ''));
  }
  const start = performance.now();
  execFileSync('flick', ['build', ...flags], { cwd: dir, stdio: ['ignore', 'pipe', 'inherit'] });
  results.compileMs = +(performance.now() - start).toFixed(2);
  const modules = {};
  for (const name of ['Filters', 'Requests', 'Run']) {
    const file = join(dir, 'dist/Orders', name + '.js');
    const bytes = await readFile(file);
    modules[name] = await import(pathToFileURL(file));
    if (name !== 'Run') results.modules[name] = { bytes: bytes.length, gzip: gzipSync(bytes).length };
  }
  summary.samples.push(results);
  return { ...modules, results };
}

function prepare({ Filters: F, Requests: R, Run }) {
  const props = { disabled: false }, draft = F.DraftChanged('Анна');
  const shipment = { query: 'Анна', operation: 'fixture-1', id: '1042', version: 1 };
  function handlers() {
    const edit = F.update(props)(F.init)(draft);
    const search = F.update(props)(edit._0)(F.Search);
    const clear = F.update(props)(search._0)(F.Reset);
    return [search._1[0]._0._0, clear._0.draft, clear._1.length];
  }
  function call(request) {
    const [name, policy] = R.policy(request);
    const completion = Run.call(request);
    return [name, policy._tag.split('#')[0], completion._tag.split('#')[0], completion._0.revision ?? completion._0._1];
  }
  function commands() {
    return [call(R.load_orders({ query: 'Анна' })), call(R.ship_order(shipment)),
      call(R.receipt(shipment))];
  }
  assert.deepEqual(handlers(), ['Анна', '', 2]);
  assert.deepEqual(commands(), [['LoadOrders', 'Latest', 'Loaded', 1],
    ['ShipOrder', 'Exhaust', 'Shipped', 1], ['Receipt', 'Exhaust', 'Checked', 1]]);
  return { handlers, commands };
}

const dirs = [];
try {
  const forms = [];
  for (const form of ['generated', 'explicit']) {
    const dir = await mkdtemp(join(root, '../.orders-authoring-'));
    dirs.push(dir);
    const modules = await build(dir, form);
    forms.push({ ...prepare(modules), results: modules.results });
  }
  for (let r = -summary.warmup; r < summary.runs; r++) {
    for (const form of forms.reverse()) {
      for (const name of ['handlers', 'commands']) {
        const run = form[name];
        const expected = run();
        let last;
        const start = performance.now();
        for (let i = 0; i < summary.cycles; i++) last = run();
        const us = (performance.now() - start) * 1000 / summary.cycles;
        assert.deepEqual(last, expected);
        if (r >= 0) (form.results[name + 'Us'] ??= []).push(+us.toFixed(4));
      }
    }
  }
  console.log(JSON.stringify(summary, null, 2));
} finally {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
}
