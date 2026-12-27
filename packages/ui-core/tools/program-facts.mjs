// Project a checked Program into a stable, serializable description. Type IDs
// are local to a build. Follow the IR table instead of retaining those IDs.
const qualified = ref => ref && ref.module + '.' + ref.name;

function required(value, message) {
  if (value == null || value === false) throw new Error(message);
  return value;
}

function* expressions(node) {
  if (!node || typeof node !== 'object') return;
  if (node.kind) yield node.kind;
  for (const child of Object.values(node)) yield* expressions(child);
}

function policyFor(arms, constructor, binding) {
  const cases = arms.filter(arm => arm.pat.Con?.[0].name === constructor.name);
  const arm = cases[0];
  const reason = 'Expected one unconditional, static policy for ' + constructor.name;
  required(cases.length === 1 && !arm.guard, reason);
  let result = arm.body.kind;
  // Release builds may lift constant applications (e.g. Queue 2).
  if (result.Global) result = binding(result.Global.name).body.kind;
  const policy = result.Con ?? result.App?.func.kind.Con;
  required(policy?.module === 'Ui.Core' && policy.ty === 'Policy', reason);
  if (!policy.arity) return policy.name;
  const limit = required(result.App.arg.kind.Lit?.Int, reason);
  return policy.name + ' ' + limit;
}

export function programFacts({ modules, types }, iface, { component, policy, services = [] }) {
  const mod = required(modules.find(m => m.name === iface.module), 'Missing module ' + iface.module);
  const items = mod.items.map(item => item.kind);
  const constructors = items.flatMap(item => item.Constructor ?? []);
  const binding = name => required(items.find(i => i.Value?.name === name)?.Value,
    'Missing binding ' + mod.name + '.' + name + ' in backend IR. Export it from the module.');
  const named = id => required(types[id]?.Named, 'Expected a named type in the checked Program');
  const simple = id => {
    const type = named(id);
    required(!type.args?.length, 'Unsupported parameterized field ' + qualified(type));
    return type.module === 'Prelude' ? type.name : qualified(type);
  };
  const entry = binding(component);
  const fields = Object.fromEntries(required(entry.body.kind.Record,
    component + ' must be a top-level Program record'));
  const name = required(fields.name?.kind.Lit?.String, 'Expected a literal component name');
  const init = required(types[fields.init?.ty]?.Record?.fields, 'Expected a record Model');
  const localFunction = field => {
    const ref = fields[field]?.kind.Global;
    required(ref?.module === mod.name, 'Expected a module-local named ' + field + ' function');
    return binding(ref.name);
  };
  const update = localFunction('update');
  const view = localFunction('view');
  const reduce = types[update.ty].Fun;
  const step = types[reduce?.result]?.Fun;
  required(reduce?.stage === 'Pure' && step?.stage === 'Pure' && reduce.param === fields.init.ty,
    'Expected a pure Model -> Msg -> Next Model Command update');
  const next = named(step.result);
  required(qualified(next) === 'Ui.Core.Next' && next.args[0] === fields.init.ty,
    'The update must return Ui.Core.Next with the same Model');
  const render = types[view.ty].Fun;
  const node = types[render?.result]?.Named;
  required(render?.stage === 'Pure' && render.param === fields.init.ty &&
    qualified(node) === 'Ui.Node.Node' && node.args[0] === step.param,
    'The view must be a pure Model -> Ui.Node.Node Msg function');
  const variants = type => {
    const matches = constructors.filter(c => c.module === type.module && c.ty === type.name);
    required(matches.length > 0 && !type.args?.length,
      'Expected a local, non-generic sum type for ' + qualified(type));
    return matches;
  };
  const message = named(step.param);
  const command = named(next.args[1]);
  const declaration = binding(policy);
  const arms = declaration.body.kind.Lambda?.body.kind.Match?.[1];
  required(arms && types[declaration.ty].Fun?.param === next.args[1],
    policy + ' must match on the command constructors');
  const nodes = [...expressions(view.body)];
  return {
    version: 1,
    component: mod.name + '.' + component,
    name,
    model: Object.fromEntries(init.map(([field, ty]) => [field, simple(ty)])),
    messages: variants(message).map(c => c.name),
    update: mod.name + '.' + update.name,
    commandType: qualified(command),
    commands: variants(command).map(c => ({
      name: c.name,
      args: (c.fields ?? []).map(simple),
      policy: policyFor(arms, c, binding),
    })),
    // Recover service rows before lowering and direct operations after it.
    services: services.map(service => {
      const exported = iface.exports.find(e => e.name === service && e.namespace === 'value');
      const row = exported?.type?.fun?.effects?.services.row;
      required(row?.entries && !row.tail, 'Expected an exported, closed service row on ' + service);
      return {
        binding: service,
        requires: row.entries.map(([name]) => name),
        calls: [...expressions(binding(service).body)].filter(k => k.Perform)
          .map(k => k.Perform.effect + '.' + k.Perform.op),
      };
    }),
    view: mod.name + '.' + view.name,
    reads: nodes.filter(n => n.Field).map(n =>
      required(n.Field[0].kind.Local, 'Unsupported computed field read') + '.' + n.Field[1]),
    elements: nodes.filter(n => n.Global?.module === 'Ui.Node').map(n => n.Global.name),
    keys: nodes.filter(n => qualified(n.App?.func.kind.Global) === 'Ui.Node.keyed')
      .map(n => required(n.App.arg.kind.Lit?.String, 'Expected a literal Ui.Node.keyed key')),
  };
}
