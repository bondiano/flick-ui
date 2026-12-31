import { attachCommands, trapTab } from './commands.mjs';
import { compileView } from './view.mjs';
import { restore } from './state.mjs';
import { projector } from './projection.mjs';
import { adopt, bindingsForRoot, handler as eventHandler, patch, edits } from './tree.mjs';

const live = new WeakSet();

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
  onCommand, onCommit, onRestart, deferCommandPaint = false,
}) {
  // Keep the flags local so esbuild can discard imported helpers before linking.
  const HYDRATE = typeof __FLICK_DOM_HYDRATE__ === 'undefined' || __FLICK_DOM_HYDRATE__;
  const OVERLAYS = typeof __FLICK_DOM_OVERLAYS__ === 'undefined' || __FLICK_DOM_OVERLAYS__;
  const TEMPLATES = typeof __FLICK_DOM_TEMPLATES__ === 'undefined' || __FLICK_DOM_TEMPLATES__;
  const PLAN = typeof __FLICK_DOM_PLAN__ === 'undefined' || __FLICK_DOM_PLAN__;

  if (live.has(container)) throw new Error('Root already mounted');
  if ((!HYDRATE && hydrate) || (!TEMPLATES && template) || (!PLAN && plan)) {
    throw new Error('Requested DOM feature disabled in this build');
  }
  if (HYDRATE && hydrate && hydrate !== 'markup' && typeof app.decode !== 'function') {
    throw new Error('Snapshot hydration requires an application decoder');
  }
  const id = container.getAttribute('data-ui-root');
  let present;
  const scope = new container.ownerDocument.defaultView.AbortController();
  const pending = [];
  const syncCommands = OVERLAYS && attachCommands(container, scope.signal);
  let model = app.init;
  let log = app.log;
  let bindings = bindingsForRoot();
  let slots = [];
  let active = false;
  let flushing = false;
  let streaming = false;
  let commits = 0;
  const listening = new Set();

  function report(error) { onError({ root: id, error }); }

  function close() {
    if (scope.signal.aborted) return;
    active = streaming = false;
    pending.length = 0;
    bindings = bindingsForRoot();
    slots = [];
    present = null;
    scope.abort();
    container.replaceChildren();
    live.delete(container);
  }

  function commit(next, listeners, nextLog = log) {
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
    if (OVERLAYS) syncCommands(plan ? bindings : undefined);
    active = true;
    commits++;
    onCommit?.(model);
  }

  function paint(next, nextLog) {
    active = false;
    if (!PLAN || !present.point || slots[0].item.controls || !present.point(next, slots[0], edits)) {
      const tree = present(next);
      slots = patch(container, slots, tree, bindings);
    }
    commit(next, bindings, nextLog);
  }

  function send(...messages) {
    dispatch(messages.map(msg => [msg]));
  }

  // Keep the bound element with each message through reentrant dispatch.
  // It belongs to the command sink only, never the model or replay log.
  function batch(messages) {
    let next = model;
    let nextLog = log;
    const commands = [];
    for (const [msg, source] of messages) {
      const [updated, started] = app.update(next)(msg);
      next = updated;
      nextLog = app.record(msg)(started)(nextLog);
      for (const cmd of started) commands.push([cmd, source]);
    }
    publish(next, nextLog, commands.length);
    for (const [cmd, source] of commands) {
      if (!active) break;
      deliver(cmd, source);
    }
  }

  function publish(next, nextLog, count) {
    // Preserve the draft for a task-backed input until the model accepts it.
    if (deferCommandPaint && count && Object.is(next, model)) commit(next, bindings, nextLog);
    else paint(next, nextLog);
  }

  function deliver(cmd, source) {
    if (!onCommand) throw new Error('No command sink for this root');
    onCommand(cmd, scope.signal, source);
  }

  function dispatch(messages, msg, source) {
    if (!active || messages?.length === 0) return;
    if (flushing) {
      if (messages) pending.push(...messages);
      else pending.push([msg, source]);
      return;
    }
    flushing = true;
    try {
      if (messages) batch(messages);
      else {
        const transition = app.update(model)(msg);
        const commands = transition[1];
        const nextLog = app.record(msg)(commands)(log);
        if (!commands.length) paint(transition[0], nextLog);
        else {
          publish(transition[0], nextLog, commands.length);
          for (let i = 0; active && i < commands.length; i++) deliver(commands[i], source);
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
    if (PLAN && item.inline) return dispatch(null, item.message, target);
    const handler = eventHandler(item, 'click');
    if (!handler) return handle(event);
    const [prevent, msg] = handler('');
    if (prevent) event.preventDefault();
    if (msg._tag === 'Some') dispatch(null, msg.value, target);
  }

  function handle(event) {
    if (!active) return;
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
      if (msg._tag === 'Some') dispatch(null, msg.value, node);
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
    commit(model, listeners);
    if (!HYDRATE) return;
    if (hydrate && !matched) onRestart?.();
    const messages = [];
    for (const [handler, value, node] of inputs) {
      const msg = handler(value)[1];
      if (msg._tag === 'Some') messages.push([msg.value, node]);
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
      paint(next);
      return true;
    } catch (error) {
      close();
      report(error);
      throw error;
    }
  }

  live.add(container);
  try {
    attach();
  } catch (error) {
    if (!scope.signal.aborted) {
      close();
      report(error);
    }
    throw error;
  }
  return {
    close, send, applyChunk: HYDRATE ? applyChunk : () => false,
    get model() { return model; },
    get log() { return log; },
    get commits() { return commits; },
  };
}
