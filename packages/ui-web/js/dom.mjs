import { attachCommands, trapTab } from './commands.mjs';
import { compileView } from './view.mjs';
import { restore } from './state.mjs';
import { projector } from './projection.mjs';
import { adopt, bindingsForRoot, handler as eventHandler, patch, edits } from './tree.mjs';

const live = new WeakSet();

// Keep the adapter module out of applications without widgets. Still report
// a missing required registration once per retained outlet.
function checkMappings(islands, report) {
  for (const slot of islands) {
    const widget = slot.item.widget;
    if (!widget || widget.optional) {
      slot.missing = undefined;
      continue;
    }
    if (slot.missing?.type === widget.type && slot.missing.scope === widget.scope) continue;
    slot.missing = { type: widget.type, scope: widget.scope };
    report(new Error('Missing widget mapping: ' + widget.type));
  }
}

// Only the preceding render can contribute entries to the next one. This
// bounds retention even for primitive inputs and discarded function closures.
function bindTemplate(template) {
  let frame = 0;
  let previous = new Map();
  let current = new Map();
  const negativeZero = Symbol();
  const view = template.bind(build => input => {
    let cache = current.get(build);
    if (!cache) {
      cache = { objects: previous.get(build)?.objects ?? new WeakMap(), values: new Map() };
      current.set(build, cache);
    }
    if (input !== null && typeof input === 'object') {
      let entry = cache.objects.get(input);
      if (!entry || entry.frame < frame - 1) {
        entry = { frame, node: build(input) };
        cache.objects.set(input, entry);
      }
      entry.frame = frame;
      return entry.node;
    }
    const key = Object.is(input, -0) ? negativeZero : input;
    const node = cache.values.get(key) ?? previous.get(build)?.values.get(key) ?? build(input);
    cache.values.set(key, node);
    return node;
  });
  return model => {
    frame++;
    current = new Map();
    const tree = view(model);
    previous = current;
    return tree;
  };
}

function readSnapshot(container, app, id) {
  const script = container.previousElementSibling;
  if (!id || script?.localName !== 'script' || script.type !== 'application/json' ||
      script.getAttribute('data-ui-state') !== id) throw new Error('No matching root snapshot');
  script.remove();
  return restore(app, id, script.textContent);
}

// Supply project and validate from Ui.Web and Ui.Html compiled with the app.
// One container owns one attachment, one delegated listener per event kind,
// and an abort signal for any work started by its command sink.
export function mount(container, app, {
  project, validate, template, plan, hydrate = false, onError = console.error,
  onCommand, onCommit, onRestart, deferCommandPaint = false, widgets, trace, history, local,
}) {
  // Local constants let esbuild discard imported helpers before it links
  // modules. Imported flags alone would leave the optional code in the bundle.
  const HYDRATE = typeof __FLICK_DOM_HYDRATE__ === 'undefined' || __FLICK_DOM_HYDRATE__;
  const OVERLAYS = typeof __FLICK_DOM_OVERLAYS__ === 'undefined' || __FLICK_DOM_OVERLAYS__;
  const WIDGETS = typeof __FLICK_DOM_WIDGETS__ === 'undefined' || __FLICK_DOM_WIDGETS__;
  const LOCAL = typeof __FLICK_DOM_LOCAL__ === 'undefined' || __FLICK_DOM_LOCAL__;
  const TRACE = typeof __FLICK_DOM_TRACE__ === 'undefined' || __FLICK_DOM_TRACE__;
  const HISTORY = typeof __FLICK_DOM_HISTORY__ === 'undefined' || __FLICK_DOM_HISTORY__;
  const TEMPLATES = typeof __FLICK_DOM_TEMPLATES__ === 'undefined' || __FLICK_DOM_TEMPLATES__;
  const PLAN = typeof __FLICK_DOM_PLAN__ === 'undefined' || __FLICK_DOM_PLAN__;

  if (live.has(container)) throw new Error('Root already mounted');
  if ((!HYDRATE && hydrate) || (!TEMPLATES && template) || (!PLAN && plan) ||
      (!WIDGETS && widgets) || (!LOCAL && local) || (!TRACE && trace) || (!HISTORY && history)) {
    throw new Error('Requested DOM feature disabled in this build');
  }
  if (HYDRATE && hydrate && hydrate !== 'markup' && typeof app.decode !== 'function') {
    throw new Error('Snapshot hydration requires an application decoder');
  }
  const id = container.getAttribute('data-ui-root');
  if (container.hasAttribute('data-ui-layout') &&
      container.ownerDocument.defaultView.getComputedStyle(container).getPropertyValue('--flick-layout').trim() !== '1') {
    throw new Error(`Root ${id} requires layout.css with @scope and typed CSS attr() support`);
  }
  let present;
  const scope = new container.ownerDocument.defaultView.AbortController();
  const telemetry = TRACE && trace?.attach(container, scope.signal);
  const pending = [];
  const syncCommands = OVERLAYS && attachCommands(container, scope.signal, trace);
  let resources;
  let model = app.init;
  let log = app.log;
  let delivery;
  let bindings = bindingsForRoot();
  let slots = [];
  let active = false;
  let flushing = false;
  let streaming = false;
  let commits = 0;
  const listening = new Set();
  const targets = LOCAL ? local?.({ container, signal: scope.signal, active: () => active }) : undefined;

  function report(error) { onError({ root: id, error }); }

  function close() {
    if (scope.signal.aborted) return;
    active = streaming = false;
    pending.length = 0;
    bindings = bindingsForRoot();
    slots = [];
    present = null;
    if (HISTORY && history) log = delivery = undefined;
    scope.abort();
    container.replaceChildren();
    live.delete(container);
  }

  function commit(next, listeners, nextLog = log, mode, start) {
    log = nextLog;
    model = next;
    bindings = listeners;
    // Install each delegated listener once, only when its first binding
    // commits. Slots still revoke individual handlers on every patch.
    if (listening.size !== bindings.types.size) {
      for (const name of bindings.types) {
        if (listening.has(name)) continue;
        container.addEventListener(name, name === 'click' ? click : handle, { signal: scope.signal });
        listening.add(name);
      }
    }
    if (LOCAL) targets?.commit(bindings.refs ?? []);
    if (OVERLAYS) syncCommands(plan || bindings.islands.size ? bindings : undefined);
    active = true;
    commits++;
    onCommit?.(model, delivery);
    delivery = undefined;
    if (WIDGETS && active && widgets) {
      resources ??= widgets({ container, signal: scope.signal, report, send, sendOwned, trace });
      resources.commit(bindings.islands);
    } else if (WIDGETS && active && bindings.islands.size) checkMappings(bindings.islands, report);
    if (TRACE) telemetry?.commit(mode, start);
  }

  function paint(next, nextLog) {
    active = false;
    const start = TRACE && telemetry?.start();
    const point = PLAN && present.point && !slots[0].item.controls && present.point(next, slots[0], edits);
    if (!point) {
      const tree = present(next);
      slots = patch(container, slots, tree, bindings);
    }
    commit(next, bindings, nextLog, point ? 'point' : 'full', start);
  }

  function sendOwned(msg, owner) {
    dispatch([[msg, undefined, owner]]);
  }

  function send(...messages) {
    dispatch(messages.map(msg => [msg]));
  }

  // Keep the bound element with each message through reentrant dispatch.
  // It belongs to the command sink only, never the model or replay log.
  function record(before, after, msg, commands, prior) {
    const add = app.record(msg)(commands);
    if (!HISTORY || !history) return add(prior);
    delivery = { ...add(app.log).entries[0], seq: prior.next };
    return history.append(prior, delivery, before, after);
  }

  function batch(messages) {
    let next = model;
    let nextLog = log;
    const commands = [];
    for (const [msg, source, owner] of messages) {
      const start = TRACE && telemetry?.start();
      const [updated, started] = app.update(next)(msg);
      if (TRACE) telemetry?.update(Object.is(updated, next), started.length, start);
      nextLog = record(next, updated, msg, started, nextLog);
      next = updated;
      for (const cmd of started) commands.push([cmd, source, owner]);
    }
    publish(next, nextLog, commands.length);
    for (const [cmd, source, owner] of commands) {
      if (!active) break;
      deliver(cmd, source, owner);
    }
  }

  function publish(next, nextLog, count) {
    // Preserve the draft for a task-backed input until the model accepts it.
    if (deferCommandPaint && count && Object.is(next, model)) commit(next, bindings, nextLog);
    else paint(next, nextLog);
  }

  function deliver(cmd, source, owner) {
    if (!onCommand) throw new Error('No command sink for this root');
    if (LOCAL && targets) targets.deliver(owner, onCommand, cmd, source);
    else onCommand(cmd, scope.signal, source);
  }

  function dispatch(messages, msg, source, event) {
    if (!active || messages?.length === 0) return;
    const owner = LOCAL && targets && source ? bindings.events.get(source)?.item.owner : undefined;
    if (flushing) {
      if (messages) pending.push(...messages);
      else pending.push([msg, source, owner]);
      return;
    }
    if (TRACE && telemetry) return telemetry.dispatch(() => flush(messages, msg, source, owner), event);
    flush(messages, msg, source, owner);
  }

  function flush(messages, msg, source, owner) {
    flushing = true;
    try {
      if (messages) batch(messages);
      else {
        const start = TRACE && telemetry?.start();
        const transition = app.update(model)(msg);
        const commands = transition[1];
        if (TRACE) telemetry?.update(Object.is(transition[0], model), commands.length, start);
        const nextLog = record(model, transition[0], msg, commands, log);
        if (!commands.length) paint(transition[0], nextLog);
        else {
          publish(transition[0], nextLog, commands.length);
          for (let i = 0; active && i < commands.length; i++) deliver(commands[i], source, owner);
        }
      }
      while (active && pending.length) batch(pending.splice(0));
    } catch (error) {
      close();
      report(error);
      throw error;
    } finally {
      flushing = false;
    }
  }

  function click(event) {
    if (!active) return;
    const target = event.target;
    const item = bindings.events.get(target)?.item;
    if (!item || event.relatedTarget) return handle(event);
    if (PLAN && item.inline) return dispatch(null, item.message, target, event);
    const handler = eventHandler(item, 'click');
    if (!handler) return handle(event);
    const [prevent, msg] = handler('');
    if (prevent) event.preventDefault();
    if (msg._tag === 'Some') dispatch(null, msg.value, target, event);
    else if (TRACE) telemetry?.reject();
  }

  function handle(event) {
    if (!active) return;
    // Private controls report through the widget decoder. Do not dispatch
    // their native events a second time through a wrapping application node.
    if (WIDGETS && bindings.widgetNodes && event.composedPath().some(node => bindings.widgetNodes.has(node))) {
      if (OVERLAYS && event.type === 'keydown') trapTab(container, event);
      return;
    }
    if (OVERLAYS && event.type === 'mousedown') {
      // Keep the text cursor on a combobox while clicking one of its options.
      if (event.button !== 0) return;
      const owner = container.ownerDocument.activeElement;
      if (owner?.getAttribute('role') !== 'combobox') return;
      const list = event.target.closest('[role="option"]')?.closest('[role="listbox"]');
      if (list?.id && owner.getAttribute('aria-controls') === list.id) event.preventDefault();
      return;
    }
    const key = event.type === 'keydown';
    if (key && (event.isComposing || event.altKey || event.ctrlKey || event.metaKey)) return;
    let value = event.type === 'input' ? event.target.value : '';
    if (key) value = event.key === 'Tab' && event.shiftKey ? 'Shift+Tab' : event.key;
    for (const node of event.composedPath()) {
      if (node === container) break;
      const handler = eventHandler(bindings.events.get(node)?.item, event.type);
      if (!handler) continue;
      if (event.relatedTarget?.nodeType && node.contains(event.relatedTarget)) break;
      const [prevent, msg] = handler(value);
      if (prevent) event.preventDefault();
      if (msg._tag === 'Some') dispatch(null, msg.value, node, event);
      else if (TRACE) telemetry?.reject();
      break;
    }
    if (OVERLAYS && key) trapTab(container, event);
  }

  function attach() {
    if (TEMPLATES && PLAN && template && plan) throw new Error('Choose one view compiler');
    if (PLAN && !template && plan === undefined) plan = app[Symbol.for('flick.ui.view')];
    const render = projector(project, validate);
    const view = TEMPLATES && template ? bindTemplate(template) : app.view;
    present = PLAN && plan ? compileView(plan, render) : model => render(view(model));
    if (HYDRATE && hydrate && hydrate !== 'markup') {
      try {
        model = readSnapshot(container, app, id);
        streaming = true;
      } catch (error) {
        report(error);
      }
    }
    const start = TRACE && telemetry?.start();
    const tree = present(model);
    const inputs = HYDRATE && [];
    let listeners = bindingsForRoot();
    const adopting = streaming || hydrate === 'markup';
    const matched = HYDRATE && adopting && adopt(container, tree, listeners, inputs);
    if (matched) slots = matched;
    if (HYDRATE && adopting && !matched) {
      streaming = false;
      listeners = bindingsForRoot();
      inputs.length = 0;
      report(new Error('Server markup mismatch'));
    }
    if (!matched) {
      const fragment = container.ownerDocument.createDocumentFragment();
      slots = patch(fragment, [], tree, listeners);
      container.replaceChildren(fragment);
    }
    if (HISTORY && history) log = history.start(model);
    commit(model, listeners, log, matched ? 'adopt' : 'full', start);
    if (!HYDRATE) return;
    if (hydrate && !matched) onRestart?.();
    const messages = [];
    for (const [handler, value, node] of inputs) {
      const msg = handler(value)[1];
      if (msg._tag === 'Some') messages.push([msg.value, node, bindings.events.get(node)?.item.owner]);
    }
    dispatch(messages);
  }

  function applyChunk(text) {
    if (!active || !streaming) return false;
    let next;
    try {
      next = restore(app, id, text);
    } catch (error) {
      streaming = false;
      report(error);
      onRestart?.();
      return false;
    }
    try {
      paint(next, HISTORY ? history?.start(next, log.next, log.oversized, log.lastOversizedBytes) : undefined);
      return true;
    } catch (error) {
      close();
      report(error);
      throw error;
    }
  }

  live.add(container);
  try {
    if (TRACE && trace) trace.with(trace.current ?? trace.begin(), attach);
    else attach();
  } catch (error) {
    if (!scope.signal.aborted) {
      close();
      report(error);
    }
    throw error;
  }
  return {
    close, send, applyChunk: HYDRATE ? applyChunk : () => false, local: targets?.root,
    forgetHistory() {
      if (HISTORY && history && active) log = history.start(model, log.next, log.oversized, log.lastOversizedBytes);
    },
    // External host controls can use the same synchronous input path. Never
    // retain the Event in the message log or the reentrant delivery queue.
    sendEvent(event, message) {
      if (message === undefined) return TRACE ? telemetry?.reject() : undefined;
      dispatch(null, message, event.currentTarget, event);
    },
    setVisible(visible) {
      if (LOCAL) targets?.setVisible(visible);
      if (WIDGETS) resources?.setVisible(visible);
    },
    get model() { return model; },
    get log() { return log; },
    get commits() { return commits; },
  };
}
