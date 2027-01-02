import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { check } from '../js/check.mjs';
import { tree, layout, changes } from '../js/screen.mjs';

const item = (id, parent, tag, text = '', attrs = {}) => ({
  id, parent, tag, text, events: [], attrs: Object.entries(attrs).map(([name, value]) => ({ name, value })),
});
const lines = cells => cells.map(row => row.map(c => c.text).join(''));
const render = (items, width, active) => layout(tree(items), width, 16, active);

test('debug IR rejects a reachable Web helper precisely and ignores an unused one', async () => {
  const ir = JSON.parse(await readFile('dist/program.ir.json'));
  assert.deepEqual(check(ir, 'Demo.start'), []);
  assert.deepEqual(check(ir, 'Profile.good'), []);
  const errors = check(ir, 'Profile.bad');
  assert.equal(errors.length, 1);
  const [{ path, range, message }] = errors;
  assert.equal(path, 'fixtures/Profile.fl');
  assert.equal((await readFile(path)).subarray(range.start, range.end).toString(), 'N.Html');
  assert.match(message, /Ui.Node.Html is unsupported on the terminal/);
  assert.throws(() => check(ir, 'Missing.start'), /Missing terminal entry/);
});

test('release dependency direction stays opt-in', async () => {
  const { dependencies } = JSON.parse(await readFile('package.json'));
  assert.deepEqual(dependencies, { '@flick-lang/runtime': '0.5.0' });
  for (const pkg of ['ui-core', 'ui-kit', 'ui-web']) {
    assert.doesNotMatch(await readFile('../' + pkg + '/flick.toml', 'utf8'), /ui-terminal/);
    assert.doesNotMatch(await readFile('../' + pkg + '/package.json', 'utf8'), /@flick-ui\/terminal/);
  }
});

test('row layout, padding, clipping and colors map to cells', () => {
  const items = [
    item(0, -1, 'row', '', { 'data-gap': '1', 'data-pad': '1' }),
    item(1, 0, 'stack', '', { 'data-width': '4', color: 'blue' }),
    item(2, 1, 'text', 'abcde'),
    item(3, 0, 'image', '', { alt: 'Photo', 'data-height': '1' }),
    item(4, -1, 'link', '', { href: '/page' }),
    item(5, 4, 'text', 'Go'),
  ];
  const cells = render(items, 11, 4);
  assert.deepEqual(lines(cells), ['', ' abcd Phot', ' e', '', '> Go', '</page>']);
  assert.match(changes([], cells), /\x1b\[0;34mabcd/);
  assert.equal(changes(cells, cells), '');
});

test('scroll places a focused control in view and keeps full glyph clusters together', () => {
  const items = [
    item(0, -1, 'scroll', '', { 'data-height': '2' }),
    item(1, 0, 'list'),
    item(2, 1, 'text', 'old line'),
    item(3, 1, 'text', 'previous'),
    item(4, 1, 'button'),
    item(5, 4, 'text', 'Open'),
  ];
  assert.deepEqual(lines(render(items, 10, 4)), ['previous', '> Open']);
  const glyphs = render([item(1, -1, 'text', 'A界e\u0301👩‍🔬')], 3);
  assert.deepEqual(lines(glyphs), ['A界', 'e\u0301👩‍🔬']);
  assert.deepEqual(glyphs.map(row => row.length), [3, 3]);
  assert.equal(changes(glyphs, render([item(1, -1, 'text', 'A')], 3)),
    '\x1b[1;2H  \x1b[2;1H   ');
});

test('untrusted text cannot inject terminal commands and shortened rows clear stale cells', () => {
  const before = render([item(0, -1, 'text', 'hello')], 10);
  const after = render([item(0, -1, 'text', 'he')], 10);
  assert.equal(changes(before, after), '\x1b[1;3H   ');
  const unsafe = render([item(0, -1, 'text', 'x\x1b[2J\u009b\x07')], 10);
  assert.equal(lines(unsafe)[0], 'x [2J  ');
  assert.throws(() => tree([item(0, -1, 'html')]), /Web element/);
});
