// The terminal owns both halves of a wide glyph. A continuation cell is
// empty text, while a cleared cell contains a literal space.
const segmenter = new Intl.Segmenter('und', { granularity: 'grapheme' });
export function graphemes(text) {
  return Array.from(segmenter.segment(text), item => item.segment);
}

const wide = /[\u1100-\u115f\u2329\u232a\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}|\uFE0F/u;
const colors = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];
const blank = { text: ' ', style: '' };
const spaces = count => Array(count).fill(blank);
const size = (value, limit) => /^\d+$/.test(value) ? Math.min(Number(value), limit) : 0;

function styleFor(attrs, inherited) {
  const color = colors.indexOf(attrs.color);
  const background = colors.indexOf(attrs.background);
  return [inherited, color >= 0 && 30 + color, background >= 0 && 40 + background,
    attrs.bold === 'true' && 1, 'disabled' in attrs && 2].filter(Boolean).join(';');
}

function lines(text, width, style) {
  const result = [[]];
  for (const char of graphemes(text.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, ' '))) {
    if (char === '\n') { result.push([]); continue; }
    const cells = wide.test(char) ? 2 : 1;
    if (result.at(-1).length + cells > width && result.at(-1).length) result.push([]);
    if (cells > width) result.at(-1).push({ text: '�', style });
    else {
      result.at(-1).push({ text: char, style });
      if (cells === 2) result.at(-1).push({ text: '', style });
    }
  }
  return result;
}

// Materialize the committed preorder only. Nodes removed from this frame
// can no longer receive input, even if an older handler is still referenced.
export function tree(items) {
  const nodes = new Map();
  const roots = [];
  const controls = [];
  for (const item of items) {
    const attrs = Object.fromEntries(item.attrs.map(({ name, value }) => [name, value]));
    const parent = nodes.get(item.parent);
    if (item.parent !== -1 && !parent || nodes.has(item.id)) throw Error('Invalid terminal tree');
    if (item.tag === 'html') throw Error('Web element on the terminal');
    const node = { ...item, attrs, parent, children: [] };
    nodes.set(node.id, node);
    (parent?.children ?? roots).push(node);
    if (!('disabled' in attrs) && attrs.tabindex !== '-1' &&
        (['button', 'input', 'link'].includes(node.tag) || attrs.tabindex === '0')) controls.push(node.id);
  }
  return { nodes, roots, controls };
}

function row(children, width, gap, render) {
  const remaining = Math.max(0, width - gap * (children.length - 1));
  const lengths = children.map(child => size(child.attrs['data-width'], width));
  let flexible = lengths.filter(n => !n).length;
  let free = Math.max(0, remaining - lengths.reduce((n, value) => n + value, 0));
  const output = [];
  let x = 0;
  let focus;
  for (const [i, child] of children.entries()) {
    if (x >= width) break;
    let length = lengths[i];
    if (!length) {
      length = Math.ceil(free / flexible--);
      free -= length;
    }
    const block = render(child, Math.min(width - x, Math.max(1, length)));
    if (block.focus !== undefined) focus = block.focus;
    for (const [y, cells] of block.rows.entries()) {
      const line = output[y] ??= [];
      line.push(...spaces(x - line.length), ...cells);
    }
    x += Math.max(1, length) + gap;
  }
  return { rows: output, focus };
}

function stack(children, width, gap, render) {
  const rows = [];
  let focus;
  for (const child of children) {
    if (rows.length) for (let i = 0; i < gap; i++) rows.push([]);
    const block = render(child, width);
    if (block.focus !== undefined) focus = rows.length + block.focus;
    rows.push(...block.rows);
  }
  return { rows, focus };
}

export function layout(frame, columns, height, active, cursors = new Map()) {
  function render(node, available, inherited = '') {
    const { attrs, tag, children, id } = node;
    const width = size(attrs['data-width'], available) || available;
    const padding = size(attrs['data-pad'], Math.min(height, Math.floor((width - 1) / 2)));
    const inner = width - 2 * padding;
    const gap = size(attrs['data-gap'], tag === 'row' ? inner : height);
    const style = styleFor(attrs, inherited);
    const focused = active === id;
    const nested = (child, length) => render(child, length, style);
    let block;
    switch (tag) {
      case 'text': block = { rows: lines(node.text, inner, style) }; break;
      case 'image': block = { rows: lines(attrs.alt || '[image]', inner, style) }; break;
      case 'row': block = row(children, inner, gap, nested); break;
      case 'input': {
        const value = attrs.value ?? '';
        const chars = graphemes(value);
        const point = Math.min(chars.length, cursors.get(id) ?? chars.length);
        const prefix = focused ? '> ' : '  ';
        const before = lines(prefix + chars.slice(0, point).join(''), inner, style);
        const rows = lines(prefix + value + ' ', inner, style);
        let y = before.length - 1;
        let x = before[y].length;
        if (x === inner || !rows[y][x]) { x = 0; y++; }
        if (focused && rows[y]?.[x]) rows[y][x].style = [style, 7].filter(Boolean).join(';');
        block = { rows, focus: focused ? y : undefined };
        break;
      }
      case 'button':
      case 'link': {
        const prefix = focused ? '> ' : '  ';
        const suffix = tag === 'link' && attrs.href ? ' <' + attrs.href + '>' : '';
        const body = stack(children, Math.max(1, inner - 2), gap, nested);
        const rows = body.rows.length ? body.rows : [[]];
        const spacer = Math.min(2, inner - 1);
        for (const [i, line] of rows.entries()) {
          line.unshift(...lines(i ? '  ' : prefix.slice(0, spacer), inner, style)[0].slice(0, spacer));
        }
        if (suffix) rows.push(...lines(suffix.trim(), inner, style));
        block = { rows };
        break;
      }
      case 'stack':
      case 'list':
      case 'scroll': block = stack(children, inner, gap, nested); break;
      default: throw Error('Unsupported terminal element ' + tag);
    }
    const limit = size(attrs['data-height'], height) || (tag === 'scroll' ? height : block.rows.length);
    let focus = block.focus ?? (focused ? 0 : undefined);
    const start = focus === undefined ? 0 : Math.max(0, focus - limit + 1);
    const rows = block.rows.slice(start, start + limit);
    if (focus !== undefined) focus += padding - start;
    if (padding) {
      for (const line of rows) line.unshift(...spaces(padding));
      for (let i = 0; i < padding; i++) { rows.unshift([]); rows.push([]); }
    }
    return { rows, focus };
  }
  const screen = stack(frame.roots, columns, 0, render);
  const offset = Math.max(0, (screen.focus ?? 0) - height + 1);
  return screen.rows.slice(offset, offset + height);
}

// Only changed cells have a cursor address and a write. Moving between styles
// always resets the previous SGR state. No user text can emit a control code.
export function changes(previous, next) {
  let output = '';
  let style = '';
  for (let y = 0; y < Math.max(previous.length, next.length); y++) {
    const old = previous[y] ?? [];
    const line = next[y] ?? [];
    let positioned = false;
    for (let x = 0; x < Math.max(old.length, line.length); x++) {
      const a = old[x] ?? blank;
      const b = line[x] ?? blank;
      if (b.text === '') continue;
      if (a.text === b.text && a.style === b.style) { positioned = false; continue; }
      if (!positioned) output += '\x1b[' + (y + 1) + ';' + (x + 1) + 'H';
      if (b.style !== style) output += '\x1b[0' + (b.style ? ';' + b.style : '') + 'm';
      output += b.text;
      style = b.style;
      positioned = true;
    }
  }
  return output + (style && '\x1b[0m');
}
