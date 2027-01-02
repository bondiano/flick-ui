// Build the same allowlisted browser graph for the inspector and production.
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transform } from 'esbuild';
import { bundle, publish } from '../../compiler/bundle.mjs';

process.chdir(fileURLToPath(new URL('.', import.meta.url)));
// Concurrent test and server builds must never bundle a partially copied
// module tree. Keep the last complete release until both entries are ready.
const staging = await mkdtemp(resolve('dist/.stage-'));
const out = staging + '/dist/modules';
const release = staging + '/dist/public';
try {
  await stage();
  for (const name of ['client.mjs.meta.json', 'live.mjs.meta.json', 'modules', 'public']) {
    const target = 'dist/' + name;
    try {
      await rename(target, staging + '/old-' + name);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await rename(staging + '/' + target, target);
  }
} finally {
  await rm(staging, { recursive: true, force: true });
}

async function stage() {
  await mkdir(out, { recursive: true });
  const copy = (from, to) => cp(from, out + '/' + to, { recursive: true });
  for (const name of ['style.css', 'client.mjs', 'live.mjs', 'invoice.mjs', 'live-connection.mjs', 'live-protocol.mjs', 'live-region.mjs', 'live-lifecycle.mjs', 'widgets.mjs']) {
    await copy(name, name);
  }
  await cp('../../js', out + '/web', { recursive: true, filter: path => !path.endsWith('/trace.mjs') });
  for (const name of ['Client', 'Contract', 'Invoice', 'LivePage', 'Summary', 'Table', 'TableView', 'Wire']) {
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
  for (const [site, module, marker] of [
    ['server', 'LiveServer', 'component OrdersTable {'],
    ['table', 'TableView', 'N.keyed'], ['Ship', 'TableView', '[N.on_click'], ['widget', 'Summary', 'let request ='],
  ]) {
    const source = await readFile('src/Orders/' + module + '.fl', 'utf8');
    lines[site] = source.split('\n').findIndex(line => line.includes(marker)) + 1;
    if (!lines[site]) throw new Error('Missing ' + site + ' site in ' + module);
  }
  for (const dir of ['Ui', 'Std', '_flick']) {
    await cp('dist/' + dir, out + '/' + dir, {
      recursive: true, filter: path => !/(\.(map|iface)$|\/Ui\/(Live|Life)\.js$|\/Ui\/Test(?:\/|$))/.test(path),
    });
  }

  const imports = {};
  const runtime = '../../node_modules/@flick-lang/runtime/dist';
  for (const path of await readdir(runtime, { recursive: true })) {
    if (!path.endsWith('.js') || path.startsWith('ui/')) continue;
    await copy(runtime + '/' + path, 'runtime/' + path);
    imports['@flick-lang/runtime/' + path.slice(0, -3)] = '/runtime/' + path;
  }
  const features = ['LOCAL', 'HISTORY', 'TRACE'];
  for (const name of ['client.mjs', 'live.mjs']) {
    await bundle({
      root: staging, modules: 'dist/modules', entry: out + '/' + name, name,
      features: name === 'live.mjs' ? [...features, 'WIDGETS'] : features,
    });
  }
  const css = await transform(await readFile('style.css', 'utf8'), { loader: 'css', minify: true });
  await publish(release, 'style.css', css.code);
  for (const name of ['index.html', 'live.html']) {
    const html = (await readFile(name, 'utf8'))
      .replace('<!-- source lines -->', '<script type="application/json" id="lines">' + JSON.stringify(lines) + '</script>');
    await writeFile(out + '/' + name, html.replace('<!-- imports -->',
      '<script type="importmap">' + JSON.stringify({ imports }) + '</script>'));
    await publish(release, name, html.replace('<!-- imports -->', ''));
  }
}
