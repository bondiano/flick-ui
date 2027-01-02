import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Use resolved global references in the debug IR. Walking every definition
// would reject a library that also exports a separate DOM application.
export function check(program, entry) {
  if (program.compiler !== 'flick 0.5.0' || program.ir_version !== '0.35.0') {
    throw Error('Expected Flick 0.5.0 debug output built with --emit-ir=json');
  }
  const values = new Map();
  for (const module of program.modules) {
    for (const item of module.items) {
      const value = item.kind.Value;
      if (value) values.set(module.name + '.' + value.name, value.body);
    }
  }
  if (!values.has(entry)) throw Error('Missing terminal entry ' + entry);
  const seen = new Set();
  const errors = [];
  function unsupported(name, { file, start, end }) {
    errors.push({ path: program.files[file], range: { start, end },
      message: name + ' is unsupported on the terminal' });
  }
  function visit(expr) {
    if (!expr || typeof expr !== 'object') return;
    const k = expr.kind;
    if (k?.Global) {
      const ref = k.Global.module + '.' + k.Global.name;
      if (seen.has(ref)) return;
      seen.add(ref);
      visit(values.get(ref));
    }
    const con = k?.Con;
    if (con?.module === 'Ui.Node' && ['Html', 'PointerEnter', 'PointerLeave'].includes(con.name)) {
      unsupported('Ui.Node.' + con.name, expr.span);
    }
    if (k?.Record && program.types[expr.ty]?.Record) {
      const attr = Object.fromEntries(k.Record);
      const name = attr.name?.kind.Lit?.String;
      if (attr.value && ['style', 'class'].includes(name)) unsupported(name, attr.name.span);
    }
    for (const child of Object.values(expr)) visit(child);
  }
  seen.add(entry);
  visit(values.get(entry));
  return errors;
}

export async function checkEntry(dist, entry) {
  const ir = JSON.parse(await readFile(join(dist, 'program.ir.json'), 'utf8'));
  const errors = check(ir, entry);
  if (errors.length) throw Error(errors.map(e => JSON.stringify(e)).join('\n'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  checkEntry(process.argv[2], process.argv[3]).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
