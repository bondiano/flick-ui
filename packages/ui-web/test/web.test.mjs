import './dependencies.test.mjs';
import './list-edits.test.mjs';
import './auto-view.test.mjs';
import './order.test.mjs';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { runBrowser } from './driver.mjs';
import { checkLocal, checkGesture } from './local.mjs';
import { checkLayout } from './layout.mjs';
import { checkEditors } from './editors.mjs';
import { checkWidgets } from './widgets.mjs';
import * as Root from '../dist/Ui/Web/Root.js';
import { app } from '../dist/Ui/WebExample.js';
import { renderRoot, responseStream, streamRoot } from '../js/server.mjs';

const model = count => ({ ...app.init, count });
const injection = '</script><img src=x onerror=alert(1)>';

test('state is inert, precedes the markup and round trips through the derived codec', () => {
  const view = { ...app.init, query: injection };
  const [state, markup] = streamRoot(Root, app, 'alpha', view);
  assert.match(state, /^<script type="application\/json" data-ui-state="alpha">/);
  assert.equal(state.includes(injection), false);
  assert.equal(markup.includes(injection), false);
  assert.match(markup, /&lt;\/script&gt;/);
  const envelope = state.slice(state.indexOf('>') + 1, -9);
  assert.deepEqual(app.decode('alpha')(envelope).success, view);
  assert.throws(() => renderRoot(Root, app, '" onload="bad'), /Invalid root/);
});

test('cancelling after state does not evaluate the view or affect another request', () => {
  const first = streamRoot(Root, { ...app, view: assert.fail }, 'first', model(5));
  assert.match(first.next().value, /data-ui-state="first"/);
  first.return();
  assert.equal(first.next().done, true);
  assert.match(renderRoot(Root, app, 'second', model(9)), />9<button/);
});

const root = new URL('../', import.meta.url);

test('keyed editors keep drafts and selection across adoption and moves in Chromium',
  t => checkEditors(t, root));

test('local refs bind only a committed owner, key and target generation in Chromium',
  t => checkLocal(t, root));

test('local gestures cannot switch action during the same trusted click in Chromium',
  t => checkGesture(t, root));

test('typed widget resources follow committed keys, instances, visibility and disposal in Chromium',
  t => checkWidgets(t, root));

test('a function in the server model fails at derive and application use', async () => {
  const file = 'fixtures/InvalidModel.fl';
  const source = await readFile(new URL(file, root), 'utf8');
  await assert.rejects(promisify(execFile)('flick', [
    'check', '--offline', '--diagnostics', 'json', 'src/Ui/Web.fl', file,
  ], { cwd: root }), error => {
    const diagnostics = error.stderr.trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(diagnostics.map(({ path, code, range }) =>
      [path, code, source.slice(range.start, range.end)]), [
      [file, 'std/D001', 'Schema'],
      [file, 'FLICK-D001', 'Model.schema'],
    ]);
    assert.match(diagnostics[0].message, /Model\.callback/);
    return true;
  });
});

test('Chromium runs the compiled Flick application against real server markup', async t => {
  const { stdout: pageHtml } = await promisify(execFile)('flick', [
    'run', '--target', 'go', '--warnings-as-errors', '--offline', '--quiet',
  ], { cwd: new URL('fixtures/go/', root), timeout: 120000 });
  const [first, second, ...layouts] = pageHtml.trimEnd().split('\n');
  const goMarkup = [first, second].join('\n');
  const expected = renderRoot(Root, app, 'A', model(5)) + '\n' + renderRoot(Root, app, 'B', model(9));
  assert.equal(goMarkup, expected);
  await runBrowser(t, root, goMarkup);
  await checkLayout(t, root, layouts);
});

test('two requests load independent snapshots and close their own scopes', async () => {
  const events = [];
  const reader = (count, application) => responseStream(Root, application, 'same-id', async signal => {
    signal.addEventListener('abort', () => events.push(count));
    return model(count);
  }).getReader();
  const cancelled = reader(5, { ...app, view: assert.fail });
  const healthy = reader(9, app);
  const text = async output => new TextDecoder().decode((await output.read()).value);
  const [a, b] = await Promise.all([text(cancelled), text(healthy)]);
  assert.match(a, /data-ui-state="same-id"/);
  assert.notEqual(a, b);
  assert.deepEqual(events, []);
  await cancelled.cancel();
  await cancelled.cancel();
  assert.deepEqual(events, [5]);
  assert.equal(b + await text(healthy), renderRoot(Root, app, 'same-id', model(9)));
  assert.equal((await healthy.read()).done, true);
  assert.deepEqual(events, [5, 9]);
});

test('abort interrupts a pending load and late data never renders', async () => {
  const request = new AbortController();
  const started = Promise.withResolvers();
  const pending = Promise.withResolvers();
  let released = 0;
  let views = 0;
  const application = { ...app, view: state => { views++; return app.view(state); } };
  const stream = responseStream(Root, application, 'A', signal => {
    signal.addEventListener('abort', () => released++);
    started.resolve();
    return pending.promise;
  }, request.signal);
  const result = new Response(stream).text();
  await started.promise;
  request.abort(new Error('disconnected'));
  await assert.rejects(result, /disconnected/);
  assert.equal(released, 1);
  pending.resolve(model(7));
  await pending.promise;
  assert.equal(views, 0);
  assert.equal(released, 1);
});

test('failed and already aborted requests release resources and do not write HTML', async () => {
  let released = 0;
  const failed = responseStream(Root, app, 'A', signal => {
    signal.addEventListener('abort', () => released++);
    throw new Error('load failed');
  });
  await assert.rejects(new Response(failed).text(), /load failed/);
  assert.equal(released, 1);
  const aborted = AbortSignal.abort(new Error('closed'));
  const early = responseStream(Root, app, 'A', assert.fail, aborted);
  await assert.rejects(early.getReader().read(), /closed/);
});
