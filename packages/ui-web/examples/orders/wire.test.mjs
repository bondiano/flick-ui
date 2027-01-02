import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import * as Wire from './dist/Orders/Wire.js';
import * as Table from './dist/Orders/Table.js';
import { open } from '../../../../tools/devtools/test/browser.mjs';
import { connection } from './live-connection.mjs';
import { candidate } from './live-protocol.mjs';

const fixtures = JSON.parse(await readFile(new URL('fixtures/wire-v1.json', import.meta.url), 'utf8'));
const base = fixtures.mounts[0].value;
const packet = value => JSON.stringify(value);
const decoded = raw => Wire.read(raw).value;

test('wire v1: language-neutral corpus and encoded payload costs', t => {
  for (const { name, valid, value } of fixtures.mounts) {
    const frame = decoded(packet(value));
    assert.equal(!!frame, valid, name);
    if (valid) assert.deepEqual(JSON.parse(Wire.encode(frame)), value);
  }
  for (const { name, valid, value } of fixtures.patches) {
    const next = candidate(Wire, packet(value), base.root, base, true);
    assert.equal(!!next.frame, valid, name);
    if (!valid) continue;
    const canonical = Wire.diff(base)(next.frame);
    assert.deepEqual(JSON.parse(Wire.patch(canonical)), value);
    assert.deepEqual(next.frame.rows.map(r => r.id), value.order);
    if (name === 'one-status-change' || name === 'reorder') {
      const bytes = Buffer.byteLength(Wire.patch(canonical));
      const full = Buffer.byteLength(Wire.encode(next.frame));
      t.diagnostic(name + ' · JSON UTF-8 bytes · patch ' + bytes + ' · mount ' + full);
      assert.ok(bytes < full);
    }
  }
  for (const { name, valid, value } of fixtures.events) {
    const event = Wire.read_event(packet(value)).value;
    assert.equal(!!event && Wire.permitted(base)(event), valid, name);
    if (valid) assert.deepEqual(JSON.parse(Wire.envelope(event)), value);
  }
});

test('wire v1: a corrupt final edit leaves one consistent binding set and one bounded resync', () => {
  const update = fixtures.patches[0].value;
  const [first, second] = base.rows;
  const last = { ...second, binding: 'ship:' + first.id };
  const faults = [
    packet(update).slice(0, -2),
    packet({ ...update, root: 'other' }),
    packet({ ...update, epoch: 'other' }),
    packet({ ...update, generation: 3 }),
    packet({ ...update, revision: 6, base: 5 }),
    packet({ ...update, widget: 2 }),
    packet({ ...update, rows: [update.rows[0], last] }),
    packet({ ...update, order: [first.id, second.id, '789'] }),
    packet({ ...update, props: { ...update.props, page: 0 } }),
    packet({ ...update, preventDefault: 'javascript:never()' }),
    packet({ ...base, revision: 5, props: { ...base.props, notice: 'Я'.repeat(8193) } }),
  ];
  for (const fault of faults) {
    const timers = new Map(), sent = [], applied = [], outcomes = [];
    const clock = { setTimeout(fn, ms) { timers.set(fn, ms); return fn; }, clearTimeout(fn) { timers.delete(fn); } };
    const peer = { readyState: 1, send(text) { sent.push(JSON.parse(text)); }, close() {} };
    const channel = connection({
      Wire, key: 'main', tab: base.root, clock, open: () => peer,
      apply(frame) { applied.push(frame); return true; }, state(name, detail) { outcomes.push([name, detail]); },
    });
    channel.start();
    peer.onopen();
    const deliver = peer.onmessage;
    deliver({ data: packet(base) });
    deliver({ data: packet(base) });
    deliver({ data: packet({ ...base, revision: 3 }) });
    deliver({ data: fault });
    deliver({ data: packet(update) });
    assert.equal(channel.ready, false);
    assert.equal(channel.send(Wire.event(Table.Search('private'))), false);
    assert.deepEqual(applied, [base]);
    assert.deepEqual(sent.slice(1), [{ ack: 4 }]);
    assert.deepEqual([...timers.values()], [500]);
    if (fault.includes('preventDefault')) assert.deepEqual(outcomes.at(-1), ['offline', 'predicate']);
    channel.close();
    assert.equal(timers.size, 0);
  }
});

// A second, local presentation deliberately exercises controlled values and
// nested owners. The server still sends only the same checked row records.
export function wireCases(server) {
  test('wire v1: keyed differential commits, nested controls and synchronous binding revocation', { timeout: 30000 }, async t => {
    const page = await open(t, await server(t, { env: { FLICK_ORDERS_MODULES: '1' } }) + '/live.html');
    await page.locator('[data-revision="0"]').waitFor();
    const result = await page.evaluate(async base => {
      const Wire = await import('/Orders/Wire.js');
      const N = await import('/Ui/Node.js');
      const { root_path } = await import('/Ui/Core.js');
      const { tableRegion } = await import('/live-region.mjs');
      const { candidate } = await import('/live-protocol.mjs');
      const make = () => document.body.appendChild(document.createElement('section'));
      const slot = make(), reference = make(), editor = make();
      const table = tableRegion(slot), full = tableRegion(reference);
      const editors = tableRegion(editor, frame => {
        const scope = name => ({ path: root_path(name), generation: frame.generation });
        const rows = frame.rows.map(row => N.keyed(row.id)(N.element(N.Stack)([])([])([
          N.Boundary(scope(row.id))([
            N.element(N.Input)([{ name: 'value', value: row.customer }, { name: 'aria-label', value: row.amount }])([])([]),
            N.element(N.Button)([])([N.on_click(frame.revision)])([N.text('Select')]),
          ]),
        ])));
        return N.Boundary(scope('editors'))(rows);
      });
      const check = (ok, step) => { if (!ok) throw Error('wire step ' + step); };
      const initialRows = base.rows;
      let current;
      let commits = 0;
      const commit = rows => {
        const frame = { ...base, rows, revision: base.revision + commits };
        const raw = current ? Wire.patch(Wire.diff(current)(frame)) : Wire.encode(frame);
        const next = candidate(Wire, raw, base.root, current, !!current);
        check(next.frame && next.frame.rows.length === rows.length, 'decode');
        const prior = slot.querySelector('button');
        table.commit(next.frame, !current, () => {
          check(!prior || table.click(prior) === undefined, 'unpublished binding');
          return true;
        });
        editors.commit(next.frame, !current, () => true);
        full.commit(frame, true, () => true);
        check(slot.innerHTML === reference.innerHTML, 'full render');
        const actual = [...slot.querySelectorAll('tbody tr')];
        check(actual.length === rows.length, 'row count');
        for (const [i, row] of rows.entries()) {
          const tr = actual[i];
          check(tr.dataset.uiKey === row.id && tr.cells[1].textContent === row.customer, 'order/text');
          check(!!tr.querySelector('button') === !!row.binding, 'capability');
          const group = editor.children[i];
          check(group.querySelector('input').value === row.customer, 'controlled value');
          check(group.querySelector('input').getAttribute('aria-label') === row.amount, 'attribute');
          check(editors.click(group.querySelector('button')) === frame.revision, 'handler identity');
        }
        current = next.frame;
        commits++;
      };
      commit(initialRows);
      const [a, b, c] = initialRows;
      const button = slot.querySelector('button');
      const entry = editor.querySelector('input');
      const child = editor.querySelector('button');
      const sibling = slot.querySelector('tbody tr');
      entry.value = 'uncommitted edit';
      commit([c, b, a]);
      check(sibling === slot.querySelector('tbody tr:last-child'), 'move row');
      check(entry === editor.lastElementChild.querySelector('input'), 'move control');
      check(child === editor.lastElementChild.querySelector('button'), 'move button');
      check(table.click(button) === a.id, 'wide id');
      commit([c, b, { ...a, customer: '<img src=x onerror=alert(1)>', amount: '₽', binding: '' }]);
      check(!slot.querySelector('img') && !slot.querySelector('button'), 'inert data');
      check(!button.isConnected && table.click(button) === undefined, 'revocation');
      commit([]);
      check(slot.querySelector('[role=status]').textContent === 'Заказы не найдены', 'empty');
      commit(initialRows);
      check(button !== slot.querySelector('button') && table.click(button) === undefined, 'reinsert');
      let seed = 41;
      for (let i = 0; i < 80; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const rows = initialRows.filter((_, n) => seed & 1 << n);
        if (seed & 8) rows.reverse();
        commit(rows.map((row, n) => n ? row : { ...row, amount: i + ' ₽' }));
      }
      table.close();
      editors.close();
      full.close();
      return { commits, idle: !editor.childElementCount && !slot.childElementCount && !reference.childElementCount };
    }, base);
    assert.deepEqual(result, { commits: 85, idle: true });
  });
}
