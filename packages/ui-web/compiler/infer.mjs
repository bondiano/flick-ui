import { posix } from 'node:path';

// Consume the resolved, typed Flick IR before bundling. Only lower pure
// expressions for which we know the exact emitted JS calling convention.
const quote = JSON.stringify;
const identifier = /^[a-zA-Z_][a-zA-Z_0-9]*$/;

class Unsupported extends Error {}
function requireShape(ok, reason) {
  if (!ok) throw new Unsupported(reason);
}

function call(expr) {
  const args = [];
  while (expr.kind.App) {
    const { arg, func, stage } = expr.kind.App;
    requireShape(stage === 'Pure', 'effectful call');
    args.unshift(arg);
    expr = func;
  }
  const ref = expr.kind.Global ?? expr.kind.Con;
  return { ref, name: ref && ref.module + '.' + ref.name, head: expr, args };
}

function path(expr, environment) {
  const { Local, Field } = expr.kind;
  if (Local) return environment.get(Local);
  if (!Field) return;
  const parent = path(Field[0], environment);
  if (parent) return parent + '[' + quote(Field[1]) + ']';
}

function lambda(expr) {
  const fn = expr.kind.Lambda;
  requireShape(fn && fn.params.every(p => p.pat.Bind && p.stage === 'Pure'), 'parameter pattern');
  return { params: fn.params.map(p => p.pat.Bind), body: fn.body };
}

function emitters(module, source, { types, lang }, values) {
  const bindings = new Set([...source.matchAll(/^(?:export )?const ([\w$]+) = /gm)].map(m => m[1]));
  const directory = posix.dirname(module.name.replaceAll('.', '/'));
  const imports = [...source.matchAll(/^import \* as ([\w$]+) from "(\.[^"]+)";$/gm)];
  const imported = file => imports.find(([, , path]) => posix.join(directory, path) === file)?.[1];
  const ui = imported('Ui.js');
  const node = imported('Ui/Node.js');
  const layoutModule = imported('Ui/Layout.js');
  const standardMap = lang.find(item => item.lang === 'list_map' && item.package === 'std');
  let nextArg = 0;

  function reference(ref, args = []) {
    const { name } = ref;
    requireShape(identifier.test(name), 'mangled symbol');
    const apply = fn => fn + args.map(value => '(' + value + ')').join('');
    if (ref.module === 'Ui' && name === 'decorate' && ui) return apply(ui + '.decorate');
    if (ref.module === 'Ui.Node' && node) return apply(node + '.' + name);
    if (ref.module === 'Ui.Layout' && layoutModule) return apply(layoutModule + '.' + name);
    requireShape(ref.module === module.name, 'external reference ' + ref.module);
    if (bindings.has(name)) return apply(name);
    const direct = name + '$' + args.length;
    requireShape(bindings.has(direct), 'unavailable binding ' + name);
    return direct + '(' + args.join(', ') + ')';
  }

  function expression(expr, env, reads) {
    const access = path(expr, env);
    if (access) {
      if (access === '$model' || access.startsWith('$model[')) reads.add(access);
      return access;
    }
    const emit = e => expression(e, env, reads);
    const k = expr.kind;
    if (k.Lit && Object.hasOwn(k.Lit, 'String')) return quote(k.Lit.String);
    if (Number.isInteger(k.Lit?.Int)) return quote(k.Lit.Int);
    if (typeof k.Lit?.Bool === 'boolean') return quote(k.Lit.Bool);
    if (k.List) return '[' + k.List.map(emit).join(', ') + ']';
    // Read both fields of an attribute so a changed accessible name
    // invalidates its control independently from neighbouring lists.
    if (k.Record?.length === 2) {
      const { name, value } = Object.fromEntries(k.Record);
      requireShape(name && value, 'unsupported record');
      return '({ name: ' + emit(name) + ', value: ' + emit(value) + ' })';
    }
    const type = types[expr.ty]?.Named;
    if (k.Binary?.[0] === 'Concat' && type?.module === 'Prelude' && type.name === 'String') {
      return '(' + emit(k.Binary[1]) + ' + ' + emit(k.Binary[2]) + ')';
    }
    if (k.If) return '(' + emit(k.If[0]) + ' ? ' + emit(k.If[1]) + ' : ' + emit(k.If[2]) + ')';
    if (k.Lambda) {
      const { params, body } = lambda(expr);
      const inner = new Map(env);
      const names = params.map(p => {
        const name = '$arg' + nextArg++;
        inner.set(p, name);
        return name;
      });
      return '(' + names.join(' => ') + ' => ' + expression(body, inner, reads) + ')';
    }
    const { ref, args, head } = call(expr);
    const method = head.kind.Method;
    const instance = method?.dict?.Instance;
    if (method?.name === 'show' && instance?.module === 'Instances' &&
      instance.name === 'Show Int' && args.length === 1) {
      return 'globalThis.String(' + emit(args[0]) + ')';
    }
    requireShape(ref, 'unsupported expression ' + Object.keys(k)[0]);
    return reference(ref, args.map(emit));
  }

  // Fuse a pure, statically known element with a single text child. Follow
  // simple local wrappers, but leave arbitrary mappers to the Flick backend.
  function textMapper(mapper, env, reads) {
    const global = mapper.kind.Global;
    const fn = global?.module === module.name ? values.get(global.name) : mapper;
    requireShape(fn, 'missing mapper');
    const { params, body } = lambda(fn);
    requireShape(params.length === 1, 'mapper arity');
    let locals = new Map(global ? [] : env);
    locals.set(params[0], '$item');
    const emit = e => expression(e, locals, reads);
    let node = body;
    if (node.kind.Block) {
      const [bindings, result] = node.kind.Block;
      for (const { Let } of bindings) {
        requireShape(Let?.pat.Bind, 'local pattern');
        locals.set(Let.pat.Bind, emit(Let.value));
      }
      node = result;
    }
    const root = call(node);
    requireShape(root.name === 'Ui.Node.keyed' && root.args.length === 2, 'unkeyed mapper');
    const key = emit(root.args[0]);
    let element = call(root.args[1]);
    if (element.ref?.module === module.name) {
      const helper = values.get(element.ref.name);
      requireShape(helper, 'missing wrapper');
      const wrapper = lambda(helper);
      requireShape(wrapper.params.length === element.args.length, 'wrapper arity');
      locals = new Map(wrapper.params.map((p, i) => [p, emit(element.args[i])]));
      element = call(wrapper.body);
    }
    const { name, args, ref } = element;
    const button = name === 'Ui.Node.button';
    requireShape(button || name === 'Ui.Node.stack' || name === 'Ui.Node.row', 'dynamic element');
    const children = args.at(-1)?.kind.List;
    requireShape(children?.length === 1 && args.length === (button ? 2 : 1), 'dynamic children');
    const text = call(children[0]);
    requireShape(text.name === 'Ui.Node.text' && text.args.length === 1, 'nested element');
    const fields = [key, emit(text.args[0])];
    if (button) {
      const events = args[0].kind.List;
      requireShape(events && events.length <= 1, 'dynamic events');
      if (events.length) {
        const event = call(events[0]);
        requireShape(event.name === 'Ui.Node.on_click' && event.args.length === 1, 'custom event');
        fields.push(emit(event.args[0]));
      }
    }
    const make = reference(ref) + (button ? '([])' : '');
    return '$ui.textElement(' + make + ', $write => $item => $write(' + fields.join(', ') + '))';
  }

  function projectMapper(mapper, env, reads) {
    try {
      return textMapper(mapper, env, reads);
    } catch (error) {
      if (!(error instanceof Unsupported)) throw error;
      reads.clear();
      return '$ui.project(' + expression(mapper, env, reads) + ')';
    }
  }

  // A static layout uses the same constructors as the full view. Never freeze
  // a model-dependent hint into a shell that is built only once.
  function container({ name, ref, args }) {
    if (['Ui.Node.stack', 'Ui.Node.row'].includes(name) && args.length === 1) return reference(ref);
    if (['Ui.Layout.row', 'Ui.Layout.stack'].includes(name) && args.length === 2) {
      const hints = expression(args[0], new Map(), new Set());
      return reference(ref, [hints]);
    }
    if (name !== 'Ui.Node.element' || args.length !== 4) return;
    const tag = args[0].kind.Con;
    if (tag?.module !== 'Ui.Node' || !['Stack', 'Row'].includes(tag.name)) return;
    const attrs = args[1].kind.List;
    if (args[2].kind.List?.length !== 0 || !attrs) return;
    const literals = attrs.map(attr => {
      const fields = Object.fromEntries(attr.kind.Record ?? []);
      const name = fields.name?.kind.Lit?.String;
      const value = fields.value?.kind.Lit?.String;
      requireShape(typeof name === 'string' && typeof value === 'string', 'dynamic attribute');
      return { name, value };
    });
    return reference(ref, [reference(tag), quote(literals), '[]']);
  }

  function layout(expr, env) {
    if (expr.kind.Block) {
      const [bindings, result] = expr.kind.Block;
      const scope = new Map(env);
      for (const { Let } of bindings) {
        const access = Let?.pat.Bind && path(Let.value, scope);
        requireShape(access, 'computed local');
        scope.set(Let.pat.Bind, access);
      }
      return layout(result, scope);
    }
    const node = call(expr);
    const make = container(node);
    if (make) {
      const content = node.args.at(-1);
      const children = content.kind.List;
      if (children) return '$ui.group(' + make + ')([' + children.map(child => layout(child, env)).join(', ') + '])';
      const map = call(content);
      if (standardMap && map.ref?.module === standardMap.module &&
        map.ref.name === standardMap.name && map.args.length === 2) {
        const select = path(map.args[1], env);
        requireShape(select, 'computed list');
        const reads = new Set();
        const build = projectMapper(map.args[0], env, reads);
        return '$ui.list(' + make + ', $model => ' + select + ', $listChanges, ' +
          selectors(reads) + ', $model => ' + build + ')';
      }
    }
    const reads = new Set();
    const code = expression(expr, env, reads);
    return reads.size ? '$ui.compute(' + selectors(reads) + ', $model => ' + code + ')'
      : '$ui.fixed(() => ' + code + ')';
  }

  return view => {
    const { params, body } = lambda(view);
    requireShape(params.length === 1, 'view arity');
    return layout(body, new Map([[params[0], '$model']]));
  };
}

function selectors(reads) {
  return '[' + Array.from(reads, access => '$model => ' + access).join(', ') + ']';
}

export function infer(module, source, program) {
  const values = new Map();
  for (const { kind } of module.items) if (kind.Value) values.set(kind.Value.name, kind.Value.body);
  const generate = emitters(module, source, program, values);
  const results = [];
  for (const [app, body] of values) {
    if (!identifier.test(app) || !source.includes('export const ' + app + ' = ')) continue;
    try {
      const init = call(body);
      if (init.name !== 'Ui.Web.application' && init.name !== 'Ui.Web.client') continue;
      requireShape(!/^(?:export )?const globalThis = /m.test(source), 'shadowed globalThis');
      const argument = init.args[init.name === 'Ui.Web.client' ? 0 : 1];
      requireShape(argument, 'missing program');
      const local = argument.kind.Global;
      const definition = local?.module === module.name ? values.get(local.name) : argument;
      requireShape(definition, 'indirect program');
      // The sandbox adapter wraps update but passes view through unchanged.
      // Only unwrap the resolved library function, never a user helper by name.
      const adapter = call(definition);
      const fields = (adapter.name === 'Ui.sandbox' ? adapter.args[0] : definition)?.kind.Record;
      const view = fields?.find(([key]) => key === 'view')?.[1];
      const global = view?.kind.Global;
      const fn = global?.module === module.name ? values.get(global.name) : view;
      requireShape(fn, 'indirect program');
      const code = generate(fn);
      results.push({ app, code });
    } catch (error) {
      if (!(error instanceof Unsupported)) throw error;
      results.push({ app, skipped: error.message });
    }
  }
  return results;
}
