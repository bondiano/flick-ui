// A laboratory page owns a short-lived Orders process with a clean ledger.
// It cannot target an application address, inherit credentials or read a
// second page's journal. Only the development server imports this file.
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { request } from 'node:http';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const workspace = new URL('../../', import.meta.url);
const orders = new URL('packages/ui-web/examples/orders/', workspace);
const assets = new URL('dist/modules/', orders);
const pages = new Map([['/orders.html', 'live.html'], ['/orders-http.html', 'index.html']]);
const api = /^\/(?:orders\/(?:live\/access|search|[0-9]+\/(?:ship|receipt))|api\/orders\/(?:received|reorder))$/;
const resource = /^\/(?:style\.css|(?:live(?:-connection|-protocol|-region|-lifecycle)?|widgets|client|invoice|_flick\/ui-list-edits)\.mjs|(?:Ui|Std|Orders|_flick)\/[\w/.-]+\.js)$/;
const lifetime = 15 * 60 * 1000;

function startPeer(key, peers, allowFaults) {
  const child = spawn(fileURLToPath(new URL('host/dist/flick-main', orders)), [], {
    cwd: fileURLToPath(workspace), stdio: ['ignore', 'pipe', 'pipe'],
    env: { FLICK_ORDERS_TRACE: '1', FLICK_ORDERS_FIXTURES: allowFaults ? '1' : '0' },
  });
  const ready = Promise.withResolvers();
  const sockets = new Set();
  const journal = { events: [], dropped: 0 };
  const timer = setTimeout(close, lifetime);
  const timeout = setTimeout(close, 8000);
  const peer = { close, journal, sockets, ready: ready.promise };
  peers.set(key, peer);
  function close() {
    if (!peers.delete(key)) return;
    clearTimeout(timer);
    clearTimeout(timeout);
    for (const socket of sockets) socket.destroy();
    journal.events.length = 0;
    child.kill();
    ready.reject(new Error('Orders host unavailable'));
  }
  child.once('error', close);
  child.once('exit', close);
  createInterface({ input: child.stdout }).once('line', line => {
    if (!/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(line)) return close();
    clearTimeout(timeout);
    peer.origin = line;
    ready.resolve();
  });
  createInterface({ input: child.stderr }).on('line', line => {
    // Drop diagnostic text, panic output and unrecognized records.
    if (!peers.has(key)) return;
    try {
      const batch = JSON.parse(line);
      if (!Array.isArray(batch.events) || !Number.isSafeInteger(batch.dropped)) return;
      journal.events.push(...batch.events);
      journal.dropped += batch.dropped;
      if (journal.events.length > 512) {
        journal.dropped += journal.events.length - 512;
        journal.events.splice(0, journal.events.length - 512);
      }
    } catch { /* stderr is not an API for arbitrary process output */ }
  });
  return peer;
}

function forward(req, res, peer, path) {
  const headers = { origin: peer.origin };
  for (const name of ['x-orders-demo', 'x-orders-version', 'x-orders-operation', 'x-orders-trace', 'content-type']) {
    if (req.headers[name]) headers[name] = req.headers[name];
  }
  const proxy = request(peer.origin + path, { method: 'POST', headers }, reply => {
    res.writeHead(reply.statusCode, reply.headers);
    reply.pipe(res);
  });
  proxy.on('error', () => {
    if (!res.headersSent) res.writeHead(502);
    res.end();
  });
  res.once('close', () => proxy.destroy());
  req.pipe(proxy);
}

// The upgrade is restricted to the same loopback origin, one local backend
// and one path. The browser never supplies a proxy destination or Host header.
function upgrade(server, peers, req, client, head) {
  const host = '127.0.0.1:' + server.address().port;
  const token = req.url.match(/^\/orders\/live\?peer=([\da-f-]{36})$/)?.[1];
  const peer = peers.get(token);
  if (!peer?.origin || req.headers.host !== host || req.headers.origin !== 'http://' + host ||
      req.method !== 'GET' || req.headers.upgrade?.toLowerCase() !== 'websocket' ||
      !req.headers['sec-websocket-key']) return client.destroy();
  const proxy = request(peer.origin + '/orders/live', {
    headers: {
      origin: peer.origin, connection: 'Upgrade', upgrade: 'websocket',
      'sec-websocket-version': '13', 'sec-websocket-key': req.headers['sec-websocket-key'],
    },
  });
  peer.sockets.add(client);
  client.once('close', () => {
    peer.sockets.delete(client);
    proxy.destroy();
  });
  client.on('error', () => client.destroy());
  proxy.on('error', () => client.destroy());
  proxy.on('response', reply => { reply.resume(); client.destroy(); });
  proxy.on('upgrade', (reply, remote, buffer) => {
    if (client.destroyed) return remote.destroy();
    const accept = reply.headers['sec-websocket-accept'];
    client.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n' +
      'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n');
    if (buffer.length) client.write(buffer);
    if (head.length) remote.write(head);
    client.once('close', () => remote.destroy());
    remote.on('error', () => client.destroy());
    remote.once('close', () => client.destroy());
    client.pipe(remote).pipe(client);
  });
  proxy.end();
}

export function ordersHost(server, { allowFaults = false } = {}) {
  const peers = new Map();
  const shutdown = () => { for (const peer of peers.values()) peer.close(); };
  const stop = () => {
    shutdown();
    process.exit(0);
  };
  function bind() {
    process.once('exit', shutdown);
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  }
  server.once('close', () => {
    shutdown();
    process.off('exit', shutdown);
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  });
  server.on('upgrade', (req, socket, head) => upgrade(server, peers, req, socket, head));
  let bound = false;
  return async (req, res, url) => {
    const path = url.pathname;
    const finish = (status, body, type = 'text/plain') => {
      res.writeHead(status, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer' }).end(body);
      return true;
    };
    if (req.method === 'GET' && pages.has(path)) {
      if (req.headers['sec-fetch-site'] === 'cross-site') return finish(403);
      const html = await readFile(new URL(pages.get(path), assets), 'utf8');
      if (res.destroyed) return true;
      // Registration is synchronous after the final await. Simultaneous GETs
      // must not all observe the same free slot.
      if (peers.size >= 8) return finish(429, 'Close an Orders lab first.');
      if (!bound) { bind(); bound = true; }
      const key = randomUUID();
      const peer = startPeer(key, peers, allowFaults);
      res.once('close', () => { if (!res.writableFinished) peer.close(); });
      try { await peer.ready; } catch { return finish(503, 'Run just orders-build first.'); }
      const boot = '<meta name="flick-peer" content="' + key + '">' +
        '<meta name="flick-faults" content="' + (allowFaults ? 'on' : 'off') + '">' +
        '<script type="module" src="/__orders/bridge.mjs"></script>' +
        '<script type="module" src="/public/orders-inspector.mjs"></script>';
      return finish(200, html.replace('<script type="module"', boot + '<script type="module"')
        .replace('href="/live.html"', 'href="/orders.html"'), 'text/html');
    }
    if (req.method === 'GET' && path === '/__orders/bridge.mjs') {
      return finish(200, await readFile(new URL('orders-bridge.mjs', import.meta.url)), 'text/javascript');
    }
    if (req.method === 'GET' && resource.test(path) && !path.includes('..')) {
      const file = await readFile(new URL(path.slice(1), assets));
      return finish(200, file, path.endsWith('.css') ? 'text/css' : 'text/javascript');
    }
    if (!api.test(path) && path !== '/__orders/journal' && path !== '/__orders/close') return false;
    const peer = peers.get(req.headers['x-flick-peer']);
    if (!peer?.origin) return finish(403);
    if (path === '/__orders/journal' && req.method === 'GET') {
      return finish(200, JSON.stringify(peer.journal), 'application/json');
    }
    if (req.method !== 'POST' || req.headers.origin !== 'http://' + req.headers.host) return finish(403);
    if (path === '/__orders/close') { peer.close(); return finish(204); }
    if (!api.test(path) || (!allowFaults && path === '/api/orders/reorder')) return finish(403);
    forward(req, res, peer, path);
    return true;
  };
}
