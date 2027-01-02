import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { scratch } from './project.mjs';
import { contracts } from '../generations.mjs';
import { repository } from '../public/preview-fixture.mjs';
import { widgetSlot } from '../public/widget-slot.mjs';
import { open } from './browser.mjs';

test('a command change is independent of the model and the label', () => {
  const versions = value => contracts(new Map([
    ['App.js', 'import * as R from "./Requests.js";\nexport const view = () => "' + value.label + '";\nexport const update = () => ' + value.update],
    ['Requests.js', 'export const policy = "' + value.policy + '";'],
  ]), 'App.js');
  const before = versions({ label: 'a', policy: 'Latest', update: 1 });
  assert.deepEqual(versions({ label: 'b', policy: 'Latest', update: 1 }), before);
  assert.notEqual(versions({ label: 'a', policy: 'Latest', update: 2 }).behavior, before.behavior);
  assert.notEqual(versions({ label: 'a', policy: 'Queue', update: 1 }).commands, before.commands);
});

test('a retired owner cannot deliver to a replacement or resubmit an uncertain write', () => {
  const fixture = repository('populated', () => {}, () => {});
  const owner = {};
  const stop = fixture.subscribe(owner, () => {});
  fixture.start(owner, { action: 'write', id: '42' }, () => assert.fail('obsolete completion'));
  fixture.retire(owner);
  stop();
  fixture.finish('reply');
  const current = {};
  fixture.subscribe(current, () => {});
  fixture.start(current, { action: 'write', id: '42' }, outcome => assert.equal(outcome, 'lost'));
  assert.equal(fixture.stats().writes, 1);
  fixture.resolve(id => assert.equal(id, '42'));
  fixture.close();
  assert.equal(fixture.stats().subscriptions, 0);
});

test('flick dev keeps two keyed drafts and a single write across builds and errors', { timeout: 360000 }, async t => {
  const { project, start, close } = await scratch({ localOrders: true });
  t.after(close);
  const page = await open(t, await start() + '/preview?story=populated');
  page.setDefaultTimeout(90000);
  const note = page.getByLabel('Order note');
  const filter = page.locator('form input');
  const stats = page.locator('#stats');
  await filter.fill('Ann');
  await filter.press('Enter');
  await page.waitForFunction(() => document.getElementById('stats').textContent.includes('Reads 1'));
  await page.locator('#pause').click();
  await page.locator('#reply').click();
  await filter.fill('Анна');
  await page.locator('#previous').click();
  const earlier = await page.locator('#history').innerText();
  assert.ok(earlier.length > 0);
  await note.fill('Ship later');
  await note.evaluate(input => {
    input.setSelectionRange(1, 4, 'backward');
    window.inputs = Array.from(document.querySelectorAll('input'));
  });
  const retained = async () => {
    assert.equal(await page.locator('#history').innerText(), earlier);
    assert.equal(await filter.inputValue(), 'Анна');
    assert.equal(await note.inputValue(), 'Ship later');
    assert.deepEqual(await note.evaluate(input => [input === document.activeElement,
      input.selectionStart, input.selectionEnd, input.selectionDirection,
      window.inputs.every(node => node.isConnected)]), [true, 1, 4, 'backward', true]);
    assert.match(await stats.innerText(), /Mounts 2 · Subscriptions 2/);
    assert.equal(await page.locator('#story').inputValue(), 'populated');
  };
  const css = resolve(project, 'public/preview.css');
  await writeFile(css, await readFile(css, 'utf8') + '\n#stage { padding-top: 37px }\n');
  await page.waitForFunction(() => getComputedStyle(document.getElementById('stage')).paddingTop === '37px');
  await retained();
  const widget = resolve(project, 'public/preview-widget.mjs');
  const adapter = await readFile(widget, 'utf8');
  await writeFile(widget, adapter.replace('size.observe(stage);', 'size.observe(stage); throw Error("attach failed");'));
  await page.getByText('Stage size unavailable', { exact: true }).waitFor();
  await retained();
  await writeFile(widget, adapter.replace('Stage width', 'Measured width'));
  await page.getByText(/^Measured width /).waitFor();
  await retained();
  const filters = resolve(project, 'orders/src/Orders/Filters.fl');
  const template = await readFile(filters, 'utf8');
  await writeFile(filters, template.replace('Найти', 'Искать'));
  await page.getByText('Искать', { exact: true }).waitFor();
  await retained();
  const path = resolve(project, 'src/Note.fl');
  const source = await readFile(path, 'utf8');
  const changed = source.replace('Clear note', 'Discard note');
  await note.dispatchEvent('compositionstart');
  const received = page.waitForResponse(response => /build\/\d+\/Note.js$/.test(response.url()));
  await writeFile(path, changed);
  await received;
  assert.equal(await page.getByText('Clear note', { exact: true }).count(), 1);
  await note.dispatchEvent('compositionend');
  await page.getByText('Discard note', { exact: true }).waitFor();
  await retained();
  await writeFile(path, changed + '\nlet broken =\n');
  await page.getByRole('alert').waitFor();
  assert.match(await page.getByRole('alert').innerText(), /Note\.fl/);
  await retained();
  await writeFile(path, source);
  await page.getByText('Clear note', { exact: true }).waitFor();
  await retained();
  assert.match(await stats.innerText(), /Reads 1 · Writes 0/);
  await page.locator('#pause').click();
  assert.match(await stats.innerText(), /Idle/);
  await page.locator('#reverse').click();
  assert.equal(await note.inputValue(), 'Ship later');
  await page.locator('#story').selectOption('empty');
  await page.locator('#story').selectOption('populated');
  await filter.fill('Анна');
  await note.fill('Ship later');
  await page.getByRole('button', { name: /1042/ }).click();
  await page.locator('#lose').click();
  await writeFile(path, changed.replace('C.stay { draft = "" }', 'C.stay { draft = "updated" }'));
  await page.getByText('Discard note', { exact: true }).waitFor();
  assert.equal(await note.inputValue(), '');
  assert.equal(await filter.inputValue(), 'Анна');
  assert.match(await stats.innerText(), /Writes 1[\s\S]*Unconfirmed #1042/);
  await note.fill('Stale');
  await writeFile(path, source.replaceAll('draft', 'memo').replace('Clear note', 'Reset note'));
  await page.getByText('Reset note', { exact: true }).waitFor();
  assert.equal(await note.inputValue(), '');
  assert.equal(await filter.inputValue(), 'Анна');
  assert.match(await page.locator('#timeline').innerText(), /Editor\[B\].*model or message schema/);
  assert.match(await stats.innerText(), /Writes 1[\s\S]*Unconfirmed #1042/);
  await page.locator('#receipt').click();
  await page.locator('#verify').click();
  await page.getByText('Replay verified · no effects').waitFor();
  assert.match(await stats.innerText(), /Writes 1/);
  await page.locator('#story').selectOption('counter');
  await page.getByText('Increment', { exact: true }).click();
  const counter = resolve(project, 'src/Counter.fl');
  const code = await readFile(counter, 'utf8');
  await writeFile(counter, code.replace('text "Increment"', 'text "First"'));
  await writeFile(counter, code.replace('text "Increment"', 'text "Second"'));
  await page.getByText('Second', { exact: true }).waitFor();
  assert.match(await page.locator('#stage').innerText(), /1/);
});

test('widget replacement retires observers once, including failed and superseded loads', async () => {
  const disposed = [];
  const failures = [];
  const output = {};
  const slot = widgetSlot({}, output, message => failures.push(message));
  const adapter = name => ({ attach({ cleanup }) {
    cleanup(() => disposed.push(name));
    if (name === 'broken') throw Error('bad adapter');
    output.textContent = name;
  } });
  await slot.replace(() => adapter('first'));
  await slot.replace(() => adapter('broken'));
  assert.equal(output.textContent, 'Stage size unavailable');
  assert.deepEqual(failures, ['Widget failed · bad adapter']);
  const delayed = slot.replace(() => adapter('obsolete'));
  await slot.replace(() => adapter('last'));
  await delayed;
  assert.equal(output.textContent, 'last');
  slot.close();
  slot.close();
  assert.deepEqual(disposed, ['first', 'broken', 'last']);
});

test('a changed key and a view read by update both invalidate the owner', () => {
  const versions = (key, caption, usage = 'x') => contracts(new Map([['App.js',
    'export const view = x => N.keyed("' + key + '")(N.text("' + caption + '"));\n' +
    'export const update = x => ' + usage + ';\nexport const app = { view: view };']]), 'App.js');
  assert.deepEqual(versions('a', 'one'), versions('a', 'two'));
  assert.notDeepEqual(versions('a', 'one'), versions('b', 'one'));
  assert.notDeepEqual(versions('a', 'one', 'view(x)'), versions('a', 'two', 'view(x)'));
});

test('a dependency view used by update participates in the behavior version', () => {
  const versions = (use, label) => contracts(new Map([
    ['App.js', 'import * as D from "./D.js";\nexport const ' + use + ' = x => D.view(x);'],
    ['D.js', 'export const view = x => "' + label + '";'],
  ]), 'App.js');
  assert.deepEqual(versions('view', 'a'), versions('view', 'b'));
  assert.notDeepEqual(versions('update', 'a'), versions('update', 'b'));
});
