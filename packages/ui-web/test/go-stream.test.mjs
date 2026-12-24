import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { get } from 'node:http';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { promisify } from 'node:util';
import * as Root from '../dist/Ui/Web/Root.js';
import { app } from '../dist/Ui/WebExample.js';
import { renderRoot } from '../js/server.mjs';

const cwd = new URL('../fixtures/go-stream/', import.meta.url);

async function disconnect(address) {
  const request = get(address, { agent: false });
  try {
    const [response] = await once(request, 'response');
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['content-type'], 'text/html; charset=utf-8');
    const expected = renderRoot(Root, app, 'live', { ...app.init, count: 7, query: 'a < b' });
    assert.match(expected, /data-ui-state="live".*data-ui-root="live".*>7<button/);
    assert.match(expected, /a &lt; b/);
    let html = '';
    // TCP may coalesce the state and the replayed markup, or split either.
    for await (const chunk of response.setEncoding('utf8')) {
      html += chunk;
      if (html.length < expected.length) continue;
      assert.equal(html, expected);
      assert.equal(response.complete, false);
      response.destroy();
      return;
    }
    assert.fail('The server closed the subscription before the client disconnected');
  } finally {
    request.destroy();
  }
}

test('disconnecting a Go HTTP response releases its live SSR subscription once', async t => {
  await promisify(execFile)('flick', [
    'build', '--target', 'go', '--warnings-as-errors', '--offline', '--quiet',
  ], { cwd, timeout: 120000 });
  const server = spawn('./dist/flick-main', [], { cwd, timeout: 15000 });
  t.after(() => server.kill());
  let errors = '';
  server.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk; });
  const exited = once(server, 'close');
  const lines = createInterface({ input: server.stdout });
  const events = [];
  for await (const line of lines) {
    if (events.length === 0) {
      assert.match(line, /^http:\/\/127\.0\.0\.1:\d+$/);
      await disconnect(line);
    }
    events.push(line);
  }
  assert.deepEqual(await exited, [0, null], errors || 'Go server did not exit cleanly');
  assert.deepEqual(events.slice(1), ['released', 'unsubscribed']);
});
