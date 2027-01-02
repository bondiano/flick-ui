import { mount } from '/web/dom.mjs';
import { projector } from '/web/projection.mjs';
import { snapshot, restore } from '/web/state.mjs';

const repaint = Symbol('refresh');
const reasons = { schema: 'model or message schema', commands: 'command contract', behavior: 'update or dependency' };

export function prepare(container, next, previous) {
  const { app, project, validate, profile, path } = next;
  let reason;
  if (previous) {
    if (previous.path !== path || app.name !== previous.name) reason = 'owner changed';
    else for (const key of Object.keys(reasons)) {
      if (profile[key] !== previous.profile[key]) { reason = reasons[key]; break; }
    }
  }
  let model = app.init;
  if (previous && !reason) {
    try { model = restore(app, path, previous.save()); }
    catch { reason = 'snapshot rejected'; }
  }
  if (previous && !reason) previous.verify(app);
  // Project and validate before touching the committed root. A broken import
  // or invalid property cannot tear down the last usable preview.
  projector(project, validate)(app.view(model));
  if (previous && !reason) return previous.change(next, model);
  // Mount replacements out of document. No old owner or command is retired
  // until all outlets have a valid next frame.
  const target = container.cloneNode(false);
  const owner = attach(target, next, (previous?.generation ?? 0) + 1, reason ?? 'initial');
  return {
    apply() {},
    finish() {
      previous?.close();
      container.replaceWith(target);
      owner.activate();
      return owner;
    },
    cancel() { owner.close(); },
  };
}

function attach(container, descriptor, generation, reason) {
  let current = descriptor;
  let alive = false;
  let unsubscribe;
  const { path, fixture } = current;
  const owner = { path, generation };
  const host = { ...current.app,
    view: model => (pending ?? current).app.view(model),
    update: model => msg => msg?.[repaint] ? [msg.model, []] : current.app.update(model)(msg),
    record: msg => commands => log => msg?.[repaint] ? log : current.app.record(msg)(commands)(log),
  };
  let pending;
  const options = {
    project: current.project, validate: current.validate,
    onCommit: () => { if (alive) fixture.render(); },
    onCommand(cmd) {
      const module = current.module;
      if (path === 'Counter') return root.send(module.Saved(cmd));
      const request = module.describe(cmd);
      if (request.action === 'focus') {
        container.querySelector('input')?.focus();
        return;
      }
      if (request.action === 'scroll') {
        container.querySelector('input')?.scrollIntoView({ block: 'nearest' });
        return;
      }
      fixture.start(owner, request, outcome => {
        if (!alive) return;
        const latest = current.module;
        if (outcome === 'lost') root.send(latest.lost);
        else root.send(latest.complete(cmd));
      });
    },
  };
  let root = mount(container, host, options);
  return {
    path, generation, container, name: current.app.name,
    activate() {
      alive = true;
      unsubscribe = fixture.subscribe(owner, () => { if (alive) fixture.render(); });
      fixture.event(path + ' · segment ' + generation + ' · ' + reason);
    },
    get profile() { return current.profile; },
    save: () => snapshot(current.app, path, root.model),
    change(next, model) {
      const initial = root.model;
      const log = root.log;
      const before = current;
      let applied = false;
      const repaintWith = (descriptor, value) => {
        pending = descriptor;
        try {
          const commits = root.commits;
          root.send({ [repaint]: true, model: value });
          if (root.commits === commits) throw Error('Closed preview root');
        } catch (error) {
          // A failed DOM patch closes that attachment. Restore the last
          // accepted model and its log without starting any earlier commands.
          pending = undefined;
          root.close();
          root = mount(container, { ...host, init: initial, log }, options);
          throw error;
        } finally { pending = undefined; }
      };
      return {
        apply() { repaintWith(next, model); applied = true; },
        finish: () => { current = next; return this; },
        cancel() { if (applied) repaintWith(before, initial); },
      };
    },
    at(index) {
      let model = current.app.init;
      for (const row of root.log.entries.slice(0, index)) [model] = current.app.update(model)(row.msg);
      return model;
    },
    get length() { return root.log.entries.length; },
    verify(candidate = current.app) {
      let model = candidate.init;
      for (const row of root.log.entries) {
        const [updated, commands] = candidate.update(model)(row.msg);
        if (JSON.stringify(commands) !== JSON.stringify(row.commands)) throw new Error('Replay commands differ');
        model = updated;
      }
      if (snapshot(candidate, path, model) !== this.save()) throw new Error('Replay model differs');
    },
    receipt(id) { if (alive) root.send(current.module.receipt(id)); },
    close() {
      if (alive) fixture.retire(owner);
      alive = false;
      unsubscribe?.();
      root.close();
    },
  };
}
