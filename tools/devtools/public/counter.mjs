import * as Counter from '/dist/Counter.js';
import * as Workspace from '/dist/Workspace.js';
import { project } from '/dist/Ui/Web.js';
import { checked } from '/web/state.mjs';
import { inspectRoot } from './session.mjs';
import { connect, panel } from './panel.mjs';

const roots = new Map();
const host = { project, validate: Counter.validate };
const counter = document.querySelector('[data-ui-root]');
roots.set(counter.dataset.uiRoot, inspectRoot(counter, Counter.app, {
  ...host, codec: Counter.messages,
  command: count => ({ name: 'Save', count }),
  run: count => Counter.Saved(count),
}));

// Each child supplies a schema and a typed constructor that lifts messages
// into the root. Paths and tags use wire data, never compiler-generated IDs.
if (new URLSearchParams(location.search).has('workspace')) {
  const container = document.createElement('div');
  container.dataset.uiRoot = 'workspace';
  counter.after(container);
  const path = key => 'Workspace/Counter[' + key + ']';
  roots.set('workspace', inspectRoot(container, Workspace.app, {
    ...host, codec: Workspace.messages,
    instances: model => [
      { path: 'Workspace', model: { visible: model.visible }, props: {}, stores: {}, codec: Workspace.messages },
      ...Workspace.children(model).map(child => ({
        ...child, path: path(child.key), codec: Counter.messages, lift: Workspace.At(child.key),
      })),
    ],
    describe(msg) {
      const message = JSON.parse(checked(Workspace.messages.encode(msg)));
      return message._tag === 'At'
        ? { path: path(message._0), message: message._1 } : { path: 'Workspace', message };
    },
    command: work => ({ name: 'Save', ...work }),
    run: work => Workspace.At(work.key)(Counter.Saved(work.count)),
  }));
}
if (new URLSearchParams(location.search).has('editors')) {
  const { inspectEditors } = await import('./editors.mjs');
  const container = document.createElement('div');
  container.dataset.uiRoot = 'editors';
  counter.after(container);
  roots.set('editors', inspectEditors(container, host));
}
const disconnect = Array.from(roots, ([id, root]) => connect(id, root));
const dispose = panel(roots);
addEventListener('pagehide', () => {
  disconnect.forEach(stop => stop());
  dispose();
  roots.forEach(root => root.close());
}, { once: true });
