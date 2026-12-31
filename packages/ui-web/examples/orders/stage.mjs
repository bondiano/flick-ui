// Build in isolation so simultaneous test and server builds cannot bundle
// a partially copied module graph. Only publish the two client entrypoints.
import { cp, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transform } from 'esbuild';
import { bundle, publish } from '../../compiler/bundle.mjs';

process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const staging = await mkdtemp(resolve('dist/.stage-'));
const out = staging + '/dist/modules';
const release = staging + '/dist/public';
try {
  await stage();
  for (const name of ['client.mjs.meta.json', 'live.mjs.meta.json']) {
    await rename(staging + '/dist/' + name, 'dist/' + name);
  }
  try {
    await rename('dist/public', staging + '/old-public');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  await rename(release, 'dist/public');
} finally {
  await rm(staging, { recursive: true, force: true });
}

async function stage() {
  await mkdir(out, { recursive: true });
  const copy = (from, to) => cp(from, out + '/' + to, { recursive: true });
  for (const name of ['client.mjs', 'live.mjs']) await copy(name, name);
  await copy('../../js', 'web');
  for (const name of ['Client', 'Contract', 'LivePage', 'Summary', 'Table', 'Wire']) {
    await copy('dist/Orders/' + name + '.js', 'Orders/' + name + '.js');
  }
  // The compiler supplies positions relative to a plugin block. Only the demo
  // inspector needs the starting line of each block in its original file.
  const lines = {};
  for (const [name, head] of [['Filters', 'component'], ['Requests', 'commands']]) {
    const path = 'Orders/' + name;
    await copy('dist/' + path + '.js', path + '.js');
    const source = await readFile('src/' + path + '.fl', 'utf8');
    lines[name] = source.split('\n').findIndex(line => line.startsWith(head + ' ')) + 1;
    if (!lines[name]) throw new Error('Missing ' + head + ' declaration in ' + path + '.fl');
  }
  for (const dir of ['Ui', 'Std', '_flick']) {
    await cp('dist/' + dir, out + '/' + dir, {
      recursive: true, filter: path => !/(\.(map|iface)$|\/Ui\/(Live|Life)\.js$)/.test(path),
    });
  }
  for (const name of ['client.mjs', 'live.mjs']) {
    await bundle({ root: staging, modules: 'dist/modules', entry: out + '/' + name, name, features: [] });
  }
  const css = await transform(await readFile('style.css', 'utf8'), { loader: 'css', minify: true });
  await publish(release, 'style.css', css.code);
  for (const name of ['index.html', 'live.html']) {
    const html = (await readFile(name, 'utf8'))
      .replace('<!-- source lines -->', '<script type="application/json" id="lines">' + JSON.stringify(lines) + '</script>');
    await publish(release, name, html);
  }
}
