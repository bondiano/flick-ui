import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { after, test } from 'node:test';
import { project, tokens } from './facts.mjs';

const root = resolve('.flick/native/current');
const temp = mkdtempSync(resolve('.flick/native/test-'));
after(() => rmSync(temp, { recursive: true, force: true }));
const read = file => readFileSync(file, 'utf8');
const golden = JSON.parse(read('targets/generator/notebook.json'));
const source = read('targets/demo/src/Native/Demo.fl');
const names = { apple: 'GeneratedView.swift', android: 'GeneratedScreen.kt' };
const cli = process.env.FLICK_BIN || 'flick';
const stream = (...home) => ['ui-v1', 'count', 'Count: ', 'if-detail', 'else', ...home, 'end'];
const action = key => ['button', 'Open', key, 'Details'];
const rejected = [
  ['ui-v2'], stream(), stream('edit-rows', 'edit-rows'),
  stream('edit-rows', ...action('open'), ...action('open')),
  stream('edit-rows', ...action('item-1')), stream('edit-rows', ...action('count')),
  stream('edit-rows', ...action('Open')), stream('edit-rows', 'button', 'Open', 'open', '$bad'),
];

function compile(text) {
  const pkg = relative(temp, resolve('packages/ui-core'));
  mkdirSync(join(temp, 'src/Native'), { recursive: true });
  writeFileSync(join(temp, 'src/Native/Demo.fl'), text);
  writeFileSync(join(temp, 'flick.toml'), read('targets/demo/flick.toml').replace('../../packages/ui-core', pkg));
  execFileSync(cli, ['--offline', 'build', '--project', temp, '--target', 'vm', '--emit-ir=json']);
  return JSON.parse(read(join(temp, 'dist/program.ir.json')));
}

test('debug and optimized native facts preserve the checked notebook contract', () => {
  const actual = JSON.parse(read(join(root, 'facts.json')));
  assert.deepEqual(actual, golden);
  assert.deepEqual(project(compile(source), source), golden);
  const manifest = JSON.parse(read(join(root, 'manifest.json')));
  assert.equal(manifest.abi, 1);
  for (const [file, hash] of Object.entries(manifest.files)) {
    assert.equal(createHash('sha256').update(readFileSync(join(root, file))).digest('hex'), hash);
  }
  for (const [platform, file] of Object.entries(names)) {
    const path = join(root, platform, file);
    const lines = read(path).split('\n');
    const { mappings } = JSON.parse(read(path + '.map.json'));
    assert.equal(mappings.length, golden.nodes.length);
    assert.deepEqual(mappings.map(({ generatedLine, ...at }) => at), golden.nodes.map(node => node.at));
    for (const [i, node] of golden.nodes.entries()) {
      const line = lines[mappings[i].generatedLine - 1];
      if (node.op === 'button') assert(line.includes('"' + node.args[2] + '"'));
      if (node.op === 'edit-rows') assert.match(line, platform === 'apple' ? /List\(store.snapshot.items\)/ : /key = \{ it.id \}/);
      if (node.op === 'count') assert.match(line, /Count: /);
    }
  }
});

test('both profiles refuse a reachable DOM helper at its original use site', () => {
  const bad = source.replace('N.input item.title [N.on_input (Edit item.id)]', 'N.element (N.Html "div") [] [] []');
  const ir = compile(bad);
  for (const platform of Object.keys(names)) {
    assert.throws(() => project(ir, bad, platform), error => {
      assert.match(error.message, /Unsupported Ui.Node.element/);
      assert.equal(Buffer.from(bad).subarray(error.at.start, error.at.end).toString(), 'N.element');
      return true;
    });
  }
});

test('the bridge refuses unknown schema, unstable identity, colliding names and unsafe labels', () => {
  const ir = compile(source);
  assert.throws(() => project({ ...ir, ir_version: '1.0.0' }, source), /typed IR/);
  assert.throws(() => project(ir, source, 'watch'), /Unsupported mobile profile/);
  for (const [from, to, reason] of [
    ['version = 1', 'version = 2', /snapshot version/],
    ['show item.id', 'item.title', /identity/],
    ['"open"', '"back"', /duplicate/],
    ['"Details"', '"$inject"', /single-line/],
    ['Core.Latest', 'Core.Exhaust', /static Latest/],
  ]) {
    const text = source.replace(from, to);
    assert.throws(() => project(compile(text), text), reason);
  }
});

test('a pinned backend rejects incompatible projections and corrupted components offline', () => {
  const dir = join(temp, 'guest');
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src/Fixture.fl'), 'module Fixture exposing (number)\nnumber : Int\nlet number = 1\n');
  const wasm = join(dir, 'backend.wasm');
  copyFileSync(join(root, 'backend.wasm'), wasm);
  const digest = createHash('sha256').update(readFileSync(wasm)).digest('hex');
  for (const platform of Object.keys(names)) {
    const config = ['schema-version = 1', '[project]', 'kind = "lib"', '[build]',
      'environment = "mobile/' + platform + '"', '[build.backend]', 'id = "flick-ui/mobile"',
      'version = "0.1.0"', 'component = "backend.wasm"', 'sha256 = "' + digest + '"',
      '[target.mobile]', 'view = '].join('\n');
    for (const invalid of rejected) {
      writeFileSync(join(dir, 'flick.toml'), config + JSON.stringify(invalid));
      const result = spawnSync(cli, ['--offline', 'check', '--project', dir], { encoding: 'utf8' });
      assert.notEqual(result.status, 0, 'accepted ' + invalid.join(' '));
      assert.match(result.stderr, /Expected portable UI v1/);
    }
  }
  writeFileSync(wasm, 'damaged');
  const result = spawnSync(cli, ['--offline', 'build', '--project', dir], { encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /sha256|checksum|digest/i);
});

test('the standalone Rust recovery generator reproduces both documents', () => {
  const exe = join(temp, 'reference');
  execFileSync('rustc', ['--edition=2024', '-Dwarnings', 'targets/generator/reference.rs', '-o', exe]);
  for (const [platform, file] of Object.entries(names)) {
    assert.equal(execFileSync(exe, [platform, ...tokens(golden)], { encoding: 'utf8' }),
      read(join(root, platform, file)));
    for (const invalid of rejected) {
      assert.notEqual(spawnSync(exe, [platform, ...invalid]).status, 0, 'accepted ' + invalid.join(' '));
    }
  }
});
