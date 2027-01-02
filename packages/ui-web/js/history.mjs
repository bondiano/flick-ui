// Optional local inspection for a pure DOM application. The app supplies
// immutable JSON data. Scheduler recovery belongs to Ui.Live, never the DOM.
const utf8 = new TextEncoder();
const schema = 1;

function size(value) {
  const json = JSON.stringify(value, (_, item) => {
    if (item === null || typeof item === 'string' || typeof item === 'boolean' ||
        Number.isFinite(item) || Array.isArray(item) ||
        (typeof item === 'object' && Object.getPrototypeOf(item) === Object.prototype)) return item;
    throw new TypeError('Expected immutable data');
  });
  return utf8.encode(json).length;
}

export function boundedHistory({ entries = 128, bytes = 65536, checkpointBytes = bytes } = {}) {
  if (![entries, bytes, checkpointBytes].every(n => Number.isSafeInteger(n) && n > 0)) {
    throw new RangeError('Invalid history capacity');
  }

  function start(model, next = 0, oversized = 0, lastOversizedBytes = 0) {
    const window = { first: next, next, entries: [], bytes: 0, oversized, lastOversizedBytes, stopped: false };
    const checkpoint = { schema, next, model };
    try {
      const length = size(checkpoint);
      if (length <= checkpointBytes) return { ...window, checkpoint, checkpointBytes: length };
    } catch { /* The host keeps running even if the snapshot cannot be represented. */ }
    return { ...window, stopped: true, checkpointBytes: 0 };
  }

  // Roll at the pre-update Model. No second update or post-commit effect
  // is needed. A single oversized delivery can only start a new interval.
  function append(log, entry, before, after) {
    const next = log.next + 1;
    if (log.stopped) return { ...log, next, first: next };
    let length;
    try { length = size(entry); } catch { length = Infinity; }
    if (length > bytes) return start(after, next, log.oversized + 1, Number.isFinite(length) ? length : null);
    if (log.entries.length === entries || log.bytes + length > bytes) {
      log = start(before, log.next, log.oversized, log.lastOversizedBytes);
      if (log.stopped) return { ...log, next, first: next };
    }
    return { ...log, next, bytes: log.bytes + length, entries: log.entries.concat(entry) };
  }

  return { start, append };
}

// Inspect exactly one committed delivery. Never clamp a stale or future
// position to a different delivery, and never invoke the command sink.
export function inspectHistory(app, log, seq) {
  if (!log) return { error: 'closed' };
  const { checkpoint, first, next, entries } = log;
  if (log.stopped) return { error: 'stopped', first };
  if (!checkpoint || checkpoint.schema !== schema || checkpoint.next !== first) {
    return { error: 'checkpoint', first };
  }
  if (!Number.isSafeInteger(seq) || seq >= next) return { error: 'missing', first };
  if (seq < first) return { error: 'evicted', first };
  let model = checkpoint.model;
  for (let i = first; i <= seq; i++) {
    const entry = entries[i - first];
    if (entry?.seq !== i) return { error: 'gap', first };
    [model] = app.update(model)(entry.msg);
  }
  return { model };
}
