// The isolated demo owns this vocabulary. Never retain a message, operation
// key, arbitrary search text, callback or browser/server Model in the export.
export const values = { Empty: '', Anna: 'Анна', Ilya: 'Илья', Order1042: '1042' };
const alias = value => Object.keys(values).find(key => values[key] === value);
const operation = 'fixture-1';
const order = 'fixture-1042';
const stages = new Set(['requested', 'admitted', 'started', 'failed', 'resolved', 'result',
  'committed', 'receipt', 'handler', 'unknown', 'lost', 'resumed', 'ack', 'send', 'projection']);
const resourcesAllowed = new Set(('widget-mount widget-update widget-dispose widget-hide widget-show widget-stale ' +
  'widget-failed source-open source-close observer-open observer-close lifecycle').split(' '));
const origins = new Set('commit visibilitychange online offline pagehide pageshow freeze resume close'.split(' '));
const actions = new Set('Mounted Visible Hidden Online Offline Resumed Closed Suppressed'.split(' '));
const exact = (object, fields) => object && Object.keys(object).every(key => fields.split(' ').includes(key));
const tag = value => value?._tag?.split('#')[0];
const number = value => Number.isSafeInteger(value) && value >= 0;
const size = value => new TextEncoder().encode(JSON.stringify(value)).length;

export function mapping({ Filters, Requests, lines }, live) {
  const handlers = Filters.ui_sources.map(({ tag, line }) => ({
    message: tag, line: lines.Filters + line, binding: tag === 'DraftChanged' ? 'bind = draft' : 'on ' + tag,
  }));
  const commands = Requests.ui_sources.filter(s => s.policy).map(({ tag, line, run_line, policy }) => ({
    command: tag, line: lines.Requests + line, runLine: lines.Requests + run_line, policy,
  }));
  return { filters: 'Orders.Filters', handlers, ship: { module: 'Orders.TableView', line: lines.Ship },
    ...(live ? { requests: 'Orders.Work', server: { module: 'Orders.LiveServer', line: lines.server },
      commands: [{ command: 'ShipOrder', policy: 'Exhaust' }, { command: 'Receipt', policy: 'Exhaust' }] }
      : { requests: 'Orders.Requests', commands }) };
}

function propsOf(props) {
  const { counts: { total, shipped }, page, pages, unknown, locked, issued, can_receive } = props;
  if (!['', '1042'].includes(props.settled)) return;
  return { total, shipped, page, pages, unknown, locked, issued, can_receive, settled: props.settled === '1042' };
}

function observation({ stage, at, command, policy, runId, requestId, revision, generation, line, runLine, eventId }) {
  return { stage, at, command, policy, runId, requestId, revision, generation, line, runLine, eventId };
}

// One candidate per isolated page, capped separately from the evidence book.
// Once joined, the authorization cursor still belongs to the evidence book.
export function recording(live, sources) {
  let previous, active, applied = 'Empty', search, generation = 1;
  let keys = new WeakSet();
  function capture(trace, { seq, msg, model, name }) {
    const draft = alias(model.filters.draft);
    if (live) {
      if (name === 'Search' || name === 'Reset') search = { draft };
      if (name === 'Projected' && search) { applied = search.draft; search = undefined; }
    } else applied = alias(model.applied);
    if (name === 'Ship' && (!active?.pending || (active.error && previous))) {
      const checkpoint = previous;
      const valid = checkpoint && checkpoint.seq + 1 === seq && checkpoint.draft && checkpoint.applied &&
        msg._0 === '1042' && (live ? model.pending === '1042' : tag(model.phase) === 'Writing');
      active = { trace, checkpoint, pending: true, deliveries: [], resources: [], signals: [], generation,
        start: performance.now(), loss: live ? msg._1 ? 'WarehouseReply' : 'BrowserReply' : 'HttpReply',
        error: valid ? undefined : 'Missing authorized idle checkpoint or safe fixture replacement' };
      keys = new WeakSet();
      if (!live && valid) keys.add(model.phase._0);
    }
    const idle = live ? model.online && !model.pending && !model.reading && !model.props.locked : tag(model.phase) === 'Idle';
    previous = idle ? { schema: 1, seq, draft, applied, revision: model.revision,
      ...(live ? { props: propsOf(model.props) } : { count: model.count }) } : undefined;
    if (!active?.pending || active.error) return;
    const item = { seq, at: performance.now(), type: name, generation,
      origin: ['Ship', 'Sync', 'Reconcile', 'DraftChanged'].includes(name) ? 'input' : 'delivery' };
    switch (name) {
      case 'Ship':
        if (active.deliveries.length) active.error = 'Multiple shipment inputs in this window';
        item.operation = operation;
        break;
      case 'DraftChanged':
        if (!draft) active.error = 'Missing safe draft replacement';
        item.draft = draft;
        break;
      case 'Reconcile': case 'Sync': case 'Resumed':
        if (!live && !keys.has(model.phase._0)) active.error = 'Unknown receipt lineage';
        item.operation = operation;
        if (name === 'Resumed') item.missing = msg._0;
        break;
      case 'Checked':
        if (tag(msg._0._0) !== 'Committed' || !keys.has(msg._0._0._0)) active.error = 'Missing matching application receipt';
        item.operation = operation;
        item.revision = msg._0._0._1;
        break;
      case 'Loaded':
        item.count = msg._0._0.count;
        item.revision = msg._0._0.revision;
        break;
      case 'Projected':
        item.props = propsOf(msg._1);
        item.revision = msg._0;
        if (!item.props) active.error = 'Missing safe projection replacement';
        if (item.props?.settled) item.operation = operation;
        break;
      case 'Disconnected': case 'Failed': break;
      default: active.error = 'Unsupported delivery in shipment window';
    }
    if (active.deliveries.length >= 64) { active.error = 'Shipment window truncated'; return; }
    active.deliveries.push(item);
    if (idle) {
      active.draft = draft;
      active.pending = false;
      active.end = performance.now();
      keys = new WeakSet();
    }
  }

  function projection(frame) {
    generation = frame.generation;
    if (!active || active.error) return;
    if (generation !== active.generation) active.error = 'Checkpoint generation expired';
    if (!active.pending && active.shipped === undefined) {
      active.end = performance.now();
      active.shipped = frame.rows.some(row => row.id === '1042' && row.status === 'shipped');
    }
  }

  function screen({ input, previous, ticket, generation, seq, origin }) {
    if (!active?.pending || active.error) return;
    if (active.signals.length >= 64) { active.error = 'Lifecycle window truncated'; return; }
    const { mounted, shown, page, visible, online, closed } = previous;
    active.checkpoint.screen ??= { mounted, shown, page, visible, online, closed };
    active.signals.push({ type: tag(input), value: input._0, origin, seq, ticket, generation, at: performance.now() });
  }

  function observe(batch) {
    if (!active || active.error) return;
    for (const e of batch) {
      if (!resourcesAllowed.has(e.stage) || e.at < active.start || (e.at > (active.end ?? Infinity) && e.trace !== active.trace)) continue;
      if (active.resources.length >= 64) { active.error = 'Resource window truncated'; return; }
      const { stage, generation, instance, ticket, seq, action, origin, at } = e;
      active.resources.push({ stage, generation, instance, ticket, seq, action, origin, at });
    }
  }

  function preview(entry) {
    if (entry.tag !== 'Ship') throw Error('Select a shipment interaction');
    if (!active || active.trace !== entry.trace || entry.dropped) throw Error('Shipment history unavailable or truncated');
    if (active.error) throw Error(active.error);
    if (active.pending || !active.shipped) throw Error('Missing application receipt or confirmed shipment projection');
    const { checkpoint, loss, deliveries, resources, signals, draft, generation } = active;
    const browser = entry.events.filter(e => stages.has(e.stage)).map(observation);
    const server = entry.server.filter(e => stages.has(e.stage)).map(observation);
    const scenario = { loss, draft, applied: checkpoint.applied, order, generation,
      revision: checkpoint.revision, writes: server.filter(e => e.stage === 'committed').length, operation };
    const path = (live ? 'OrdersPage' : 'OrdersClient') + '/OrdersTable[main]';
    const fixture = { schema: 1, commandSchema: 1, projectionSchema: 1, program: live ? 'Orders.LivePage' : 'Orders.Client',
      path, interaction: entry.seq, sources, scenario, checkpoint, deliveries, resources, signals, browser, server,
      expect: { writes: 1, executions: 1, effects: 0, status: 'shipped' } };
    if (size(fixture) > 32768) throw Error('Shipment fixture exceeds byte limit');
    return JSON.parse(JSON.stringify(fixture));
  }
  return { capture, projection, screen, observe, preview,
    clear() { previous = active = search = undefined; applied = 'Empty'; keys = new WeakSet(); } };
}

export function verify(fixture, runtime, repository) {
  const { Client, Page, Contract, Requests, Filters, sources } = runtime;
  const live = fixture.program === 'Orders.LivePage';
  const path = (live ? 'OrdersPage' : 'OrdersClient') + '/OrdersTable[main]';
  let seq = number(fixture.interaction) ? fixture.interaction : 0;
  let type = 'Schema';
  function check(condition, expected, observed = 'missing or incompatible') {
    if (!condition) throw Error(path + ' #' + seq + ' ' + type + ' expected ' + expected + ', observed ' + observed);
  }
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const { scenario: s, checkpoint: cp, deliveries, server, browser, resources, signals } = fixture;
  check(exact(fixture, 'schema commandSchema projectionSchema program path interaction sources scenario checkpoint deliveries resources signals browser server expect') &&
    exact(s, 'loss draft applied order generation revision writes operation') &&
    exact(cp, 'schema seq draft applied revision screen ' + (live ? 'props' : 'count')) && number(fixture.interaction), 'only public fixture fields');
  check(fixture.schema === 1 && fixture.commandSchema === 1 && fixture.projectionSchema === 1 &&
    (live || fixture.program === 'Orders.Client') && fixture.path === path && size(fixture) <= 32768, 'Orders fixture v1');
  check(cp?.schema === 1 && number(cp.seq) && number(cp.revision) && cp.revision === s.revision &&
    Object.hasOwn(values, cp.draft) && cp.applied === s.applied && ['Empty', 'Anna', 'Order1042'].includes(cp.applied),
  'compatible checkpoint');
  seq = cp.seq;
  type = 'DraftChanged';
  check(same(sources, fixture.sources), 'generated bind and command declarations');
  check(number(s.generation) && s.generation > 0 && s.order === order && s.operation === operation &&
    (live ? ['WarehouseReply', 'BrowserReply'].includes(s.loss) : s.loss === 'HttpReply'), 'compatible shipment lineage');
  check(same(fixture.expect, { writes: 1, executions: 1, effects: 0, status: 'shipped' }), 'independent shipment assertions');
  const app = live ? Page.app : Client.app;
  function props(p) {
    check(exact(p, 'total shipped page pages unknown locked issued can_receive settled') && number(p.total) && number(p.shipped) && p.shipped <= p.total && p.page === 1 && p.pages === 1 &&
      Number.isSafeInteger(p.issued) && ['locked', 'unknown', 'settled', 'can_receive'].every(k => typeof p[k] === 'boolean'),
    'typed fixture projection');
    return { counts: { total: p.total, shipped: p.shipped }, locked: p.locked, unknown: p.unknown,
      issued: p.issued, settled: p.settled ? '1042' : '', page: p.page, pages: p.pages, can_receive: p.can_receive, notice: '' };
  }
  let model = { ...app.init, filters: { draft: values[cp.draft] }, revision: cp.revision,
    ...(live ? { props: props(cp.props), online: true } : { applied: values[cp.applied], count: cp.count }) };
  const expectedRows = cp.applied === 'Empty' ? 6 : 1;
  const shippedBefore = expectedRows === 6 ? 1 : 0;
  check(live ? !model.props.locked && !model.props.unknown && model.props.counts.total === expectedRows &&
    model.props.counts.shipped === shippedBefore :
    cp.count === expectedRows, 'idle demo projection');
  const shipment = { query: values[cp.applied], id: '1042', version: 1, operation };
  let draft = cp.draft, unknown = false, missed = false, confirmed = false, previous = -1;
  const intents = [];
  type = 'Delivery';
  check(Array.isArray(deliveries) && deliveries.length > 1 && deliveries.length <= 64 &&
    deliveries[0].type === 'Ship' && [server, browser, resources, signals].every(items => Array.isArray(items) && items.length <= 64), 'complete recording');
  for (const stream of [browser, server]) {
    let time = -1;
    for (const event of stream) {
      check(exact(event, 'stage at command policy runId requestId revision generation line runLine eventId') &&
        stages.has(event.stage) && Number.isFinite(event.at) && event.at >= time &&
        (!('command' in event) || sources.commands.some(c => c.command === event.command && (!('policy' in event) || c.policy === event.policy))) &&
        (!('policy' in event) || 'command' in event) &&
        Object.entries(event).every(([key, value]) => ['stage', 'at', 'command', 'policy'].includes(key) || number(value)),
      'ordered host clock and public command fields');
      time = event.at;
    }
  }
  for (const item of deliveries) {
    seq++;
    const allowed = live ? ['Ship', 'Projected', 'Reconcile', 'Disconnected', 'DraftChanged'] :
      ['Ship', 'Failed', 'Checked', 'Loaded', 'Sync', 'Resumed', 'DraftChanged'];
    type = allowed.includes(item.type) ? item.type : 'Delivery';
    const data = { Ship: 'operation', Sync: 'operation', Reconcile: 'operation', Resumed: 'operation missing',
      DraftChanged: 'draft', Checked: 'operation revision', Loaded: 'count revision', Projected: 'props revision operation' };
    check(exact(item, 'seq at type generation origin ' + (data[type] ?? '')) &&
      (!('operation' in item) || item.operation === operation), 'only public delivery data');
    check(allowed.includes(item.type) && !confirmed && item.seq === seq && item.generation === s.generation &&
      Number.isFinite(item.at) && item.at >= previous, 'ordered current generation delivery', 'stale or missing callback');
    previous = item.at;
    check(item.origin === (['Ship', 'Sync', 'Reconcile', 'DraftChanged'].includes(type) ? 'input' : 'delivery'),
      'input or recorded delivery exactly once');
    if (['Ship', 'Sync', 'Resumed', 'Reconcile', 'Checked'].includes(type)) check(item.operation === operation, 'same operation');
    let msg;
    switch (type) {
      case 'Ship': msg = live ? Page.RequestShip('1042')(s.loss === 'WarehouseReply') : Client.Ship('1042')(operation); break;
      case 'DraftChanged':
        check(Object.hasOwn(values, item.draft), 'safe draft replacement');
        draft = item.draft;
        msg = (live ? Page : Client).Filter(Filters.DraftChanged(values[draft]));
        break;
      case 'Failed': msg = Client.Failed; break;
      case 'Sync': msg = Client.Sync; break;
      case 'Resumed': check(typeof item.missing === 'boolean', 'resume input'); msg = Client.Resume(item.missing); break;
      case 'Checked':
        check(number(item.revision) && item.revision > cp.revision, 'committed revision');
        msg = Client.Received(Requests.complete_receipt(Contract.Committed(shipment)(item.revision)));
        break;
      case 'Loaded':
        check(item.count === expectedRows && item.revision === model.revision && tag(model.phase) === 'Refreshing', 'receipt before refresh');
        msg = Client.Received(Requests.complete_load_orders({ count: item.count, revision: item.revision }));
        break;
      case 'Disconnected': missed = true; msg = Page.Disconnected; break;
      case 'Reconcile': msg = Page.Reconcile; break;
      case 'Projected':
        check(number(item.revision) && item.revision > model.revision, 'fresh projection');
        check(item.props?.total === expectedRows && item.props.shipped === shippedBefore + Number(item.props.settled) &&
          item.props.unknown === !item.props.settled && item.props.locked === item.props.unknown,
        'matching projected rows and shipped count');
        if (item.props?.settled) check(item.operation === operation && item.props.issued === cp.revision, 'matching issued revision');
        msg = Page.Projected(item.revision)(props(item.props));
        break;
    }
    check((live ? Page : Client).event_name(msg) === type, 'unchanged message binding');
    const [next, commands] = app.update(model)(msg);
    model = next;
    for (const cmd of commands) {
      if (live) intents.push(Page.command(cmd).op === 'ship' ? 'ShipOrder' : 'Receipt');
      else {
        const [name, policy] = Requests.policy(cmd._0);
        check(tag(policy) === sources.commands.find(c => c.command === name)?.policy, 'matching generated policy');
        if (name !== 'LoadOrders') check(cmd._0._0.operation === operation, 'original lookup key');
        intents.push(name);
      }
    }
    unknown ||= live ? model.props.unknown : Client.uncertain(model);
    confirmed = live ? !model.pending && model.props.settled === '1042' && !model.props.locked :
      tag(model.phase) === 'Idle' && type === 'Loaded';
  }
  check(confirmed && model.filters.draft === values[draft] && draft === s.draft &&
    (live ? model.props.counts.shipped === shippedBefore + 1 : model.applied === values[s.applied]),
  'confirmed projection, final draft and last applied query');
  type = 'Fault';
  const has = (events, stage) => events.some(e => e.stage === stage);
  check(s.loss === 'BrowserReply' ? missed && !unknown && has(browser, 'unknown') && has(browser, 'resumed') :
    unknown && (live || has(browser, 'lost') && has(server, 'receipt')), 'recorded loss and recovery');
  const expected = live ? s.loss === 'BrowserReply' ? ['ShipOrder'] : ['ShipOrder', 'Receipt'] :
    ['ShipOrder', 'Receipt', 'LoadOrders'];
  const events = live ? server : browser;
  const starts = events.filter(e => e.stage === 'started');
  check(same(intents, expected) && same(starts.map(e => e.command), expected), 'matching command starts');
  const runs = new Set();
  for (const start of starts) {
    type = start.command;
    const source = sources.commands.find(c => c.command === type);
    check(start.policy === source.policy && number(start.runId) && number(start.requestId) && !runs.has(start.runId) &&
      (live ? start.generation === s.generation : start.line === source.line && start.runLine === source.runLine),
    'matching declaration, generation and unique run');
    runs.add(start.runId);
    const chain = events.filter(e => e.command === type && e.requestId === start.requestId);
    const terminal = live ? 'result' : type === 'ShipOrder' ? 'failed' : 'resolved';
    const done = chain.filter(e => e.stage === terminal && e.runId === start.runId);
    const requested = chain.findIndex(e => e.stage === 'requested');
    const admitted = chain.findIndex(e => e.stage === 'admitted' && e.runId === start.runId);
    check(requested >= 0 && admitted > requested && chain.indexOf(start) > admitted && done.length === 1 &&
      chain.indexOf(done[0]) > chain.indexOf(start), 'one admitted run and matching completion');
  }
  type = 'Repository';
  const executionsObserved = server.filter(e => e.stage === (live ? 'started' : 'handler') && e.command === 'ShipOrder').length;
  check(executionsObserved >= 1, 'recorded service execution');
  const writes = server.filter(e => e.stage === 'committed' && e.command === 'ShipOrder').length;
  check(writes === s.writes && writes > 0, 'recorded repository transition');
  // A complete trace of a buggy service remains downloadable. The offline
  // oracle is independent of observed counts, even when the last rows match.
  if (repository) {
    check(writes === 1, 'one repository transition');
    check(executionsObserved === 1, 'one service execution');
  }
  if (live) checkLiveRuns(fixture, starts, check);
  else checkHttpRuns(fixture, starts, check);
  // Count every invocation independently of the final projected status.
  const { executions, status } = repository ? repository(values[cp.applied], intents) :
    { executions: executionsObserved, status: 'shipped' };
  if (repository) check(executions === 1 && status === 'shipped', 'one shipment execution', 'duplicate execution or wrong row');
  type = 'Lifecycle';
  replayScreen(runtime.Life, cp.screen, fixture.signals, resources, check);
  const adapter = [];
  const sourceIntents = [];
  let connected = live;
  let widget;
  let updates = 0;
  let resourceClock = -1;
  for (const event of resources) {
    type = 'Resource';
    check(exact(event, 'stage generation instance ticket seq action origin at') && resourcesAllowed.has(event.stage) &&
      Number.isFinite(event.at) && event.at >= resourceClock && ['generation', 'instance', 'ticket', 'seq'].every(key =>
        !(key in event) || number(event[key])), 'sanitized resource intent');
    if (event.stage === 'lifecycle') {
      check(actions.has(event.action) && origins.has(event.origin) && number(event.ticket) && number(event.seq) &&
        event.generation === 1, 'current lifecycle ticket');
    } else {
      check(!('action' in event) && !('origin' in event), 'resource identity only');
      if (event.stage.startsWith('widget-')) {
        check(number(event.instance) && number(event.generation), 'widget identity');
        if (event.stage !== 'widget-stale') {
          if (event.stage === 'widget-mount') widget = undefined;
          widget ??= event;
          check(event.generation === widget.generation && event.instance === widget.instance, 'current widget generation');
          if (event.stage === 'widget-update') updates++;
          if (event.stage === 'widget-dispose') widget = undefined;
        }
      }
      if (event.stage === 'source-close' || event.stage === 'source-open') {
        check(connected === (event.stage === 'source-close'), 'balanced subscription intent');
        sourceIntents.push(event.stage);
        connected = !connected;
      }
      if (event.stage.startsWith('source-')) check(event.generation === s.generation, 'source generation');
    }
    resourceClock = event.at;
    adapter.push(event.stage);
  }
  if (live) {
    type = 'Resource';
    const expected = deliveries.filter(item => item.type === 'Projected' && item.props.settled).length;
    const reconnects = deliveries.filter(item => item.type === 'Disconnected');
    check(reconnects.length === browser.filter(e => e.stage === 'resumed').length &&
      same(sourceIntents, reconnects.flatMap(() => ['source-close', 'source-open'])), 'ordered disconnect and resume intents');
    check(connected && updates === expected, 'one summary update and restored subscription');
  }
  return { scenario: s, status, executions, writes, effects: 0, draft, applied: cp.applied, revision: model.revision,
    deliveries: deliveries.length, resources: adapter.length };
}

// Re-evaluate the exact input flags. An unchanged page can suppress a
// visibility signal while still changing how a later pageshow behaves.
function replayScreen(Life, screen, signals, resources, check) {
  const edges = resources.filter(e => e.stage === 'lifecycle');
  if (!signals?.length) {
    check(!screen && !edges.length, 'complete lifecycle inputs');
    return;
  }
  check(exact(screen, 'mounted shown page visible online closed') && screen.mounted && !screen.closed &&
    Object.keys(Life.initial).every(key => typeof screen[key] === 'boolean') && screen.visible === (screen.shown && screen.page),
  'public screen checkpoint');
  let seq = signals[0].seq, cursor = 0, time = -1;
  for (const sample of signals) {
    const { type, value, origin, ticket, generation, at } = sample;
    check(exact(sample, 'type value origin ticket generation seq at') && origins.has(origin) && number(ticket) &&
      ticket === signals[0].ticket && number(sample.seq) && sample.seq === seq++ && generation === 1 &&
      Number.isFinite(at) && at >= time && ['Visibility', 'Network', 'Page'].includes(type) && typeof value === 'boolean',
    'ordered lifecycle inputs');
    time = at;
    const transition = Life.step(screen)(Life[type](value));
    screen = transition.state;
    const actions = transition.events.length ? transition.events.map(tag) : ['Suppressed'];
    for (const action of actions) {
      const edge = edges[cursor++];
      check(edge?.action === action && edge.ticket === ticket && edge.seq === sample.seq && edge.origin === origin,
        'matching lifecycle decision');
    }
  }
  check(cursor === edges.length, 'one delivery per lifecycle edge');
}

function checkLiveRuns({ server, browser, deliveries, checkpoint, scenario }, starts, check) {
  const projections = deliveries.filter(item => item.type === 'Projected');
  const sends = browser.filter(e => e.stage === 'send');
  const received = browser.filter(e => e.stage === 'projection');
  check([sends, projections, received].every(stream => stream.length === starts.length), 'one projection per command');
  const scoped = server.filter(e => e.stage !== 'send');
  for (const [index, start] of starts.entries()) {
    const send = sends[index];
    const revision = index ? projections[index - 1].revision : checkpoint.revision;
    check(number(start.eventId) && send.eventId === start.eventId && send.generation === scenario.generation &&
      send.revision === revision && start.revision === revision, 'original sender and event');
    const chain = scoped.filter(e => e.command === start.command);
    const expected = ['requested', 'admitted', 'started'];
    if (start.command === 'ShipOrder') expected.push(...chain.filter(e => e.stage === 'committed').map(e => e.stage));
    expected.push('result', 'projection');
    check(chain.length === expected.length && chain.every((e, i) => e.stage === expected[i] &&
      e.requestId === start.requestId && e.runId === start.runId && e.eventId === start.eventId &&
      e.generation === start.generation && e.policy === start.policy &&
      e.revision === (e.stage === 'projection' ? projections[index].revision : revision)), 'matching live run lineage');
    check(received[index].revision === projections[index].revision && received[index].generation === scenario.generation &&
      browser.some(e => e.stage === 'ack' && e.revision === projections[index].revision && e.generation === scenario.generation),
    'transport acknowledgement separate from receipt');
  }
  check(scoped.every(e => starts.some(start => start.command === e.command)) &&
    server.filter(e => e.stage === 'send').every(e => e.generation === scenario.generation &&
      projections.some(item => item.revision === e.revision)), 'matching server transport');
}

function checkHttpRuns({ server, browser, deliveries }, starts, check) {
  const sends = browser.filter(e => e.stage === 'send');
  check(sends.length === starts.length && starts.every((start, index) => sends[index].runId === start.runId &&
    browser.filter(e => e.command === start.command).every(e => e.requestId === start.requestId &&
      e.policy === start.policy && e.line === start.line && e.runLine === start.runLine &&
      (e.stage === 'requested' ? e.runId === undefined : e.runId === start.runId))), 'matching HTTP run lineage');
  const lost = browser.filter(e => e.stage === 'lost');
  const projections = browser.filter(e => e.stage === 'projection');
  check(lost.length === 1 && lost[0].runId === starts[0].runId && projections.length === 1 &&
    projections[0].revision === deliveries.at(-1).revision, 'matching HTTP loss and refresh');
  // The HTTP journal carries no scheduler IDs. Link it by the isolated trace
  // and ordered server handlers, never by comparing the two host clocks.
  const expected = ['handler ShipOrder', 'result ShipOrder', 'handler Receipt', 'receipt Receipt',
    'handler LoadOrders', 'result LoadOrders'];
  const stages = server.filter(e => e.stage !== 'committed');
  check(server.every(e => exact(e, 'stage at command') && (e.stage !== 'committed' || e.command === 'ShipOrder')) &&
    stages.length === expected.length && stages.every((e, i) => e.stage + ' ' + e.command === expected[i]) &&
    server[0].stage === 'handler' && server[1].stage === 'committed', 'matching HTTP service and receipt');
}
