// Measure the emitted library modules, excluding shared std, runtime and source maps.
import { readdirSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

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
    const source = readFileSync(url, 'utf8');
    if (/devtools|preview-widget|preview\/changes|UI_BUILD|FLICK_UI_PREVIEW|\/mcp\b|inspectRoot|show_entry|message_schema/i.test(source)) {
      throw new Error('DevTools code in ' + url.pathname);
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
  console.log(`${entry} release  ${sources.size} modules  ${code.length} bytes  ${size} gzip  DevTools 0 bytes`);
  return size;
}

release('web', 'Ui/WebExample.js', ['dom.mjs']);
const select = release('kit', 'Ui/Kit/Select.js');
if (select > 9216) throw new Error('Select exceeds the compressed size budget');
