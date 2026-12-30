// Compile both forms under the same module name so tag hashes and import paths
// contribute equally. Count only the emitted module, as in scripts/bundle-size.
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = fileURLToPath(new URL('../../', import.meta.url));
const example = join(root, 'packages/ui-web/examples/orders');
const dir = await mkdtemp(join(root, '.flick/size-'));
try {
  const put = (file, content) => writeFile(join(dir, file), content);
  const flick = (...args) => execFileSync('flick', ['--offline', ...args, '--project', dir], { cwd: root });
  await mkdir(join(dir, 'src/Orders'), { recursive: true });
  await copyFile(join(root, 'packages/ui-core/flick.lock'), join(dir, 'flick.lock'));
  await put('flick.toml', `schema-version = 1
[package]
name = "orders-size"
version = "0.1.0"
flick = ">=0.5, <0.6"
[project]
kind = "lib"
source-dir = "src"
[dependencies]
std = "0.5.0"
ui-core = { path = "../../packages/ui-core" }
ui-syntax = { path = "../../packages/ui-syntax" }
[target.js]
runtime = "rt"
[tools]
"flick/js" = ["pnpm"]
`);
  flick('install');
  for (const name of ['Filters', 'Explicit']) {
    const file = join(example, name === 'Filters' ? 'src' : 'test', 'Orders', name + '.fl');
    const source = (await readFile(file, 'utf8')).replace('module Orders.Explicit', 'module Orders.Filters');
    // Both builds measure the public component, excluding demo-only inspector data.
    await put('src/Orders/Filters.fl', source.replace('  ui_sources,\n', ''));
    flick('build', '--profile', 'release', '--target', 'js', '--warnings-as-errors');
    const js = await readFile(join(dir, 'dist/Orders/Filters.js'));
    console.log(name + '.fl release  ' + js.length + ' bytes  ' + gzipSync(js).length + ' gzip');
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
