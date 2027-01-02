import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { ordersHost } from './orders-host.mjs';
import { mcp, readJson } from './mcp.mjs';

// Each EventSource belongs to one mounted root. A response must carry the
// unpredictable request ID issued on that stream. Disconnection drops all
// pending requests, including wait_commands calls.
function connect(sessions, root, res, pair, ttl) {
  const session = randomUUID();
  const pending = new Map();
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
  res.write(': connected\n\n');
  sessions.set(session, {
    root, pair,
    call(name, args) {
      const id = randomUUID();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => finish({ error: 'Page timed out' }), (args.timeout ?? 5000) + 3000);
        function finish({ error, data }) {
          pending.delete(id);
          clearTimeout(timer);
          if (error) reject(new Error(error));
          else resolve(data);
        }
        pending.set(id, finish);
        res.write('data: ' + JSON.stringify({ session, id, name, args }) + '\n\n');
      });
    },
    reply(reply) { pending.get(reply.id)?.(reply); },
  });
  const expire = pair && setTimeout(() => {
    sessions.delete(session);
    res.end('event: expired\ndata: {}\n\n');
  }, ttl);
  res.on('close', () => {
    clearTimeout(expire);
    sessions.delete(session);
    for (const finish of pending.values()) finish({ error: 'Page disconnected' });
  });
}

const assets = {
  runtime: 'node_modules/@flick-lang/runtime/dist/',
  dist: 'dist/',
  kit: '../../packages/ui-kit/dist/',
  web: '../../packages/ui-web/js/',
  public: 'public/',
};

// Bare imports and the runtime's relative imports must resolve to the same
// URL. Loading fiber and handle twice splits the service registry.
const runtimeFiles = await readdir(new URL(assets.runtime, import.meta.url), { recursive: true });
const imports = Object.fromEntries(runtimeFiles
  .filter(file => /^(core|rt)\/[\w/.-]+\.js$/.test(file))
  .map(file => ['@flick-lang/runtime/' + file.slice(0, -3), '/runtime/' + file]));

async function serveFile(path, res, dist, preview) {
  if (path === '/') path = '/public/index.html';
  if (path === '/kit') path = '/public/kit.html';
  const [, dir, file] = path.match(/^\/(\w+)\/([\w./-]+)$/) ?? [];
  if (!Object.hasOwn(assets, dir) || file.startsWith('/') || file.includes('..')) return res.writeHead(404).end();
  const target = /\.(m?js|html|css)$/.test(file) ? file : file + '.js';
  const type = target.endsWith('.html') ? 'text/html' : target.endsWith('.css') ? 'text/css' : 'text/javascript';
  const base = dir === 'dist' ? dist : new URL(assets[dir], import.meta.url);
  let body = await readFile(new URL(target, base));
  if (type === 'text/html') body = body.toString().replace('<!-- imports -->', JSON.stringify({ imports }))
    .replace('<!-- preview -->', preview ? '<a href="/preview">Preview ↗</a>' : '');
  res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' }).end(body);
}

export async function listen({ builds, port = 0, allowDispatch = false, allowFaults = false,
  sessionTTL = 15 * 60 * 1000, dist = new URL(assets.dist, import.meta.url) } = {}) {
  const sessions = new Map();
  const server = createServer((req, res) => {
    const host = '127.0.0.1:' + server.address().port;
    const origin = 'http://' + host;
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Cache-Control', 'no-store');
    if (req.headers.host !== host || ('origin' in req.headers && req.headers.origin !== origin)) {
      return res.writeHead(403).end();
    }
    async function route() {
      const url = new URL(req.url, origin);
      if (builds?.route(req, res, url)) return;
      if (builds && url.pathname === '/preview') return serveFile('/public/preview.html', res, dist);
      if (url.pathname === '/mcp') return mcp(req, res, sessions, allowDispatch, allowFaults);
      if (req.method === 'POST' && url.pathname === '/reply' && req.headers.origin === origin) {
        const reply = await readJson(req);
        sessions.get(reply.session)?.reply(reply);
        return res.writeHead(204).end();
      }
      if (await orders(req, res, url)) return;
      if (req.method !== 'GET') return res.writeHead(405).end();
      if (url.pathname === '/events') {
        if (req.headers['sec-fetch-site'] !== 'same-origin') return res.writeHead(403).end();
        const root = url.searchParams.get('root');
        const pair = url.searchParams.get('pair');
        if (root?.startsWith('orders-') && !/^[a-f0-9]{64}$/.test(pair)) return res.writeHead(403).end();
        return connect(sessions, root, res, pair, sessionTTL);
      }
      return serveFile(url.pathname, res, dist, builds);
    }
    route().catch(error => res.writeHead(error.code === 'ENOENT' ? 404 : 400).end());
  });
  const orders = ordersHost(server, { allowFaults });
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
  return server;
}
