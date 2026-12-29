import { reorder } from './order.mjs';
import { checked } from './state.mjs';

// Match the parser at fragment boundaries without mutating shared projections.
function siblings(items) {
  if (items.length < 2) return items;
  let keys;
  let merged;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.key !== undefined) {
      keys ??= new Set();
      if (keys.has(item.key)) throw new Error('Duplicate sibling key');
      keys.add(item.key);
    }
    if (item.tag === undefined && i && items[i - 1].tag === undefined) {
      merged ??= items.slice(0, i);
      merged[merged.length - 1] = { text: merged.at(-1).text + item.text };
    } else if (merged) merged.push(item);
  }
  return merged ?? items;
}

export function projector(project, validate) {
  // An attribute-free element only depends on the tag and the void-child rule.
  // Never reuse a validation result for user attributes, especially URLs.
  const empty = [new Set(), new Set()];
  const projections = new WeakMap();
  const render = project({
    reuse: node => build => {
      let items = projections.get(node);
      if (!items) {
        items = build();
        projections.set(node, items);
      }
      return items;
    },
    text: text => ({ text }),
    element({ tag, generated, attrs, events, key, children }) {
      const known = empty[Number(children.length > 0)];
      if (attrs.length || !known.has(tag)) {
        checked(validate(tag)(attrs)(children.length > 0));
        if (!attrs.length) known.add(tag);
      }
      if (events.length > 1 && new Set(events.map(e => e.name)).size !== events.length) {
        throw new Error('Duplicate event binding');
      }
      const attributes = attrs.length && generated.length ? generated.concat(attrs) : generated.length ? generated : attrs;
      return {
        tag, key: key.value, events, attrs: attributes,
        ui: generated[0]?.name === 'data-ui' ? generated[0].value : undefined,
        children: siblings(children),
        controls: tag === 'input' || tag === 'textarea' || tag === 'details' ||
          tag === 'canvas' || children.some(child => child.controls),
      };
    },
  });
  return node => siblings(render(node));
}

const svg = new Set(['svg', 'g', 'path', 'circle', 'rect', 'line', 'polyline', 'polygon']);
function namespace(tag) {
  return svg.has(tag) ? 'http://www.w3.org/2000/svg' : 'http://www.w3.org/1999/xhtml';
}

function attribute(item, name) {
  return item.attrs.find(a => a.name === name)?.value;
}

export function handler(item, name) {
  return item?.events.find(event => event.name === name)?.dispatch;
}

function island(item) {
  return !item.children.length && attribute(item, 'data-flick-preserve') !== undefined;
}

// A slot is a compiled write target. Static shape is resolved once on creation
// or adoption. A compatible update has direct references to its dynamic holes.
function compile(node, item, children, bindings) {
  if (item.events?.length) bindings.set(node, item);
  return { node, item, children };
}

function revoke(slot, bindings) {
  if (slot.item.events?.length) bindings.delete(slot.node);
  for (const child of slot.children) revoke(child, bindings);
}

function matches(node, item) {
  if (item.tag === undefined) return node.nodeType === 3 && node.data === item.text;
  if (node.nodeType !== 1 || node.localName !== item.tag || node.namespaceURI !== namespace(item.tag)) {
    return false;
  }
  const multiline = item.tag === 'textarea';
  const names = node.getAttributeNames();
  const bitmap = item.tag === 'canvas' && attribute(item, 'data-flick-preserve') !== undefined;
  const ignored = bitmap ? names.filter(name => (name === 'width' || name === 'height') &&
    attribute(item, name) === undefined).length : 0;
  if (names.length - ignored !== item.attrs.length - Number(multiline && attribute(item, 'value') !== undefined)) {
    return false;
  }
  for (const { name, value } of item.attrs) {
    if (multiline && name === 'value') continue;
    if (node.getAttribute(name) !== value) return false;
  }
  return !multiline || node.defaultValue === (attribute(item, 'value') ?? '');
}

// Adoption is read-only. Discard the whole candidate plan on any mismatch.
export function adopt(parent, items, bindings, inputs) {
  if (parent.childNodes.length !== items.length) return null;
  const slots = [];
  for (const [i, item] of items.entries()) {
    const node = parent.childNodes[i];
    if (!matches(node, item)) return null;
    let children = [];
    if (item.tag !== undefined) {
      if (item.tag === 'input' || item.tag === 'textarea') {
        const input = handler(item, 'input');
        if (input && node.value !== node.defaultValue) inputs.push([input, node.value, node]);
      }
      if (item.tag !== 'textarea' && !island(item)) {
        children = adopt(node, item.children, bindings, inputs);
        if (!children) return null;
      }
    }
    slots.push(compile(node, item, children, bindings));
  }
  return slots;
}

// A live value can diverge even when its model and value attribute are unchanged.
function control(node, item) {
  if (item.tag === 'details') {
    // A summary click toggles the reflected open attribute.
    const open = attribute(item, 'open');
    if (open === undefined) {
      if (node.open) node.removeAttribute('open');
    } else if (node.getAttribute('open') !== open) node.setAttribute('open', open);
    return;
  }
  if (item.tag === 'canvas') {
    const preserve = attribute(item, 'data-flick-preserve') !== undefined;
    for (const name of ['width', 'height']) {
      const expected = attribute(item, name);
      if (expected !== undefined) {
        if (node.getAttribute(name) !== expected) node.setAttribute(name, expected);
      } else if (!preserve && node.hasAttribute(name)) node.removeAttribute(name);
    }
    return;
  }
  if (item.tag !== 'input' && item.tag !== 'textarea') return;
  let value = attribute(item, 'value');
  if (item.tag === 'textarea') {
    value ??= '';
    if (node.defaultValue !== value) node.defaultValue = value;
  }
  if (value !== undefined && node.value !== value) node.value = value;
}

function attributes(node, item, old) {
  if (old) {
    for (let i = 0; i < old.attrs.length; i++) {
      const name = old.attrs[i].name;
      if (item.attrs[i]?.name === name || attribute(item, name) !== undefined) continue;
      // The drawing host may own the bitmap. Only control() can decide
      // whether a dimension actually needs to change.
      if (item.tag === 'canvas' && (name === 'width' || name === 'height')) continue;
      node.removeAttribute(name);
    }
  }
  for (let i = 0; i < item.attrs.length; i++) {
    const { name, value } = item.attrs[i];
    if (name === 'value' && item.tag === 'textarea') continue;
    if (item.tag === 'canvas' && (name === 'width' || name === 'height')) continue;
    const previous = old?.attrs[i];
    if (previous?.name === name ? previous.value !== value : !old || attribute(old, name) !== value) {
      node.setAttribute(name, value);
    }
  }
  control(node, item);
}

function create(doc, item, bindings) {
  if (item.tag === undefined) return compile(doc.createTextNode(item.text), item, [], bindings);
  const node = svg.has(item.tag)
    ? doc.createElementNS(namespace(item.tag), item.tag)
    : doc.createElement(item.tag);
  attributes(node, item);
  const children = [];
  if (item.children.length === 1 && item.children[0].tag === undefined) {
    node.textContent = item.children[0].text;
    children.push(compile(node.firstChild, item.children[0], [], bindings));
    return compile(node, item, children, bindings);
  }
  for (const child of item.children) {
    const slot = create(doc, child, bindings);
    node.appendChild(slot.node);
    children.push(slot);
  }
  return compile(node, item, children, bindings);
}

function restoreControls(slot) {
  control(slot.node, slot.item);
  for (const child of slot.children) {
    if (child.item.controls) restoreControls(child);
  }
}

function update(slot, item, bindings) {
  if (slot.item === item) {
    if (item.controls) restoreControls(slot);
    return;
  }
  const { node, item: old } = slot;
  if (item.tag === undefined) {
    if (old.text !== item.text) node.data = item.text;
  } else {
    attributes(node, item, old);
    if (item.events.length) bindings.set(node, item);
    else if (old.events.length) bindings.delete(node);
    if (item.tag !== 'textarea') {
      if (island(item)) {
        for (const child of slot.children) revoke(child, bindings);
        slot.children = [];
      } else {
        if (island(old)) node.replaceChildren();
        slot.children = patch(node, slot.children, item.children, bindings);
      }
    }
  }
  slot.item = item;
}

function compatible(old, item) {
  return old === item || (old.key === item.key && old.tag === item.tag && old.ui === item.ui);
}

export function patch(parent, slots, items, bindings) {
  // No DOM enumeration or key index on the stable path.
  let start = 0;
  while (start < slots.length && start < items.length && compatible(slots[start].item, items[start])) {
    update(slots[start], items[start], bindings);
    start++;
  }
  if (start === slots.length && start === items.length) return slots;
  if (start === items.length) {
    for (let i = start; i < slots.length; i++) {
      revoke(slots[i], bindings);
      if (start) slots[i].node.remove();
    }
    if (!start) parent.replaceChildren();
    slots.length = start;
    return slots;
  }
  if (start === slots.length) {
    const doc = parent.ownerDocument;
    const target = items.length - start > 1 ? doc.createDocumentFragment() : parent;
    for (let i = start; i < items.length; i++) {
      const slot = create(doc, items[i], bindings);
      target.appendChild(slot.node);
      slots.push(slot);
    }
    if (target !== parent) parent.appendChild(target);
    return slots;
  }

  return reconcile(parent, slots, items, bindings, start);
}

function reconcile(parent, slots, items, bindings, start) {
  // Keep the old positions while matching so the move planner needs no
  // second key index. Unkeyed siblings are only reusable at the same index.
  const keyed = new Map();
  for (let i = start; i < slots.length; i++) {
    const key = slots[i].item.key;
    if (key !== undefined && key !== items[i]?.key) keyed.set(key, i);
  }
  const positions = new Int32Array(items.length - start);
  const retained = new Uint8Array(slots.length - start);
  const next = slots.slice(0, start);
  let last = -1;
  let shuffled = false;
  for (let i = start; i < items.length; i++) {
    const item = items[i];
    const index = slots[i]?.item.key === item.key ? i : keyed.get(item.key);
    const slot = slots[index];
    if (slot && compatible(slot.item, item)) {
      positions[i - start] = index + 1;
      retained[index - start] = 1;
      if (index < last) shuffled = true;
      last = index;
      update(slot, item, bindings);
      next.push(slot);
    } else next.push(create(parent.ownerDocument, item, bindings));
  }
  for (let i = start; i < slots.length; i++) {
    if (retained[i - start]) continue;
    revoke(slots[i], bindings);
    slots[i].node.remove();
  }
  reorder(parent, next, positions, shuffled);
  return next;
}
