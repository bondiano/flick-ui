import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = fileURLToPath(new URL('../../', import.meta.url));
const example = join(root, 'packages/ui-web/examples/orders');
export const sample = (name, dir = 'src') => readFile(join(example, dir, 'Orders', name + '.fl'), 'utf8');

// Each test exercises the published Wasm artifact through the stock compiler.
// Seed only the pinned std and backends. Flick itself discovers the path plugin.
export async function fixture(t, { web = false } = {}) {
  const cwd = await mkdtemp(join(root, '.flick/ui-plugin-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const flick = (...args) => promisify(execFile)('flick', ['--offline', ...args], {
    cwd,
    env: { ...process.env, FLICK_NO_CHECKOUT_STD: '1', FLICK_STORE: process.env.FLICK_STORE ?? join(root, '.flick/store') },
  });
  const put = (name, source, dir = 'src') => writeFile(join(cwd, dir, 'Orders', name + '.fl'), source);
  await mkdir(join(cwd, 'src/Orders'), { recursive: true });
  await mkdir(join(cwd, 'test/Orders'), { recursive: true });
  await copyFile(join(root, 'packages/ui-core/flick.lock'), join(cwd, 'flick.lock'));
  await writeFile(join(cwd, 'flick.toml'), `schema-version = 1
[package]
name = "plugin-test"
version = "0.1.0"
flick = ">=0.5, <0.6"
[project]
kind = "lib"
source-dir = "src"
test-dir = "test"
[dependencies]
std = "0.5.0"
ui-core = { path = "../../packages/ui-core" }
ui-syntax = { path = "../../packages/ui-syntax" }
${web ? 'ui-web = { path = "../../packages/ui-web" }' : ''}
[lint]
short-functions = "require"
`);
  await put('Contract', await sample('Contract'));
  await flick('install');
  await flick('install', '--locked');
  const expand = async name => (await flick('expand', 'src/Orders/' + name + '.fl')).stdout;
  return { cwd, flick, put, expand };
}

// Inspect the exact authored UTF-8 bytes underlined by Flick, including after
// multibyte labels. Keep independent failing modules in one compiler invocation.
export async function diagnostics(t, cases, setup = fixture) {
  const { flick, put } = await setup(t);
  const expected = new Map();
  for (const [i, [source, message, token, code = 'FLICK-P036']] of cases.entries()) {
    const name = 'Invalid' + i;
    const body = source.replace(/^module [\s\S]*?\n\n/, 'module Orders.' + name + ' exposing ()\n\n');
    await put(name, body);
    expected.set('src/Orders/' + name + '.fl', { body, message, token, code });
  }
  await assert.rejects(flick('check', '--diagnostics', 'json'), failure => {
    const errors = failure.stderr.trim().split('\n').map(line => JSON.parse(line))
      .filter(diag => diag.severity === 'error');
    for (const [path, { body, message, token, code }] of expected) {
      const diags = errors.filter(diag => diag.path === path);
      const diag = diags.find(d => d.code === code && message.test(d.message));
      assert.ok(diag, path + ' expected ' + message + ', got ' + JSON.stringify(diags));
      assert.equal(Buffer.from(body).subarray(diag.range.start, diag.range.end).toString(), token, diag.message);
    }
    return true;
  });
}
