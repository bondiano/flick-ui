import assert from 'node:assert/strict';
import { open } from '../../../tools/devtools/test/browser.mjs';
import { pageServer } from './driver.mjs';
import { checkProgress } from './widget-resize.mjs';
import { checkWidgetOwner } from './widget-owner.mjs';

export async function checkWidgets(t, root, fixture) {
  const page = await open(t, await pageServer(t, root, `<!doctype html>
    <script type="importmap">{"imports":{"@flick-lang/runtime/":"/runtime/"}}</script>
    <main data-ui-root="preview"></main>`, fixture));
  await page.evaluate(async () => {
    const { mount } = await import('/js/dom.mjs');
    const { ordersProgress, registerWidgets } = await import('/js/widgets.mjs');
    const { render, validate } = await import('/dist/Ui/Html.js');
    const { project, project_cached } = await import('/dist/Ui/Web.js');
    const { root_path } = await import('/dist/Ui/Core.js');
    const N = await import('/dist/Ui/Node.js');
    const P = await import('/dist/Ui/OrdersProgress.js');
    const { none, some } = await import('@flick-lang/runtime/core/values');
    const container = document.querySelector('main');
    const inspect = P.encode_output(P.Inspect);
    const calls = [];
    const emitters = [];
    const errors = [];
    let active = 0;
    const recording = {
      ...ordersProgress,
      mount({ node, props, signal, owner, emit, defer }) {
        const { key, generation, instance } = owner;
        const ownerKey = instance.path[0].component;
        const id = key === 'progress' ? ownerKey + '/' + key + generation : key + generation;
        calls.push('mount ' + id + ' ' + props.total);
        if (!container.contains(node) || owner.root !== 'preview' ||
            (key !== 'progress' && ownerKey !== key)) throw new Error('Uncommitted owner');
        emitters.push({ key, emit });
        active++;
        defer(() => {
          active--;
          calls.push('free ' + id + ' ' + signal.aborted);
        });
        return {
          update(next) { calls.push('update ' + id + ' ' + next.total); },
          visible(value) { calls.push('visible ' + id + ' ' + value); },
          dispose() { calls.push('dispose ' + id + ' ' + emit(inspect)); },
        };
      },
    };
    const faulty = {
      ...recording,
      mount(context) {
        const handle = recording.mount(context);
        if (context.owner.key === 'bad') throw new Error('Partial acquisition');
        if (context.owner.key === 'broken') {
          handle.update = () => { throw new Error('Failed update'); };
        }
        if (context.owner.key === 'cleanup') {
          handle.dispose = () => { throw new Error('Failed disposal'); };
        }
        return handle;
      },
    };
    const initial = { keys: ['a', 'b'], total: 0, generation: 1, received: [] };
    const shared = P.view(P.Web)(P.web)({ key: 'a', props: { total: 0, shipped: 0 }, on_output: none });
    const app = {
      init: initial, log: [],
      view(model) {
        const widgets = model.keys.map(key => {
          const props = { total: model.total, shipped: 0 };
          const scope = { path: root_path(key), generation: model.generation };
          if (model.cached) return N.Boundary(scope)([shared]);
          const mapping = model.optional ? P.optional : P.web;
          const on_output = some(event => ({ receiver: key, event }));
          if (model.localKeys) {
            const nested = P.view(P.Web)(mapping)({ key: 'progress', props, on_output });
            return N.keyed(key)(N.stack([N.Boundary(scope)([nested])]));
          }
          const widget = model.text ? P.fallback(key)(props)
            : P.view(P.Web)(mapping)({ key, props, on_output });
          return N.Boundary(scope)([widget]);
        });
        const island = N.element(N.Html('div'))([{ name: 'data-flick-preserve', value: '' }])([])([]);
        return N.fragment([...widgets, island, N.button([N.on_click('Clicked')])([N.text('Healthy')])]);
      },
      update: state => msg => {
        if (msg === 'Clicked' || msg.receiver) {
          const name = msg.receiver ? msg.receiver + ':' + P.encode_output(msg.event) : msg;
          return [{ ...state, received: [...state.received, name] }, []];
        }
        return [{ ...state, ...msg }, []];
      },
      record: msg => () => history => [...history, msg],
    };
    function init(model = {}, adapters = [recording], mismatch = false) {
      const current = { ...app, init: { ...initial, ...model } };
      container.innerHTML = render(current.view(current.init)).success;
      const before = container.querySelector('[data-widget]');
      if (mismatch) container.lastChild.remove();
      window.root = mount(container, current, {
        project: model.cached ? project_cached : project, validate,
        widgets: adapters ? registerWidgets(...adapters) : undefined, hydrate: 'markup',
        onCommit() { calls.push('commit'); },
        onError({ error }) { errors.push(error.message); calls.push('error'); },
      });
      return before === container.querySelector('[data-widget]');
    }
    function snapshot() {
      return { active, errors: errors.splice(0), calls: calls.splice(0), received: root.model.received };
    }
    window.widget = { init, snapshot, app, emitters, inspect, ordersProgress, faulty, container };
  });

  // SSR and the entire adoption attempt have no adapter calls.
  assert.deepEqual(await page.evaluate(() => [widget.init(), widget.snapshot()]), [true, {
    active: 2, errors: [], calls: ['commit', 'mount a0 0', 'mount b1 0'], received: [],
  }]);
  assert.deepEqual(await page.evaluate(() => {
    const { app, container } = widget;
    const outlet = container.querySelector('[data-widget]');
    // A peer-controlled island cannot acquire an adapter or forge an output.
    container.querySelector('div[data-flick-preserve]').append(outlet.cloneNode(true));
    outlet.value = widget.inspect;
    outlet.dispatchEvent(new Event('input', { bubbles: true }));
    outlet.setAttribute('data-widget-props', '{"total":99,"shipped":0}');
    root.send({ keys: ['b', 'a'] });
    root.send({ total: 4 });
    root.send({ total: 4 });
    const replay = root.log.reduce((model, msg) => app.update(model)(msg)[0], app.init);
    app.view(replay);
    return [outlet === container.querySelector('[data-widget-key="a"]'), replay.total, widget.snapshot()];
  }), [true, 4, {
    active: 2, errors: [], calls: ['commit', 'commit', 'update a0 4', 'update b1 4', 'commit'], received: [],
  }]);

  const payload = await page.evaluate(() => widget.inspect);
  assert.deepEqual(await page.evaluate(async () => {
    const { emit } = widget.emitters[0];
    const accepted = [emit('{}'), emit(widget.inspect)];
    await Promise.resolve();
    root.setVisible(false);
    root.setVisible(false);
    accepted.push(emit(widget.inspect));
    root.setVisible(true);
    return [accepted, widget.snapshot()];
  }), [[false, true, false], {
    active: 2, errors: [], received: ['a:' + payload],
    calls: ['commit', 'visible a0 false', 'visible b1 false', 'visible a0 true', 'visible b1 true'],
  }]);

  assert.deepEqual(await page.evaluate(async () => {
    const { emit } = widget.emitters[0];
    emit(widget.inspect);
    root.send({ keys: ['b'] });
    root.send({ keys: ['a', 'b'] });
    await Promise.resolve();
    return [emit(widget.inspect), widget.snapshot()];
  }), [false, {
    active: 2, errors: [], received: ['a:' + payload],
    calls: ['commit', 'dispose a0 false', 'free a0 true', 'commit', 'mount a2 4'],
  }]);

  assert.deepEqual(await page.evaluate(() => {
    const outlet = widget.container.querySelector('[data-widget]');
    root.send({ generation: 2 });
    const retained = outlet === widget.container.querySelector('[data-widget]');
    root.close();
    root.close();
    return [retained, widget.emitters.some(({ emit }) => emit(widget.inspect)), widget.snapshot()];
  }), [true, false, {
    active: 0, errors: [], received: ['a:' + payload],
    calls: ['commit', 'dispose b1 false', 'free b1 true', 'dispose a2 false', 'free a2 true',
      'mount b3 4', 'mount a4 4', 'dispose b3 false', 'free b3 true', 'dispose a4 false', 'free a4 true'],
  }]);

  // A cached Node by itself cannot identify a mounted component generation.
  assert.deepEqual(await page.evaluate(() => {
    widget.init({ keys: ['a'], cached: true });
    root.send({ generation: 2 });
    root.close();
    return widget.snapshot();
  }), {
    active: 0, errors: [], received: [],
    calls: ['commit', 'mount a0 0', 'commit', 'dispose a0 false', 'free a0 true',
      'mount a1 0', 'dispose a1 false', 'free a1 true'],
  });

  assert.deepEqual(await page.evaluate(() => {
    const matched = widget.init({ keys: ['bad', 'broken', 'ok'] }, [widget.faulty], true);
    root.send({ total: 2 });
    widget.container.querySelector('button').click();
    root.close();
    return [matched, widget.snapshot()];
  }), [false, {
    active: 0, errors: ['Server markup mismatch', 'Partial acquisition', 'Failed update'], received: ['Clicked'],
    calls: ['error', 'commit', 'mount bad0 0', 'free bad0 true', 'error', 'mount broken1 0', 'mount ok2 0',
      'commit', 'dispose broken1 false', 'free broken1 true', 'error', 'update ok2 2',
      'commit', 'dispose ok2 false', 'free ok2 true'],
  }]);

  assert.deepEqual(await page.evaluate(() => {
    widget.init({ keys: ['cleanup', 'sibling'] }, [widget.faulty]);
    root.close();
    return widget.snapshot();
  }), {
    active: 0, errors: ['Failed disposal'], received: [],
    calls: ['commit', 'mount cleanup0 0', 'mount sibling1 0', 'error', 'free cleanup0 true',
      'dispose sibling1 false', 'free sibling1 true'],
  });

  assert.deepEqual(await page.evaluate(() => {
    for (let i = 0; i < 10; i++) {
      widget.init({ keys: ['a'] });
      root.close();
    }
    const { active, errors, calls } = widget.snapshot();
    return [active, errors, calls, widget.emitters.some(({ emit }) => emit(widget.inspect))];
  }), [0, [], Array(10).fill(['commit', 'mount a0 0', 'dispose a0 false', 'free a0 true']).flat(), false]);

  assert.deepEqual(await page.evaluate(() => {
    widget.init({ keys: ['a'] }, null);
    widget.container.querySelector('button').click();
    root.close();
    return widget.snapshot();
  }), {
    active: 0, errors: ['Missing widget mapping: OrdersProgress@1'], received: ['Clicked'],
    calls: ['commit', 'error', 'commit'],
  });

  assert.deepEqual(await page.evaluate(() => {
    const result = [];
    for (const props of [{}, { optional: true }, { text: true }]) {
      widget.init({ keys: ['a'], ...props }, []);
      result.push([widget.snapshot().errors, widget.container.querySelector('[role=status]').innerText]);
      root.close();
    }
    return result;
  }), [[['Missing widget mapping: OrdersProgress@1'], 'Отправлено: 0 из 0'],
    [[], 'Отправлено: 0 из 0'], [[], 'Отправлено: 0 из 0']]);

  // Boundary children flatten. Key the sibling containers at the parent
  // and let both children use the same local resource key.
  assert.deepEqual(await page.evaluate(async () => {
    const adopted = widget.init({ localKeys: true });
    const [a, b] = widget.emitters.slice(-2);
    root.send({ keys: ['b', 'a'] });
    const accepted = b.emit(widget.inspect);
    await Promise.resolve();
    root.send({ keys: ['b'] });
    const stale = a.emit(widget.inspect);
    root.close();
    return [adopted, accepted, stale, widget.snapshot()];
  }), [true, true, false, {
    active: 0, errors: [], received: ['b:' + payload],
    calls: ['commit', 'mount a/progress0 0', 'mount b/progress1 0', 'commit', 'commit', 'commit',
      'dispose a/progress0 false', 'free a/progress0 true', 'dispose b/progress1 false', 'free b/progress1 true'],
  }]);

  // Mount/update run before the corresponding visibility notification. A
  // same-turn resume must never admit or deliver an event from a hidden view.
  assert.deepEqual(await page.evaluate(async () => {
    const accepted = [];
    const visibility = [];
    let publish;
    widget.init({ keys: [] }, [{
      ...widget.ordersProgress,
      mount({ emit }) {
        publish = () => accepted.push(emit(widget.inspect));
        publish();
        return { update: publish, visible: value => visibility.push(value) };
      },
    }]);
    root.setVisible(false);
    root.send({ keys: ['a'] });
    root.setVisible(true);
    widget.container.hidden = true;
    root.send({ total: 1 });
    widget.container.hidden = false;
    root.setVisible(true);
    publish();
    root.setVisible(false);
    root.setVisible(true);
    await Promise.resolve();
    publish();
    widget.container.hidden = true;
    await Promise.resolve();
    widget.container.hidden = false;
    publish();
    await Promise.resolve();
    root.close();
    const { received, errors } = widget.snapshot();
    return { accepted, visibility, received, errors };
  }), {
    accepted: [false, false, true, true, true],
    visibility: [false, true, false, true, false, true],
    received: ['a:' + payload], errors: [],
  });

  await page.evaluate(() => widget.init({ keys: ['a'] }, [widget.ordersProgress]));
  const progress = page.getByRole('progressbar', { name: 'Отправлено: 0 из 0' });
  assert.deepEqual(await progress.evaluate(node => {
    window.root.send({ total: 7 });
    return [node.isConnected, node.max, node.value, node.getAttribute('aria-valuetext')];
  }), [true, 7, 0, 'Отправлено: 0 из 7']);
  await page.evaluate(() => root.close());
  assert.equal(await page.locator('progress').count(), 0);
  await checkProgress(page);
  await checkWidgetOwner(page);
}
