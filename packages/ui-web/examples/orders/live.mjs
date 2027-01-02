// The socket is acquired only after the key's slot has committed.
import * as Filters from './Orders/Filters.js';
import * as Page from './Orders/LivePage.js';
import * as Table from './Orders/Table.js';
import * as Wire from './Orders/Wire.js';
import { project } from './Ui/Web.js';
import { validate } from './Ui/Html.js';
import { boundedHistory } from './web/history.mjs';
import { mount } from './web/dom.mjs';
import * as widgetHost from './web/widgets.mjs';
import { widgets } from './widgets.mjs';
import { observeScreen } from './live-lifecycle.mjs';
import { connection } from './live-connection.mjs';
import { tableRegion } from './live-region.mjs';
import { localActions } from './web/local.mjs';
import { mountInvoice } from './invoice.mjs';

const container = document.querySelector('[data-ui-root]');
const status = document.querySelector('[data-connection]');
const toggle = document.querySelector('#toggle');
const receive = document.querySelector('#receive-order');
const trace = document.querySelector('#trace');
const lose = document.querySelector('#lose-external');
const sync = document.querySelector('#sync');
const notice = document.querySelector('#notice');
const current = document.querySelector('#current');
const prev = document.querySelector('#prev');
const next = document.querySelector('#next');
const revision = document.querySelector('#revision');
const lifetime = new AbortController();
const { signal } = lifetime;
const filterStart = JSON.parse(document.querySelector('#lines').textContent).Filters;
let root;
let table;
let region;
const traceObserver = globalThis.ordersTrace;
let sequence = 0;
let shipmentTrace;
let composing = false;
let receiving = false;
let received = false;

function record(name, detail) {
  const item = document.createElement('li');
  for (const [tag, value] of [['span', '#' + ++sequence], ['strong', name], ['span', detail]]) {
    const node = document.createElement(tag);
    node.textContent = value;
    item.append(node);
  }
  item.firstChild.className = 'seq';
  item.lastChild.className = 'detail';
  trace.prepend(item);
  if (trace.children.length > 40) trace.lastChild.remove();
}

function onCommit(model, delivery) {
  if (!root) return;
  const { seq, msg } = delivery;
  const name = Page.event_name(msg);
  const site = Filters.ui_sources.find(row => row.tag === name);
  if (site) record(name, 'Filters.fl:' + (filterStart + site.line));
  traceObserver?.record(traceObserver.current, 'handler', {
    seq, action: name, line: site && filterStart + site.line, revision: model.revision,
  });
  try { traceObserver?.capture?.({ seq, msg, model, name }); }
  catch { /* Optional observation cannot interrupt the command sink. */ }
  if (!model.pending) shipmentTrace = undefined;
  receive.disabled = !model.online || !model.props.can_receive || receiving || received;
  const { page, pages, locked } = model.props;
  table.inert = locked || model.reading;
  lose.disabled = locked || !model.props.can_receive;
  sync.hidden = !model.props.unknown;
  sync.disabled = !model.online;
  if (name === 'Ship' || name === 'Reconcile') {
    record(name, model.props.notice);
    notice.textContent = model.props.notice;
  }
  current.textContent = page + ' / ' + pages;
  current.parentElement.hidden = pages <= 1;
  prev.disabled = locked || model.reading || page <= 1;
  next.disabled = locked || model.reading || page >= pages;
}

function onCommand(command, signal, source, local) {
  const { op, value } = Page.command(command);
  if (op === 'ship') shipmentTrace = traceObserver?.current;
  if (op === 'focus' || op === 'scroll') return local.perform({ op, target: value });
  if (!channel.send(value) && op === 'ship') {
    root.send(Page.NotSent);
    notice.textContent = 'Запрос не ушёл. После подключения отгрузку можно запустить вручную.';
  }
}

function accept(frame, phase, { bytes, mode, edits }) {
  const { revision: id, props } = frame;
  // An unfinished read has no replacement rows. Keep their counters and
  // page together, while taking the lock and receipt from the resumed host.
  const { counts, page, pages } = root.model.props;
  const visible = frame.present ? props : { ...props, counts, page, pages };
  const ok = region.commit(frame, phase === 'Mounted', () => {
    root.send(Page.Projected(id)(visible));
    return root.model.online && root.model.revision === id;
  });
  if (!ok) return false;
  try {
    traceObserver?.commitProjection?.({ ...frame, props: root.model.props }, { phase, mode, bytes });
  }
  catch { /* Optional observation cannot prevent an ACK. */ }
  table.dataset.revision = String(id);
  revision.textContent = 'Ревизия ' + id;
  const reason = phase === 'Mounted' ? 'Life.mounted → загрузка'
    : phase === 'Resumed' ? 'Восстановление без загрузки'
    : mode === 'patch' ? 'Изменено строк: ' + edits.length : 'Обновление';
  record(phase, 'OrdersTable · ' + reason + ' · ' + id + ' · ' + bytes + ' Б');
  notice.textContent = root.model.props.notice;
  return true;
}

const labels = {
  connecting: 'Подключение…', resuming: 'Синхронизация…', online: 'На связи',
  offline: 'Нет связи', stopped: 'Нет связи. Повторите вручную',
  expired: 'Нет связи. Срок сеанса истёк', remount: 'Срок таблицы истёк',
};
const reasons = {
  slow: 'Сервер остановил отправку до восстановления связи.',
  idle: 'Соединение закрыто из-за неактивности.',
  limit: 'Достигнут лимит подключений.',
  oversize: 'Размер сообщения превышает лимит.',
  gap: 'Ожидаем полную таблицу после пропущенного изменения.',
  predicate: 'Удалённое условие для действия браузера не поддерживается.',
  invalid: 'Не удалось применить обновление. Запрашиваем таблицу заново.',
};

function reconcile(event) {
  const request = () => event ? root.sendEvent(event, Page.Reconcile) : root.send(Page.Reconcile);
  if (shipmentTrace !== undefined) traceObserver.with(shipmentTrace, request);
  else request();
}

function state(name, detail) {
  if (name === 'failed') {
    shutdown();
    status.dataset.state = 'failed';
    status.removeAttribute('data-online');
    status.textContent = 'Ошибка отображения';
    notice.textContent = 'Обновите страницу. При незавершённой отгрузке обратитесь к оператору.';
    toggle.disabled = receive.disabled = sync.disabled = prev.disabled = next.disabled = true;
    console.error(detail);
    return;
  }
  const online = name === 'online';
  const waiting = name === 'connecting' || name === 'resuming';
  status.dataset.state = name;
  status.toggleAttribute('data-online', online);
  status.textContent = labels[name];
  table.setAttribute('aria-busy', String(waiting));
  toggle.disabled = waiting;
  toggle.textContent = online ? 'Отключиться' : 'Подключиться';
  if (online) {
    // An ACK is transport evidence only. Reconcile through the existing
    // table's Receipt command, never by emitting another shipment.
    if (detail === 'Resumed' && root.model.props.unknown) reconcile();
    return;
  }
  if (name === 'expired') {
    root.send(Page.Revoked);
    root.forgetHistory();
    region.close();
    trace.replaceChildren();
    delete table.dataset.revision;
    revision.textContent = '';
    notice.textContent = 'Доступ к таблице закрыт. Войдите снова.';
    toggle.disabled = receive.disabled = true;
    traceObserver?.revoked?.();
    return;
  }
  if (root.model.online) root.send(Page.Disconnected);
  if (name === 'remount') {
    root.send(Page.GenerationLost);
    record('Remount', labels.remount);
  }
  if (waiting) {
    notice.textContent = name === 'resuming' ? 'Восстанавливаем соединение…' : 'Загружаем заказы…';
    return;
  }
  const pending = root.model.pending;
  const message = pending ? 'Нет подтверждения отгрузки №' + pending + '. ' : '';
  const reason = reasons[detail] ?? 'Поиск и отправка станут доступны после подключения.';
  notice.textContent = message + reason;
  record('Disconnected', reason);
}

root = mount(container, Page.app, {
  project, validate, local: localActions, history: boundedHistory(), onCommit, onCommand, trace: traceObserver, widgets: widgets(widgetHost),
});
const invoice = mountInvoice(document.querySelector('#invoice'));
table = container.querySelector('[data-server]');
region = tableRegion(table);
const url = new URL('/orders/live', location.href);
url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
const channel = connection({
  // Only the consumer side of the protocol belongs in a browser bundle.
  Wire: {
    hello: Wire.hello, ack: Wire.ack, read: Wire.read, read_patch: Wire.read_patch,
    apply: Wire.apply, input: Wire.input, binding: Wire.binding,
    permitted: Wire.permitted, envelope: Wire.envelope,
  },
  key: table.dataset.server, tab: crypto.randomUUID(), state, apply: accept, trace: traceObserver,
  open: () => traceObserver?.openSocket?.(url) ?? new WebSocket(url),
  access: async signal => (await fetch('/orders/live/access', { method: 'POST', signal, redirect: 'error' })).status,
});

function listen(target, event, handler, capture = false) {
  target.addEventListener(event, handler, { signal, capture });
}

listen(container, 'compositionstart', () => { composing = true; });
listen(container, 'compositionend', () => { composing = false; });
listen(container, 'submit', event => {
  if (!composing) return;
  event.preventDefault();
  event.stopPropagation();
}, true);
listen(table, 'click', event => {
  const button = event.target.closest('button[data-ship]');
  if (!button) return;
  const id = channel.ready && region.click(button);
  if (!id) return root.sendEvent(event, undefined);
  root.sendEvent(event, Page.RequestShip(id)(lose.checked));
  lose.checked = false;
});
listen(sync, 'click', event => { if (channel.ready) reconcile(event); });
listen(prev, 'click', () => channel.send(Wire.event(Table.GoTo(root.model.props.page - 1))));
listen(next, 'click', () => channel.send(Wire.event(Table.GoTo(root.model.props.page + 1))));
// This simulates the warehouse. Only WebSocket projections change the table.
listen(receive, 'click', async () => {
  receiving = receive.disabled = true;
  try {
    const response = await fetch('/api/orders/received', { method: 'POST', signal });
    if (signal.aborted) return;
    if (!response.ok) throw new Error('HTTP ' + response.status);
    received = true;
    receive.textContent = 'Заказ №1043 получен';
    record('OrdersFeed', 'Склад подтвердил заказ №1043');
  } catch (error) {
    if (signal.aborted) return;
    notice.textContent = 'Не удалось получить подтверждение от склада. Попробуйте ещё раз.';
    record('OrdersFeed', error.message);
  } finally {
    receiving = false;
    if (!signal.aborted) receive.disabled = !root.model.online || !root.model.props.can_receive || received;
  }
});
listen(toggle, 'click', () => root.model.online ? channel.stop() : channel.start());
function shutdown() {
  if (signal.aborted) return;
  lifetime.abort();
  channel.close();
  region.close();
  invoice.close();
  root.close();
}
observeScreen({
  root: { setVisible(value) { root.setVisible(value); invoice.setVisible(value); } },
  trace: traceObserver, signal, suspend: channel.suspend, resume: channel.resume, close: shutdown,
});
channel.start();
