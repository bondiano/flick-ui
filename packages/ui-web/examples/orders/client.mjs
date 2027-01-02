import { observeScreen } from './live-lifecycle.mjs';
import * as Client from './Orders/Client.js';
import * as Contract from './Orders/Contract.js';
import * as Filters from './Orders/Filters.js';
import * as Requests from './Orders/Requests.js';
import * as scheduler from './Ui/Command.js';
import { project } from './Ui/Web.js';
import { validate } from './Ui/Html.js';
import { boundedHistory, inspectHistory } from './web/history.mjs';
import { mount } from './web/dom.mjs';
import { createDriver } from './web/driver.mjs';
import { localActions } from './web/local.mjs';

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
const recorder = globalThis.ordersTrace;
const outstanding = new Map();
let shipmentTrace;
let root;
let dispose;

// Recompute the client model without running any commands or modifying the live table.
function inspect(seq) {
  const { model, error, first } = inspectHistory(Client.app, root.log, seq);
  if (error === 'closed') return 'Экран закрыт. История освобождена.';
  if (error === 'evicted') return 'Запись удалена. История доступна с #' + first;
  if (error) return 'История недоступна. Нет совместимой контрольной точки.';
  return JSON.stringify({ draft: model.filters.draft, applied: model.applied, count: model.count,
    pending: Client.busy(model), uncertain: Client.uncertain(model) }, null, 2);
}

// Save the intent before the driver can issue a write. A new page may
// look up this key, but it never constructs a second Ship from storage.
const storageKey = 'orders.pending.v1';
const storage = () => globalThis.ordersPending ?? sessionStorage;
function recover() {
  const saved = JSON.parse(storage().getItem(storageKey) ?? 'null');
  if (saved === null) return;
  const { op, draft, revision, confirmed } = saved;
  if (!Number.isSafeInteger(revision) || revision < 0 || typeof confirmed !== 'boolean' ||
      typeof op.id !== 'string' || !/^\d+$/.test(op.id) || op.version !== 1 || typeof op.query !== 'string' ||
      typeof draft !== 'string' || typeof op.operation !== 'string' || !op.operation) {
    throw new Error('Invalid pending shipment');
  }
  root.send(Client.Restore(op)(revision)(confirmed), Client.Filter(Filters.DraftChanged(draft)));
}

function onCommit(model, delivery) {
  const busy = Client.busy(model);
  retry.disabled = busy;
  table.setAttribute('aria-busy', String(busy));
  for (const button of table.querySelectorAll('[data-ship]')) button.disabled = busy || Client.locked(model);
  if (!root) return;
  const pending = Client.outstanding(model);
  if (pending._tag === 'Some') {
    const confirmed = model.phase._tag === Client.Refreshing(null)._tag || model.phase._tag === Client.Stale(null)._tag;
    storage().setItem(storageKey, JSON.stringify({
      op: pending.value, draft: model.filters.draft, revision: model.revision, confirmed,
    }));
  } else {
    storage().removeItem(storageKey);
  }
  const { seq, msg } = delivery;
  const name = Client.event_name(msg);
  const source = locations[name];
  recorder?.record(recorder.current, 'handler', { seq, action: name, line: source?.line });
  try { recorder?.capture?.({ seq, msg, model, name }); }
  catch { /* Optional observation cannot interrupt the command sink. */ }
  if (pending._tag !== 'Some') shipmentTrace = undefined;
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
  const interaction = run.ticket?.trace;
  if (offline.checked) {
    recorder?.record(interaction, 'disconnected', { mode: 'http', runId: run.id });
    detail.textContent += ' · Запрос не ушёл';
    throw disconnected;
  }
  const write = cmd._tag === Requests.ShipOrder(null)._tag;
  const lookup = cmd._tag === Requests.Receipt(null)._tag;
  const input = cmd._0;
  const action = write ? 'ship' : 'receipt';
  const suffix = write || lookup ? '/' + action : '';
  const path = suffix ? '/orders/' + encodeURIComponent(input.id) + suffix : '/orders/search';
  const headers = { 'X-Orders-Demo': '1' };
  if (interaction) headers['X-Orders-Trace'] = interaction;
  if (suffix) {
    headers['X-Orders-Operation'] = input.operation;
    headers['X-Orders-Version'] = String(input.version);
  }
  detail.textContent += ' · POST ' + (suffix ? '/orders/:id' + suffix : path);
  notice.textContent = lookup ? 'Проверяем результат отгрузки…' : 'Запрос к серверу…';
  const start = performance.now();
  recorder?.record(interaction, 'send', { mode: 'http', runId: run.id, bytes: new TextEncoder().encode(input.query).length });
  const response = await fetch(path, {
    method: 'POST', headers, body: input.query, signal, redirect: 'error',
  });
  const result = response.headers.get('x-orders-outcome');
  const raw = response.headers.get('x-orders-revision');
  const revision = /^\d+$/.test(raw) ? Number(raw) : NaN;
  const known = Number.isSafeInteger(revision) && revision >= 0;
  if (write && lose.checked) {
    lose.checked = false;
    recorder?.record(interaction, 'lost', { mode: 'http', runId: run.id, result: 'incomplete' });
    await response.body?.cancel();
    throw new Error('Потеря ответа в демо');
  }
  recorder?.record(interaction, 'receive', { mode: 'http', revision, runId: run.id, durationMs: performance.now() - start });
  if (suffix && response.status === 422 && result === 'rejected') {
    await response.body?.cancel();
    return { outcome: Contract.Rejected(input) };
  }
  const confirmed = suffix && response.ok && known && result === 'committed';
  if (!confirmed && (suffix || !response.ok || !known || result !== 'page')) {
    await response.body?.cancel();
    throw new Error('HTTP ' + response.status);
  }
  // Response metadata can confirm a commit even if the body was truncated.
  // Only install complete server markup. A receipt never contains the table.
  let html;
  if (!lookup && response.headers.get('content-type')?.startsWith('text/html')) {
    html = await response.text().catch(() => undefined);
  } else {
    await response.body?.cancel();
  }
  if (!html || !html.includes('</table>')) {
    if (confirmed) return { outcome: Contract.Committed(input)(revision) };
    throw new Error('Incomplete projection');
  }
  return { html, revision, start };
}

const driver = createDriver({
  scheduler, describe: Requests.policy, execute, observe, trace: recorder, sources: locations,
  resolve({ html, revision, start, outcome }, run) {
    const detail = outstanding.get(run.requestId).querySelector('.detail');
    outstanding.delete(run.requestId);
    const cmd = run.request.value;
    const write = cmd._tag === Requests.ShipOrder(null)._tag;
    if (outcome) {
      const completed = write ? Requests.complete_ship_order : Requests.complete_receipt;
      root.send(Client.Received(completed(outcome)));
      if (outcome._tag === Contract.Rejected(null)._tag) {
        notice.textContent = 'Отгрузка отклонена. Изменения в поле сохранены.';
      }
      return;
    }
    const current = revision >= root.model.revision;
    if (current) table.innerHTML = html;
    const page = { count: table.querySelectorAll('tbody tr').length, revision };
    recorder?.record(recorder.current, current ? 'projection' : 'skipped', {
      revision, rows: page.count, mode: 'http', bytes: new TextEncoder().encode(html).length,
    });
    detail.textContent += ' · ' + Math.round(performance.now() - start) + ' мс · ' +
      new TextEncoder().encode(html).length + ' Б';
    const result = write ? Requests.complete_ship_order(Contract.Accepted(cmd._0)(page))
      : Requests.complete_load_orders(page);
    root.send(Client.Received(result));
    if (current && recorder?.commitProjection) {
      const rows = [...table.querySelectorAll('tbody tr[data-ui-key]')].map(tr => ({
        id: tr.dataset.uiKey,
        status: ['ready', 'pending', 'shipped'].find(name => tr.querySelector('.badge.' + name)),
        binding: tr.querySelector('button[data-ship]') ? 'ship:' + tr.dataset.uiKey : '',
      }));
      const counts = { total: rows.length, shipped: rows.filter(row => row.status === 'shipped').length };
      try {
        recorder.commitProjection({ revision, generation: 1, props: { counts }, present: true, rows },
          { phase: 'Projected', mode: 'http', bytes: new TextEncoder().encode(html).length });
      } catch { /* Optional observation cannot change the response. */ }
    }
    notice.textContent = current ? 'Таблица обновлена. Строк — ' + page.count
      : 'Сервер вернул старую версию. Синхронизируйте таблицу.';
  },
  reject(error) {
    if (error === disconnected) {
      root.send(Client.Offline);
      notice.textContent = 'Нет связи. Снимите «Без сети» и синхронизируйте таблицу.';
      return;
    }
    root.send(Client.Failed);
    recorder?.record(recorder.current, 'unknown', { mode: 'http', result: 'incomplete' });
    const pending = Client.outstanding(root.model);
    notice.textContent = Client.uncertain(root.model)
      ? 'Статус отправки неизвестен. Проверьте заказ №' + pending.value.id +
        ' кнопкой «Синхронизировать». Если подтверждения нет, обратитесь к оператору.'
      : 'Нет ответа от сервера. Синхронизируйте таблицу.';
  },
  onError() {
    if (dispose) dispose();
    else root.close();
    table.inert = retry.disabled = true;
    notice.textContent = 'Работа остановлена. Обновите страницу для синхронизации.';
  },
});

let attached = false;
function onCommand(cmd, signal, source, local) {
  if (!attached) {
    signal.addEventListener('abort', () => { void driver.close(); }, { once: true });
    attached = true;
  }
  if (cmd._tag === Client.Focus('')._tag) local.perform({ op: 'focus', target: cmd._0 });
  else if (cmd._tag === Client.Scroll('')._tag) local.perform({ op: 'scroll', target: cmd._0 });
  else driver.submit(cmd._0);
}

root = mount(container, Client.app, { project, validate, local: localActions, history: boundedHistory(), onCommit, onCommand, trace: recorder });
table.onclick = event => {
  const button = event.target.closest('button[data-ship]');
  if (!button || button.disabled) return;
  const ship = () => root.sendEvent(event, Client.Ship(button.dataset.ship)(crypto.randomUUID()));
  if (recorder) {
    // Keep correlation only in this page lifetime, never in the durable intent.
    shipmentTrace = recorder.begin();
    recorder.with(shipmentTrace, ship);
  } else ship();
};
function sync(event) {
  const request = () => event ? root.sendEvent(event, Client.Sync) : root.send(Client.Sync);
  if (shipmentTrace !== undefined) recorder.with(shipmentTrace, request);
  else request();
}
retry.onclick = sync;
try {
  recover();
  root.send(Client.Sync);
  dispose = observeScreen({ root, trace: recorder, resume, close() {
    table.onclick = retry.onclick = null;
    root.close();
  } });
} catch {
  root.close();
  table.inert = retry.disabled = true;
  notice.textContent = 'Не удалось восстановить отправку. Уточните результат у оператора.';
}
function resume() {
  if (Client.busy(root.model)) return;
  const missing = !table.querySelector('table');
  if (!missing && !Client.locked(root.model)) return;
  const run = () => root.send(Client.Resume(missing));
  if (shipmentTrace !== undefined) recorder.with(shipmentTrace, run);
  else run();
}
