import * as N from '../dist/Ui/Node.js';
import { render, validate } from '../dist/Ui/Html.js';
import { project } from '../dist/Ui/Web.js';
import { app, Edit, Increment, SetRows } from '../dist/Ui/WebExample.js';
import { mount } from '../js/dom.mjs';

function controlled(check) {
  // Both the Model and the complete subtree retain their identity.
  const view = N.stack([
    N.input('saved')([]),
    N.element(N.Html('textarea'))([{ name: 'value', value: 'saved' }])([])([]),
    N.element(N.Stack)([{ name: 'data-flick-preserve', value: '' }])([])([]),
  ]);
  const parent = document.createElement('section');
  const root = mount(parent, { ...app, view: () => view, update: model => () => [model, []] },
    { project, validate });
  const [field, area, island] = parent.firstChild.children;
  const external = island.appendChild(document.createElement('span'));
  field.value = area.value = 'draft';
  root.send(Increment);
  check(field.value === 'saved' && area.value === 'saved', 'same-model paint restores live control values');
  check(parent.contains(external), 'unchanged island preserves foreign content');
  root.close();
}

function bitmapOwnership(check) {
  const parent = document.createElement('section');
  const view = ({ count, query }) => {
    const attrs = [{ name: 'data-flick-preserve', value: '' }];
    if (query === 'test') attrs.push({ name: 'title', value: query });
    if (query) attrs.push({ name: 'width', value: '64' });
    return N.element(N.Html('canvas'))(count ? [] : attrs)([])([]);
  };
  const root = mount(parent, { ...app, view }, { project, validate });
  const canvas = parent.firstChild;
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.fillRect(0, 0, 1, 1);
  root.send(Edit('test'));
  root.send(Edit('omit title'));
  check(ctx.getImageData(0, 0, 1, 1).data[3] === 255, 'unchanged canvas size preserves pixels');
  check(canvas.width === 64 && canvas.height === 64, 'bitmap dimensions belong to drawing host');
  root.send(Increment);
  check(!canvas.hasAttribute('width') && !canvas.hasAttribute('height'), 'release bitmap dimensions');
  root.close();
}

function handlers(check) {
  const parent = document.createElement('section');
  const view = ({ rows, count }) => N.stack(rows.map(id => N.keyed(id)(N.stack([
    N.button(count === 2 ? [] : [N.on_click(Edit(id + count))])([N.text(id)]),
  ]))));
  const root = mount(parent, { ...app, view }, { project, validate });
  const first = parent.querySelector('button');
  root.send(Increment);
  first.click();
  check(root.model.query === 'a1', 'current handler on unchanged markup');
  root.send(Increment);
  const before = root.commits;
  first.click();
  check(root.commits === before && first === parent.querySelector('button'), 'removed handler on retained node');
  root.send(Increment);
  first.click();
  check(root.model.query === 'a3', 'restored handler on retained node');
  root.send(SetRows(['b']), Increment);
  root.send(SetRows(['a', 'b']));
  const fresh = parent.querySelector('button');
  check(first !== fresh, 'reinsertion creates a fresh subtree');
  const commits = root.commits;
  // Make a stale event bubble through the live delegate after removing its owner.
  parent.append(first);
  first.click();
  first.remove();
  check(root.commits === commits, 'removed descendant has no live binding');
  fresh.click();
  check(root.commits === commits + 1 && root.model.query === 'a4', 'fresh handler delivered once');
  root.close();
  parent.append(fresh);
  fresh.click();
  check(root.commits === commits + 1, 'closed delegate ignores reattached descendants');
}

function mixed(check) {
  const parent = document.createElement('section');
  const expected = document.createElement('section');
  const prefix = N.text('row ');
  const view = ({ rows, count }) => N.row(rows.flatMap((id, i) => {
    const attrs = count % 3 ? [{ name: 'title', value: id + count }] : [];
    const tag = (count + i) % 4 ? N.Button : N.Html('span');
    const label = N.fragment([prefix, N.text(id)]);
    const child = N.keyed(id)(N.element(tag)(attrs)([])([label]));
    return (count + i) % 2 ? [N.text(' / '), child] : [child, N.text(id)];
  }));
  parent.innerHTML = render(view(app.init)).success;
  const root = mount(parent, { ...app, view }, { project, validate, hydrate: 'markup',
    onError: ({ error }) => { throw error; } });
  for (let n = 0; n < 48; n++) {
    const rows = Array.from({ length: n % 8 }, (_, i) => String((n + i * 3) % 11));
    root.send(Increment, SetRows(rows));
    expected.innerHTML = render(view(root.model)).success;
    check(parent.isEqualNode(expected), 'mixed sibling render differs after step ' + n);
  }
  root.close();
}

function directHoles(check) {
  const parent = document.createElement('section');
  const view = ({ count, query }) => N.element(N.Button)([
    { name: 'title', value: query },
  ])([N.on_click(Increment)])([N.text('count '), N.text(String(count))]);
  const root = mount(parent, { ...app, view }, { project, validate });
  const button = parent.firstChild;
  const text = button.firstChild;
  // A text hole writes its retained target, without enumerating DOM siblings
  // or reading the attributes of an unchanged element.
  const unexpected = () => { throw Error('repeated DOM discovery'); };
  Object.defineProperty(button, 'childNodes', { get: unexpected });
  button.getAttributeNames = unexpected;
  const observer = new MutationObserver(() => {});
  observer.observe(button, { attributes: true, childList: true, characterData: true, subtree: true });
  root.send(Increment);
  const changes = observer.takeRecords();
  check(changes.length === 1 && changes[0].target === text && text.data === 'count 1', 'text hole');
  root.send(Edit('new'));
  const attrs = observer.takeRecords();
  check(attrs.length === 1 && attrs[0].attributeName === 'title' && button.title === 'new', 'attribute hole');
  observer.disconnect();
  root.close();
}

function keyedMoves(check) {
  const parent = document.body.appendChild(document.createElement('section'));
  const view = ({ rows }) => N.row(rows.map(id => N.keyed(id)(N.button([N.on_click(Edit(id))])([N.text(id)]))));
  const root = mount(parent, { ...app, view }, { project, validate });
  const rows = Array.from({ length: 1000 }, (_, i) => String(i + 1));
  root.send(SetRows(rows));
  const list = parent.firstChild;
  const before = Array.from(list.children);
  before[1].focus();
  const observer = new MutationObserver(() => {});
  observer.observe(list, { childList: true });
  const swapped = rows.slice();
  [swapped[1], swapped[998]] = [rows[998], rows[1]];
  root.send(SetRows(swapped));
  const records = observer.takeRecords();
  observer.disconnect();
  check(records.flatMap(r => [...r.addedNodes]).length === 2, 'two insertions for a distant swap');
  check(records.flatMap(r => [...r.removedNodes]).length === 2, 'two removals for a distant swap');
  check(swapped.every((id, i) => list.children[i] === before[Number(id) - 1]), 'preserve all keyed nodes');
  if (list.moveBefore) check(document.activeElement === before[1], 'atomic move retains focus');
  before[1].click();
  check(root.model.query === '2', 'moved node retains its binding');
  root.close();
  parent.remove();
}

export function retained(check) {
  keyedMoves(check);
  directHoles(check);
  controlled(check);
  bitmapOwnership(check);
  handlers(check);
  mixed(check);
}
