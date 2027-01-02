import { createHash, randomUUID } from 'node:crypto';
import { posix } from 'node:path';

function hash(text) {
  return createHash('sha256').update(text).digest('hex');
}

// Flick 0.5 emits one top-level export per declaration. Only a separate
// view declaration can be replaced without changing this fingerprint.
// Unrecognised modules and helpers conservatively invalidate their users.
export function contracts(files, entry) {
  const graph = new Map();
  const sections = { schema: [], commands: [], behavior: [] };
  const behavioralViews = new Set();
  function visit(path) {
    if (graph.has(path)) return;
    const code = files.get(path);
    if (!code) throw new Error('Missing compiled module ' + path);
    const parts = code.replace(/^\/\/# sourceMappingURL=.*/gm, '').split(/(?=^export const )/m);
    graph.set(path, parts);
    const body = parts.filter(part => !part.startsWith('export const view = ')).join('')
      .replaceAll(/\bview:\s*view\b/g, '');
    if (/(?<!\.)\bview\b/.test(body)) behavioralViews.add(path);
    for (const [, alias, ref] of code.matchAll(/^import (?:\* as ([\w$]+)|.+?) from "(\.[^"]+)";/gm)) {
      const dependency = posix.join(posix.dirname(path), ref);
      // A call to an imported view from a helper or update can affect
      // behavior. Only exempt a direct call inside another view.
      if (!alias || body.includes(alias + '.view') || body.includes(alias + '.program.view')) {
        behavioralViews.add(dependency);
      }
      visit(dependency);
    }
  }
  visit(entry);
  for (const [path, parts] of graph) {
    for (const part of parts) {
      const name = /^export const ([\w$]+) = /.exec(part)?.[1];
      if (name === 'view' && !behavioralViews.has(path)) {
        const keys = [...part.matchAll(/\.keyed\(\s*("(?:\\.|[^"\\])*")\s*\)/g)];
        if (keys.length === (part.match(/\.keyed\b/g) ?? []).length) {
          sections.behavior.push(path, ...keys.map(match => match[1]));
          continue;
        }
      }
      const key = name?.endsWith('$schema') || /_tag: "[^"]+#\w+"/.test(part)
        ? 'schema' : path.endsWith('Requests.js') || name === 'policy' ? 'commands' : 'behavior';
      sections[key].push(path, part.trim());
    }
  }
  return Object.fromEntries(Object.entries(sections).map(([key, data]) => [key, hash(JSON.stringify(data))]));
}

export function generations() {
  const versions = new Map();
  const clients = new Map();
  let current;
  let latest;
  let requested = 0;
  let diagnostic = '';
  function collect() {
    const held = new Set([current, ...Array.from(clients.values(), client => client.active)]);
    for (const client of clients.values()) for (const id of client.pending.keys()) held.add(id);
    for (const key of versions.keys()) if (!held.has(key)) versions.delete(key);
  }
  function notify(client) {
    client.res.write('data: ' + JSON.stringify({ ...latest, token: client.token, diagnostic }) + '\n\n');
  }
  function announce() { clients.forEach(notify); }
  function publish(entries) {
    const version = ++requested;
    const files = new Map();
    const previous = versions.get(current);
    for (const [name, body] of entries) {
      files.set(name, body === previous?.get(name) ? previous.get(name) : body);
    }
    const profiles = {};
    for (const name of ['Counter', 'Preview', 'Note']) profiles[name] = contracts(files, name + '.js');
    current = version;
    latest = { version, profiles };
    diagnostic = '';
    versions.set(version, files);
    collect();
    announce();
  }
  function fail(message) {
    requested++;
    diagnostic = message.slice(0, 8000);
    announce();
  }
  function route(req, res, url) {
    const path = url.pathname;
    if (path === '/preview/changes' && req.method === 'GET') {
      if (req.headers['sec-fetch-site'] !== 'same-origin') return res.writeHead(403).end();
      const token = randomUUID();
      const client = { res, token, active: current, pending: new Map() };
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      clients.set(token, client);
      notify(client);
      res.on('close', () => { clients.delete(token); collect(); });
      return true;
    }
    if (['/preview/retain', '/preview/accept', '/preview/release'].includes(path) && req.method === 'POST') {
      const client = clients.get(url.searchParams.get('token'));
      const id = Number(url.searchParams.get('version'));
      if (!client || req.headers['sec-fetch-site'] !== 'same-origin') return res.writeHead(403).end();
      const count = client.pending.get(id) ?? 0;
      if (path === '/preview/retain') {
        if (id !== current) return res.writeHead(202).end();
        client.pending.set(id, count + 1);
      } else {
        if (!count) return res.writeHead(409).end();
        if (count === 1) client.pending.delete(id);
        else client.pending.set(id, count - 1);
        if (path === '/preview/accept' && id > (client.active ?? 0)) client.active = id;
        collect();
      }
      return res.writeHead(204).end();
    }
    const match = /^\/(dist|build\/(\d+))\/([\w./-]+)$/.exec(path);
    if (!match || req.method !== 'GET') return false;
    const file = match[3].endsWith('.js') ? match[3] : match[3] + '.js';
    const code = versions.get(Number(match[2] ?? current))?.get(file);
    if (code === undefined) return res.writeHead(404).end();
    return res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }).end(code);
  }
  return { publish, fail, route,
    asset(type) { clients.forEach(({ res }) => res.write('event: ' + type + '\ndata: update\n\n')); },
    close() { clients.forEach(({ res }) => res.end()); versions.clear(); } };
}
