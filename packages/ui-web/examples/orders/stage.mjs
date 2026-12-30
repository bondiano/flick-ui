// Publish a client-only build. The Go host and embedded Void both serve this directory.
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const out = 'dist/public';
// An earlier build may have published a different set of modules.
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const copy = (from, to) => cp(from, out + '/' + to, { recursive: true });
for (const name of ['style.css', 'client.mjs', 'live.mjs']) await copy(name, name);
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

const imports = {};
const runtime = '../../node_modules/@flick-lang/runtime/dist';
for (const path of await readdir(runtime, { recursive: true })) {
  if (!path.endsWith('.js') || path.startsWith('ui/')) continue;
  await copy(runtime + '/' + path, 'runtime/' + path);
  imports['@flick-lang/runtime/' + path.slice(0, -3)] = '/runtime/' + path;
}
for (const name of ['index.html', 'live.html']) {
  const html = await readFile(name, 'utf8');
  await writeFile(out + '/' + name, html
    .replace('<!-- imports -->', '<script type="importmap">' + JSON.stringify({ imports }) + '</script>')
    .replace('<!-- source lines -->', '<script type="application/json" id="lines">' + JSON.stringify(lines) + '</script>'));
}
