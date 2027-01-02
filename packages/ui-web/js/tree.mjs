import { LOCAL, OVERLAYS, PLAN, WIDGETS } from './features.mjs';
import { applyPermutation, reorder } from './order.mjs';
import { compatible } from './projection.mjs';

const svg = new Set(['svg', 'g', 'path', 'circle', 'rect', 'line', 'polyline', 'polygon']);
function namespace(tag) {
  return svg.has(tag) ? 'http://www.w3.org/2000/svg' : 'http://www.w3.org/1999/xhtml';
}

function attribute(item, name) {
  return item.attrs.find(a => a.name === name)?.value;
}

export function handler(item, name) {
  if (PLAN && item?.inline && name !== 'click') return;
  return item?.events.find(event => event.name === name)?.dispatch;
}

function island(item) {
  return !item.children.length && attribute(item, 'data-flick-preserve') !== undefined;
}

// Track the small set of possible dialogs while slots are attached. A
// preserved island may also contain dialogs managed by another host.
export function bindingsForRoot() {
  // Even an otherwise empty root can trap Tab or host combobox options.
  return { events: new WeakMap(), types: new Set(OVERLAYS ? ['click', 'keydown', 'mousedown'] : ['click']),
    dialogs: OVERLAYS && new Set(), islands: (WIDGETS || OVERLAYS) && new Set() };
}

function hasEvents(item) {
  return PLAN && item?.inline ? item.click : item?.events?.length;
}

function track(slot, item, bindings, old) {
  const { node } = slot;
  // An existing binding follows the slot across moves and message changes.
  if (hasEvents(item)) {
    if (!hasEvents(old)) bindings.events.set(node, slot);
    if (!PLAN || !item.inline) for (const event of item.events) bindings.types.add(event.name);
  } else if (hasEvents(old)) bindings.events.delete(node);
  if (WIDGETS) {
    if (item.widget) (bindings.widgetNodes ??= new WeakSet()).add(node);
    else if (old?.widget) bindings.widgetNodes.delete(node);
  }
  if (LOCAL) {
    if (item.ref) (bindings.refs ??= new Set()).add(slot);
    else if (old?.ref) bindings.refs.delete(slot);
  }
  if (OVERLAYS) {
    if (item.modal) bindings.dialogs.add(node);
    else if (old?.modal) bindings.dialogs.delete(node);
  }
  if (WIDGETS || OVERLAYS) {
    // Retain the local projection as well as the node. External markup inside
    // an island must never select a widget adapter or supply its props.
    if (item.tag !== undefined && island(item)) bindings.islands.add(slot);
    else if (old && island(old)) bindings.islands.delete(slot);
  }
}

// A slot is a compiled write target. Static shape is resolved once on creation
// or adoption. A compatible update has direct references to its dynamic holes.
function compile(node, item, children, bindings) {
  const slot = { node, item, children, text: children === null ? node.firstChild : null };
  track(slot, item, bindings);
  return slot;
}

function revoke(slot, bindings) {
  if (hasEvents(slot.item)) bindings.events.delete(slot.node);
  if (WIDGETS && slot.item.widget) bindings.widgetNodes.delete(slot.node);
  if (LOCAL && slot.item.ref) bindings.refs.delete(slot);
  if (OVERLAYS && slot.item.modal) bindings.dialogs.delete(slot.node);
  if ((WIDGETS || OVERLAYS) && slot.item.tag !== undefined && island(slot.item)) bindings.islands.delete(slot);
  if (slot.children) for (const child of slot.children) revoke(child, bindings);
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
        // Validate the actual server text first, then retain it just as
        // on a fresh mount. Empty labels still have no Text child.
        if (PLAN && item.inline && children.length === 1) children = null;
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
  if (PLAN && item.inline) {
    for (const attr of item.shell.attrs) node.setAttribute(attr.name, attr.value);
    node.setAttribute('data-ui-key', item.key);
  } else attributes(node, item);
  if (item.children.length === 1 && item.children[0].tag === undefined) {
    // Keep a lone text hole on its parent. Only a shape change needs
    // a child slot or an array of siblings.
    node.textContent = item.children[0].text;
    return compile(node, item, null, bindings);
  }
  const children = [];
  for (const child of item.children) {
    const slot = create(doc, child, bindings);
    node.appendChild(slot.node);
    children.push(slot);
  }
  return compile(node, item, children, bindings);
}

function restoreControls(slot) {
  control(slot.node, slot.item);
  if (!slot.children) return;
  if (PLAN && slot.item.controlRows) {
    for (const i of slot.item.controlRows) restoreControls(slot.children[i]);
  } else {
    for (const child of slot.children) {
      if (child.item.controls) restoreControls(child);
    }
  }
}

// The projection is private to this root and shared with its retained
// slot. Only the text and click payload are dynamic. Keep both current
// even when a new message has exactly the same visible label.
function updatePoint(slot, value) {
  const item = slot.item;
  item.message = value.message;
  if (item.children[0].text !== value.text) {
    item.children[0].text = value.text;
    slot.text.nodeValue = value.text;
  }
}

// A direct exchange keeps the committed projections and DOM slots in
// the same order. Their click payloads may depend on the new positions.
export const edits = {
  write: updatePoint,
  exchange(slot, i, j, first, second) {
    applyPermutation(slot.node, slot.children, [i, j]);
    const children = slot.item.children;
    children[i] = slot.children[i].item;
    children[j] = slot.children[j].item;
    updatePoint(slot.children[i], first);
    updatePoint(slot.children[j], second);
  },
};

function update(slot, item, bindings) {
  if (slot.item === item) {
    if (item.controls) restoreControls(slot);
    return;
  }
  const { node, item: old } = slot;
  if (item.tag === undefined) {
    if (old.text !== item.text) node.data = item.text;
  } else if (PLAN && item.edits && old.children === item.children && slot.children) {
    // One compiled region owns this array and its static shell. It already
    // validated shape and keys against these exact children.
    if (item.pair) applyPermutation(node, slot.children, item.pair);
    for (const i of item.edits) update(slot.children[i], item.children[i], bindings);
    for (const i of item.controlRows) restoreControls(slot.children[i]);
  } else {
    if (!PLAN || !old.inline || !item.inline) attributes(node, item, old);
    track(slot, item, bindings, old);
    if (item.tag !== 'textarea') {
      if (!slot.children) {
        const text = old.children[0];
        if (item.children.length === 1 && item.children[0].tag === undefined) {
          if (text.text !== item.children[0].text) slot.text.data = item.children[0].text;
          slot.item = item;
          return;
        }
        slot.children = [compile(slot.text, text, [], bindings)];
        slot.text = null;
      }
      if (island(item)) {
        for (const child of slot.children) revoke(child, bindings);
        slot.children = [];
      } else {
        if (island(old)) node.replaceChildren();
        slot.children = patch(node, slot.children, item.children, bindings);
        if (PLAN && item.inline && slot.children.length === 1) {
          slot.text = slot.children[0].node;
          slot.children = null;
        }
      }
    }
  }
  slot.item = item;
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
