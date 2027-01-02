// Keep the two host clocks separate. Request IDs, run IDs and sequence
// numbers are local to a host. Only the interaction ID crosses the wire.
const stages = new Set(('receive authorized handler requested queued admitted started ignored overflow ' +
  'interrupted discarded cancelled stale failed result committed receipt rejected missing expired conflict projection send reply').split(' '));
const network = new Set(['send', 'receive', 'lost', 'unknown', 'ack', 'disconnected', 'rejected', 'projection', 'resumed']);
const command = new Set([...stages, 'service', 'lost', 'unknown', 'ack', 'resolved', 'joined', 'timeout', 'disconnected']);
const render = new Set(['update', 'view', 'skipped', 'dom', 'wake', 'frame', 'superseded', 'projection', 'rejected', 'lifecycle']);
const recovery = {
  rejected: 'Check the current binding, permission and revision before retrying.',
  stale: 'Use the current generation. The old result cannot be applied.',
  ignored: 'Check the active run and its policy before another request.',
  interrupted: 'Follow the newer request that interrupted this run.',
  discarded: 'Check owner and generation. This result was suppressed.',
  queued: 'Inspect the active run and wait for admission.',
  disconnected: 'Reconnect and inspect the latest projection.',
  overflow: 'Check the queue limit and the active command.',
  cancelled: 'Check interruption and owner cleanup before retrying.',
  superseded: 'A later update replaced the pending frame or request.',
  gap: 'Request a fresh projection before using another binding.',
  'widget-stale': 'Compare the callback generation with the last mounted widget.',
  skipped: 'Compare the update result and last committed public props.',
};

function sanitize({ trace, stage, fields = {}, at }) {
  if (!stages.has(stage) || !Number.isFinite(at)) return;
  const event = { host: 'server', stage, at, trace };
  for (const key of ['generation', 'revision', 'eventId', 'requestId', 'runId', 'rows', 'sources', 'bytes', 'queueMs']) {
    if (Number.isSafeInteger(fields[key]) && fields[key] >= 0) event[key] = fields[key];
  }
  if (['LoadOrders', 'ShipOrder', 'Receipt'].includes(fields.command)) event.command = fields.command;
  if (['Latest', 'Queue', 'Exhaust', 'Concurrent'].includes(fields.policy)) event.policy = fields.policy;
  return event;
}

function paginate(items, { cursor = 0, limit = 16 }) {
  const end = cursor + Math.min(limit, 32);
  return { items: items.slice(cursor, end), next: end < items.length ? end : null, total: items.length };
}

function summary({ trace, seq, tag, key, state }) {
  return { trace, seq, tag, key, revision: state?.revision, generation: state?.generation };
}

// A browser can commit a newer projection before the next journal batch
// reaches the inspector. Receipt admission alone says nothing about its result.
function confirmedReceipt(server, state) {
  const projection = server.findLast(e => e.command === 'Receipt' && e.stage === 'projection' &&
    e.revision === state?.revision && e.generation === state?.generation);
  if (projection?.runId === undefined || projection.requestId === undefined) return false;
  const same = e => e.command === 'Receipt' && e.generation === projection.generation &&
    e.runId === projection.runId && e.requestId === projection.requestId && e.eventId === projection.eventId;
  const started = server.findIndex(e => same(e) && e.stage === 'started');
  const result = server.findIndex(e => same(e) && e.stage === 'result');
  return started >= 0 && result > started && result < server.indexOf(projection);
}

function explain(entry, server) {
  const { events, patch, state } = entry;
  const has = stage => events.some(e => e.stage === stage);
  const remote = stage => server.some(e => e.stage === stage);
  const sent = has('send');
  const write = events.some(e => e.command === 'ShipOrder' || e.action === 'Ship');
  const lost = has('lost') || has('unknown');
  const gap = events.some(e => e.result === 'gap');
  const checked = remote('receipt') && events.some(e => e.command === 'Receipt' && e.stage === 'resolved');
  const settled = write && entry.settled && !state?.props?.unknown;
  const receipt = checked || (settled && remote('committed') && confirmedReceipt(server, state));
  const uncertain = write && !receipt && !settled && (lost || state?.props?.unknown);
  const denied = server.some((event, index) =>
    event.stage === 'rejected' && server[index - 1]?.stage === 'handler');
  const delivered = events.findLastIndex(e => e.stage === 'projection');
  const ack = events.findLastIndex(e => e.stage === 'ack');
  const missingAck = entry.live && delivered > ack;
  const decision = [...events, ...server].findLast(e => Object.hasOwn(recovery, e.stage) &&
    (e.stage !== 'queued' || !has('started') && !remote('started')));
  const next = gap ? recovery.gap : uncertain ? 'Check the receipt or reconcile before another shipment.'
    : missingAck ? 'Check the connection and resume from a fresh projection.'
    : recovery[decision?.stage] ?? 'Compare this interaction with the next committed revision.';
  const gaps = [];
  if (gap) gaps.push('Rejected revision gap');
  if (has('disconnected') && !sent) gaps.push('Offline before send');
  if (sent && !server.length) gaps.push('Server offline, unsampled or evicted');
  if (missingAck) gaps.push('No browser acknowledgement observed');
  if (entry.dropped) gaps.push('Earlier records evicted');
  const ordinary = events.find(e => e.stage === 'view' && e.mode === 'full');
  return {
    ...summary(entry), gaps, next,
    command: {
      decision: gap ? 'gap' : decision?.stage,
      declaration: entry.declaration,
      repository: remote('committed') ? 'committed' : denied ? 'rejected' : 'unknown',
      response: has('lost') ? 'lost' : has('receive') ? 'received' : 'unobserved',
      acknowledgement: missingAck ? 'missing' : ack >= 0 ? 'sent' : 'unobserved',
      certainty: receipt ? 'receipt confirmed' : uncertain ? 'unknown' : settled ? 'settled' : 'see observed events',
      target: ['Search', 'Reset'].includes(entry.tag) && sent
        ? (entry.live ? 'Apply → orders.search' : 'Apply → LoadOrders') : undefined,
    },
    render: {
      source: entry.source,
      widget: entry.widget,
      lifecycle: events.findLast(e => e.stage === 'lifecycle'),
      revision: state?.revision,
      view: ordinary ? 'Ordinary full view · no point plan used' : has('skipped') ? 'Skipped view' :
        has('view') ? 'Point plan or adoption' : 'No view observed',
      projection: patch?.mode, changed: patch?.changed, staticHeader: patch?.header,
      dependencies: 'Observed public fields and DOM only. Store reads and compiler holes unavailable.',
      draw: has('frame') ? 'Browser animation frame observed. Widget paint unavailable.' : 'No frame observed.',
    },
  };
}

export function ordersBook({ live, sources, notify, fault, preview, capacity = 128, maxBytes = 512 * 1024 }) {
  if (![capacity, maxBytes].every(n => Number.isSafeInteger(n) && n > 0)) throw new RangeError('Invalid inspection limits');
  const encoder = new TextEncoder();
  const bytesOf = value => encoder.encode(JSON.stringify(value)).length;
  const sizes = new WeakMap();
  let bytes = 0, queuedBytes = 0, oversized = 0;
  function retire(entry) {
    records.delete(entry.trace);
    bytes -= sizes.get(entry) ?? 0;
    if (entry === current) current = undefined;
    dropped++;
  }
  function count(entry) {
    const size = bytesOf(entry);
    bytes += size - (sizes.get(entry) ?? 0);
    sizes.set(entry, size);
    if (size > maxBytes) {
      oversized++;
      // Keep one contiguous suffix. A late journal join may enlarge a
      // record in the middle, so retaining its prefix would hide a gap.
      while (records.has(entry.trace)) retire(records.values().next().value);
    }
    while (records.size > capacity || bytes > maxBytes) retire(records.values().next().value);
  }
  const earliest = () => records.values().next().value?.seq ?? seq;
  const records = new Map();
  let selected, current, picked, closed = false, seq = 0, dropped = 0;
  let latest = {}, widget;
  const projections = [];
  const root = live ? 'OrdersPage' : 'OrdersClient';

  function ensure(trace) {
    if (!records.has(trace)) {
      records.set(trace, { trace, seq: seq++, live, tag: 'Interaction', events: [], server: [], state: latest });
    }
    return records.get(trace);
  }

  // The trace exporter runs off the commit path. Join only when its matching
  // projection event reaches the ring, preserving the original delivery order.
  function projection(trace, state, patch, settled = false, restarted = false) {
    if (closed || !trace) return;
    const item = { trace, state, patch, settled, restarted };
    const size = bytesOf(item);
    if (size > maxBytes) { oversized++; dropped++; return; }
    while (projections.length >= capacity || queuedBytes + size > maxBytes) {
      queuedBytes -= sizes.get(projections.shift());
      dropped++;
    }
    sizes.set(item, size);
    queuedBytes += size;
    projections.push(item);
  }

  function accept(trace, { state, patch, settled, restarted }) {
    if (restarted || (latest.generation !== undefined && latest.generation !== state.generation)) {
      dropped += records.size;
      records.clear();
      bytes = 0;
      selected = picked = widget = undefined;
    }
    const entry = ensure(trace);
    entry.state = latest = state;
    entry.patch = patch;
    entry.settled = settled;
    entry.key ??= patch.rows.find(row => row.kind === 'move' && row.to < row.from)?.key ??
      patch.rows.find(row => row.kind !== 'skip')?.key;
    if (entry.source === undefined || entry.source === sources.widget) entry.source = sources.table;
  }

  function append(batch) {
    if (closed) return;
    for (const event of batch) {
      if (event.stage === 'projection') {
        const pos = projections.findIndex(item => item.trace === event.trace &&
          (event.generation === undefined || item.state.generation === event.generation) &&
          (event.revision === undefined || item.state.revision === event.revision));
        if (pos >= 0) {
          const item = projections.splice(pos, 1)[0];
          queuedBytes -= sizes.get(item);
          accept(event.trace, item);
        }
      }
      const entry = ensure(event.trace);
      if (entry.events.length === 64) { entry.events.shift(); entry.dropped = true; }
      entry.events.push(event);
      if (event.stage === 'lifecycle') {
        entry.source = { path: root, owner: 'browser', generation: event.generation,
          module: 'Ui.Lifecycle', binding: event.origin };
      }
      if (event.action && entry.tag === 'Interaction') {
        entry.tag = event.action;
        entry.source = sources[event.action] ?? entry.source;
      }
      if (event.command && event.line && !entry.declaration) {
        entry.declaration = { module: 'Orders.Requests', command: event.command, line: event.line, runLine: event.runLine };
      }
      if (event.action === 'Ship' && picked) { entry.key = picked; picked = undefined; }
      if (event.stage === 'mounted' || (event.stage === 'resumed' && entry.tag !== 'Ship')) entry.tag = event.stage;
      if (event.stage === 'projection' && entry.tag === 'Interaction') entry.tag = 'Projected';
      if (event.stage.startsWith('widget-')) {
        entry.source ??= sources.widget;
        if (event.stage === 'widget-mount' || event.stage === 'widget-update') {
          widget = { generation: event.generation, instance: event.instance, trace: event.trace };
        }
        if (event.stage === 'widget-dispose') widget = undefined;
      }
      if (widget?.trace === event.trace && event.stage === 'projection') widget.revision = event.revision;
      if (widget) entry.widget = { ...widget };
      current = entry;
      count(entry);
    }
    notify();
  }

  function journal(snapshot) {
    if (closed) return;
    const groups = new Map();
    for (const raw of snapshot.events) {
      const entry = records.get(raw.trace);
      if (!entry) continue;
      const event = sanitize(raw);
      if (!event) continue;
      if (!groups.has(entry)) groups.set(entry, []);
      groups.get(entry).push(event);
    }
    for (const [entry, events] of groups) {
      if (!records.has(entry.trace)) continue;
      entry.server = events.slice(-64);
      // A cumulative drop count can predate this interaction. A complete
      // request starts at receive, even after an unrelated journal eviction.
      const missingPrefix = snapshot.dropped && (events[0].stage !== 'receive' ||
        (entry.tag === 'Ship' && events[0].command !== 'ShipOrder'));
      if (events.length > 64 || missingPrefix) entry.dropped = true;
      count(entry);
    }
    notify();
  }

  function find(args) {
    if (args.trace !== undefined && args.seq !== undefined) throw new Error('Choose trace or seq');
    if (args.trace !== undefined) return selected?.trace === args.trace ? selected : records.get(args.trace);
    if (args.seq !== undefined) return [...records.values()].find(e => e.seq === args.seq);
    return selected ?? current;
  }

  function call(name, args = {}) {
    if (closed) throw new Error('Closed instance');
    if (name === 'resume') { selected = undefined; notify(); return latest; }
    if (['simulate_latency', 'simulate_loss', 'disconnect'].includes(name)) {
      if (selected) throw new Error('History is read-only');
      return fault(name, args);
    }
    if (name === 'list_instances') return [root, root + '/Filters', root + '/OrdersTable[main]'];
    if (name === 'get_state' && args.seq === -1) return {};
    if (name === 'get_state' && args.seq === undefined && !selected) return latest;
    if (name === 'get_trace' && args.startSeq !== undefined) {
      if (args.cursor !== undefined || args.trace !== undefined || args.seq !== undefined) {
        throw new Error('Choose an absolute startSeq or a paginated selection');
      }
      const evicted = args.startSeq < earliest();
      const items = evicted ? [] : [...records.values()].filter(e => e.seq >= args.startSeq)
        .slice(0, args.limit ?? 16).map(summary);
      const next = evicted ? earliest() : items.length ? items.at(-1).seq + 1 : seq;
      return { earliest: earliest(), evicted, items, next, nextSeq: seq, dropped };
    }
    if (name === 'get_trace' && args.trace === undefined && args.seq === undefined) {
      return { ...paginate([...records.values()].reverse().map(summary), args), dropped, earliest: earliest(),
        nextSeq: seq, bytes, queuedBytes, oversized, maxBytes, capacity, pinnedBytes: selected ? bytesOf(selected) : 0 };
    }
    if (name === 'list_entries' || name === 'count_entries') {
      const entries = [...records.values()].filter(e => (!args.tag || e.tag === args.tag) && (!args.path || args.path === root));
      return name === 'count_entries' ? entries.length : entries.map(summary);
    }
    const entry = find(args);
    if (!entry) throw new Error('Interaction unavailable or expired. Earliest available #' + earliest());
    if (name === 'export_regression') {
      if (!preview || records.get(entry.trace)?.seq !== entry.seq) throw new Error('Recording expired. Earliest available #' + earliest());
      return preview(entry);
    }
    if (name === 'show_entry') { selected = structuredClone(entry); notify(); return summary(selected); }
    if (name === 'get_state') return entry.state;
    const all = [...entry.events, ...entry.server];
    if (name === 'get_chain') return all;
    if (name === 'get_entry') return { ...summary(entry), path: root, events: all };
    if (name === 'diff_state') {
      const from = args.from ?? entry.seq - 1;
      const before = from === -1 ? {} : find({ seq: from })?.state;
      if (!before) throw new Error('Previous state evicted');
      return Object.keys(entry.state).filter(key => JSON.stringify(before[key]) !== JSON.stringify(entry.state[key]))
        .map(key => ({ key, before: before[key], after: entry.state[key] }));
    }
    const info = explain(entry, entry.server);
    const result = { ...summary(entry), gaps: info.gaps, nextStep: info.next };
    switch (name) {
      case 'get_trace': return { ...result, source: entry.source, ...paginate(all, args) };
      case 'explain_command':
        return { ...result, ...info.command, ...paginate(all.filter(e => command.has(e.stage)), args) };
      case 'explain_render':
        return { ...result, ...info.render, ...paginate([
          ...entry.patch?.rows ?? [], ...all.filter(e => render.has(e.stage) || e.stage.startsWith('widget-')),
        ], args) };
      case 'get_network_patches':
        return { ...result, ...paginate([...all.filter(e => network.has(e.stage)), ...entry.patch?.rows ?? []], args) };
      case 'get_performance':
        return { ...result, ...paginate(all.filter(e => e.bytes !== undefined || e.queueMs !== undefined ||
          e.durationMs !== undefined), args) };
      default: throw new Error('Tool unavailable on Orders');
    }
  }
  return {
    call, projection, append, journal,
    clicked(key) { picked = key; },
    match(key, source) {
      return [...records.values()].findLast(e => key ? e.key === key || e.patch?.rows.some(row =>
        row.key === key && row.kind !== 'skip') : e.source === source || source === sources.widget && e.widget?.trace === e.trace);
    },
    get selected() { return selected; },
    get current() { return current; },
    close() { closed = true; records.clear(); projections.length = 0; latest = {}; widget = undefined; current = selected = picked = undefined; },
  };
}
