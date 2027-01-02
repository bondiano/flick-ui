import { createTrace } from '/web/trace.mjs';
import * as Life from '/Ui/Lifecycle.js';
import * as Filters from '/Orders/Filters.js';
import * as Requests from '/Orders/Requests.js';
import * as Client from '/Orders/Client.js';
import * as Page from '/Orders/LivePage.js';
import * as Contract from '/Orders/Contract.js';
import { mapping, recording, verify } from './orders-fixture.mjs';
import { connect } from './panel.mjs';
import { ordersBook } from './orders-book.mjs';
import { laboratory } from './orders-peer.mjs';
import { inspector } from './orders-panel.mjs';

const live = document.body.classList.contains('live');
const meta = document.querySelector('meta[name=flick-peer]');
const token = meta.content;
meta.remove();
const enabled = document.querySelector('meta[name=flick-faults]').content === 'on';
const lifetime = new AbortController();
const { signal } = lifetime;
const { openSocket, fault } = laboratory(token, enabled, live, signal);
const lines = JSON.parse(document.querySelector('#lines').textContent);
const root = live ? 'OrdersPage' : 'OrdersClient';
const table = { path: root + '/OrdersTable[main]', owner: 'shared', module: 'Orders.TableView',
  server: live ? { module: 'Orders.LiveServer', line: lines.server } : undefined };
const sources = {
  ...Object.fromEntries(Filters.ui_sources.map(({ tag, line }) => [tag, {
    module: 'Orders.Filters', path: root + '/Filters', line: lines.Filters + line, binding: tag === 'DraftChanged' ? 'bind = draft' : 'on ' + tag,
    message: tag, owner: 'browser', generation: 1,
  }])),
  table: { ...table, line: lines.table, binding: 'row' },
  Ship: { ...table, line: lines.Ship, binding: 'on_click → Ship' },
  widget: { module: 'Orders.Summary', path: root + '/Summary/progress', line: lines.widget, binding: 'counts', owner: 'browser' },
};
const pair = crypto.randomUUID();
const runtime = { Life, Filters, Requests, Client, Page, Contract, sources: mapping({ Filters, Requests, lines }, live) };
const tape = recording(live, runtime.sources);
function preview(entry) {
  const fixture = tape.preview(entry);
  verify(fixture, runtime);
  return fixture;
}
const book = ordersBook({ live, sources, preview, notify: () => panel.render(), fault });
const aliases = new WeakMap();
let previous = new Map(), next = 0, last;
const host = () => document.querySelector(live ? '[data-server]' : '#orders');
const rows = () => [...host()?.querySelectorAll('tbody tr') ?? []];
const panel = inspector({ book, live, pair, enabled, sources, signal, aliases, rows });
const mutations = new MutationObserver(() => {});

function project(frame, { mode, phase }) {
  const trace = observer.current;
  if (!trace || signal.aborted) return;
  const { revision, generation, props, present } = frame;
  const region = host();
  const elements = rows();
  const changes = mutations.takeRecords();
  const touched = element => changes.some(change => element.contains(change.target));
  const diff = [];
  // A new server can start at generation 1 again. Never export its epoch.
  const restarted = !!last && phase === 'Mounted';
  if (restarted || last?.generation !== generation) { previous.clear(); last = undefined; }
  const current = new Map();
  if (present) {
    for (const [index, node] of elements.entries()) {
      const row = frame.rows[index];
      const id = row.id;
      const before = previous.get(id);
      const key = before?.key ?? 'row-' + ++next;
      const same = aliases.get(node) === key;
      aliases.set(node, key);
      const status = ['ready', 'pending', 'shipped'].includes(row.status) ? row.status : 'unknown';
      const kind = !before ? 'insert' : !same ? 'replace' : touched(node) ? 'update'
        : before.index !== index ? 'move' : 'skip';
      diff.push({ key, kind, from: before?.index, to: index, status });
      current.set(id, { key, index, status });
    }
    for (const [id, row] of previous) {
      if (!current.has(id)) diff.push({ key: row.key, kind: 'remove', from: row.index });
    }
    previous = current;
  }
  const header = region.querySelector('thead');
  const headerState = header && aliases.get(header) === 'header' && !touched(header) ? 'retained' : 'rendered';
  if (header) aliases.set(header, 'header');
  mutations.observe(region, { subtree: true, childList: true, characterData: true, attributes: true });
  const { total, shipped } = props.counts;
  const state = {
    generation, revision, props: { total, shipped, locked: props.locked, unknown: props.unknown, page: props.page,
      can_receive: props.can_receive },
    rows: [...previous.values()].map(({ key, status }) => ({ key, status })),
  };
  const changed = Object.keys(state.props).filter(key => state.props[key] !== last?.props[key]);
  tape.projection(frame);
  book.projection(trace, state, { mode, header: headerState, rows: diff, changed }, !!props.settled, restarted);
  last = state;
}

let timer, pending, again, disconnect;
async function sync() {
  if (pending) { again = true; return; }
  pending = true;
  try {
    const response = await fetch('/__orders/journal', { headers: { 'X-Flick-Peer': token }, signal });
    if (response.status === 403) return close();
    if (response.ok) book.journal(await response.json());
  } catch { /* Missing server evidence is explicit in the inspector. */ }
  finally {
    pending = false;
    if (again && !signal.aborted) { again = false; sync(); }
  }
}

const observer = globalThis.ordersTrace = createTrace({
  sink(batch) {
    if (batch.some(e => e.stage === 'closed')) return close();
    tape.observe(batch);
    book.append(batch);
    if (batch.some(e => ['send', 'receive', 'lost', 'unknown', 'projection', 'failed'].includes(e.stage))) {
      sync();
      clearTimeout(timer);
      timer = setTimeout(sync, 350);
    }
  },
});
observer.sampleScreen = sample => { if (!signal.aborted) tape.screen(sample); };
observer.capture = input => { if (!signal.aborted) tape.capture(observer.current, input); };
observer.openSocket = openSocket;
observer.commitProjection = project;
observer.revoked = close;

function close() {
  if (signal.aborted) return;
  lifetime.abort();
  clearTimeout(timer);
  disconnect?.();
  mutations.disconnect();
  previous.clear();
  last = undefined;
  observer.close();
  tape.clear();
  book.close();
  panel.close();
}
window.addEventListener('pagehide', event => { if (!event.persisted) close(); }, { signal });
crypto.subtle.digest('SHA-256', new TextEncoder().encode(pair)).then(bytes => {
  if (signal.aborted) return;
  const digest = [...new Uint8Array(bytes)].map(n => n.toString(16).padStart(2, '0')).join('');
  disconnect = connect(live ? 'orders-live' : 'orders-http', { call: book.call, close }, digest);
});
