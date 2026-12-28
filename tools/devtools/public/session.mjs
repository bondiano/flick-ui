// Dev-only adapter around the ordinary DOM host. Only the mounted root owns
// the live Model. History consists of its Flick log and run metadata.
import { mount } from '/web/dom.mjs';
import { checked } from '/web/state.mjs';

const repaint = Symbol('repaint');
const delivery = Symbol('delivery');
const envelope = (msg, source) => ({ [delivery]: true, msg, source });
const unwrap = value => value?.[delivery] ? value : { msg: value, source: { type: 'handler' } };

function diff(before, after, path = []) {
  if (Object.is(before, after)) return [];
  if (before && after && typeof before === 'object' && typeof after === 'object' &&
      Array.isArray(before) === Array.isArray(after)) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    return [...keys].flatMap(key => diff(
      Object.hasOwn(before, key) ? before[key] : undefined,
      Object.hasOwn(after, key) ? after[key] : undefined, [...path, key]));
  }
  return [{ path, before, after }];
}

export function inspectRoot(container, app, {
  project, validate, codec, run, command = value => value,
  instances = model => [{ path: app.name, model, props: {}, stores: {}, codec }],
  describe = msg => ({ path: app.name, message: JSON.parse(checked(codec.encode(msg))) }),
}) {
  const events = [];
  const held = [];
  const listeners = new Set();
  function notify() {
    for (const listener of listeners) {
      // A broken inspector must never tear down the application's live root.
      try { listener(); } catch (error) { console.error(error); }
    }
  }
  let cursor = null;
  let closed = false;
  let nextRun = 0;

  function entry(seq) {
    if (!Number.isInteger(seq) || !events[seq]) throw new Error('Unknown entry');
    return events[seq];
  }

  function replay(seq) {
    if (seq !== -1) entry(seq);
    let model = app.init;
    for (let i = 0; i <= seq; i++) {
      const row = root.log.entries[i];
      [model] = app.update(model)(row.msg);
    }
    return model;
  }

  function lookup(path, seq, optional = false) {
    const model = seq === undefined ? root.model : replay(seq);
    const instance = instances(model).find(item => item.path === (path ?? app.name));
    if (!instance && !optional) throw new Error('Unknown instance');
    return instance;
  }

  function state(path, seq, optional) {
    const instance = lookup(path, seq, optional);
    if (!instance) return undefined;
    const { model, props, stores } = instance;
    return { model, props, stores };
  }

  // The host can batch messages and reenter during command delivery. Keep
  // source information on the actual queued message, never in a global slot.
  function update(model, value) {
    if (value === repaint) return [model, []];
    if (cursor !== null) {
      held.push(value);
      return [model, []];
    }
    const { msg, source } = unwrap(value);
    const [next, commands] = app.update(model)(msg);
    const seq = events.length;
    const runs = commands.map(cmd => ({
      id: nextRun++, seq, command: command(cmd), status: 'running', started: Date.now(),
    }));
    const { path, message } = describe(msg, model);
    events.push({ seq, path, source, tag: message._tag, message, runs });
    if (source.type === 'command') {
      entry(source.seq).runs.find(r => r.id === source.run).result = seq;
    }
    return [next, commands.map((cmd, i) => ({ cmd, run: runs[i] }))];
  }

  async function execute({ cmd, run: info }, signal) {
    let result;
    try {
      result = await run(cmd, signal);
      info.status = 'completed';
    } catch (error) {
      info.status = 'failed';
      info.error = String(error);
    }
    if (signal.aborted) return;
    info.ended = Date.now();
    if (result !== undefined) {
      root.send(envelope(result, { type: 'command', seq: info.seq, run: info.id }));
    } else notify();
  }

  const root = mount(container, {
    ...app,
    update: model => value => update(model, value),
    view: model => app.view(cursor === null ? model : replay(cursor)),
    record: value => batch => log => value === repaint || cursor !== null
      ? log : app.record(unwrap(value).msg)(batch.map(item => item.cmd))(log),
  }, { project, validate, onCommand: execute, onCommit: notify });

  function chain(seq) {
    let first = entry(seq);
    while (first.source.type === 'command') first = entry(first.source.seq);
    const seen = new Set([first.seq]);
    return events.filter(row => {
      if (row.source.type === 'command' && seen.has(row.source.seq)) seen.add(row.seq);
      return seen.has(row.seq);
    });
  }

  function wait(since, timeout = 5000) {
    if (since !== -1) entry(since);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error('Timed out waiting for commands')), timeout);
      function finish(error, runs) {
        clearTimeout(timer);
        listeners.delete(check);
        if (error) reject(error);
        else resolve(runs);
      }
      function check() {
        if (closed) return finish(new Error('Root closed'));
        const runs = events.slice(since + 1).flatMap(row => row.runs);
        if (runs.length && runs.every(r => r.status !== 'running')) finish(null, runs);
      }
      listeners.add(check);
      check();
    });
  }

  function call(name, { path, seq, tag, from, since, timeout, message } = {}) {
    if (closed) throw new Error('Root closed');
    switch (name) {
      case 'list_instances': return instances(seq === undefined ? root.model : replay(seq)).map(i => i.path);
      case 'list_entries':
      case 'count_entries': {
        const rows = events.filter(row => (!path || row.path === path) && (!tag || row.tag === tag));
        return name === 'list_entries' ? rows : rows.length;
      }
      case 'get_entry': return entry(seq);
      case 'get_chain': return chain(seq);
      case 'get_state': return state(path, seq);
      case 'diff_state': {
        entry(seq);
        const before = state(path, from ?? seq - 1, true);
        const after = state(path, seq, true);
        if (!before && !after) throw new Error('Unknown instance');
        return diff(before, after);
      }
      case 'message_schema': return JSON.parse(checked(lookup(path).codec.schema));
      case 'show_entry':
        entry(seq);
        cursor = seq;
        root.send(repaint);
        return { cursor };
      case 'resume':
        cursor = null;
        root.send(repaint, ...held.splice(0));
        return { cursor };
      case 'wait_commands': return wait(since, timeout);
      case 'dispatch': {
        const { codec: target, lift = msg => msg } = lookup(path);
        const decoded = target.decode(JSON.stringify(message));
        // The standard decoder can ignore extra fields. Require the exact wire shape.
        if (decoded._tag !== 'Success' ||
            diff(JSON.parse(checked(target.encode(decoded.success))), message).length) {
          throw new Error('Message does not match schema');
        }
        root.send(envelope(lift(decoded.success), { type: 'dispatch' }));
        return { held: cursor !== null };
      }
      default: throw new Error('Unknown tool');
    }
  }

  return {
    call, get cursor() { return cursor; }, get pending() { return held.length; },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    send(msg, source = 'subscription') { root.send(envelope(msg, { type: source })); },
    close() {
      closed = true;
      held.length = 0;
      root.close();
      notify();
      listeners.clear();
    },
  };
}
