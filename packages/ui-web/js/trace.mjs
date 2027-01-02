// Optional development observer. The application imports this module explicitly.
// No arbitrary strings, paths, SDK objects or message snapshots enter its ring.
const stages = new Set([
  'binding', 'rejected', 'update', 'view', 'skipped', 'dom', 'frame', 'superseded',
  'request', 'requested', 'queued', 'admitted', 'started', 'ignored', 'overflow',
  'interrupted', 'discarded', 'joined', 'failed', 'resolved', 'stale', 'cleanup-failed',
  'timeout', 'service', 'send', 'receive', 'authorized', 'handler', 'committed',
  'receipt', 'reply', 'lost', 'unknown', 'projection', 'ack', 'mounted', 'resumed', 'result', 'cancelled',
  'disconnected', 'source-open', 'source-close', 'widget-mount', 'widget-update',
  'widget-dispose', 'widget-hide', 'widget-show', 'widget-stale', 'widget-failed',
  'observer-open', 'observer-close', 'wake', 'closed', 'lifecycle',
]);
const numbers = new Set([
  'root', 'generation', 'revision', 'seq', 'eventId', 'runId', 'requestId',
  'line', 'runLine', 'rows', 'nodes', 'bytes', 'active', 'commands', 'instance', 'ticket',
]);
const options = {
  origin: new Set(['commit', 'visibilitychange', 'online', 'offline', 'pagehide', 'pageshow', 'freeze', 'resume', 'close']),
  mode: new Set(['http', 'live', 'full', 'patch', 'adopt', 'point']),
  policy: new Set(['Latest', 'Queue', 'Exhaust', 'Concurrent']),
  command: new Set(['LoadOrders', 'ShipOrder', 'Receipt']),
  action: new Set(['Search', 'Ship', 'Sync', 'Reset', 'GoTo', 'DraftChanged', 'Apply', 'Loaded',
    'Shipped', 'Checked', 'Restore', 'Offline', 'Failed', 'Projected', 'Reconcile',
    'Disconnected', 'NotSent', 'GenerationLost', 'Revoked', 'Mounted', 'Visible', 'Hidden', 'Online',
    'Resumed', 'Suppressed', 'Closed']),
  result: new Set(['changed', 'unchanged', 'success', 'failure', 'incomplete', 'cancelled', 'gap', 'invalid']),
};
const gauges = {
  'source-open': ['sources', 1], 'source-close': ['sources', -1],
  'observer-open': ['observers', 1], 'observer-close': ['observers', -1],
  'widget-mount': ['widgets', 1], 'widget-dispose': ['widgets', -1],
  'widget-stale': ['rejectedCallbacks', 1], wake: ['wakes', 1],
};

function valid(id) {
  return typeof id === 'string' && /^[a-f0-9]{32}$/.test(id) && id !== '0'.repeat(32);
}

function safe(fields) {
  const clean = {};
  for (const [name, value] of Object.entries(fields)) {
    if (numbers.has(name) && Number.isSafeInteger(value) && value >= 0) clean[name] = value;
    if ((name === 'durationMs' || name === 'queueMs') && Number.isFinite(value) && value >= 0) {
      clean[name] = value;
    }
    if (Object.hasOwn(options, name) && options[name].has(value)) clean[name] = value;
  }
  return clean;
}

// The exporter consumes the same bounded ring as the local inspector. It
// never runs on a commit, and one slow batch cannot create an unbounded queue.
export function createTrace({
  host = 'browser', capacity = 1024, byteCapacity = capacity * 1024, sample = 1, clock = () => performance.now(),
  random = Math.random, id = () => crypto.randomUUID().replaceAll('-', ''), sink, logger,
} = {}) {
  if (host !== 'browser' && host !== 'server') throw new RangeError('Invalid trace host');
  if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 65536) throw new RangeError('Invalid trace capacity');
  if (!Number.isSafeInteger(byteCapacity) || byteCapacity < 1) throw new RangeError('Invalid trace bytes');
  if (!Number.isFinite(sample) || sample < 0 || sample > 1) throw new RangeError('Invalid sample rate');
  if (logger && sink) throw new TypeError('Choose a single trace exporter');
  if (logger) {
    sink = (batch, signal) => {
      for (const { stage, ...attributes } of batch) {
        if (signal.aborted) break;
        try { logger.emit({ eventName: 'flick.ui.' + stage, attributes }); }
        catch {
          exportFailures++;
          exportDrops++;
        }
      }
    };
  }
  const ring = new Array(capacity);
  const sizes = new Uint32Array(capacity);
  let first = 0, bytes = 0, oversized = 0, lastOversizedBytes = 0;
  const metrics = { sources: 0, widgets: 0, observers: 0, rejectedCallbacks: 0, wakes: 0, queueMs: 0, inputQueueMs: 0 };
  const counts = {};
  const controller = new AbortController();
  const { signal } = controller;
  let current;
  let root = 0;
  let next = 0;
  let cursor = 0;
  let exportDrops = 0;
  let exportFailures = 0;
  let timer;
  let sending = false;

  function now() {
    try {
      const time = clock();
      if (Number.isFinite(time)) return time;
    } catch { /* A broken host clock cannot interrupt application work. */ }
    return undefined;
  }

  function begin() {
    if (signal.aborted || sample === 0) return '';
    try {
      if (sample < 1 && random() >= sample) return '';
      const value = id();
      return valid(value) ? value : '';
    } catch { return ''; }
  }

  function scope(value, fn) {
    const parent = current;
    current = !signal.aborted && sample && valid(value) ? value : '';
    try { return fn(); }
    finally { current = parent; }
  }

  function read(start, end) {
    return Array.from({ length: end - start }, (_, i) => ring[(start + i) % capacity]);
  }

  function schedule() {
    if (sink && !signal.aborted && timer === undefined && !sending && cursor < next) {
      timer = setTimeout(flush, 0);
    }
  }

  async function flush() {
    timer = undefined;
    sending = true;
    const end = Math.min(next, cursor + 64);
    const batch = read(cursor, end);
    cursor = end;
    try { await sink(batch, signal); }
    catch {
      exportFailures++;
      exportDrops += batch.length;
    } finally {
      sending = false;
      schedule();
    }
  }

  function record(trace, stage, fields = {}) {
    if (signal.aborted || !sample || !valid(trace) || !stages.has(stage)) return;
    const event = Object.freeze({ trace, host, stage, at: now(), ...safe(fields) });
    // All values are finite numbers, ASCII identifiers or fixed vocabulary.
    // Count serialized event bytes, excluding the transport envelope.
    const length = JSON.stringify(event).length;
    while (first < next && (next - first >= capacity || bytes + length > byteCapacity)) {
      const index = first++ % capacity;
      bytes -= sizes[index];
      ring[index] = undefined;
    }
    if (length > byteCapacity) {
      oversized++;
      lastOversizedBytes = length;
      first = ++next;
    } else {
      bytes += length;
      sizes[next % capacity] = length;
      ring[next++ % capacity] = event;
    }
    counts[stage] = (counts[stage] ?? 0) + 1;
    if (event.queueMs !== undefined) metrics[stage === 'binding' ? 'inputQueueMs' : 'queueMs'] += event.queueMs;
    if (sink && cursor < first) {
      exportDrops += first - cursor;
      cursor = first;
    }
    schedule();
  }

  // Resource counts cover every lifetime even when its detailed records
  // were sampled out. The only dimensions are the finite stage vocabulary.
  function resource(stage, fields, trace = current ?? begin()) {
    if (signal.aborted || !Object.hasOwn(gauges, stage)) return;
    const [key, delta] = gauges[stage];
    metrics[key] += delta;
    record(trace, stage, fields);
  }

  function readFrom(cursor) {
    if (!Number.isSafeInteger(cursor) || cursor > next) return { error: 'invalid', first, next };
    if (cursor < first) return { error: 'evicted', first, next };
    return { events: read(cursor, next), first, next };
  }

  function snapshot() {
    return {
      events: read(first, next), dropped: first, exportDrops, exportFailures,
      earliest: first, next, bytes, oversized, lastOversizedBytes,
      counts: { ...counts }, metrics: { ...metrics }, closed: signal.aborted,
    };
  }

  function close() {
    if (signal.aborted) return;
    if (sink) exportDrops += next - cursor;
    clearTimeout(timer);
    controller.abort();
  }

  // Keep scheduler metadata on host-only tickets, outside any replay entry.
  function command(trace, request, requestId, source) {
    if (!trace) return { trace: '' };
    const born = now();
    return {
      trace, born, requestId, command: request.name, policy: request.policy._tag.split('#')[0],
      generation: request.owner.generation, line: source?.line, runLine: source?.runLine,
    };
  }

  function decision(stage, ticket, runId, active) {
    if (!ticket?.trace) return;
    const queueMs = stage === 'started' ? now() - ticket.born : undefined;
    record(ticket.trace, stage, { ...ticket, runId, active, queueMs });
  }

  function attach(container, lifetime) {
    const fields = { root: root++ };
    const win = container.ownerDocument.defaultView;
    let pending;
    let frame;
    let next = 0;
    let delivered;

    function detach() {
      if (frame !== undefined) win.cancelAnimationFrame(frame);
      record(pending?.trace ?? current ?? begin(), 'closed', fields);
      pending = undefined;
      signal.removeEventListener('abort', detach);
    }
    lifetime.addEventListener('abort', detach, { once: true });
    signal.addEventListener('abort', detach, { once: true });

    function commit(mode, start) {
      if (signal.aborted || lifetime.aborted) return;
      if (pending) record(pending.trace, 'superseded', pending);
      pending = undefined;
      const trace = current ?? begin();
      const seq = delivered;
      delivered = undefined;
      if (!trace) return;
      const delivery = { ...fields, seq, mode };
      record(trace, mode ? 'view' : 'skipped', { ...delivery, durationMs: now() - start });
      record(trace, 'dom', { ...delivery, nodes: container.getElementsByTagName('*').length });
      pending = { ...delivery, trace, start: now() };
      if (frame !== undefined) return;
      frame = win.requestAnimationFrame(() => {
        frame = undefined;
        if (!pending) return;
        const observed = pending;
        pending = undefined;
        resource('wake', observed, observed.trace);
        record(observed.trace, 'frame', { ...observed, durationMs: now() - observed.start });
      });
    }

    return {
      commit, start: () => current ? now() : undefined,
      dispatch(fn, event) {
        const trace = current ?? begin();
        return scope(trace, () => {
          if (trace && event) {
            const queueMs = Math.max(0, win.performance.now() - event.timeStamp);
            record(trace, 'binding', { ...fields, seq: next, queueMs });
          }
          return fn();
        });
      },
      update(same, commands, start) {
        delivered = next++;
        if (current) record(current, 'update', {
          ...fields, seq: delivered, commands, durationMs: now() - start, result: same ? 'unchanged' : 'changed',
        });
      },
      reject() { record(current ?? begin(), 'rejected', fields); },
    };
  }

  return { begin, with: scope, get current() { return current; }, record, resource, command, decision,
    attach, snapshot, readFrom, close };
}
