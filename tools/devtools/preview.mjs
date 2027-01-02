// The supervisor survives the compiler's stop/start cycle. No source watcher
// here: flick dev owns dependency tracking and the incremental module cache.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { watch } from 'node:fs';
import { listen } from './server.mjs';
import { generations } from './generations.mjs';

export async function preview({ project = fileURLToPath(new URL('.', import.meta.url)),
  port = Number(process.env.FLICK_UI_PORT ?? 4174), allowDispatch = false } = {}) {
  const builds = generations();
  const server = await listen({ port, allowDispatch, builds });
  const url = 'http://127.0.0.1:' + server.address().port;
  const child = spawn('flick', ['dev', '--project', project, '--offline', '--diagnostics', 'json'], {
    env: { ...process.env, FLICK_UI_PREVIEW: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const done = once(child, 'close');
  const css = watch(new URL('public/', import.meta.url), (_, name) => {
    if (name === 'preview.css') builds.asset('style');
    if (name === 'preview-widget.mjs') builds.asset('widget');
  });
  let closed = false;
  const diagnostics = [];
  createInterface({ input: child.stderr }).on('line', line => {
    let issue;
    try { issue = JSON.parse(line); } catch { /* ordinary progress */ }
    if (issue?.code) {
      const point = issue.range?.start;
      diagnostics.push([issue.path, point?.line ?? point, issue.code, issue.message].join(' '));
      builds.fail(diagnostics.slice(-5).join('\n'));
    } else if (line.includes('build failed') && !diagnostics.length) builds.fail(line);
    if (diagnostics.length > 5) diagnostics.shift();
    process.stderr.write(line + '\n');
  });
  createInterface({ input: child.stdout }).on('line', line => {
    if (!line.startsWith('UI_BUILD ')) return;
    diagnostics.length = 0;
    try {
      builds.publish(JSON.parse(line.slice(9)));
      console.log('Flick preview ' + url + '/preview');
    } catch (error) { builds.fail(error.message); }
  });
  const close = async () => {
    if (closed) return done;
    closed = true;
    css.close();
    builds.close();
    server.close();
    server.closeAllConnections();
    if (child.exitCode === null && !child.signalCode) child.kill('SIGINT');
    return done;
  };
  done.then(close, () => { close().catch(() => {}); });
  return { url, close, done };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const app = await preview({ allowDispatch: process.argv.includes('--allow-dispatch') });
  console.log('DevTools ' + app.url + '/ · stories ' + app.url + '/preview');
  process.once('SIGINT', app.close);
  process.once('SIGTERM', app.close);
  const [code] = await app.done;
  process.exitCode = code ?? 0;
}
