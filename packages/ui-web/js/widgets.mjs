// The registration is local application code. Only committed Flick slots
// participate, never document selectors or the contents of preserved islands.
export function registerWidgets(...adapters) {
  const mappings = new Map();
  for (const adapter of adapters) {
    const { name, version, decode, mount } = adapter;
    if (!name || !Number.isSafeInteger(version) || version < 1 ||
        typeof decode !== 'function' || typeof mount !== 'function') {
      throw new TypeError('Invalid widget adapter');
    }
    const key = name + '@' + version;
    if (mappings.has(key)) throw new Error('Duplicate widget mapping: ' + key);
    mappings.set(key, adapter);
  }
  return host => attach(host, mappings);
}

function collect(islands, mappings) {
  const next = new Map();
  for (const slot of islands) {
    const widget = slot.item.widget;
    if (!widget) continue;
    const { type, scope, payload, label } = widget;
    const adapter = mappings.get(type);
    if (adapter || !widget.optional) next.set(slot, { type, scope, payload, label, adapter });
  }
  return next;
}

// An adapter keeping a stale callback must not keep the root or its DOM alive.
function channel(publish, trace, owner) {
  const recorder = trace && new WeakRef(trace);
  return {
    emit(payload) {
      if (publish) return publish(payload);
      recorder?.deref()?.resource('widget-stale', owner);
      return false;
    },
    revoke() { publish = null; },
  };
}

// A queued notification may outlive disconnect(), even across a hide/show.
// Retire the callback as well as the browser subscription on each hide.
function listenSize(node, notify) {
  const { ResizeObserver } = node.ownerDocument.defaultView;
  if (!ResizeObserver) throw new Error('Widget requires ResizeObserver');
  const observer = new ResizeObserver(([entry]) => {
    if (entry) notify?.(entry.contentRect);
  });
  function disconnect() {
    notify = undefined;
    observer.disconnect();
  }
  try { observer.observe(node); }
  catch (error) {
    disconnect();
    throw error;
  }
  return disconnect;
}

function attach({ container, signal, report, sendOwned, trace }, mappings) {
  const doc = container.ownerDocument;
  const mounted = new Map();
  let generation = 0;
  let visible = true;

  function stopResize(entry) {
    const stop = entry.stopResize;
    if (!stop) return;
    entry.stopResize = undefined;
    try { stop(); } catch (error) { report(error); }
    trace?.resource('observer-close', entry.identity);
  }

  function dispose(entry) {
    if (!entry.active) return;
    entry.active = false;
    if (entry.handle) trace?.resource('widget-dispose', entry.identity);
    entry.channel.revoke();
    entry.controller.abort();
    stopResize(entry);
    entry.resize = undefined;
    for (const release of entry.cleanup.reverse()) {
      try { release(); } catch (error) { report(error); }
    }
    entry.cleanup.length = 0;
    entry.handle = null;
  }

  function fail(entry, error) {
    trace?.record(trace.current ?? trace.begin(), 'widget-failed', entry.identity);
    dispose(entry);
    // A partial mount can leave descendants even before registering cleanup.
    // Keep the host-owned status text and isolate this failure to its outlet.
    entry.slot.node.replaceChildren();
    report(error);
  }

  function isVisible(entry) {
    return visible && !doc.hidden && !entry.slot.node.closest('[hidden]');
  }

  function visibility(entry) {
    if (!entry.active) return;
    const shown = isVisible(entry);
    if (!shown) stopResize(entry);
    else if (entry.resize && !entry.stopResize) {
      try {
        entry.stopResize = listenSize(entry.slot.node, rect => {
          if (!canEmit(entry)) return;
          try { entry.resize(rect); } catch (error) { fail(entry, error); }
        });
        trace?.resource('observer-open', entry.identity);
      } catch (error) { return fail(entry, error); }
    }
    if (shown === entry.shown) return;
    entry.shown = shown;
    entry.visibilityEpoch++;
    trace?.record(trace.current ?? trace.begin(), shown ? 'widget-show' : 'widget-hide', entry.identity);
    try { entry.handle.visible?.(shown); } catch (error) { fail(entry, error); }
  }

  function canEmit(entry) {
    return entry.active && !signal.aborted && entry.shown && isVisible(entry);
  }

  // Decode a copied event using the binding of this committed slot. An
  // intervening hide invalidates pending deliveries even after a resume.
  function emit(entry, payload) {
    if (typeof payload !== 'string') return false;
    if (!canEmit(entry)) {
      trace?.resource('widget-stale', entry.identity);
      return false;
    }
    const epoch = entry.visibilityEpoch;
    const owner = entry.slot.item.owner;
    const result = entry.slot.item.widget?.output?.(payload)?.[1];
    if (result?._tag !== 'Some') return false;
    queueMicrotask(() => {
      if (entry.visibilityEpoch === epoch && canEmit(entry)) sendOwned(result.value, owner);
      else trace?.resource('widget-stale', entry.identity);
    });
    return true;
  }

  function acquire(slot, data) {
    const controller = new doc.defaultView.AbortController();
    const entry = { ...data, slot, controller, active: true, shown: true, visibilityEpoch: 0, cleanup: [] };
    const owner = {
      root: container.getAttribute('data-ui-root'), key: slot.item.key,
      generation: generation++, instance: data.scope && JSON.parse(data.scope),
    };
    if (trace) entry.identity = { generation: owner.instance?.generation ?? owner.generation, instance: owner.generation };
    entry.channel = channel(payload => emit(entry, payload), trace, entry.identity);
    try {
      if (!data.adapter) throw new Error('Missing widget mapping: ' + data.type);
      const props = data.adapter.decode(JSON.parse(data.payload));
      slot.node.replaceChildren();
      const handle = data.adapter.mount({
        node: slot.node, owner, props, label: data.label, signal: controller.signal,
        defer: release => entry.active ? entry.cleanup.push(release) : release(),
        observeResize(callback) {
          if (!entry.active || entry.handle || entry.resize || typeof callback !== 'function') {
            throw new TypeError('Register one resize callback during widget mount');
          }
          entry.resize = callback;
        },
        emit: entry.channel.emit,
      });
      if (handle?.dispose) entry.cleanup.push(() => handle.dispose());
      if (typeof handle?.update !== 'function') throw new TypeError('Widget requires update');
      entry.handle = handle;
      trace?.resource('widget-mount', entry.identity);
      if (signal.aborted) dispose(entry);
      else visibility(entry);
    } catch (error) {
      fail(entry, error);
    }
    return entry;
  }

  function commit(islands) {
    const next = collect(islands, mappings);
    for (const [slot, entry] of mounted) {
      const data = next.get(slot);
      if (data?.type === entry.type && data.scope === entry.scope) continue;
      mounted.delete(slot);
      dispose(entry);
    }
    for (const [slot, data] of next) {
      if (signal.aborted) break;
      const entry = mounted.get(slot);
      if (!entry) {
        const created = acquire(slot, data);
        if (!signal.aborted) mounted.set(slot, created);
        continue;
      }
      // A failed adapter stays retired until its logical outlet is replaced.
      if (!entry.active) continue;
      if (data.payload !== entry.payload || data.label !== entry.label) {
        try {
          entry.handle.update(data.adapter.decode(JSON.parse(data.payload)), data.label);
          trace?.record(trace.current ?? trace.begin(), 'widget-update', entry.identity);
          Object.assign(entry, data);
        } catch (error) { fail(entry, error); }
      }
      visibility(entry);
    }
  }

  function refresh() { mounted.forEach(visibility); }
  doc.addEventListener('visibilitychange', refresh, { signal });
  trace?.resource('observer-open');
  signal.addEventListener('abort', () => {
    trace?.resource('observer-close');
    mounted.forEach(dispose);
    mounted.clear();
  }, { once: true });
  return { commit, setVisible(value) { visible = value; refresh(); } };
}

// One native progress control per outlet. The portable label remains available
// during SSR, in a text-only build, and if acquisition fails.
export const ordersProgress = {
  mapping: 'Ui.OrdersProgress.web',
  target: 'Web',
  name: 'OrdersProgress',
  version: 1,
  decode(value) {
    const { shipped, total } = value;
    if (Object.keys(value).length !== 2 || !Number.isSafeInteger(total) ||
        !Number.isSafeInteger(shipped) || shipped < 0 || shipped > total) {
      throw new TypeError('Invalid public OrdersProgress counts');
    }
    return { shipped, total };
  },
  mount({ node, props, label, defer, observeResize }) {
    const progress = node.ownerDocument.createElement('progress');
    defer(() => progress.remove());
    function update({ shipped, total }, text) {
      progress.max = total || 1;
      progress.value = shipped;
      progress.setAttribute('aria-label', text);
      progress.setAttribute('aria-valuetext', text);
    }
    update(props, label);
    node.append(progress);
    observeResize(({ width }) => progress.classList.toggle('compact', width < 240));
    return { update };
  },
};
