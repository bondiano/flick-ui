import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { checkWidgets } from '../../ui-web/compiler/widgets.mjs';
import { widgets } from '../../ui-web/examples/orders/widgets.mjs';

const root = new URL('../', import.meta.url);
const read = file => readFile(new URL(file, root), 'utf8');
const flick = (...args) => promisify(execFile)('flick', ['--offline', ...args], { cwd: root });

test('checked Orders IR requires its real browser adapter before staging', async t => {
  const cache = new URL('.flick/', root);
  await mkdir(cache, { recursive: true });
  const dir = await mkdtemp(new URL('widgets-', cache));
  t.after(() => rm(dir, { recursive: true, force: true }));
  async function build(project, profile) {
    const dist = join(dir, profile);
    await flick('build', '--project', project, '--profile', profile, '--target', 'js',
      '--emit-ir=json', '--warnings-as-errors', '--out-dir', dist);
    return JSON.parse(await readFile(join(dist, 'program.ir.json'), 'utf8'));
  }
  const required = await build('../ui-web/examples/orders', 'release');
  const empty = host => host.registerWidgets();
  assert.deepEqual(checkWidgets(required, widgets), []);
  const errors = checkWidgets(required, empty);
  assert.equal(errors.length, 1);
  const [{ path, start, end, message }] = errors;
  assert.match(path, /Orders\/Summary\.fl$/);
  assert.equal(Buffer.from(await read(path)).subarray(start, end).toString(), 'Progress.web');
  assert.match(message, /Missing Web widget adapter OrdersProgress@1 for Ui\.OrdersProgress\.web/);
  for (const change of [{ version: 2 }, { target: 'Desktop' }, { mapping: 'Other.web' }]) {
    const wrong = host => host.registerWidgets({ ...host.ordersProgress, ...change });
    assert.deepEqual(checkWidgets(required, wrong), errors);
  }
  // Move the checked expression out of its named value. Each item must be
  // the only remaining use, or a missed item could appear to pass.
  const summary = required.modules.find(m => m.name === 'Orders.Summary');
  const body = summary.items.find(i => i.kind.Value?.name === 'client').kind.Value.body;
  const withItem = kind => ({
    ...required,
    modules: required.modules.map(m => m === summary ? { ...m, items: [{ kind }] } : m),
  });
  for (const kind of [
    { Destructure: { body } },
    { Instance: { methods: [['render', body]] } },
    { Foreign: { catch: body } },
  ]) {
    assert.deepEqual(checkWidgets(withItem(kind), empty), errors);
    assert.deepEqual(checkWidgets(withItem(kind), widgets), []);
  }
  const progress = required.modules.find(m => m.name === 'Ui.OrdersProgress');
  const inline = progress.items.find(i => i.kind.Value?.name === 'web').kind.Value.body;
  const invalid = checkWidgets(withItem({ Destructure: { body: inline } }), widgets);
  assert.equal(invalid.length, 1);
  assert.match(invalid[0].message, /named top-level value/);
  const optional = await build('../ui-web', 'debug');
  assert.match(JSON.stringify(optional.modules.find(m => m.name === 'Ui.ToolbarExample')), /"name":"optional"/);
  assert.deepEqual(checkWidgets(optional, empty), []);
});

test('widget mapping, target, output, private props and identity fail at the authored calls', async () => {
  const file = 'fixtures/WidgetErrors.fl';
  const source = await read(file);
  const modules = ['src/Ui/Core.fl', 'src/Ui/Node.fl', 'src/Ui/Widget.fl', '../ui-web/src/Ui/OrdersProgress.fl'];
  await assert.rejects(flick('check', '--diagnostics', 'json', ...modules, file), failure => {
    const diagnostics = failure.stderr.trim().split('\n').map(line => JSON.parse(line));
    const expected = [
      ['None', /Mapping Web OrdersProgress.*Option/],
      ['Progress.web', /Mapping Desktop OrdersProgress.*Mapping Web OrdersProgress/],
      ['Some String.to_upper', /Output -> .*String -> String/],
      ['secret', /shipped : Int; total : Int.*session : String/],
      ['mapping', /Mapping Web OrdersProgress.*Mapping Web Other/],
    ];
    assert.equal(diagnostics.length, expected.length);
    for (const [index, { path, code, message, range }] of diagnostics.entries()) {
      const [token, reason] = expected[index];
      assert.deepEqual([path, code, source.slice(range.start, range.end)], [file, 'FLICK-T003', token]);
      assert.match(message, reason);
    }
    return true;
  });
});

test('local refs reject foreign, inaccessible and forged targets and incomplete profiles at source', async () => {
  const file = 'fixtures/LocalErrors.fl';
  const source = await read(file);
  const modules = ['src/Ui/Core.fl', 'src/Ui/Node.fl', 'src/Ui/Local.fl',
    '../ui-web/src/Ui/Web/Local.fl', 'fixtures/PrivateField.fl'];
  await assert.rejects(flick('check', '--diagnostics', 'json', ...modules, file), failure => {
    const diagnostics = failure.stderr.trim().split('\n').map(line => JSON.parse(line));
    const expected = [
      ['FLICK-T003', 'other', /Target Filters.*Target Other/, 'Local.focus'],
      ['FLICK-T003', 'other', /Target Filters.*Target Other/, 'Local.marker'],
      ['FLICK-T003', '{ focus = Local.CanFocus }', /scroll : ScrollCapability/, 'Local.require'],
      ['FLICK-T001', 'Local.Target', /not a constructor/],
      ['FLICK-R004', 'PrivateField.field', /does not export .*field/],
      ['FLICK-T001', 'PrivateField.Owner', /not a constructor/],
    ];
    assert.equal(diagnostics.length, expected.length);
    for (const [index, { path, code, message, range, related }] of diagnostics.entries()) {
      const [expectedCode, token, reason, callee] = expected[index];
      assert.deepEqual([path, code, source.slice(range.start, range.end)], [file, expectedCode, token]);
      assert.match(message, reason);
      if (callee) assert.equal(source.slice(related[0].range.start, related[0].range.end), callee);
    }
    return true;
  });
});

test('slots require the full context, exact props and the child output at the placement site', async () => {
  const file = 'fixtures/SlotErrors.fl';
  const source = await read(file);
  const modules = ['src/Ui/Slot.fl', 'src/Ui/Context.fl'];
  await assert.rejects(flick('check', '--diagnostics', 'json', ...modules, file), failure => {
    const diagnostics = failure.stderr.trim().split('\n').map(line => JSON.parse(line));
    const expected = [
      ['FLICK-E001', 'editor props', /requires service .*Read OrderContext.*missing/],
      ['FLICK-T003', 'editor props', /Read .*currency : String.*Read OrderContext/],
      ['FLICK-T003', '"ten"', /Int.*String/],
      ['FLICK-T003', 'Accept', /Output -> .*Decision -> Parent/],
      ['FLICK-T003', 'row.model', /no field .model/],
      ['FLICK-T069', 'amount', /immutable/],
    ];
    assert.equal(diagnostics.length, expected.length);
    for (const [index, { path, code, message, range }] of diagnostics.entries()) {
      const [expectedCode, token, reason] = expected[index];
      assert.deepEqual([path, code, source.slice(range.start, range.end)], [file, expectedCode, token]);
      assert.match(message, reason);
    }
    return true;
  });
});

test('mount requires the cart read service at the call site', async () => {
  const file = 'fixtures/MissingStore.fl';
  const source = await read(file);
  await assert.rejects(flick('check', '--diagnostics', 'json', 'src/Ui/Store.fl', file), failure => {
    const diagnostics = failure.stderr.trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(diagnostics.map(({ path, code, range }) =>
      [path, code, source.slice(range.start, range.end)]), [
      [file, 'FLICK-E002', 'Store.mount shop'],
    ]);
    assert.match(diagnostics[0].message, /Read Cart/);
    return true;
  });
});

const exportFacts = (...args) => promisify(execFile)(process.execPath, [
  'tools/export-facts.mjs', ...args,
  'src/Ui/Core.fl', 'src/Ui/Node.fl',
], { cwd: root });

test('counter checked facts reach the backend before and after shared optimization', async () => {
  const expected = JSON.parse(await read('fixtures/Counter.facts.json'));
  for (const profile of ['debug', 'release']) {
    const out = '.flick/counter-' + profile + '/Counter.facts.json';
    await exportFacts('--component', 'Counter.counter', '--policy', 'policy',
      '--service', 'read_cart', '--service', 'reset_after',
      '--profile', profile, '--out', out, 'fixtures/Counter.fl');
    assert.deepEqual(JSON.parse(await read(out)), expected, profile);
  }
});

test('export accepts other declaration names and diagnoses unsupported bindings', async () => {
  const file = '.flick/Alternate.fl';
  const out = '.flick/Alternate.facts.json';
  const source = (await read('fixtures/Counter.fl')).replaceAll('Counter', 'Alternate')
    .replaceAll('counter', 'program').replaceAll('policy', 'schedule')
    .replaceAll('Core.Exhaust', 'Core.Queue 2');
  await writeFile(new URL(file, root), source);
  const run = name => exportFacts('--component', 'Alternate.' + name,
    '--policy', 'schedule', '--out', out, file);
  await run('program');
  const result = JSON.parse(await read(out));
  assert.equal(result.component, 'Alternate.program');
  assert.equal(result.commands[0].policy, 'Queue 2');
  assert.deepEqual(result.services, []);
  await assert.rejects(run('update'), error => {
    assert.match(error.stderr, /update must be a top-level Program record/);
    return true;
  });
});
