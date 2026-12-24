import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { runBrowser } from './driver.mjs';
import * as Root from '../dist/Ui/Web/Root.js';
import { app } from '../dist/Ui/WebExample.js';
import { renderRoot, streamRoot } from '../js/server.mjs';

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
  const goMarkup = pageHtml.trimEnd();
  assert.equal(goMarkup, renderRoot(Root, app, 'B', model(9)));
  await runBrowser(t, root, renderRoot(Root, app, 'A', model(5)) + goMarkup);
});
