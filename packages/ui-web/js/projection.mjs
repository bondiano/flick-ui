import { checked } from './state.mjs';

// Match the parser at fragment boundaries without mutating shared projections.
export function siblings(items) {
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
  const OVERLAYS = typeof __FLICK_DOM_OVERLAYS__ === 'undefined' || __FLICK_DOM_OVERLAYS__;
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
        modal: OVERLAYS && attrs.length > 0 && attrs.some(a => a.name === 'aria-modal' && a.value === 'true'),
        controls: tag === 'input' || tag === 'textarea' || tag === 'details' ||
          tag === 'canvas' || children.some(child => child.controls),
      };
    },
  });
  return node => siblings(render(node));
}

export function compatible(old, item) {
  return old === item || (old.key === item.key && old.tag === item.tag && old.ui === item.ui);
}
