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
