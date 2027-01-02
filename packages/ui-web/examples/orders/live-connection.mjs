import { action, candidate } from './live-protocol.mjs';

// One transport lifetime per committed server slot. The cursor advances only
// after apply() returns. Socket callbacks, probes and timers share one lease.
export function connection({ Wire, key, tab, open, access, apply, state, trace, clock = globalThis }) {
  const fresh = () => ({ epoch: '', generation: 0, revision: -1 });
  let cursor = fresh();
  let committed;
  let sequence = 0;
  let pending;
  let interrupted;
  let source;
  let peer = null;
  let probe;
  let timer;
  let attempt = 0;
  let online = false;
  let enabled = false;
  let closed = false;
  let paused = false;
  const encoder = new TextEncoder();

  function cancel() {
    clock.clearTimeout(timer);
    timer = undefined;
    probe?.abort();
    probe = undefined;
  }

  function after(delay, task) {
    clock.clearTimeout(timer);
    timer = clock.setTimeout(() => {
      timer = undefined;
      task();
    }, delay);
  }

  function release() {
    if (pending !== undefined) {
      if (pending) trace.record(pending, 'unknown', { mode: 'live', result: 'incomplete' });
      interrupted = pending;
    }
    if (source !== undefined) {
      trace.resource('source-close', { generation: cursor.generation }, source);
      source = undefined;
    }
    pending = undefined;
    cancel();
    const previous = peer;
    peer = null;
    online = false;
    if (previous) {
      previous.onopen = previous.onmessage = previous.onclose = null;
      previous.close();
    }
  }

  function retry(reason) {
    if (trace && ['gap', 'invalid'].includes(reason)) {
      trace.record(pending ?? trace.begin(), 'rejected', { revision: cursor.revision, generation: cursor.generation, mode: 'live', result: reason });
    }
    release();
    if (closed || !enabled) return;
    if (attempt === 6) {
      enabled = false;
      state('stopped', reason);
      return;
    }
    state('offline', reason);
    if (!paused) after(Math.min(500 * 2 ** attempt++, 10000), check);
  }

  // A browser close event hides the HTTP status of a failed upgrade. Probe
  // the same authorization policy without issuing a mount or application input.
  async function check() {
    const current = probe = new AbortController();
    after(5000, () => retry('timeout'));
    let result;
    try { result = await access(current.signal); }
    catch { result = 0; }
    if (current !== probe) return;
    cancel();
    if (result === 401 || result === 403) {
      enabled = false;
      cursor = fresh();
      committed = interrupted = undefined;
      state('expired');
    } else if (result === 204) connect();
    else retry('network');
  }

  function write(text) {
    if (peer?.readyState === 1) {
      try { peer.send(text); return true; }
      catch { /* The socket closed before accepting this frame. */ }
    }
    if (peer) retry('network');
    return false;
  }

  function heartbeat() {
    after(20000, () => {
      if (write('ping')) after(10000, () => retry('timeout'));
    });
  }

  function receive(text) {
    if (text === 'pong' && online) return heartbeat();
    if (text === 'remount' && !online && cursor.generation) {
      release();
      cursor = fresh();
      committed = undefined;
      interrupted = undefined;
      state('remount');
      return connect();
    }
    if (['slow', 'idle', 'limit', 'oversize'].includes(text)) return retry(text);
    if (typeof text !== 'string' || encoder.encode(text).length > 16384) return retry('invalid');
    let next;
    try { next = candidate(Wire, text, tab, committed, online); }
    catch { return retry('invalid'); }
    if (next.duplicate) return;
    if (next.error) return retry(next.error);
    const { frame, mode, edits } = next;
    const { epoch, generation, revision } = frame;
    const phase = online ? 'Projected' : cursor.generation ? 'Resumed' : 'Mounted';
    const current = peer;
    const bytes = encoder.encode(text).length;
    // A resumed projection answers the interrupted interaction without
    // pretending that the missing delivery ever reached the client.
    const inherited = phase === 'Resumed' ? interrupted : pending === '' ? '' : undefined;
    const id = frame.trace || (inherited ?? trace?.begin() ?? '');
    if (phase === 'Resumed') trace?.record(id, 'resumed', { revision, generation });
    if (phase === 'Mounted') trace?.record(id, 'mounted', { revision, generation });
    trace?.record(id, 'receive', { revision, generation, bytes, mode });
    let applied;
    try {
      const commit = () => apply(frame, phase, { bytes, mode, edits });
      applied = trace ? trace.with(id, commit) : commit();
    } catch (error) {
      closed = true;
      release();
      state('failed', error);
      return;
    }
    if (!applied) return retry('invalid');
    if (peer !== current) return;
    committed = frame;
    cursor = { epoch, generation, revision };
    if (pending === id) pending = undefined;
    interrupted = undefined;
    if (trace && !online) {
      source = id;
      trace.resource('source-open', { generation }, id);
    }
    trace?.record(id, 'projection', { revision, generation, mode, rows: frame.rows.length });
    if (!write(Wire.ack(revision))) return;
    trace?.record(id, 'ack', { revision, generation });
    online = true;
    attempt = 0;
    heartbeat();
    if (trace) trace.with(id, () => state('online', phase));
    else state('online', phase);
  }

  function connect() {
    if (closed || paused || !enabled || peer) return;
    cancel();
    state(cursor.generation ? 'resuming' : 'connecting');
    let current;
    try { current = peer = open(); }
    catch { return retry('network'); }
    after(8000, () => retry('timeout'));
    current.onopen = () => {
      if (peer === current) write(Wire.hello({ key, tab, ...cursor }));
    };
    current.onmessage = event => {
      if (peer === current) receive(event.data);
    };
    current.onclose = () => {
      if (peer === current) retry('network');
    };
  }

  return {
    start() {
      if (closed || peer) return;
      enabled = true;
      attempt = 0;
      connect();
    },
    stop() {
      if (closed || !enabled) return;
      enabled = false;
      release();
      state('offline', 'manual');
    },
    // A cached page keeps its local model, but owns no socket or timer.
    suspend() {
      if (closed || paused) return;
      paused = true;
      release();
      if (enabled) state('offline', 'hidden');
    },
    resume() {
      if (closed || !paused) return;
      paused = false;
      if (enabled) connect();
    },
    send(text) {
      if (!online) return false;
      const input = Wire.input(text);
      if (input._tag !== 'Some') return false;
      const id = trace?.current ?? trace?.begin() ?? '';
      const eventId = ++sequence;
      const packet = action(Wire, committed, eventId, input.value, id);
      if (packet === undefined) {
        trace?.record(id, 'rejected', { mode: 'live', eventId });
        return false;
      }
      const bytes = encoder.encode(packet).length;
      if (!packet || bytes > 4096) {
        retry('oversize');
        return false;
      }
      if (!write(packet)) return false;
      if (pending) trace.record(pending, 'superseded', { mode: 'live' });
      pending = id;
      trace?.record(id, 'send', { eventId, bytes, mode: 'live', generation: cursor.generation, revision: cursor.revision });
      return true;
    },
    get ready() { return online && peer?.readyState === 1; },
    close() {
      if (closed) return;
      closed = true;
      release();
    },
  };
}
