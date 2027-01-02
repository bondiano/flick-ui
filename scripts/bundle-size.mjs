// Measure the emitted library modules, excluding shared std, runtime and source maps.
import { readdirSync, readFileSync } from "node:fs";
import { brotliDecompressSync, gunzipSync, gzipSync } from "node:zlib";
import assert from "node:assert/strict";

for (const name of ["ui-core", "ui-test"]) {
  const dist = new URL(`../packages/${name}/dist/`, import.meta.url);
  const files = readdirSync(dist, { recursive: true })
    .filter(file => /^Ui(?:\/.*)?\.js$/.test(file))
    .sort();
  if (!files.length) throw new Error(`No compiled modules in ${dist.pathname}`);
  const code = Buffer.concat(files.map(file => readFileSync(new URL(file, dist))));
  console.log(`${name}  ${files.length} modules  ${code.length} bytes  ${gzipSync(code).length} gzip`);
}

// Follow actual ESM edges, including any unexpected import of the development
// server or inspector. Only the shared std and runtime are outside the budget.
function release(name, entry, hosts = []) {
  const dist = new URL('../.flick/release-' + name + '/', import.meta.url);
  const host = new URL('../packages/ui-web/js/', import.meta.url);
  const sources = new Map();
  function visit(url) {
    if (sources.has(url.href)) return;
    if (!url.href.startsWith(dist.href + 'Ui/') && !url.href.startsWith(host.href)) {
      throw new Error('Unexpected release dependency: ' + url.pathname);
    }
    if (url.href.startsWith(host.href) && /\/(?:widgets|local)\.mjs$/.test(url.pathname)) {
      throw new Error('Optional adapter in the basic release: ' + url.pathname);
    }
    const source = readFileSync(url, 'utf8');
    if (/devtools|preview-widget|preview\/changes|UI_BUILD|FLICK_UI_PREVIEW|__orders|orders-inspector|x-flick-peer|explain_render|simulate_latency|\/mcp\b|inspectRoot|show_entry|message_schema|createTrace|trace\.mjs|opentelemetry/i.test(source)) {
      throw new Error('Inspector or collector code in ' + url.pathname);
    }
    sources.set(url.href, source);
    for (const [, path] of source.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g)) {
      if (path.startsWith('@flick-lang/runtime/')) continue;
      const child = new URL(path, url);
      if (!child.href.startsWith(dist.href + '_flick/')) visit(child);
    }
  }
  visit(new URL(entry, dist));
  for (const file of hosts) visit(new URL(file, host));
  const code = Buffer.from([...sources.values()].join(''));
  const size = gzipSync(code).length;
  console.log(`${entry} release  ${sources.size} modules  ${code.length} bytes  ${size} gzip  DevTools 0 bytes  collector 0 bytes  widgets 0 bytes  local actions 0 bytes`);
  return size;
}

release('web', 'Ui/WebExample.js', ['dom.mjs']);
for (const path of ['packages/ui-web/layout.css', '.flick/release-web/Ui/Layout.js', 'packages/ui-web/js/widgets.mjs', 'packages/ui-web/js/local.mjs', 'packages/ui-web/js/trace.mjs']) {
  const bytes = readFileSync(new URL('../' + path, import.meta.url));
  console.log(`${path} optional  ${bytes.length} bytes  ${gzipSync(bytes).length} gzip`);
}
const select = release('kit', 'Ui/Kit/Select.js');
if (select > 9216) throw new Error('Select exceeds the compressed size budget');

// These numbers include std, the runtime, the application and its adapters.
// Measure the representations served by the host, not a second local build.
function payload(label, project, name, { gzipBytes, targetKiB }) {
  const dist = new URL('../' + project + '/dist/', import.meta.url);
  const read = path => readFileSync(new URL(path, dist));
  const js = read('public/' + name);
  const gzip = read('public/gzip/' + name);
  const br = read('public/br/' + name);
  assert.deepEqual(gunzipSync(gzip), js);
  assert.deepEqual(brotliDecompressSync(br), js);
  const { outputs } = JSON.parse(read(name + '.meta.json'));
  const entryPath = 'dist/public/' + name;
  assert.deepEqual(Object.keys(outputs).filter(path => /\.[cm]?js$/.test(path)), [entryPath],
    label + ' must ship a single browser script');
  const entry = outputs[entryPath];
  assert.equal(entry.bytes, js.length);
  assert.deepEqual(entry.imports, [], label + ' has external dependencies');
  const inputs = Object.entries(entry.inputs).filter(([, info]) => info.bytesInOutput > 0).map(([path]) => path);
  assert.ok(!inputs.some(path => /\/devtools\/|\/trace\.mjs$|\/Ui\/Test\//.test(path)), label);
  const schema = inputs.filter(path => /\/rt\/schema(?:_\w+)?\.js$/.test(path))
    .reduce((n, path) => n + entry.inputs[path].bytesInOutput, 0);
  console.log(label, js.length, 'bytes', gzip.length, 'gzip', br.length, 'br', schema, 'minified runtime schema bytes',
    '· gzip budget', gzipBytes, 'bytes · next target', targetKiB, 'KiB');
  assert.ok(gzip.length <= gzipBytes,
    `${label} exceeds its gzip budget by ${gzip.length - gzipBytes} bytes (${gzip.length} > ${gzipBytes})`);
  return { inputs, schema };
}

const rows = payload('Keyed rows', 'bench/web', 'main.js', { gzipBytes: 11_620, targetKiB: 10 });
assert.equal(rows.schema, 0);
assert.ok(!rows.inputs.some(path => /\/(widgets|history|local|commands)\.mjs$/.test(path)));
const orders = 'packages/ui-web/examples/orders';
const http = payload('Orders HTTP', orders, 'client.mjs', { gzipBytes: 23_186, targetKiB: 20 });
assert.equal(http.schema, 0);
const live = payload('Orders Live', orders, 'live.mjs', { gzipBytes: 30_825, targetKiB: 25 });
assert.ok(live.inputs.some(path => path.endsWith('/Orders/Wire.js')));
assert.ok(live.inputs.some(path => path.endsWith('/web/widgets.mjs')));
