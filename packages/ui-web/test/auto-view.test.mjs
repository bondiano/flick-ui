import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { compileViews } from '../compiler/compile.mjs';
import { validate } from '../dist/Ui/Html.js';
import { projector } from '../js/projection.mjs';
import { compileView } from '../js/view.mjs';
import { runBrowser } from './driver.mjs';

const root = new URL('../', import.meta.url);
const metadata = Symbol.for('flick.ui.view');

async function build(t, profile) {
  const cache = new URL('.flick/', root);
  await mkdir(cache, { recursive: true });
  const dir = await mkdtemp(new URL('auto-view-', cache));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await promisify(execFile)('flick', [
    'build', '--project', 'fixtures/auto-view', '--offline', '--warnings-as-errors',
    '--profile', profile, '--target', 'js', '--emit-ir=json', '--out-dir', dir,
  ], { cwd: root, timeout: 120000 });
  const file = join(dir, 'AutoExample.js');
  const output = () => readFile(file, 'utf8');
  // A local Node module can coexist with Ui.Node in the same project.
  await writeFile(join(dir, 'Node.js'), 'export const stack = null;');
  const source = 'import * as otherNode from "./Node.js";\n' + await output();
  await writeFile(file, source);
  await compileViews(dir);
  const first = await output();
  await compileViews(dir);
  assert.equal(await output(), first, 'repeated compilation must be idempotent');
  assert.match(first, /\.textElement\(/, 'lower the local button helper');
  const irPath = join(dir, 'program.ir.json');
  const ir = JSON.parse(await readFile(irPath, 'utf8'));
  const trusted = ir.lang;
  ir.lang = trusted.filter(item => item.lang !== 'list_map');
  await writeFile(irPath, JSON.stringify(ir));
  await compileViews(dir);
  assert.equal(await output(), source, 'unknown map must revoke previously compiled code');
  ir.lang = trusted;
  await writeFile(irPath, JSON.stringify(ir));
  await compileViews(dir);
  const load = path => import(pathToFileURL(join(dir, path)).href);
  const { project } = await load('Ui/Web.js');
  if (profile === 'release') await runBrowser(t, root, '', pathToFileURL(dir + '/'));
  const { replay } = await load('Ui/Log.js');
  return { ...await load('AutoExample.js'), replay, render: projector(project, validate) };
}

// Include dispatched messages in the comparison. A stale closure can leave
// correct text on screen while the click still selects the old label.
function snapshot(items) {
  return items.map(item => item.tag === undefined ? item.text : {
    tag: item.tag, key: item.key, attrs: item.attrs, children: snapshot(item.children),
    events: item.events.map(event => [event.name, ...event.dispatch('')]),
  });
}

function counted(items, reads) {
  return new Proxy(items, {
    get(target, key) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads.push(Number(key));
      return target[key];
    },
  });
}

function persistentUpdates({ app, render, update, replay, Rename, Select }) {
  const reads = [];
  const fresh = i => ({ key: String(i), label: 'row ' + i });
  const expected = Array.from({ length: 4097 }, (_, i) => fresh(i));
  const initial = { ...app.init, rows: counted(expected.slice(), reads) };
  const present = compileView(app[metadata], render);
  present(initial);
  let model = initial;
  let log = app.log;
  for (const [index, label] of [[2048, 'first'], [4096, 'last'], [0, 'start'], [2048, '<changed>']]) {
    const message = Rename(index)(label);
    const previous = model.rows[index];
    reads.length = 0;
    const [next, commands] = app.update(model)(message);
    assert.ok(reads.length < 40, 'point update read ' + reads.length + ' source items');
    assert.deepEqual(commands, []);
    assert.deepEqual(model.rows[index], expected[index]);
    assert.equal(model.rows[index], previous);
    expected[index] = { key: String(index), label };
    assert.deepEqual(next.rows[index], expected[index]);
    assert.equal(next.rows[31], initial.rows[31]);
    const button = present(next)[0].children[1].children[index];
    assert.equal(button.children[0].text, label);
    assert.deepEqual(button.events[0].dispatch('')[1].value, Select(label));
    log = app.record(message)(commands)(log);
    model = next;
  }
  assert.equal(Array.isArray(model.rows), true);
  assert.equal(model.rows.length, expected.length);
  assert.deepEqual([...model.rows], expected);
  assert.deepEqual(initial.rows[2048], fresh(2048));
  const buttons = render(app.view(model))[0].children[1].children;
  assert.deepEqual(buttons.map(item => item.children[0].text), expected.map(item => item.label));
  const [replayed, commands] = replay(update)(initial)(log);
  assert.deepEqual(commands, []);
  assert.deepEqual([...replayed.rows], expected);

  const encoded = app.encode('large')(model).success;
  assert.deepEqual(JSON.parse(encoded).state, { ...app.init, rows: expected });
  const hydrated = app.decode('large')(encoded).success;
  const [edited] = app.update(hydrated)(Rename(4096)('again'));
  assert.equal(edited.rows[4096].label, 'again');
  assert.equal(edited.rows[2048].label, '<changed>');
  assert.equal(hydrated.rows[4096].label, 'last');
}

for (const profile of ['debug', 'release']) {
  test(profile + ' infers independent List.map regions and captured fields from an ordinary view', async t => {
    const fixture = await build(t, profile);
    const { app, fallback, editors, dynamic, render, Rename, Select, Prefix } = fixture;
    assert.equal(typeof app[metadata], 'function');
    for (const program of [fixture.controls, fixture.simple]) {
      assert.equal(typeof program[metadata], 'function', program.name);
      const draw = compileView(program[metadata], render);
      const [initial] = draw(program.init);
      const [input, row] = initial.children;
      assert.deepEqual(input.events[0].dispatch('draft')[1].value, Select('draft'));
      assert.deepEqual(row.children[1].attrs, [
        { name: 'data-ui-key', value: 'b' }, { name: 'type', value: 'button' },
      ]);
      const [draft, commands] = program.update(program.init)(Select('draft'));
      assert.deepEqual(commands, []);
      const [typed] = draw(draft);
      assert.equal(typed.children[1], row, 'draft changes skip the keyed actions');
      assert.deepEqual(typed.children[0].attrs, [
        { name: 'value', value: 'draft' }, { name: 'aria-label', value: '# Title' },
      ]);
      const [changed] = program.update(draft)(Rename(1)('Bea'));
      const [patched] = draw(changed);
      assert.equal(patched.children[0], typed.children[0], 'renaming preserves the input');
      const action = patched.children[1].children[1];
      assert.equal(action.children[0].text, 'Bea');
      assert.deepEqual(action.events[0].dispatch('')[1].value, Select('Bea'));
      assert.deepEqual(snapshot([patched]), snapshot(render(program.view(changed))));
      const [relabeled] = program.update(changed)(Prefix('New'));
      const [labeled] = draw(relabeled);
      assert.equal(labeled.children[1], patched.children[1]);
      assert.equal(labeled.children[0].attrs[1].value, 'New Title');
    }
    const { fixed_layout: fixed, changing_layout: changing } = fixture;
    assert.equal(typeof fixed[metadata], 'function');
    const toolbar = compileView(fixed[metadata], render);
    const [modified] = fixed.update(fixed.init)(Select('Edited'));
    for (const model of [fixed.init, modified]) {
      const tree = toolbar(model);
      assert.deepEqual(snapshot(tree), snapshot(render(fixed.view(model))));
      assert.equal(tree[0].children[1].attrs.find(a => a.name === 'data-gap').value, '8');
    }
    assert.equal(changing[metadata], undefined, 'computed spacing requires a full render');
    const gap = model => render(changing.view(model))[0].attrs.find(a => a.name === 'data-gap').value;
    assert.deepEqual([gap(changing.init), gap(modified)], ['4', '6']);
    assert.equal(fallback[metadata], undefined);
    const [empty] = fallback.update(fallback.init)(Select(''));
    assert.deepEqual(snapshot(render(fallback.view(empty))), ['Empty']);
    assert.equal(dynamic[metadata], undefined, 'a model-dependent class must not be frozen');
    const [styled] = dynamic.update(dynamic.init)(Select('changed'));
    assert.equal(render(dynamic.view(styled))[0].attrs.find(a => a.name === 'class').value, 'changed');

    // The row parameter shadows the model. The nested event handler still
    // needs both the captured row and its distinct input snapshot.
    const inputs = compileView(editors[metadata], render)(editors.init);
    const handler = inputs[0].children[1].events[0];
    assert.deepEqual(handler.dispatch('!')[1].value, Select('Bo!'));
    assert.deepEqual(snapshot(inputs), snapshot(render(editors.view(editors.init))));

    const present = compileView(app[metadata], render);
    const rows = [];
    const other = [];
    const model = {
      ...app.init, rows: counted(app.init.rows, rows), other: counted(app.init.other, other),
    };
    const [{ children }] = present(model);
    assert.equal(children[0].text, 'Title: Team');
    assert.equal(children[1].attrs.find(a => a.name === 'class').value, 'fixed rows');
    assert.equal(children[2].children[0].text, '#Cat#Dog');
    const original = children[1].children[0];
    const [renamed] = app.update(model)(Rename(1)('Bea'));
    // Native List.set may copy the array. Count only the view's reads.
    rows.length = other.length = 0;
    const edited = present(renamed);
    assert.deepEqual(rows, [1]);
    assert.deepEqual(other, []);
    const buttons = edited[0].children[1].children;
    assert.equal(buttons[0], original);
    assert.deepEqual(buttons[1].events[0].dispatch('')[1].value, Select('Bea'));
    assert.deepEqual(snapshot(edited), snapshot(render(app.view(renamed))));

    const [selected] = app.update(renamed)(Select('Bea'));
    other.length = 0;
    const titled = present(selected);
    assert.deepEqual(other, []);
    assert.equal(titled[0].children[0].text, 'Title: Bea');
    assert.deepEqual(snapshot(titled), snapshot(render(app.view(selected))));

    const [changed] = app.update(selected)(Prefix('!'));
    const prefixed = present(changed);
    assert.equal(prefixed[0].children[1], titled[0].children[1]);
    assert.equal(prefixed[0].children[2].children[0].text, '!Cat!Dog');
    assert.deepEqual(snapshot(prefixed), snapshot(render(app.view(changed))));
    await t.test('List.set preserves large snapshots, click bindings and replay', () => persistentUpdates(fixture));
  });
}
