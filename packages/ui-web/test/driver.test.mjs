import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import * as scheduler from '../../ui-core/dist/Ui/Command.js';
import { Concurrent, Exhaust, Latest, Queue } from '../../ui-core/dist/Ui/Core.js';
import { createDriver } from '../js/driver.mjs';

function fixture(policy, options = {}) {
  const calls = [];
  const events = [];
  const results = [];
  const errors = [];
  const driver = createDriver({
    scheduler, describe: () => ['load', policy],
    execute(command, signal, run) {
      const task = Promise.withResolvers();
      calls.push({ command, signal, run, ...task });
      return task.promise;
    },
    resolve: (value, run) => results.push([run.id, value]),
    reject: (error, run) => results.push([run.id, error.message]),
    observe: event => events.push(event),
    onError: error => errors.push(error),
    ...options,
  });
  return { ...driver, calls, events, results, errors };
}

test('Latest aborts and joins before starting the newest request, while other lanes run', async () => {
  const d = fixture(Latest, { describe: cmd => cmd === 'ship' ? ['ship', Exhaust] : ['load', Latest] });
  d.submit('private search');
  d.submit('obsolete');
  d.submit('latest');
  d.submit('ship');
  assert.equal(d.calls[0].signal.aborted, true);
  assert.deepEqual(d.calls.map(c => c.command), ['private search', 'ship']);
  d.calls[0].resolve('stale result');
  await setImmediate();
  assert.equal(d.calls[2].command, 'latest');
  d.calls[2].resolve('current');
  d.calls[1].resolve('shipped');
  await d.idle();
  assert.deepEqual(d.results, [[2, 'current'], [3, 'shipped']]);
  assert.deepEqual(d.events.filter(e => e.type === 'stale').map(e => e.runId), [0]);
  assert.equal(JSON.stringify(d.events).includes('private search'), false);
  assert.ok(d.events.findIndex(e => e.type === 'joined' && e.runId === 0)
    < d.events.findIndex(e => e.type === 'started' && e.runId === 2));
  assert.deepEqual(d.errors, []);
});

test('Exhaust ignores a duplicate until the first task settles, even with synchronous reentry', async () => {
  const calls = [];
  const d = fixture(Exhaust, {
    execute(command) {
      calls.push(command);
      if (command === 'first') {
        d.submit('duplicate');
        throw new Error('failed to start');
      }
      return 'done';
    },
    reject(error, run) {
      calls.push([error.message, run.request.value]);
      d.submit('retry');
    },
  });
  d.submit('first');
  await d.idle();
  assert.deepEqual(calls, ['first', ['failed to start', 'first'], 'retry']);
  assert.deepEqual(d.results, [[1, 'done']]);
  assert.deepEqual(d.events.filter(e => e.type === 'ignored').map(e => e.requestId), [1]);
  assert.deepEqual(d.errors, []);
});

test('Queue preserves request identity, reports overflow and waits for the completion commit', async () => {
  const order = [];
  const d = fixture(Queue(1), {
    observe(event) {
      if (['started', 'queued', 'overflow'].includes(event.type)) {
        order.push([event.type, event.requestId, event.runId]);
      }
    },
    reject(error, run) {
      order.push([error.message, run.requestId, run.id]);
      d.submit('third');
    },
  });
  d.submit('first');
  d.submit('second');
  d.submit('full');
  d.calls[0].reject(new Error('offline'));
  await setImmediate();
  d.calls[1].resolve('second');
  await setImmediate();
  d.calls[2].resolve('third');
  await d.idle();
  assert.deepEqual(order, [
    ['started', 0, 0], ['queued', 1, undefined], ['overflow', 2, undefined],
    ['offline', 0, 0], ['started', 1, 1], ['queued', 3, undefined], ['started', 3, 2],
  ]);
  assert.deepEqual(d.results, [[1, 'second'], [2, 'third']]);
  assert.deepEqual(d.errors, []);
});

test('Concurrent bounds are owner-local and close waits for aborted tasks without delivering them', async () => {
  const old = fixture(Concurrent(2));
  const current = fixture(Concurrent(2));
  old.submit('first');
  old.submit('second');
  old.submit('full');
  current.submit('new');
  assert.equal(old.calls.length, 2);
  assert.equal(old.events.at(-1).type, 'overflow');
  let closed = false;
  const closing = old.close().then(() => { closed = true; });
  old.submit('late');
  assert.equal(old.calls.length, 2);
  assert.equal(current.calls[0].signal.aborted, false);
  current.calls[0].resolve('live');
  old.calls[0].resolve('stale');
  await current.idle();
  assert.equal(closed, false);
  for (const call of old.calls) assert.equal(call.signal.aborted, true);
  old.calls[1].reject(old.calls[1].signal.reason);
  await Promise.all([closing, old.close()]);
  assert.deepEqual(old.results, []);
  assert.deepEqual(current.results, [[0, 'live']]);
  assert.equal(old.events.filter(e => e.type === 'joined').length, 2);
  assert.deepEqual(old.errors, []);
});

test('closing in a result callback prevents a promoted worker from acquiring resources', async () => {
  const d = fixture(Queue(1), { resolve: () => { d.close(); } });
  d.submit('first');
  d.submit('queued');
  d.calls[0].resolve('ok');
  await d.idle();
  assert.equal(d.calls.length, 1);
  assert.deepEqual(d.errors, []);
});

test('closing during start notification fences the service before acquisition', async () => {
  const events = [];
  let writes = 0;
  const d = fixture(Exhaust, {
    execute() { writes++; },
    observe({ type, runId }) {
      events.push([type, runId]);
      if (type === 'started') d.close();
    },
  });
  d.submit('ship');
  await d.close();
  assert.equal(writes, 0);
  assert.deepEqual(events, [
    ['requested', undefined], ['admitted', 0], ['started', 0],
    ['interrupted', 0], ['joined', 0],
  ]);
  assert.deepEqual(d.results, []);
  assert.deepEqual(d.errors, []);
});

test('a failure during cleanup reaches the supervisor but never the new result handler', async () => {
  const d = fixture(Latest);
  d.submit('first');
  d.submit('replacement');
  const failure = new Error('release failed');
  d.calls[0].reject(failure);
  await setImmediate();
  assert.deepEqual(d.errors, [failure]);
  assert.equal(d.events.filter(e => e.type === 'cleanup-failed').length, 1);
  d.calls[1].resolve('current');
  await d.idle();
  assert.deepEqual(d.results, [[1, 'current']]);
});

test('a stuck worker fences its owner at the cleanup deadline and cannot complete late', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const d = fixture(Latest, { joinTimeoutMs: 100 });
  d.submit('blocked');
  d.submit('replacement');
  t.mock.timers.tick(100);
  await d.idle();
  d.calls[0].resolve('late');
  await setImmediate();
  d.submit('closed');
  assert.equal(d.calls.length, 1);
  assert.equal(d.errors.length, 1);
  assert.match(d.errors[0].message, /cleanup timed out/);
  assert.deepEqual(d.results, []);
});

test('a late worker holds its provider after the deadline until actual cleanup', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sequence = [];
  const d = fixture(Queue(1), {
    joinTimeoutMs: 40,
    release: () => sequence.push('provider released'),
  });
  d.submit('private');
  d.submit('queued');
  const first = d.close();
  const second = d.close();
  assert.equal(d.calls[0].signal.aborted, true);
  assert.deepEqual(d.stats(), { closed: true, workers: 1, joining: 1, quarantined: 0 });
  t.mock.timers.tick(40);
  await Promise.all([first, second]);
  assert.deepEqual(d.stats(), { closed: true, workers: 0, joining: 0, quarantined: 1 });
  assert.deepEqual(sequence, []);
  assert.deepEqual(d.events.filter(e => e.type === 'discarded').map(e => e.requestId), [1]);
  assert.equal(d.errors.length, 1);
  sequence.push('worker cleaned up');
  d.calls[0].resolve('late');
  await setImmediate();
  await d.close();
  assert.deepEqual(sequence, ['worker cleaned up', 'provider released']);
  assert.deepEqual(d.stats(), { closed: true, workers: 0, joining: 0, quarantined: 0 });
  assert.deepEqual(d.events.map(e => e.type), [
    'requested', 'admitted', 'started', 'requested', 'queued', 'discarded',
    'interrupted', 'timeout', 'stale', 'joined',
  ]);
  assert.equal(d.calls.length, 1);
  assert.deepEqual(d.results, []);
});

test('two blocked concurrent workers require two cleanup confirmations', async () => {
  const d = fixture(Concurrent(2));
  d.submit('first');
  d.submit('second');
  const done = d.close();
  assert.equal(d.stats().joining, 2);
  d.calls[0].reject(d.calls[0].signal.reason);
  await setImmediate();
  assert.equal(d.stats().joining, 1);
  d.calls[1].resolve(null);
  await done;
  assert.equal(d.stats().joining, 0);
  assert.deepEqual(d.results, []);
});
