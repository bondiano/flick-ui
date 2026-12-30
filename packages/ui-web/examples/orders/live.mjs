// The socket is acquired only after the key's slot has committed.
import * as Filters from './Orders/Filters.js';
import * as Page from './Orders/LivePage.js';
import * as Table from './Orders/Table.js';
import * as Wire from './Orders/Wire.js';
import { project } from './Ui/Web.js';
import { validate } from './Ui/Html.js';
import { mount } from './web/dom.mjs';
import { hostCommand } from './web/commands.mjs';

const container = document.querySelector('[data-ui-root]');
const status = document.querySelector('[data-connection]');
const toggle = document.querySelector('#toggle');
const receive = document.querySelector('#receive-order');
const trace = document.querySelector('#trace');
const notice = document.querySelector('#notice');
const current = document.querySelector('#current');
const prev = document.querySelector('#prev');
const next = document.querySelector('#next');
const revision = document.querySelector('#revision');
const tab = crypto.randomUUID();
const filterStart = JSON.parse(document.querySelector('#lines').textContent).Filters;
let epoch = '';
let generation = 0;
let socket;
let root;
let table;
let sequence = 0;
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

function onCommit(model) {
  if (!root) return;
  const name = Page.event_name(root.log.entries.at(-1).msg);
  const site = Filters.ui_sources.find(row => row.tag === name);
  if (site) record(name, 'Filters.fl:' + (filterStart + site.line));
  status.toggleAttribute('data-online', model.online);
  status.textContent = model.online ? 'На связи' : 'Нет связи';
  toggle.textContent = model.online ? 'Отключиться' : 'Подключиться';
  receive.disabled = !model.online || receiving || received;
  const { page, pages, locked } = model.props;
  table.inert = locked;
  current.textContent = page + ' / ' + pages;
  current.parentElement.hidden = pages <= 1;
  prev.disabled = locked || page <= 1;
  next.disabled = locked || page >= pages;
}

function send(payload) {
  if (root.model.online && socket?.readyState === WebSocket.OPEN) socket.send(payload);
}

function onCommand(command) {
  const { op, value } = Page.command(command);
  if (op === 'focus') hostCommand(container, { op, target: value });
  else send(value);
}

function disconnect() {
  const previous = socket;
  socket = null;
  previous?.close();
  root.send(Page.Disconnected);
  table.removeAttribute('aria-busy');
  record('Disconnected', 'Доступен локальный ввод');
  toggle.disabled = false;
  notice.textContent = 'Поиск и отправка станут доступны после подключения.';
}

function accept(frame) {
  const { revision: id, props } = frame;
  if (generation && (epoch !== frame.epoch || generation !== frame.generation)) return;
  if (root.model.online && id <= root.model.revision) return;
  const phase = root.model.online ? 'Projected' : generation ? 'Resumed' : 'Mounted';
  generation = frame.generation;
  epoch = frame.epoch;
  // The trusted same-origin server sends escaped Ui.Html and public props in
  // a single frame. Only the preserved slot is replaced in this browser turn.
  table.innerHTML = frame.html;
  table.removeAttribute('aria-busy');
  root.send(Page.Projected(id)(props));
  table.dataset.revision = String(id);
  revision.textContent = 'Ревизия ' + id;
  const reason = phase === 'Mounted' ? 'Life.mounted → загрузка'
    : phase === 'Resumed' ? 'Восстановление без загрузки' : 'Обновление';
  record(phase, 'OrdersTable · ' + reason + ' · ' + id + ' · ' + new TextEncoder().encode(frame.html).length + ' Б');
  notice.textContent = '';
  toggle.disabled = false;
}

function connect() {
  toggle.disabled = true;
  status.textContent = 'Подключение…';
  table.setAttribute('aria-busy', 'true');
  notice.textContent = generation ? 'Восстанавливаем соединение…' : 'Загружаем заказы…';
  const url = new URL('/orders/live', location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const peer = socket = new WebSocket(url);
  peer.onopen = () => {
    if (peer === socket) peer.send(Wire.hello({ key: table.dataset.server, tab, epoch, generation }));
  };
  peer.onmessage = ({ data }) => {
    if (peer !== socket) return;
    if (data === 'remount' && generation) {
      epoch = '';
      generation = 0;
      peer.close();
      connect();
      return;
    }
    const frame = Wire.read(data);
    if (frame._tag !== "Some") return disconnect();
    accept(frame.value);
  };
  peer.onclose = () => { if (peer === socket) disconnect(); };
}

root = mount(container, Page.app, { project, validate, onCommit, onCommand });
table = container.querySelector('[data-server]');
container.addEventListener('compositionstart', () => { composing = true; });
container.addEventListener('compositionend', () => { composing = false; });
container.addEventListener('submit', event => {
  if (!composing) return;
  event.preventDefault();
  event.stopPropagation();
}, { capture: true });
table.addEventListener('click', event => {
  const button = event.target.closest('button[data-ship]');
  if (button && !table.inert) send(Wire.event(Table.Ship(button.dataset.ship)));
});
prev.onclick = () => send(Wire.event(Table.GoTo(root.model.props.page - 1)));
next.onclick = () => send(Wire.event(Table.GoTo(root.model.props.page + 1)));
// This simulates the warehouse. Only WebSocket projections change the table.
receive.onclick = async () => {
  receiving = receive.disabled = true;
  try {
    const response = await fetch('/api/orders/received', { method: 'POST' });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    received = true;
    receive.textContent = 'Заказ №1043 получен';
    record('OrdersFeed', 'Склад подтвердил заказ №1043');
  } catch (error) {
    notice.textContent = 'Не удалось получить подтверждение от склада. Попробуйте ещё раз.';
    record('OrdersFeed', error.message);
  } finally {
    receiving = false;
    receive.disabled = !root.model.online || received;
  }
};
toggle.onclick = () => socket ? disconnect() : connect();
addEventListener('pagehide', event => {
  disconnect();
  if (!event.persisted) root.close();
});
addEventListener('pageshow', event => { if (event.persisted) connect(); });
connect();
