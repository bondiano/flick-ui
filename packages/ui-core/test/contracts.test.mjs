import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';
import { promisify } from 'node:util';

const root = new URL('../', import.meta.url);
const read = file => readFile(new URL(file, root), 'utf8');
const flick = (...args) => promisify(execFile)('flick', ['--offline', ...args], { cwd: root });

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
