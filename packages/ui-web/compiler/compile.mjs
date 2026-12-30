import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { infer } from './infer.mjs';
import { instrumentLists } from './lists.mjs';

const marker = '\n// @flick-ui inferred view dependencies\n';

export async function compileViews(dist) {
  const program = JSON.parse(await readFile(join(dist, 'program.ir.json'), 'utf8'));
  if (program.ir_version !== '0.35.0' || program.compiler !== 'flick 0.5.0') {
    throw Error('Expected Flick 0.5.0 JS output built with --emit-ir=json');
  }
  const report = [];
  let lists = false;
  for (const module of program.modules) {
    if (!/^[\w.]+$/.test(module.name)) continue;
    const file = join(dist, module.name.replaceAll('.', '/') + '.js');
    let original;
    try {
      original = await readFile(file, 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') continue;
      throw e;
    }
    const source = original.split(marker)[0];
    const plans = infer(module, source, program);
    const lines = [];
    for (const { app, code, skipped } of plans) {
      report.push({ name: module.name + '.' + app, skipped });
      if (!code) continue;
      lines.push('globalThis.Object.defineProperty(' + app + ', globalThis.Symbol.for("flick.ui.view"), { value: $ui => ' + code + ' });');
    }
    if (!lines.length) {
      if (source !== original) await writeFile(file, source);
      continue;
    }
    if (lines.some(line => line.includes('$listChanges'))) {
      lists = true;
      const path = relative(dirname(file), join(dist, '_flick/ui-list-edits.mjs')).split(sep).join('/');
      lines.unshift('import { listChanges as $listChanges } from ' + JSON.stringify('./' + path) + ';');
    }
    const output = source + marker + lines.join('\n') + '\n';
    if (output !== original) await writeFile(file, output);
  }
  // Storage specialization belongs to List.Core, even for applications
  // where the view itself needs the ordinary renderer.
  await instrumentLists(dist, lists);
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const plans = await compileViews(resolve(process.argv[2] ?? 'dist'));
  for (const { name, skipped } of plans) console.log(name, skipped ? 'full render (' + skipped + ')' : 'compiled');
}
