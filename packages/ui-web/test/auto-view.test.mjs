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
  return { ...await load('AutoExample.js'), render: projector(project, validate) };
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

for (const profile of ['debug', 'release']) {
  test(profile + ' infers independent List.map regions and captured fields from an ordinary view', async t => {
    const { app, fallback, editors, render, Rename, Select, Prefix } = await build(t, profile);
    assert.equal(typeof app[metadata], 'function');
    assert.equal(fallback[metadata], undefined);
    const [empty] = fallback.update(fallback.init)(Select(''));
    assert.deepEqual(snapshot(render(fallback.view(empty))), ['Empty']);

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
  });
}
