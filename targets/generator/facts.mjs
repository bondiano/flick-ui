// Read the typed, source-mapped program before it becomes VM bytecode.
// This first wire ABI has a closed model and message schema. A change to either
// must be agreed with both decoders before it can enter generated source.
import { isDeepStrictEqual as equal } from 'node:util';

const schema = {
  count: 'Int', detail: 'Bool', items: [{ id: 'Int', title: 'String' }],
  request: 'Int', revision: 'Int', status: 'String', version: 'Int',
};
const messages = {
  Increment: [], Reorder: [], Edit: ['Int', 'String'], Open: [], Back: [],
  Load: [], Cancel: [], Loaded: ['Int'], Failed: ['Int'],
};

function call(expr) {
  const args = [];
  while (expr?.kind.App) {
    args.unshift(expr.kind.App.arg);
    expr = expr.kind.App.func;
  }
  const ref = expr?.kind.Global;
  return { head: expr, name: ref && ref.module + '.' + ref.name, args };
}

function read(expr, variable) {
  const field = expr?.kind.Field;
  if (field && field[0].kind.Local === variable) return field[1];
}

function shown(expr, variable) {
  const { head, args } = call(expr);
  if (head?.kind.Method?.name === 'show' && args.length === 1) return read(args[0], variable);
}

export function project(ir, source, profile = 'mobile') {
  if (!['apple', 'android', 'mobile'].includes(profile)) throw Error('Unsupported mobile profile ' + profile);
  if (ir.ir_version !== '0.35.0') throw Error('Expected typed IR 0.35.0');
  const mod = ir.modules.find(m => m.name === 'Native.Demo');
  if (!mod) throw Error('Expected Native.Demo');
  const values = new Map(mod.items.flatMap(i => i.kind.Value ? [[i.kind.Value.name, i.kind.Value]] : []));
  const origin = expr => {
    const { file, start, end } = expr.span;
    const before = Buffer.from(source).subarray(0, start).toString().split('\n');
    return { file: ir.files[file].split('src/').pop(), start, end, line: before.length, column: [...before.at(-1)].length + 1 };
  };
  const requireAt = (ok, expr, message) => {
    if (ok) return;
    if (!expr?.span) throw Error(message);
    const at = origin(expr);
    throw Object.assign(Error(at.file + ':' + at.line + ':' + at.column + ' [' + profile + '] ' + message), { at });
  };
  const entry = values.get('demo')?.body;
  requireAt(entry?.kind.Record, entry, 'Expected exported demo Program');
  const fields = Object.fromEntries(entry.kind.Record);
  const local = ref => {
    const symbol = ref?.kind.Global;
    const value = symbol?.module === mod.name && values.get(symbol.name);
    requireAt(value?.body.kind.Lambda, ref, 'Expected a local component function');
    return value;
  };
  const type = id => {
    const t = ir.types[id];
    if (t?.Record) return Object.fromEntries(t.Record.fields.map(([name, field]) => [name, type(field)]));
    if (t?.Named?.module === 'Prelude') {
      if (t.Named.name === 'List') return [type(t.Named.args[0])];
      if (!t.Named.args?.length) return t.Named.name;
    }
  };
  const constructors = name => Object.fromEntries(mod.items.flatMap(({ kind: { Constructor: c } }) =>
    c?.ty === name && c.module === mod.name ? [[c.name, (c.fields ?? []).map(type)]] : []));
  const { init } = fields;
  requireAt(equal(type(init.ty), schema), init, 'Incompatible Model layout for mobile ABI v1');
  const initial = Object.fromEntries(init.kind.Record ?? []);
  requireAt(initial.version?.kind.Lit?.Int === 1, initial.version ?? init, 'Expected snapshot version 1');
  const update = local(fields.update);
  const view = local(fields.view);
  const pure = id => ir.types[id]?.Fun?.stage === 'Pure' && ir.types[id].Fun;
  const reduce = pure(update.ty);
  const step = pure(reduce?.result);
  const next = ir.types[step?.result]?.Named;
  const render = pure(view.ty);
  const result = ir.types[render?.result]?.Named;
  const named = (id, name) => ir.types[id]?.Named?.module === mod.name && ir.types[id].Named.name === name;
  requireAt(reduce?.param === init.ty && named(step?.param, 'Msg') && next?.module === 'Ui.Core' &&
    next.name === 'Next' && next.args[0] === init.ty && named(next.args[1], 'Command') &&
    equal(constructors('Msg'), messages) && equal(constructors('Command'), { Fetch: ['Int'] }),
    fields.update, 'Expected pure update and mobile ABI v1 messages and commands');
  requireAt(render?.param === init.ty && result?.module === 'Ui.Node' && result.name === 'Node' &&
    result.args[0] === step.param, fields.view, 'Expected pure Model -> Ui.Node.Node Msg');
  const policy = values.get('policy')?.body;
  const arms = policy?.kind.Lambda?.body.kind.Match?.[1];
  const chosen = arms?.[0]?.body.kind.Con;
  requireAt(arms?.length === 1 && arms[0].pat.Con?.[0].name === 'Fetch' && !arms[0].guard &&
    chosen?.module === 'Ui.Core' && chosen.name === 'Latest', policy, 'Expected a static Latest policy for Fetch');

  // Follow local references, including helpers reached only from a handler.
  const visited = new Set();
  function visit(tree) {
    if (!tree || typeof tree !== 'object') return;
    const g = tree.kind?.Global;
    if (g?.module === mod.name && !visited.has(g.name)) {
      visited.add(g.name);
      const body = values.get(g.name)?.body;
      requireAt(body, tree, 'Unsupported foreign binding ' + g.name);
      visit(body);
    }
    if (g?.module === 'Ui.Node') {
      requireAt(['stack', 'fragment', 'text', 'keyed', 'button', 'on_click', 'input', 'on_input'].includes(g.name),
        tree, 'Unsupported Ui.Node.' + g.name);
    }
    requireAt(!g?.module.startsWith('Ui.Web') && !tree.kind?.Foreign && !tree.kind?.Perform,
      tree, 'Web, foreign and effectful calls cannot run in a portable view');
    for (const child of Object.values(tree)) visit(child);
  }
  visit(fields.view);
  const arg = value => value.body.kind.Lambda.params[0].pat.Bind;
  const model = arg(view);
  const nodes = [];
  const keys = new Set(['count', 'status']);
  const add = (expr, op, ...args) => nodes.push({ op, args, at: origin(expr) });
  const expect = (expr, name, size) => {
    const fn = call(expr);
    requireAt(fn.name === name && fn.args.length === size, expr, 'Expected ' + name);
    return fn.args;
  };
  const single = expr => {
    requireAt(expr?.kind.List?.length === 1, expr, 'Expected exactly one child or binding');
    return expr.kind.List[0];
  };
  const text = expr => {
    const literal = expr?.kind.Lit?.String;
    requireAt(literal && !/["$\\\x00-\x1f]/u.test(literal), expr, 'Expected a portable single-line label');
    return literal;
  };
  function rows(expr, list) {
    const [fn, items] = expect(list, 'List.map_pure', 2);
    const row = local(fn);
    const item = arg(row);
    const [key, input] = expect(row.body.kind.Lambda.body, 'Ui.Node.keyed', 2);
    const [title, handlers] = expect(input, 'Ui.Node.input', 2);
    const [handler] = expect(single(handlers), 'Ui.Node.on_input', 1);
    requireAt(read(items, model) === 'items' && shown(key, item) === 'id', key, 'Expected item.id identity');
    requireAt(read(title, item) === 'title' && handler.kind.App?.func.kind.Con?.name === 'Edit' &&
      read(handler.kind.App.arg, item) === 'id', input, 'Expected item.title bound to Edit item.id');
    add(expr, 'edit-rows');
    return { path: 'items', key: 'id', read: 'title', message: 'Edit', at: origin(key) };
  }
  let list;
  function child(expr) {
    const fn = call(expr);
    if (fn.name === 'Ui.Node.text') {
      requireAt(read(fn.args[0], model) === 'status', expr, 'Expected model.status');
      add(expr, 'status');
    } else if (fn.name === 'Ui.Node.fragment') {
      requireAt(!list, expr, 'Only one keyed editor is supported');
      list = rows(expr, fn.args[0]);
    } else {
      const [keyExpr, control] = expect(expr, 'Ui.Node.keyed', 2);
      const key = text(keyExpr);
      requireAt(/^[a-z][a-z0-9-]*$/.test(key) && !keys.has(key) && !key.startsWith('item-'),
        keyExpr, 'Reserved, duplicate or invalid identity ' + key);
      keys.add(key);
      const [handlers, content] = expect(control, 'Ui.Node.button', 2);
      const [msg] = expect(single(handlers), 'Ui.Node.on_click', 1);
      const name = msg.kind.Con?.name;
      requireAt(messages[name]?.length === 0, msg, 'Expected a nullary Msg');
      const [label] = expect(single(content), 'Ui.Node.text', 1);
      add(expr, 'button', name, key, text(label));
    }
  }
  const root = view.body.kind.Lambda.body;
  const [stack] = expect(root, 'Ui.Node.stack', 1);
  requireAt(stack.kind.List?.length === 2, stack, 'Expected counter and conditional');
  const [counter, branch] = stack.kind.List;
  const [caption] = expect(counter, 'Ui.Node.text', 1);
  const [op, prefix, value] = caption.kind.Binary ?? [];
  requireAt(op === 'Concat' && shown(value, model) === 'count', caption, 'Expected a count binding');
  add(counter, 'count', text(prefix));
  const [condition, detail, home] = branch.kind.If ?? [];
  requireAt(read(condition, model) === 'detail', branch, 'Expected a detail condition');
  for (const [screen, marker] of [[detail, 'if-detail'], [home, 'else']]) {
    const [children] = expect(screen, 'Ui.Node.fragment', 1);
    requireAt(children.kind.List, children, 'Expected a screen fragment');
    add(screen, marker);
    children.kind.List.forEach(child);
  }
  requireAt(list, home, 'Missing keyed editor');
  add(branch, 'end');
  return {
    version: 1, component: mod.name + '.demo', name: text(fields.name),
    model: schema, messages, update: update.name, view: view.name,
    commands: [{ name: 'Fetch', args: ['Int'], policy: 'Latest', at: origin(policy) }],
    subscriptions: [], stores: [], styles: [], capabilities: ['portable'],
    reads: ['count', 'detail', 'status', 'items'], list, nodes,
  };
}

export const tokens = facts => ['ui-v' + facts.version, ...facts.nodes.flatMap(n => [n.op, ...n.args])];
