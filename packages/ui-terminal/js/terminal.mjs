import { emitKeypressEvents } from 'node:readline';
import { PassThrough } from 'node:stream';
import { runPromise } from '@flick-lang/runtime/rt/facade';
import { tree, layout, changes, graphemes } from './screen.mjs';

const names = { return: 'Enter', enter: 'Enter', tab: 'Tab', backspace: 'Backspace',
  delete: 'Delete', escape: 'Escape', left: 'ArrowLeft', right: 'ArrowRight',
  up: 'ArrowUp', down: 'ArrowDown', space: ' ', home: 'Home', end: 'End',
  pageup: 'PageUp', pagedown: 'PageDown' };

export function keyName(text, key) {
  if (key.sequence === '\x1b') return 'Escape';
  if (!key.ctrl && !key.meta && text && !/[\x00-\x1f\x7f]/.test(text)) return text;
  const name = names[key.name] ?? key.name?.toUpperCase();
  if (!name) return '';
  return [key.ctrl && 'Ctrl', key.meta && 'Alt', key.shift && 'Shift', name].filter(Boolean).join('+');
}

function edit(node, key, cursors) {
  const chars = graphemes(node.attrs.value ?? '');
  let index = Math.min(chars.length, cursors.get(node.id) ?? chars.length);
  const old = chars.join('');
  switch (key) {
    case 'Home': index = 0; break;
    case 'End': index = chars.length; break;
    case 'ArrowLeft': index = Math.max(0, index - 1); break;
    case 'ArrowRight': index = Math.min(chars.length, index + 1); break;
    case 'Backspace': if (index) chars.splice(--index, 1); break;
    case 'Delete': chars.splice(index, 1); break;
    default:
      if (graphemes(key).length !== 1) return;
      chars.splice(index++, 0, key);
  }
  cursors.set(node.id, index);
  if (old !== chars.join('')) return chars.join('');
}

// Consume the Flick session in order. Never retain JS closures on the Flick
// tree. Each event resolves against the most recent committed binding table.
export async function attach(session, { input = process.stdin, output = process.stdout, signals = process } = {}) {
  const decoder = new PassThrough();
  const cursors = new Map();
  const { promise: done, resolve, reject } = Promise.withResolvers();
  let active;
  let previous = [];
  let frame;
  let ready = false;
  let closing = false;
  let terminal = false;
  let tail = Promise.resolve();
  const raw = Boolean(input.isRaw);
  const flowing = input.readableFlowing;
  const write = data => { if (data) output.write(data); };
  const decode = chunk => decoder.write(chunk);
  const end = () => close();
  const fail = error => close(error);
  const resize = () => enqueue(async () => {
    await runPromise(() => session.resize(output.columns)(output.rows));
    if (closing) return;
    previous = [];
    write('\x1b[2J');
    await paint();
  });

  function close(reason) {
    if (closing) return done;
    closing = true;
    ready = false;
    signals.off('SIGINT', end).off('SIGTERM', end);
    input.off('data', decode).off('end', end).off('error', fail);
    output.off('resize', resize).off('error', fail);
    decoder.off('keypress', keypress).destroy();
    if (terminal) {
      if (!flowing) input.pause();
      try { input.setRawMode(raw); } catch (error) { reason ??= error; }
      try { write('\x1b[0m\x1b[?25h\x1b[?1049l'); } catch (error) { reason ??= error; }
    }
    tail.then(() => runPromise(session.close)).then(() => reason ? reject(reason) : resolve(), reject);
    return done;
  }

  function enqueue(work) {
    if (!ready) return;
    tail = tail.then(async () => { if (!closing) await work(); }).catch(error => { close(error); });
  }

  async function emit(node, name, value = '') {
    for (let current = node; current && !closing; current = current.parent) {
      if ('disabled' in current.attrs) continue;
      const binding = current.events.find(event => event.name === name);
      if (binding) return runPromise(() => session.dispatch(binding.id)(name)(value));
    }
    return false;
  }

  async function focus(next, id) {
    if (closing) return;
    const applied = await runPromise(() => session.focus(id ?? -1));
    if (!applied || closing) return;
    active = id;
    if (id !== undefined) await emit(next.nodes.get(id), 'focus');
  }

  async function paint() {
    if (closing) return;
    let next = tree(await runPromise(session.screen));
    if (closing) return;
    if (!next.controls.includes(active) && active !== next.controls[0]) {
      await focus(next, next.controls[0]);
      if (closing) return;
      // The focus handler may itself commit a different tree. Paint its
      // result without recursively starting a new focus cycle.
      next = tree(await runPromise(session.screen));
      if (closing) return;
      if (!next.controls.includes(active)) active = undefined;
    }
    for (const id of cursors.keys()) if (!next.nodes.has(id)) cursors.delete(id);
    const cells = layout(next, output.columns || 80, output.rows || 24, active, cursors);
    if (closing) return;
    write(changes(previous, cells));
    previous = cells;
    frame = next;
  }

  async function move(delta) {
    const ids = frame.controls;
    if (ids.length < 2) return;
    const next = ids[(ids.indexOf(active) + delta + ids.length) % ids.length];
    await emit(frame.nodes.get(active), 'blur');
    if (closing) return;
    const current = tree(await runPromise(session.screen));
    if (current.controls.includes(next)) await focus(current, next);
  }

  async function handle(key) {
    const target = frame.nodes.get(active) ?? frame.roots[0];
    if (await emit(target, 'keydown', key)) return paint();
    if (closing) return;
    // A non-cancelling key handler can still remove or disable a control.
    // The fallback root handles shortcuts only, never default activation.
    frame = tree(await runPromise(session.screen));
    if (closing) return;
    const node = frame.controls.includes(active) ? frame.nodes.get(active) : undefined;
    if (key === 'Escape') { close(); return; }
    if (!node) return paint();
    if (key === 'Tab' || key === 'ArrowDown') await move(1);
    else if (key === 'Shift+Tab' || key === 'ArrowUp') await move(-1);
    else if (node?.tag === 'input') {
      if (key === 'Enter') await emit(node, 'submit');
      else {
        const value = edit(node, key, cursors);
        if (value !== undefined) await emit(node, 'input', value);
      }
    } else if (key === 'Enter' || key === ' ') await emit(node, 'click');
    await paint();
  }

  function keypress(text, key) {
    const name = keyName(text, key);
    if (name === 'Ctrl+C') close();
    else if (name) enqueue(() => handle(name));
  }

  try {
    if (!input.isTTY || !output.isTTY) throw Error('Terminal needs a TTY on stdin and stdout');
    terminal = true;
    input.setRawMode(true);
    write('\x1b[?1049h\x1b[?25l\x1b[2J');
    signals.on('SIGINT', end).on('SIGTERM', end);
    input.on('error', fail).on('end', end);
    output.on('error', fail).on('resize', resize);
    await paint();
    if (!closing) {
      emitKeypressEvents(decoder);
      decoder.on('keypress', keypress);
      ready = true;
      input.on('data', decode);
      input.resume();
    }
  } catch (error) {
    await close(error);
  }
  return { close, done, refresh: () => enqueue(paint) };
}
