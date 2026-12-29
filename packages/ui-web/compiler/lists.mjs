import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Both JS profiles of Flick 0.5.0 route curried and direct calls through
// this native binding. Unknown output stays correct via full comparison.
export async function instrumentLists(dist) {
  const dir = join(dist, '_flick');
  await mkdir(dir, { recursive: true });
  await copyFile(new URL('../js/list-edits.mjs', import.meta.url), join(dir, 'ui-list-edits.mjs'));
  const file = join(dir, 'List', 'Core.js');
  let source;
  try {
    source = await readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  const runtime = /^import \* as (\$n\d+) from "@flick-lang\/runtime\/core\/list";$/m.exec(source);
  if (!runtime) return;
  const native = runtime[1] + '.listSet';
  const binding = '\nconst $f_set = ' + native + ';\n';
  if (!source.includes(binding)) return;
  // Keep the emitted line numbers intact for source maps.
  const tracked = 'import { trackListSet as $uiSet } from "../ui-list-edits.mjs"; ' +
    'const $f_set = $uiSet(' + native + ');';
  await writeFile(file, source.replace(binding, '\n' + tracked + '\n'));
}
