import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { compileViews } from '../compiler/compile.mjs';
import { annotateSchemas } from '../compiler/schema.mjs';

const web = fileURLToPath(new URL('../', import.meta.url));

// The same module exports derived schemas for consumers that need them.
// A browser entry using only the client must be able to discard them.
const source = `module Browser exposing (Model, Msg(..), app, stateful)

import Ui.Core as Core
import Ui.Node as N
import Ui.Web as Web

type alias Model = { title : String }
  deriving Schema

type Msg = Change String | Reset
  deriving Schema

update : Model -> Msg -> Core.Next Model String
let update model = fun
  | Change title -> Core.stay { ...model; title }
  | Reset -> Core.stay { title = "" }

view : Model -> N.Node Msg
let view model = N.stack [N.text model.title]

app : Web.Client Model Msg String
let app = Web.client { name = "Browser"; init = { title = "Fresh" }; view; update }

stateful : String -> Web.Application Model Msg String
let stateful name = Web.application Model.schema { name; init = app.init; view; update }
`;

async function fixture(t) {
  const cache = join(web, '.flick');
  await mkdir(cache, { recursive: true });
  const dir = await mkdtemp(join(cache, 'schema-client-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const file of ['flick.toml', 'flick.lock']) {
    await copyFile(join(web, 'fixtures/auto-view', file), join(dir, file));
  }
  await mkdir(join(dir, 'src'));
  await writeFile(join(dir, 'src/Browser.fl'), source);
  await promisify(execFile)('flick', [
    'build', '--project', dir, '--offline', '--warnings-as-errors',
    '--profile', 'release', '--target', 'js', '--emit-ir=json',
  ], { cwd: web, timeout: 120000 });
  const dist = join(dir, 'dist');
  const reports = await compileViews(dist);
  assert.ok(reports.some(row => row.name === 'Browser.app' && !row.skipped));
  const file = join(dist, 'Browser.js');
  const annotated = annotateSchemas(await readFile(file, 'utf8'));
  assert.equal(annotateSchemas(annotated), annotated);
  await writeFile(file, annotated);
  return dist;
}

async function bundle(dist, contents) {
  const { outputFiles, metafile } = await build({
    stdin: { contents, resolveDir: dist }, format: 'esm', bundle: true,
    minify: true, write: false, metafile: true,
  });
  const { inputs } = Object.values(metafile.outputs)[0];
  const schemas = Object.keys(inputs).filter(file =>
    inputs[file].bytesInOutput && /\/(?:rt\/schema\w*|_flick\/(?:Schema|Codec))\.js$/.test(file));
  const module = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
  return { module, schemas };
}

test('client drops unused schemas while a stateful consumer keeps validated snapshots', async t => {
  const dist = await fixture(t);
  const browser = await bundle(dist, 'export { app, Change } from "./Browser.js";');
  assert.deepEqual(browser.schemas, []);
  const { app, Change } = browser.module;
  assert.equal(typeof app[Symbol.for('flick.ui.view')], 'function');
  assert.equal('encode' in app || 'decode' in app, false);
  assert.deepEqual(app.update(app.init)(Change('After')), [{ title: 'After' }, []]);

  const server = await bundle(dist, 'export { stateful } from "./Browser.js";');
  assert.ok(server.schemas.length > 0);
  const stateful = server.module.stateful('Browser');
  const snapshot = stateful.encode('panel')(stateful.init).success;
  assert.deepEqual(stateful.decode('panel')(snapshot).success, { title: 'Fresh' });
  assert.equal(stateful.decode('other')(snapshot).failure, 'incompatible root snapshot');
  const invalid = JSON.stringify({ ...JSON.parse(snapshot), state: { title: 42 } });
  assert.equal(stateful.decode('panel')(invalid).failure, 'invalid root model');
});

test('schema annotations skip other exports, generic schemas and unknown emitter layouts', () => {
  const source = [
    'export const value = /*#__PURE__*/ $rt_schemaRecordOf(fields);',
    'export const Box$schema = item => $m_Schema.unsafe_record([item]);',
    'export const Test$schema = /*#__PURE__*/ other(perform());',
    'export const Data$schema = /*#__PURE__*/ $rt_schemaRecordOf(fields); observe();',
    'export const More$schema = /*#__PURE__*/ $rt_schemaRecordOf(fields);\nobserve();',
  ].join('\n\n');
  assert.equal(annotateSchemas(source), source);
});
