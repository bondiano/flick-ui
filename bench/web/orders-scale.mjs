// Runs in Chromium with the staged application's import map.
export async function scale(count) {
  const { view } = await import('/Orders/TableView.js');
  const { project } = await import('/Ui/Web.js');
  const { validate, render } = await import('/Ui/Html.js');
  const { projector } = await import('/web/projection.mjs');
  const { adopt, bindingsForRoot, patch } = await import('/web/tree.mjs');
  const { tableRegion } = await import('/live-region.mjs');
  const rows = Array.from({ length: count }, (_, i) => ({
    id: String(10000 + i), customer: 'Заказ ' + i, status: 'ready', amount: '10 ₽', binding: 'ship:' + (10000 + i),
  }));
  const host = document.body.appendChild(document.createElement('div'));
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const results = {};
  function time(key, fn) {
    const start = performance.now();
    const result = fn();
    results[key] = performance.now() - start;
    return result;
  }
  const table = view(id => id);
  const markup = time('htmlMs', () => render(table(rows)).success);
  results.htmlBytes = new TextEncoder().encode(markup).length;
  time('replaceMs', () => { host.innerHTML = markup; });
  const all = () => [...host.querySelectorAll('tbody tr')];
  const initial = all();
  check(initial.length === count, 'fragment row count');
  const bindings = bindingsForRoot();
  const items = time('projectMs', () => projector(project, validate)(table(rows)));
  const slots = time('adoptMs', () => adopt(host, items, bindings, []));
  check(slots && all().every((row, i) => row === initial[i]), 'adoption replaced rows');
  patch(host, slots, [], bindings);
  const region = tableRegion(host);
  const commit = fresh => check(region.commit({ present: true, rows }, fresh, () => true), 'commit failed');
  time('mountMs', () => commit(true));
  const mounted = all();
  check(mounted.length === count && mounted.every((node, i) => node.isEqualNode(initial[i])), 'mount mismatch');
  const old = mounted[0].querySelector('button');
  time('focusMs', () => old.focus());
  check(document.activeElement === old && region.click(old) === rows[0].id, 'inactive button');
  const resize = performance.now();
  host.style.width = '640px';
  await new Promise(requestAnimationFrame);
  results.resizeFrameMs = performance.now() - resize;
  check(host.offsetWidth === 640 && document.activeElement === old, 'resize lost focus');
  [rows[0], rows[count - 1]] = [rows[count - 1], rows[0]];
  time('swapMs', () => commit(false));
  check(all().every((node, i) => node === mounted[Number(rows[i].id) - 10000]), 'keyed swap replaced rows');
  time('resetMs', () => commit(true));
  check(!old.isConnected && region.click(old) === undefined && all().length === count, 'stale binding');
  region.close();
  check(host.childNodes.length === 0, 'unreleased table');
  host.remove();
  return { count, ...results };
}
