// Optional #44 comparison. Generate named adapters in a disposable copy
// of the same editor page. Neither the plugin nor the release graph imports it.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const web = fileURLToPath(new URL('../../packages/ui-web/', import.meta.url));
const source = await readFile(join(web, 'src/Ui/EditorExample.fl'), 'utf8');
const slots = [
  { factory: 'editor', arg: 'key', props: 'String', key: 'key', output: 'Draft', route: 'Submitted', branch: 'left' },
  { factory: 'dialog', arg: 'draft', props: 'Draft', key: 'draft.key', output: 'String', route: 'Confirmed', branch: 'right' },
];

function generate(page) {
  const wrappers = [];
  for (const { factory, arg, props, key, output, route, branch } of slots) {
    const call = 'S.child ' + key + ' (' + factory + ' ' + arg + ') ' + route + ' |> S.' + branch;
    assert.equal(page.split(call).length, 2, 'expected one placement of ' + factory);
    const name = factory + '_slot';
    wrappers.push(name + ' : ' + props + ' -> (' + output + ' -> Msg) ->{Context.Read Labels} Part',
      'let ' + name + ' ' + arg + ' send = ' + call.replace(route, 'send'), '');
    const mapped = 'fun ' + arg + ' -> ' + call;
    page = page.includes(mapped)
      ? page.replace(mapped, name + ' _ ' + route)
      : page.replace(call, name + ' ' + arg + ' ' + route);
  }
  return page.replace('view : Page -> List Part', wrappers.join('\n') + '\nview : Page -> List Part');
}

await mkdir(join(web, '.flick'), { recursive: true });
const dir = await mkdtemp(join(web, '.flick/slots-'));
const flick = (...args) => execFileSync('flick', ['--offline', ...args], { cwd: dir, encoding: 'utf8', stdio: 'pipe' });
const load = name => import(pathToFileURL(join(dir, 'dist', name + '.js')).href);
try {
  await mkdir(join(dir, 'src'));
  for (const file of ['flick.toml', 'flick.lock']) {
    await copyFile(join(web, 'fixtures/auto-view', file), join(dir, file));
  }
  const modules = new Map([['Direct', source], ['Lifted', generate(source)]]);
  const put = (name, body) => writeFile(join(dir, 'src', name + '.fl'), body.replace('Ui.EditorExample', name));
  for (const [name, body] of modules) await put(name, body);
  flick('build', '--profile', 'release', '--target', 'js', '--warnings-as-errors');
  const { project } = await load('Ui/Web');
  const { format_path } = await load('Ui/Core');
  const { owners } = await load('Ui/Tree');
  const render = project({ text: text => ({ text }), element: item => item });
  for (const name of modules.keys()) {
    const bytes = await readFile(join(dir, 'dist', name + '.js'));
    const { app } = await load(name);
    let state = app.init;
    function dispatch(tag, event, text = '') {
      const row = render(app.view(state)).find(node => node.tag === 'form');
      const target = tag === 'form' ? row : row.children.find(node => node.tag === tag);
      const [, msg] = target.events.find(binding => binding.name === event).dispatch(text);
      const [next, work] = app.update(state)(msg.value);
      assert.deepEqual(work, []);
      state = next;
    }
    dispatch('input', 'input', 'Анна');
    dispatch('form', 'submit');
    const paths = owners(state).map(owner => format_path(owner.path));
    assert.deepEqual(paths, ['Orders', 'Orders/Editor[A]', 'Orders/Editor[B]', 'Orders/Review[A]']);
    assert.equal(render(app.view(state)).at(-1).children[0].children[0].text, 'Анна');
    console.log(name, bytes.length, 'bytes', gzipSync(bytes).length, 'gzip', paths.join(' '));
  }

  // The compiler must underline the incorrect mapper in both authored calls.
  const invalid = new Map();
  for (const [name, body] of modules) {
    const bad = body.replace(' Submitted |>', ' Confirmed |>').replace('editor_slot _ Submitted', 'editor_slot _ Confirmed');
    await put(name, bad);
    invalid.set(name, Buffer.from(bad.replace('Ui.EditorExample', name)));
  }
  assert.throws(() => flick('check', '--diagnostics', 'json'), failure => {
    const errors = failure.stderr.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(errors.length, 2);
    for (const { path, code, range, message } of errors) {
      const name = path.split('/').at(-1).slice(0, -3);
      const file = invalid.get(name);
      assert.equal(code, 'FLICK-T003');
      assert.equal(file.subarray(range.start, range.end).toString(), 'Confirmed');
      assert.match(message, /(?:Draft|\{ key : String; value : String \}) -> .*String -> Msg/);
      invalid.delete(name);
      console.log(name, 'Confirmed', message);
    }
    return true;
  });
} finally {
  await rm(dir, { recursive: true, force: true });
}
