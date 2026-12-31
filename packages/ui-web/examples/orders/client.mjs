import * as Client from './Orders/Client.js';
import * as Filters from './Orders/Filters.js';
import * as Requests from './Orders/Requests.js';
import * as scheduler from './Ui/Command.js';
import { project } from './Ui/Web.js';
import { validate } from './Ui/Html.js';
import { mount } from './web/dom.mjs';
import { createDriver } from './web/driver.mjs';
import { hostCommand } from './web/commands.mjs';

const locations = {};
const lines = JSON.parse(document.querySelector('#lines').textContent);
for (const [name, sources] of Object.entries({ Filters: Filters.ui_sources, Requests: Requests.ui_sources })) {
  for (const { tag, line, run_line, policy } of sources) {
    locations[tag] = { file: name + '.fl', line: lines[name] + line, runLine: lines[name] + run_line, policy };
  }
}

const container = document.querySelector('[data-ui-root]');
const table = document.querySelector('#orders');
const notice = document.querySelector('#notice');
const offline = document.querySelector('#offline');
const lose = document.querySelector('#lose');
const retry = document.querySelector('#retry');
const trace = document.querySelector('#trace');
const outstanding = new Map();
let root;

// Recompute the client model without running any commands or modifying the live table.
function inspect(seq) {
  let model = Client.app.init;
  for (const entry of root.log.entries.slice(0, seq + 1)) {
    [model] = Client.app.update(model)(entry.msg);
  }
  return JSON.stringify({ draft: model.filters.draft, applied: model.applied, count: model.count,
    pending: model.pending._tag === 'Some', uncertain: model.uncertain }, null, 2);
}

function onCommit(model) {
  const busy = model.pending._tag === 'Some';
  retry.disabled = busy;
  table.setAttribute('aria-busy', String(busy));
  for (const button of table.querySelectorAll('[data-ship]')) button.disabled = busy || model.uncertain;
  if (!root) return;
  const { seq, msg } = root.log.entries.at(-1);
  const name = Client.event_name(msg);
  const source = locations[name];
  const item = document.createElement('li');
  item.innerHTML = '<span class="seq"></span><details><summary><strong></strong></summary><pre></pre><code></code></details><span class="detail"></span>';
  item.querySelector('.seq').textContent = '#' + seq;
  item.querySelector('strong').textContent = name;
  item.querySelector('details').ontoggle = event => {
    if (event.target.open) item.querySelector('pre').textContent = inspect(seq);
  };
  item.querySelector('.detail').textContent = source ? source.file + ':' + source.line : 'В браузере';
  trace.prepend(item);
  if (trace.children.length > 40) trace.lastChild.remove();
}

// Only metadata is published by the driver. Keep each run with the originating
// delivery even if the user continues editing while the response is pending.
function observe({ type, name, requestId, runId }) {
  if (type === 'requested') {
    const item = trace.firstElementChild;
    const source = locations[name];
    item.querySelector('.detail').textContent += ' · ' + name + ' · ' + source.policy;
    item.querySelector('code').textContent = source.file + ':' + source.line + ' → run:' + source.runLine;
    outstanding.set(requestId, item);
  }
  const item = outstanding.get(requestId);
  if (!item) return;
  if (type === 'started') item.querySelector('.detail').textContent += ' · #' + runId;
  item.querySelector('code').textContent += ' → ' + type;
  if (['failed', 'ignored', 'overflow', 'timeout'].includes(type) ||
      (type === 'joined' && item.dataset.interrupted)) {
    outstanding.delete(requestId);
  }
  if (type === 'interrupted') item.dataset.interrupted = 'true';
}

const disconnected = new Error('Offline');
async function execute(cmd, signal, run) {
  const detail = outstanding.get(run.requestId).querySelector('.detail');
  if (offline.checked) {
    detail.textContent += ' · Запрос не ушёл';
    throw disconnected;
  }
  const { query, order } = Client.request(cmd);
  const write = order._tag === 'Some';
  const path = write ? '/orders/' + encodeURIComponent(order.value) + '/ship' : '/orders/search';
  const start = performance.now();
  detail.textContent += write ? ' · POST /orders/:id/ship' : ' · POST /orders/search';
  notice.textContent = 'Запрос к серверу…';
  const response = await fetch(path, {
    method: 'POST', headers: { 'X-Orders-Demo': '1' }, body: query, signal, redirect: 'error',
  });
  if (!response.ok || !response.headers.get('content-type')?.startsWith('text/html')) {
    await response.body?.cancel();
    throw new Error('HTTP ' + response.status);
  }
  const html = await response.text();
  if (write && lose.checked) {
    lose.checked = false;
    throw new Error('Потеря ответа в демо');
  }
  return { html, start };
}

const driver = createDriver({
  scheduler, describe: Requests.policy, execute, observe,
  resolve({ html, start }, run) {
    // Only the current run can install this same-origin, escaped Ui.Html fragment.
    const detail = outstanding.get(run.requestId).querySelector('.detail');
    outstanding.delete(run.requestId);
    table.innerHTML = html;
    const count = table.querySelectorAll('tbody tr').length;
    detail.textContent += ' · ' + Math.round(performance.now() - start) + ' мс · ' +
      new TextEncoder().encode(html).length + ' Б';
    root.send(Client.completion(run.request.value)(count));
    notice.textContent = 'Таблица обновлена. Строк — ' + count;
  },
  reject(error) {
    if (error === disconnected) {
      root.send(Client.Offline);
      notice.textContent = 'Нет связи. Снимите «Без сети» и синхронизируйте таблицу.';
      return;
    }
    root.send(Client.Failed);
    notice.textContent = root.model.uncertain
      ? 'Статус отправки неизвестен. Синхронизируйте таблицу перед следующей отправкой.'
      : 'Нет ответа от сервера. Синхронизируйте таблицу.';
  },
  onError() {
    root.close();
    table.inert = retry.disabled = true;
    notice.textContent = 'Работа остановлена. Обновите страницу для синхронизации.';
  },
});

let attached = false;
function onCommand(cmd, signal) {
  if (!attached) {
    signal.addEventListener('abort', () => { void driver.close(); }, { once: true });
    attached = true;
  }
  if (cmd._tag === Client.Focus('')._tag) hostCommand(container, { op: 'focus', target: cmd._0 });
  else driver.submit(cmd._0);
}

root = mount(container, Client.app, { project, validate, onCommit, onCommand });
table.onclick = event => {
  const button = event.target.closest('button[data-ship]');
  if (button && !button.disabled) root.send(Client.Ship(button.dataset.ship));
};
retry.onclick = () => root.send(Client.Sync);
root.send(Client.Sync);
addEventListener('pagehide', event => { if (!event.persisted) root.close(); });
