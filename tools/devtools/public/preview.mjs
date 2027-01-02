import { widgetSlot } from './widget-slot.mjs';
import { prepare } from './preview-root.mjs';
import { repository } from './preview-fixture.mjs';

const element = id => document.getElementById(id);
const story = element('story');
story.value = new URL(location.href).searchParams.get('story') ?? 'populated';
if (!story.value) story.value = 'populated';
const stage = element('stage');
const timeline = element('timeline');
const alert = element('diagnostic');
const owners = new Map();
const sections = new Map();
let displayed = 0;
let serial = 0;
let loaded;
let fixture;
let composing = false;
let deferred;

function event(text) {
  const item = document.createElement('li');
  item.textContent = text;
  timeline.prepend(item);
  if (timeline.childElementCount > 32) timeline.lastElementChild.remove();
}

function problem(text = '') {
  alert.textContent = text;
  alert.hidden = !text;
}

function render() {
  const { reads, writes, pending, receipt, mounts, subscriptions, paused } = fixture.stats();
  element('stats').textContent = [
    'Reads ' + reads + ' · Writes ' + writes,
    'Mounts ' + mounts + ' · Subscriptions ' + subscriptions,
    receipt ? 'Unconfirmed #' + receipt : pending ? 'Waiting for response' : 'Idle',
  ].join('\n');
  element('pause').textContent = paused ? 'Resume delivery' : 'Pause delivery';
  element('receipt').disabled = !receipt || pending || paused;
  element('reply').disabled = element('lose').disabled = !pending;
}

let historical;
function showHistory() {
  const panel = element('history');
  const owner = historical && owners.get(historical.path);
  if (!owner || owner.generation !== historical.generation) historical = undefined;
  panel.hidden = !historical;
  element('previous').textContent = historical ? 'Resume live history' : 'Inspect previous state';
  panel.textContent = historical ? JSON.stringify(owner.at(historical.index), null, 2) : '';
}

element('previous').onclick = () => {
  const owner = Array.from(owners.values()).find(item => item.length);
  if (!owner) return;
  historical = historical ? undefined : { path: owner.path, generation: owner.generation, index: owner.length - 1 };
  showHistory();
};

function reset() {
  historical = undefined;
  for (const owner of owners.values()) owner.close();
  owners.clear();
  sections.clear();
  stage.replaceChildren();
  fixture?.close();
  fixture = repository(story.value, event, render);
  element('actions').hidden = story.value === 'counter';
}

function outlet(path) {
  if (!sections.has(path)) {
    const section = document.createElement('section');
    const title = document.createElement('h2');
    title.textContent = path;
    const container = document.createElement('div');
    container.dataset.uiRoot = path;
    section.append(title, container);
    sections.set(path, container);
    stage.append(section);
  }
  return sections.get(path);
}

function commit({ code, profiles, version }) {
  const names = story.value === 'counter' ? ['Counter'] : ['Preview', 'Note'];
  const changes = [];
  try {
    for (const name of names) {
      const module = code[name];
      const path = name === 'Preview' ? 'Orders/Editor[A]' : name === 'Note' ? 'Orders/Editor[B]' : 'Counter';
      const app = name === 'Preview' ? module.app(story.value) : module.app;
      changes.push(prepare(outlet(path), {
        module, path, app, profile: profiles[name], fixture,
        project: code.Web.project, validate: code.Counter.validate,
      }, owners.get(path)));
    }
    for (const change of changes) change.apply();
  } catch (error) {
    for (const change of changes.reverse()) change.cancel();
    throw error;
  }
  for (const change of changes) {
    const owner = change.finish();
    owners.set(owner.path, owner);
    sections.set(owner.path, owner.container);
  }
  showHistory();
  render();
  displayed = version;
  stage.dataset.version = String(version);
  event('Build ' + version + ' · ' + story.selectedOptions[0].textContent);
}

const changes = new EventSource('/preview/changes');
async function load(data) {
  const request = ++serial;
  problem(data.diagnostic);
  if (!data.version || data.version === displayed) return;
  const base = '/build/' + data.version + '/';
  const signal = action => fetch('/preview/' + action + '?token=' + data.token +
    '&version=' + data.version, { method: 'POST' });
  let held = false;
  let accepted = false;
  try {
    const response = await signal('retain');
    if (response.status === 202) return;
    if (!response.ok) throw Error('Preview stream disconnected');
    held = true;
    const names = ['Counter', 'Preview', 'Note', 'Ui/Web'];
    const modules = await Promise.all(names.map(name => import(base + name + '.js')));
    if (request !== serial) return;
    if (composing) { deferred = data; return; }
    const code = Object.fromEntries(names.map((name, i) => [name.split('/').pop(), modules[i]]));
    const candidate = { ...data, code };
    commit(candidate);
    loaded = candidate;
    accepted = true;
  } catch (error) {
    if (request === serial) problem('Cannot apply build ' + data.version + ' · ' + error.message + '. Restart preview for unsupported module changes.');
  } finally {
    if (held) {
      const response = await signal(accepted ? 'accept' : 'release').catch(() => undefined);
      if (!response?.ok && request === serial) problem('Preview stream disconnected. Restart preview.');
    }
  }
}
stage.addEventListener('compositionstart', () => { composing = true; });
stage.addEventListener('compositionend', () => {
  composing = false;
  const next = deferred;
  deferred = undefined;
  if (next) setTimeout(() => { if (next.version > displayed) load(next); }, 0);
});
changes.onmessage = message => { deferred = undefined; load(JSON.parse(message.data)); };
const widget = widgetSlot(stage, element('size'), event);
let widgetRevision = 0;
const replaceWidget = () => widget.replace(() => import('/public/preview-widget.mjs?v=' + ++widgetRevision));
replaceWidget();
changes.addEventListener('widget', replaceWidget);
changes.addEventListener('style', () => {
  document.querySelector('link').href = '/public/preview.css?v=' + Date.now();
});
changes.onerror = () => problem('Waiting for the development server…');
story.onchange = () => {
  const url = new URL(location.href);
  url.searchParams.set('story', story.value);
  history.replaceState(null, '', url);
  reset();
  if (loaded) commit(loaded);
};
element('restart').onclick = () => location.reload();
element('reverse').onclick = () => {
  if (stage.children.length < 2) return;
  if (stage.moveBefore) stage.moveBefore(stage.lastElementChild, stage.firstElementChild);
  else stage.prepend(stage.lastElementChild);
};
element('reply').onclick = () => fixture.finish('reply');
element('lose').onclick = () => fixture.finish('lost');
element('receipt').onclick = () => fixture.resolve(id => owners.get('Orders/Editor[A]').receipt(id));
element('pause').onclick = () => fixture.pause();
element('verify').onclick = () => {
  try {
    for (const owner of owners.values()) owner.verify();
    event('Replay verified · no effects');
  } catch (error) { problem(error.message); }
};
addEventListener('pagehide', () => {
  serial++;
  changes.close();
  widget.close();
  for (const owner of owners.values()) owner.close();
  fixture.close();
}, { once: true });
reset();
