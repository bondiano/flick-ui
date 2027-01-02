import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { runPromise } from '@flick-lang/runtime/rt/facade';
import { start } from '../dist/Demo.js';
import { attach, keyName } from '../js/terminal.mjs';

function tty() {
  const input = new PassThrough();
  const output = new EventEmitter();
  const signals = new EventEmitter();
  const writes = [];
  input.isTTY = output.isTTY = true;
  input.isRaw = false;
  input.setRawMode = mode => { input.isRaw = mode; };
  output.columns = 40;
  output.rows = 10;
  output.write = chunk => writes.push(chunk);
  const listeners = () => [input, output, signals].map(stream =>
    stream.eventNames().map(name => [name, stream.listenerCount(name)]));
  const baseline = listeners();
  function restored() {
    assert.equal(input.isRaw, false);
    assert.deepEqual(listeners(), baseline);
    assert.equal(writes.filter(chunk => chunk.includes('\x1b[?25h')).length, 1);
    assert.equal(writes.filter(chunk => chunk.includes('\x1b[?1049l')).length, 1);
  }
  return { input, output, signals, writes, restored };
}

test('modifiers stay distinct, printable text and navigation use portable names', () => {
  assert.equal(keyName('\x1b[Z', { name: 'tab', shift: true }), 'Shift+Tab');
  assert.equal(keyName('\x1b[1;5D', { name: 'left', ctrl: true }), 'Ctrl+ArrowLeft');
  assert.equal(keyName('Я', { shift: true }), 'Я');
  assert.equal(keyName(undefined, { name: 'r', meta: true }), 'Alt+R');
});

test('closing revokes captured binding IDs, destroys controls, and detaches listeners exactly once', async () => {
  const io = tty();
  const session = await runPromise(start);
  const screen = await runPromise(session.screen);
  const id = screen.find(item => item.tag === 'button').events[0].id;
  const terminal = await attach(session, io);
  assert.equal(io.input.isRaw, true);
  assert.equal(terminal.close(), terminal.close());
  await terminal.done;
  assert.deepEqual(await runPromise(session.screen), []);
  assert.equal(await runPromise(() => session.dispatch(id)('click')('')), false);
  assert.equal(await runPromise(() => session.resize(12)(8)), false);
  io.signals.emit('SIGINT');
  io.input.write('x');
  io.output.emit('resize');
  io.restored();
});

test('first write failure rolls back the acquired raw mode and root', async () => {
  const io = tty();
  const session = await runPromise(start);
  const write = io.output.write;
  io.output.write = text => {
    if (text.includes('Count')) throw Error('cannot paint');
    write(text);
  };
  await assert.rejects(attach(session, io), /cannot paint/);
  assert.deepEqual(await runPromise(session.screen), []);
  io.restored();
});

test('a later commit failure closes the root and ignores queued input', async () => {
  const io = tty();
  const session = await runPromise(start);
  const terminal = await attach(session, io);
  const write = io.output.write;
  io.output.write = text => {
    if (text === '\x1b[1;7H1') throw Error('failed commit');
    write(text);
  };
  io.input.write('\r\r');
  await assert.rejects(terminal.done, /failed commit/);
  assert.deepEqual(await runPromise(session.screen), []);
  io.restored();
});

test('SIGINT restores an already raw input to its original state', async () => {
  const io = tty();
  io.input.isRaw = true;
  const terminal = await attach(await runPromise(start), io);
  io.signals.emit('SIGINT');
  await terminal.done;
  assert.equal(io.input.isRaw, true);
});

function control(id, tag, attrs = {}) {
  const events = ['focus', 'keydown', 'click', 'input', 'submit', 'blur'].map(name => ({ name, id }));
  return { id, tag, parent: -1, text: '', events,
    attrs: Object.entries(attrs).map(([name, value]) => ({ name, value })) };
}

function fixture(items) {
  const events = [];
  const session = {
    items, events,
    screen: () => session.items,
    focus: id => { events.push(['target', id]); return true; },
    dispatch: id => name => value => { events.push([name, id, value]); return false; },
    resize: () => () => false,
    close: () => {},
  };
  return session;
}

test('disabled roots never receive key, click, submit or edit events', async () => {
  for (const tag of ['button', 'input']) {
    const io = tty();
    const session = fixture([control(1, tag, { disabled: 'true' })]);
    const terminal = await attach(session, io);
    io.input.write('x\r \x1b');
    await terminal.done;
    assert.deepEqual(session.events.filter(([name]) => name !== 'target'), []);
    io.restored();
  }
});

test('a root outside the tab order only receives shortcuts', async () => {
  const io = tty();
  const session = fixture([control(5, 'stack')]);
  const terminal = await attach(session, io);
  io.input.write('\r\x1b');
  await terminal.done;
  assert.deepEqual(session.events.filter(([name]) => name !== 'target'),
    [['keydown', 5, 'Enter'], ['keydown', 5, 'Escape']]);
});

test('automatic focus dispatches once per selection and paints the committed response', async () => {
  const io = tty();
  const session = fixture([control(1, 'input'), control(2, 'input')]);
  const dispatch = session.dispatch;
  session.dispatch = id => name => value => {
    if (name === 'focus') session.items = [control(id, 'input', { value: 'ready' + id })];
    return dispatch(id)(name)(value);
  };
  const terminal = await attach(session, io);
  assert.match(io.writes.join(''), /ready1/);
  const before = io.writes.length;
  session.items = [control(2, 'input')];
  terminal.refresh();
  terminal.refresh();
  io.input.write('\x1b');
  await terminal.done;
  assert.deepEqual(session.events.filter(([name]) => name === 'focus'), [['focus', 1, ''], ['focus', 2, '']]);
  assert.deepEqual(io.writes.slice(before, -1), ['\x1b[1;8H2']);
  io.restored();
});

test('close during resize leaves the shell restoration as the final write', async () => {
  const io = tty();
  const session = fixture([]);
  session.resize = () => () => { queueMicrotask(() => terminal.close()); return true; };
  const terminal = await attach(session, io);
  io.output.emit('resize');
  await terminal.done;
  assert.ok(io.writes.at(-1).endsWith('\x1b[?1049l'));
  io.restored();
});

test('keydown disabling the target prevents default click on the previous frame', async () => {
  const io = tty();
  const session = fixture([control(1, 'button')]);
  const dispatch = session.dispatch;
  session.dispatch = id => name => value => {
    if (name === 'keydown') session.items = [control(id, 'button', { disabled: 'true' })];
    return dispatch(id)(name)(value);
  };
  const terminal = await attach(session, io);
  io.input.write('\r\x1b');
  await terminal.done;
  assert.deepEqual(session.events, [['target', 1], ['focus', 1, ''], ['keydown', 1, 'Enter'], ['target', -1]]);
  io.restored();
});
