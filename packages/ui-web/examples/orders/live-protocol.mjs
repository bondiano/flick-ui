// Browser adapter for the typed Orders protocol. A sequence belongs to the
// tab lifetime. Receipt keys never enter this namespace.
export function action(Wire, frame, eventId, input, trace = '') {
  const { root, generation, epoch, revision } = frame;
  const binding = Wire.binding(input);
  if (!binding) throw new TypeError('Expected a public port or a committed row binding');
  const event = { version: 1, root, generation, epoch, revision, eventId, input, trace, binding };
  if (!Wire.permitted(frame)(event)) return;
  return Wire.envelope(event);
}

// A patch is an order vector and a set of upserts. Resolve it into a fresh
// public value with the same codec as the producer. No DOM access here.
export function candidate(Wire, text, tab, current, online) {
  const raw = JSON.parse(text);
  if (Object.hasOwn(raw, 'preventDefault') || Object.hasOwn(raw, 'predicate')) {
    return { error: 'predicate' };
  }
  const delta = Object.hasOwn(raw, 'base');
  const result = delta ? Wire.read_patch(text) : Wire.read(text);
  if (result._tag !== 'Some') return { error: 'invalid' };
  const wire = result.value;
  if (wire.root !== tab) return { error: 'root' };
  if (current && (wire.epoch !== current.epoch || wire.generation !== current.generation)) {
    return { error: 'generation' };
  }
  if (current && (wire.revision < current.revision || online && wire.revision === current.revision)) {
    return { duplicate: true };
  }
  if (!delta) return { frame: wire, mode: 'full' };
  if (!online || !current || wire.base !== current.revision) return { error: 'gap' };
  const next = Wire.apply(current)(wire);
  return next._tag === 'Some' ? { frame: next.value, mode: 'patch', edits: wire.rows } : { error: 'invalid' };
}
