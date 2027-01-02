import assert from 'node:assert/strict';

// Exercise the real control and Chromium's native ResizeObserver. Retain the
// callbacks only in this test so a late delivery can be forced deterministically.
export async function checkProgress(page) {
  await page.addStyleTag({ content: '[data-widget] { display:block; width:320px }' });
  assert.deepEqual(await page.evaluate(async () => {
    const { mount } = await import('/js/dom.mjs');
    const { render, validate } = await import('/dist/Ui/Html.js');
    const { project } = await import('/dist/Ui/Web.js');
    const { root_path } = await import('/dist/Ui/Core.js');
    const N = await import('/dist/Ui/Node.js');
    const P = await import('/dist/Ui/OrdersProgress.js');
    const { some } = await import('@flick-lang/runtime/core/values');
    const module = await import('/js/widgets.mjs');
    const Native = window.ResizeObserver;
    const calls = [], errors = [], notifications = [];
    let subscribed = 0;
    class Observed extends Native {
      constructor(callback) {
        super(callback);
        notifications.push(width => callback([{ contentRect: { width } }]));
      }
      observe(node) {
        super.observe(node);
        subscribed++;
        if (node.dataset.widgetKey === 'observe') throw Error('Partial observe');
      }
      disconnect() {
        super.disconnect();
        subscribed--;
      }
    }
    window.ResizeObserver = Observed;
    const container = document.querySelector('main');
    const peer = document.createElement('main');
    peer.dataset.uiRoot = 'peer';
    document.body.append(peer);
    const app = {
      init: { keys: ['a'], total: 0, shipped: 0, draft: 'Анна' }, log: [],
      update: state => msg => [{ ...state, ...msg }, []],
      record: msg => () => log => [...log, msg],
      view({ keys, shipped, total, draft }) {
        const input = N.input(draft)([N.on_input(value => ({ draft: value }))]);
        const rows = keys.map(key => N.Boundary({ path: root_path(key), generation: 1 })([
          P.view(P.Web)(P.web)({ key, props: { total, shipped }, on_output: some(() => ({ emitted: true })) }),
        ]));
        return N.fragment([input, ...rows, N.button([N.on_click({ clicked: true })])([N.text('OK')])]);
      },
    };
    function start(target, registry = module, mismatch = false) {
      target.innerHTML = render(app.view(app.init)).success;
      const before = target.querySelector('[data-widget]');
      if (before.childNodes.length || before.parentNode.textContent !== 'Отправлено: 0 из 0') throw Error('SSR');
      if (mismatch) target.lastElementChild.remove();
      const { ordersProgress, registerWidgets } = registry;
      const widgets = registerWidgets({
        ...ordersProgress,
        mount(context) {
          const key = context.owner.key;
          if (!target.contains(context.node) || context.node.childNodes.length) throw Error('Outlet not ready');
          calls.push('mount ' + key);
          context.defer(() => calls.push('free ' + key));
          const handle = ordersProgress.mount(key === 'resize' ? {
            ...context,
            observeResize: () => context.observeResize(() => { throw Error('Failed resize'); }),
          } : context);
          if (key === 'mount') {
            context.node.append('temporary');
            throw Error('Partial mount');
          }
          return {
            update(...args) {
              calls.push('update ' + key);
              handle.update(...args);
              if (key === 'update') throw Error('Partial update');
            },
            visible: shown => calls.push(key + ' ' + shown),
          };
        },
      });
      const instance = mount(target, app, {
        project, validate, widgets, hydrate: 'markup', onError: ({ error }) => errors.push(error.message),
      });
      return [instance, target.querySelector('[data-widget]') === before];
    }
    const [neighbour, matched] = start(peer);
    const other = peer.querySelector('progress');
    const [instance, adopted] = start(container, module, true);
    const outlet = container.querySelector('[data-widget]');
    const meter = outlet.firstElementChild;
    const snapshot = () => [subscribed, calls.splice(0), errors.splice(0)];
    window.sizeTest = { container, peer, neighbour, other, start, outlet, meter, notifications, snapshot, Native, Observed };
    window.root = instance;
    return [matched, adopted, peer.querySelector('progress') === other, ...snapshot()];
  }), [true, false, true, 2, ['mount a', 'mount a'], ['Server markup mismatch']]);

  const main = page.locator('main[data-ui-root=preview]');
  const checkMeter = async (shipped, total) => {
    const name = 'Отправлено: ' + shipped + ' из ' + total;
    const bar = main.getByRole('progressbar', { name, exact: true });
    assert.deepEqual(await bar.evaluate(node => [
      sizeTest.meter === node, node.max, node.value, node.getAttribute('aria-valuetext'),
    ]), [true, total || 1, shipped, name]);
  };
  await checkMeter(0, 0);
  for (const shipped of [0, 3, 7]) {
    await page.evaluate(shipped => root.send({ shipped, total: 7 }), shipped);
    await checkMeter(shipped, 7);
  }
  assert.deepEqual(await page.evaluate(() => {
    root.send({ keys: ['a', 'b'] });
    root.send({ keys: ['b', 'a'] });
    const { outlet, meter, container, snapshot } = sizeTest;
    return [container.querySelector('[data-widget-key=a]') === outlet, outlet.firstChild === meter, ...snapshot()];
  }), [true, true, 3, ['update a', 'update a', 'update a', 'mount b'], []]);

  const network = [];
  const request = req => network.push(req.url());
  page.on('request', request);
  const log = await page.evaluate(() => {
    sizeTest.outlet.style.width = '200px';
    return root.log.length;
  });
  await page.waitForFunction(() => sizeTest.meter.classList.contains('compact'));
  await page.evaluate(() => { sizeTest.outlet.style.width = '300px'; });
  await page.waitForFunction(() => !sizeTest.meter.classList.contains('compact'));
  assert.deepEqual(await page.evaluate(() => [root.log.length, ...sizeTest.snapshot()]), [log, 3, [], []]);
  page.off('request', request);
  assert.deepEqual(network, []);

  assert.deepEqual(await page.evaluate(() => {
    const { snapshot, notifications, meter, outlet } = sizeTest;
    root.setVisible(false);
    root.setVisible(false);
    const hidden = snapshot();
    root.setVisible(true);
    root.setVisible(true);
    notifications[1](100);
    return [hidden, meter === outlet.firstChild, meter.className, ...snapshot()];
  }), [[1, ['a false', 'b false'], []], true, '', 3, ['a true', 'b true'], []]);

  assert.deepEqual(await page.evaluate(async () => {
    const { snapshot, notifications, meter, container, other, peer, neighbour } = sizeTest;
    root.send({ keys: ['b'] });
    root.send({ keys: ['b', 'a'] });
    const fresh = container.querySelector('[data-widget-key=a] progress');
    const length = root.log.length;
    notifications[3](100);
    await Promise.resolve();
    container.querySelector('button').click();
    peer.querySelector('button').click();
    return [fresh !== meter, meter.isConnected, meter.className, fresh.className, root.log.length - length,
      neighbour.log.length, peer.querySelector('progress') === other, ...snapshot()];
  }), [true, false, '', '', 1, 1, true, 3, ['free a', 'mount a'], []]);

  // Preview replacement uses a fresh module and the same root container.
  assert.deepEqual(await page.evaluate(async () => {
    const { container, start, snapshot } = sizeTest;
    root.close();
    root.close();
    const [instance, adopted] = start(container, await import('/js/widgets.mjs?reload=1'));
    window.root = instance;
    return [adopted, container.querySelectorAll('progress').length, ...snapshot()];
  }), [true, 1, 2, ['free b', 'free a', 'mount a'], []]);

  // An outlet created while hidden must not subscribe until its first show.
  // A callback that throws retires just that outlet and cannot run again.
  assert.deepEqual(await page.evaluate(() => {
    const { notifications, snapshot, container } = sizeTest;
    root.setVisible(false);
    const before = notifications.length;
    root.send({ keys: ['a', 'resize'] });
    const hidden = [notifications.length - before, ...snapshot()];
    root.setVisible(true);
    const shown = snapshot();
    const late = notifications.at(-1);
    late(100);
    late(200);
    const failed = [container.querySelectorAll('progress').length, ...snapshot()];
    root.send({ keys: ['a'] });
    return [hidden, shown, failed, snapshot()];
  }), [
    [0, 1, ['a false', 'mount resize', 'resize false'], []],
    [3, ['a true', 'resize true'], []],
    [1, 2, ['free resize'], ['Failed resize']],
    [2, [], []],
  ]);

  const input = main.locator('input');
  await input.fill('Заказ 1042');
  await input.evaluate(node => node.setSelectionRange(2, 6, 'backward'));
  assert.deepEqual(await page.evaluate(() => {
    const { container, snapshot, Native, Observed } = sizeTest;
    const field = container.querySelector('input');
    const selection = () => [field === document.activeElement, field.value,
      field.selectionStart, field.selectionEnd, field.selectionDirection];
    root.send({ keys: ['a', 'mount', 'observe', 'update'] });
    const partial = [selection(), ...snapshot()];
    root.send({ shipped: 1, total: 2 });
    const updated = [selection(), ...snapshot()];
    window.ResizeObserver = undefined;
    root.send({ keys: ['a', 'mount', 'observe', 'update', 'unsupported'] });
    window.ResizeObserver = Observed;
    const failed = [selection(), ...snapshot()];
    const statuses = [...container.querySelectorAll('[role=status]')].map(node => [
      node.textContent, node.querySelector('[data-widget]').childNodes.length,
    ]);
    root.close();
    root.close();
    sizeTest.neighbour.close();
    window.ResizeObserver = Native;
    return [partial, updated, failed, statuses, snapshot()];
  }), [
    [[true, 'Заказ 1042', 2, 6, 'backward'], 3,
      ['mount mount', 'free mount', 'mount observe', 'free observe', 'mount update'],
      ['Partial mount', 'Partial observe']],
    [[true, 'Заказ 1042', 2, 6, 'backward'], 2, ['update a', 'update update', 'free update'], ['Partial update']],
    [[true, 'Заказ 1042', 2, 6, 'backward'], 2, ['mount unsupported', 'free unsupported'], ['Widget requires ResizeObserver']],
    [1, 0, 0, 0, 0].map(count => ['Отправлено: 1 из 2', count]),
    [0, ['free a', 'free a'], []],
  ]);
}
