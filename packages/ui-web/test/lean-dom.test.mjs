import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { definitions } from '../compiler/bundle.mjs';
import { mount as fullMount } from '../js/dom.mjs';

async function host(features) {
  const { outputFiles } = await build({
    stdin: {
      contents: "export { mount } from './dom.mjs'; export { projector } from './projection.mjs';",
      resolveDir: fileURLToPath(new URL('../js/', import.meta.url)),
    },
    define: definitions(features), bundle: true, minify: true, write: false,
    format: 'esm', target: 'es2022',
  });
  return outputFiles[0].text;
}

const lean = await host([]);
const { mount, projector } = await import('data:text/javascript;base64,' + Buffer.from(lean).toString('base64'));

test('a minimal build drops optional host implementations', async () => {
  const full = await host();
  for (const marker of ['data-widget-props', 'data-local-ref', 'data-ui-state',
    'aria-modal', 'flick.ui.view', 'lastOversizedBytes', 'observer-open']) {
    assert.ok(full.includes(marker), 'missing positive control: ' + marker);
    assert.ok(!lean.includes(marker), 'unexpected code in minimal host: ' + marker);
  }
  assert.throws(() => definitions(['unknown']), /Unknown DOM feature/);
});

const app = {
  init: 0, log: [], view: model => model,
  update: model => message => [model + message, []],
  record: message => () => log => [...log, message],
};

test('snapshot hydration requires a decoder before reading or mutating the DOM', () => {
  assert.throws(() => fullMount({}, app, { hydrate: true }), /decoder/);
});

test('a minimal root still validates, delegates input, records messages and revokes on close', () => {
  const events = new Map();
  const element = { setAttribute() {} };
  const doc = {
    defaultView: { AbortController },
    createDocumentFragment: () => ({ ownerDocument: doc, appendChild(node) { assert.equal(node, element); } }),
    createElement: tag => { assert.equal(tag, 'input'); return element; },
  };
  const root = {
    ownerDocument: doc, getAttribute() {}, hasAttribute: () => false, replaceChildren() {},
    addEventListener(name, listener, { signal }) {
      events.set(name, listener);
      signal.addEventListener('abort', () => events.delete(name));
    },
  };
  const validated = [];
  const host = mount(root, app, {
    project: api => model => [api.element({
      tag: 'input', generated: [], attrs: [{ name: 'value', value: String(model) }],
      children: [], key: {}, events: [{
        name: 'input', dispatch: value => [false, { _tag: 'Some', value: Number(value) }],
      }],
    })],
    validate: tag => attrs => () => {
      validated.push([tag, attrs[0].value]);
      return { _tag: 'Success' };
    },
  });
  assert.deepEqual([...events.keys()], ['click', 'input']);
  element.value = '7';
  events.get('input')({ type: 'input', target: element, composedPath: () => [element, root] });
  host.send(3);
  assert.equal(element.value, '10');
  assert.deepEqual(validated, [['input', '0'], ['input', '7'], ['input', '10']]);
  assert.deepEqual(host.log, [7, 3]);
  assert.equal(host.applyChunk('{}'), false);
  host.close();
  host.close();
  host.send(1);
  assert.equal(host.model, 10);
  assert.equal(events.size, 0);
});

test('unsupported mount options are rejected before touching the DOM', () => {
  for (const name of ['hydrate', 'widgets', 'local', 'history', 'trace', 'template', 'plan']) {
    assert.throws(() => mount({}, app, { [name]: true }), /disabled/);
  }
});

test('a widget decoder never becomes a delegated input binding in a lean build', () => {
  const render = projector(api => node => [api.element(node)], () => () => () => ({ _tag: 'Success' }));
  assert.throws(() => render({
    tag: 'span', key: { value: 'sample' }, children: [], generated: [],
    attrs: [{ name: 'data-widget', value: 'widget' }, { name: 'data-widget-key', value: 'sample' },
      { name: 'data-flick-preserve', value: '' }],
    events: [{ name: 'input', dispatch: () => assert.fail() }],
  }), /disabled/);
});
