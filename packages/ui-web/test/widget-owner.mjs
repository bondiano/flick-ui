import assert from 'node:assert/strict';

export async function checkWidgetOwner(page) {
  const result = await page.evaluate(async () => {
    const { mount } = await import('/js/dom.mjs');
    const { localActions } = await import('/js/local.mjs');
    const { ordersProgress, registerWidgets } = await import('/js/widgets.mjs');
    const { project } = await import('/dist/Ui/Web.js');
    const { render, validate } = await import('/dist/Ui/Html.js');
    const { root_path } = await import('/dist/Ui/Core.js');
    const N = await import('/dist/Ui/Node.js');
    const P = await import('/dist/Ui/OrdersProgress.js');
    const { some } = await import('@flick-lang/runtime/core/values');
    const container = document.createElement('main');
    container.dataset.uiRoot = 'widget-owner';
    document.body.append(container);
    const field = value => N.element(N.Input)([
      { name: 'value', value }, { name: 'data-local-ref', value: 'Search' },
    ])([])([]);
    const progress = shipped => P.view(P.Web)(P.web)({
      key: 'p', props: { shipped, total: 1 }, on_output: some(() => 'inspect'),
    });
    const options = { project, validate, local: localActions };
    const app = {
      init: 0, log: [],
      record: msg => () => log => [...log, msg],
      update: n => msg => msg === 'inspect' ? [n, ['focus']] : [n + 1, []],
      view(generation) {
        const scope = { path: root_path('row'), generation };
        return N.fragment([field('parent'), N.Boundary(scope)([field('child'), progress(0)])]);
      },
    };
    container.innerHTML = render(app.view(app.init)).success;
    let emit, outcome, ticket;
    const owner = mount(container, app, {
      ...options, hydrate: 'markup',
      widgets: registerWidgets({
        ...ordersProgress,
        mount(context) { emit = context.emit; return { update() {} }; },
      }),
      onCommand(op, signal, source, local) {
        const action = { op, target: 'Search' };
        ticket = local.capture(action);
        outcome = local.perform(action);
      },
    });
    const accepted = emit(P.encode_output(P.Inspect));
    await Promise.resolve();
    const [parent, child] = container.querySelectorAll('input');
    const focus = [accepted, outcome, document.activeElement === child];
    owner.send('replace');
    parent.focus();
    parent.setSelectionRange(1, 4);
    const stale = [owner.local.run(ticket), document.activeElement === parent,
      parent.selectionStart, parent.selectionEnd];
    owner.close();

    // A private modal is not an application dialog. A failure during update
    // must not strand inert siblings or steal focus from the adjacent root.
    const peer = document.createElement('main');
    peer.dataset.uiRoot = 'adjacent';
    document.body.append(peer);
    const adjacent = mount(peer, { ...app, view: () => field('independent') }, options);
    const search = peer.querySelector('input');
    search.focus();
    search.setSelectionRange(2, 6, 'backward');
    const errors = [];
    const faulty = mount(container, { ...app, view: progress }, {
      ...options, onError: ({ error }) => errors.push(error.message),
      widgets: registerWidgets({
        ...ordersProgress,
        mount({ node, defer }) {
          const modal = document.createElement('div');
          modal.setAttribute('role', 'dialog');
          modal.setAttribute('aria-modal', 'true');
          modal.append(document.createElement('button'));
          defer(() => modal.remove());
          node.append(modal);
          return { update() { throw Error('Modal update failed'); } };
        },
      }),
    });
    const before = container.querySelectorAll('[role=dialog]').length;
    faulty.send('update');
    const cleanup = [before, container.querySelectorAll('[role=dialog]').length, errors,
      peer.inert, document.activeElement === search, search.value, search.selectionStart,
      search.selectionEnd, search.selectionDirection];
    faulty.close();
    adjacent.close();

    // Private descendants report through emit. Ordinary siblings still
    // bubble to the same handlers, regardless of mutable DOM attributes.
    const wrapper = mount(container, {
      ...app,
      view: () => N.element(N.Stack)([])([
        N.on_click('outer-click'), N.on_input(value => 'outer-input:' + value),
      ])([progress(0), N.button([])([N.text('Public')]), N.input('public')([])]),
    }, {
      ...options,
      widgets: registerWidgets({
        ...ordersProgress,
        mount({ node, defer }) {
          const button = document.createElement('button');
          const input = document.createElement('input');
          input.value = 'private';
          node.append(button, input);
          defer(() => { button.remove(); input.remove(); });
          return { update() {} };
        },
      }),
    });
    const [privateButton, publicButton] = container.querySelectorAll('button');
    const [privateInput, publicInput] = container.querySelectorAll('input');
    privateButton.parentNode.removeAttribute('data-widget');
    publicInput.setAttribute('data-widget', 'OrdersProgress');
    privateButton.click();
    privateInput.dispatchEvent(new Event('input', { bubbles: true }));
    const privateCount = wrapper.log.length;
    publicButton.click();
    publicInput.dispatchEvent(new Event('input', { bubbles: true }));
    const delegation = [privateCount, wrapper.log];
    wrapper.close();
    container.remove();
    peer.remove();
    return { focus, stale, cleanup, delegation };
  });
  assert.deepEqual(result, {
    focus: [true, 'applied', true],
    stale: ['replaced', true, 1, 4],
    cleanup: [1, 0, ['Modal update failed'], false, true, 'independent', 2, 6, 'backward'],
    delegation: [0, ['outer-click', 'outer-input:public']],
  });
}
