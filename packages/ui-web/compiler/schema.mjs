// Flick 0.5 marks the outer constructor pure, but esbuild still evaluates
// arguments such as Schema.field and Schema.unsafe_case when removing it.
// Group a derived schema's entire initializer into one pure expression.
// Only run on generated Flick modules, before bundling or formatting them.
const derived = /^(export const \w+\$schema = \/\*#__PURE__\*\/ )(?=\$rt_schemaRecordOf\(|\$m_Schema\.unsafe_(?:record|adt\$2)\()/;

export function annotateSchemas(source) {
  if (!source.includes('$schema = /*#__PURE__*/ ')) return source;
  // The emitter separates declarations by blank lines and indents all
  // continuation lines except the closing delimiter. Skip unknown layouts.
  return source.split('\n\n').map(block => {
    const prefix = block.match(derived)?.[0];
    if (!prefix) return block;
    const lines = block.trimEnd().split('\n');
    const last = lines.at(-1);
    if (lines.length === 1) {
      if (!last.endsWith(');') || last.slice(0, -1).includes(';')) return block;
    } else {
      if (last !== ');' && last !== ']);') return block;
      if (!lines.slice(1, -1).every(line => line.startsWith('  '))) return block;
    }
    const end = block.lastIndexOf(';');
    return prefix + '(() => ' + block.slice(prefix.length, end) + ')()' + block.slice(end);
  }).join('\n\n');
}
