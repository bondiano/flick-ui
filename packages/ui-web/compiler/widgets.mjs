import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as host from '../js/widgets.mjs';

const symbol = ref => ref && ref.module + '.' + ref.name;

// Flick 0.5.0 represents a two-argument call with two curried App nodes.
function call(body, name) {
  const outer = body?.kind.App;
  const inner = outer?.func.kind.App;
  if (symbol(inner?.func.kind.Global) === 'Ui.Widget.' + name) return [inner.arg, outer.arg];
}

function* references(node) {
  if (!node || typeof node !== 'object') return;
  if (node.kind?.Global) yield node;
  else for (const child of Object.values(node)) yield* references(child);
}

// Only inspect actual uses of required witnesses. Exporting a library's
// mapping alone does not require the application to ship its adapter.
export function checkWidgets(program, widgets) {
  if (program.ir_version !== '0.35.0' || program.compiler !== 'flick 0.5.0') {
    throw Error('Expected Flick 0.5.0 JS output built with --emit-ir=json');
  }
  const adapters = widgets({
    ...host,
    registerWidgets(...implementations) {
      host.registerWidgets(...implementations);
      return implementations;
    },
  });
  const values = new Map();
  const items = [];
  for (const module of program.modules) {
    for (const { kind } of module.items) {
      const owner = kind.Value && module.name + '.' + kind.Value.name;
      if (owner) values.set(owner, kind.Value.body);
      // Destructuring, instance methods and foreign catch expressions can
      // consume a witness, but only a named value can declare one.
      items.push({ owner, kind });
    }
  }
  const required = new Map();
  for (const [mapping, body] of values) {
    const args = call(body, 'required');
    if (!args) continue;
    const target = args[0].kind.Con?.name;
    const descriptor = values.get(symbol(args[1].kind.Global));
    const definition = call(descriptor, 'describe');
    const fields = Object.fromEntries(definition?.[1].kind.Record ?? []);
    const name = fields.name?.kind.Lit?.String;
    const version = fields.version?.kind.Lit?.Int;
    if (!name || !target || !Number.isSafeInteger(version) || version < 1) {
      throw Error('Expected a static widget target, descriptor, name and version for ' + mapping);
    }
    required.set(mapping, { target, name, version });
  }
  const errors = [];
  for (const item of items) {
    for (const { kind, span } of references(item.kind)) {
      const mapping = symbol(kind.Global);
      if (mapping === 'Ui.Widget.required' && !required.has(item.owner)) {
        errors.push({
          path: program.files[span.file], start: span.start, end: span.end,
          message: 'Declare the required widget mapping as a named top-level value',
        });
        continue;
      }
      const expected = required.get(mapping);
      if (!expected) continue;
      const { name, version, target } = expected;
      if (adapters.some(a => a.mapping === mapping && a.target === target &&
          a.name === name && a.version === version)) continue;
      errors.push({
        path: program.files[span.file], start: span.start, end: span.end,
        message: `Missing ${target} widget adapter ${name}@${version} for ${mapping}`,
      });
    }
  }
  return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , dist, registry] = process.argv;
  const program = JSON.parse(await readFile(join(dist, 'program.ir.json'), 'utf8'));
  const { widgets } = await import(pathToFileURL(resolve(registry)).href);
  for (const { path, start, end, message } of checkWidgets(program, widgets)) {
    const source = await readFile(path);
    const lines = source.subarray(0, start).toString().split('\n');
    console.error(`${path}:${lines.length}:${lines.at(-1).length + 1}: ${message} at ${source.subarray(start, end)}`);
    process.exitCode = 1;
  }
}
