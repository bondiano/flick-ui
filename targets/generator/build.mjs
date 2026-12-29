// Usage: FLICK_LANG=/path/to/flick-lang just native-generate
// Only the host sees the filesystem. The registered component receives typed
// portable operations, never SDK paths, shell commands or signing material.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { project, tokens } from './facts.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
process.chdir(root);
const lang = resolve(process.env.FLICK_LANG ?? '../flick-lang');
const out = resolve('.flick/native');
const demo = 'targets/demo';
const generator = 'targets/generator';
const bindings = join(lang, 'tests/backends/flick/src/Backend/Bindings.fl');
const backend = join(lang, 'backends/wasm/package/component.wasm');
const header = join(lang, 'vm/c/include/flick_ui.h');
const sha = data => createHash('sha256').update(data).digest('hex');
const digest = file => sha(readFileSync(file));
const json = value => JSON.stringify(value, null, 2) + '\n';
const read = file => JSON.parse(readFileSync(file));
const tools = {
  sdk: '00df064b5de295c7363cebdf64add57a5cb8cadc48ef4ad1feaf8d0c4fba08b3',
  wasm: 'c5c3619b1407e11e80542ef4f11e8df54c50581477b03c3a0a80ea038bbcae9b',
};
assert.equal(digest(bindings), tools.sdk, 'Unexpected flick:backend SDK');
assert.equal(digest(backend), tools.wasm, 'Unexpected authoring backend');
assert.match(readFileSync(header, 'utf8'), /^#define FLICK_UI_ABI_VERSION 1u$/m);
const cli = process.env.FLICK_BIN || 'flick';
const env = { ...process.env, FLICK_NO_CHECKOUT_STD: '1' };
delete env.FLICK_STD_PATH;
delete env.FLICK_BACKENDS_INDEX;
delete env.FLICK_BACKENDS_PATH;
assert.match(execFileSync(cli, ['--version'], { env, encoding: 'utf8' }), /\b0\.5\.0\b/);

function flick(verb, dir, ...args) {
  const author = dir.endsWith('/author');
  execFileSync(cli, ['--offline', verb, '--project', dir, '--warnings-as-errors', ...args], {
    env: author ? { ...env, FLICK_BACKENDS_PATH: join(lang, 'backends') } : env,
    stdio: 'inherit', timeout: 180000,
  });
}

function compile(stage) {
  const source = readFileSync(demo + '/src/Native/Demo.fl');
  const facts = ['debug', 'release'].map(profile => {
    const dir = join(stage, profile);
    flick('build', demo, '--target', 'vm', '--runtime', 'mobile', '--profile', profile,
      '--emit-ir=json', '--out-dir', dir);
    return project(read(join(dir, 'program.ir.json')), source);
  });
  assert.deepEqual(facts[1], facts[0], 'Optimization changed the portable view');
  // Keep the inspection payload out of the application resource.
  flick('build', demo, '--target', 'vm', '--runtime', 'mobile', '--out-dir', join(stage, 'image'));
  const author = join(stage, 'author');
  cpSync(generator + '/src', join(author, 'src'), { recursive: true });
  for (const file of ['flick.toml', 'flick.lock']) copyFileSync(join(generator, file), join(author, file));
  mkdirSync(join(author, 'src/Backend'));
  copyFileSync(bindings, join(author, 'src/Backend/Bindings.fl'));
  flick('build', author);
  return { facts: facts[0], component: join(author, 'dist/component.wasm') };
}

function generate(stage, plan, platform, file) {
  const dir = join(stage, platform);
  const pkg = relative(dir, resolve('packages/ui-core'));
  cpSync(demo + '/src', join(dir, 'src'), { recursive: true });
  copyFileSync(plan.component, join(dir, 'backend.wasm'));
  const manifest = [
    'schema-version = 1', '[project]', 'kind = "lib"', '[build]',
    'environment = "mobile/' + platform + '"', '[build.backend]',
    'id = "flick-ui/mobile"', 'version = "0.1.0"', 'component = "backend.wasm"',
    'sha256 = "' + digest(plan.component) + '"', '[target.mobile]',
    'view = ' + JSON.stringify(tokens(plan.facts)), '[dependencies]',
    'std = "0.5.0"', 'ui-core = { path = "' + pkg + '" }', '',
  ];
  writeFileSync(join(dir, 'flick.toml'), manifest.join('\n'));
  flick('check', dir);
  flick('build', dir);
  const dist = join(dir, 'dist');
  const lines = readFileSync(join(dist, 'view.lines'), 'utf8').trim().split('\n').map(Number);
  assert.equal(lines.length, plan.facts.nodes.length);
  const source = readFileSync(join(dist, file), 'utf8');
  const count = source.split('\n').length;
  const mappings = lines.map((line, i) => {
    assert(Number.isInteger(line) && line > (lines[i - 1] ?? 0) && line < count);
    return { ...plan.facts.nodes[i].at, generatedLine: line };
  });
  const result = join(stage, 'result', platform);
  mkdirSync(result);
  writeFileSync(join(result, file), source);
  writeFileSync(join(result, file + '.map.json'), json({ version: 1, file, mappings }));
  return { platform, file };
}

// Publish all outputs together. A failed stage leaves the previous link intact.
function publish(stage, manifest) {
  const id = sha(json(manifest));
  const result = join(stage, 'result');
  const dest = join(out, 'outputs', id);
  writeFileSync(join(result, 'manifest.json'), json(manifest));
  mkdirSync(dirname(dest), { recursive: true });
  if (!existsSync(dest)) renameSync(result, dest);
  for (const [file, hash] of Object.entries(manifest.files)) {
    assert.equal(digest(join(dest, file)), hash, 'Corrupt artifact ' + file);
  }
  const link = join(stage, 'next');
  symlinkSync(relative(out, dest), link);
  renameSync(link, join(out, 'current'));
  console.log('Mobile UI v1 ' + id + ' published to .flick/native/current');
}

mkdirSync(out, { recursive: true });
const stage = mkdtempSync(join(out, 'stage-'));
try {
  const plan = compile(stage);
  const result = join(stage, 'result');
  mkdirSync(result);
  copyFileSync(join(stage, 'image/library.fvm'), join(result, 'main.fvm'));
  copyFileSync(plan.component, join(result, 'backend.wasm'));
  writeFileSync(join(result, 'facts.json'), json(plan.facts));
  const views = [
    generate(stage, plan, 'apple', 'GeneratedView.swift'),
    generate(stage, plan, 'android', 'GeneratedScreen.kt'),
  ];
  const paths = ['main.fvm', 'backend.wasm', 'facts.json'];
  for (const { platform, file } of views) paths.push(platform + '/' + file, platform + '/' + file + '.map.json');
  publish(stage, {
    version: 1, abi: 1, ir: '0.35.0', compiler: '0.5.0', ...tools, header: digest(header),
    lock: digest(demo + '/flick.lock'), source: digest(demo + '/src/Native/Demo.fl'),
    files: Object.fromEntries(paths.map(path => [path, digest(join(result, path))])),
  });
} finally {
  rmSync(stage, { recursive: true, force: true });
}
