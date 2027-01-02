// Optional DOM adapter. No DOM handle, selector or authority to act on a
// different instance crosses the application boundary.
import { focusElement } from './commands.mjs';

function address(owner, target, key = '') {
  return JSON.stringify([owner, target, key]);
}

function hidden(node) {
  return node.closest('[hidden], [inert], [aria-hidden=true]') ||
    !node.getClientRects().length ||
    node.ownerDocument.defaultView.getComputedStyle(node).visibility !== 'visible';
}

export function localActions({ container, signal, active }) {
  const doc = container.ownerDocument;
  const tickets = new WeakMap();
  let targets = new Map();
  let visible = true;
  let visibilityEpoch = 0;
  let epoch = 0;

  // Only projected slots participate. This also excludes private descendants
  // of preserved outlets, server HTML and other roots with matching names.
  function commit(slots) {
    const next = new Map();
    for (const slot of slots) {
      const { owner, ref } = slot.item;
      const id = address(owner, ref.target, ref.key);
      if (next.has(id)) throw new Error('Duplicate local ref in one owner: ' + ref.target);
      const old = targets.get(id);
      next.set(id, old?.slot === slot ? old : { slot, generation: ++epoch });
    }
    targets = next;
  }

  function state(id, generation) {
    if (!active() || signal.aborted) return 'replaced';
    const entry = targets.get(id);
    if (!entry || generation !== entry.generation) return 'replaced';
    const { node } = entry.slot;
    if (!container.contains(node) || !node.isConnected) return 'absent';
    if (!visible || doc.hidden || hidden(node)) return 'hidden';
    return 'ready';
  }

  // A ticket is single-use, root-private and binds the lifetime at issue
  // time. Retaining it cannot keep a retired slot or the root reachable.
  function capture(owner, { op, target, key }) {
    const ticket = Object.freeze({});
    const id = address(owner, target, key);
    const generation = targets.get(id)?.generation;
    const failure = op !== 'focus' && op !== 'scroll' ? 'unsupported'
      : !active() || signal.aborted ? 'replaced'
      : generation === undefined ? 'absent' : undefined;
    tickets.set(ticket, { op, id, generation, failure });
    return ticket;
  }

  function run(ticket) {
    const request = tickets.get(ticket);
    if (!request) return 'replaced';
    tickets.delete(ticket);
    const { op, id, generation, failure } = request;
    if (failure) return failure;
    const status = state(id, generation);
    if (status !== 'ready') return status;
    const { node } = targets.get(id).slot;
    try {
      if (op === 'focus') {
        if (typeof node.focus !== 'function' || node.matches(':disabled')) return 'unsupported';
        return focusElement(node) ? 'applied' : 'unsupported';
      }
      if (typeof node.scrollIntoView !== 'function') return 'unsupported';
      node.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      return 'applied';
    } catch { return 'failed'; }
  }

  // The event owner is captured before update. Expose it to the synchronous
  // command sink only. Delayed work must carry a ticket from this commit.
  function deliver(owner, sink, command, source) {
    let open = true;
    const issue = action => open ? capture(owner, action) : undefined;
    try {
      sink(command, signal, source, { capture: issue, perform: action => run(issue(action)) });
    } finally { open = false; }
  }

  // Install one explicit trusted edge, outside the message/command loop.
  // Never pass the native event or a reusable activation token to user code.
  function onGesture({ target, key }, start, unavailable) {
    const id = address(undefined, target, key);
    // A delegated click handler can patch a different action onto the same
    // button before bubbling finishes. Verify the lifetime at both edges.
    const admitted = new WeakMap();
    const before = event => {
      if (!event.isTrusted || event.defaultPrevented) return;
      const entry = targets.get(id);
      if (entry?.slot.node === event.target && event.target.matches('button:enabled') &&
          state(id, entry.generation) === 'ready') admitted.set(event, entry.generation);
    };
    const listener = event => {
      const generation = admitted.get(event);
      admitted.delete(event);
      if (!generation || !event.isTrusted || event.defaultPrevented ||
          !event.target.matches('button:enabled')) return;
      const turn = visibilityEpoch;
      const current = () => turn === visibilityEpoch ? state(id, generation) : 'hidden';
      if (current() !== 'ready') return;
      event.preventDefault();
      const activation = doc.defaultView.navigator.userActivation;
      if (!activation?.isActive) return unavailable?.(activation ? 'denied' : 'unsupported');
      start(current);
    };
    container.addEventListener('click', before, { capture: true, signal });
    container.addEventListener('click', listener, { signal });
    return () => {
      container.removeEventListener('click', before, true);
      container.removeEventListener('click', listener);
    };
  }

  signal.addEventListener('abort', () => targets.clear(), { once: true });
  return {
    commit, deliver,
    setVisible(value) {
      if (visible && !value) visibilityEpoch++;
      visible = value;
    },
    root: { capture: action => capture(undefined, action), run, onGesture },
  };
}
