import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Both JS profiles of Flick 0.5.0 route curried and direct calls through
// this native binding. Unknown output stays correct via full comparison.
export async function instrumentLists(dist, needsDiff = true) {
  const dir = join(dist, '_flick');
  const file = join(dir, 'List', 'Core.js');
  let source = '';
  try {
    source = await readFile(file, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const runtime = /^import \* as (\$n\d+) from "@flick-lang\/runtime\/core\/list";$/m.exec(source);
  const native = runtime?.[1];
  const binding = '\nconst $f_set = ' + native + '.listSet;\n';
  const installed = source.includes('from "../ui-list-edits.mjs"');
  const specialize = native && source.includes(binding);
  if (!needsDiff && !specialize && !installed) return;
  await mkdir(dir, { recursive: true });
  await copyFile(new URL('../js/list-edits.mjs', import.meta.url), join(dir, 'ui-list-edits.mjs'));
  if (!native || (!specialize && !installed)) return;
  // Keep the emitted line numbers intact for source maps.
  function wrap(name, op, adapter, alias) {
    const value = native + '.' + op;
    const declaration = 'const $f_' + name + ' = ';
    // Both factories just return closures. Let the bundler drop the adapter
    // when the application doesn't reach either operation.
    const tracked = 'import { ' + adapter + ' as ' + alias + ' } from "../ui-list-edits.mjs"; ' +
      declaration + '/*#__PURE__*/ ' + alias + '(' + value + ');';
    source = source.replace('\n' + declaration + value + ';\n', '\n' + tracked + '\n');
  }
  const original = source;
  wrap('set', 'listSet', 'trackListSet', '$uiSet');
  wrap('map_indexed', 'listMapIndexed', 'mapIndexed', '$uiMapIndexed');
  if (source !== original) await writeFile(file, source);
}
