import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { diagnostics, fixture, sample } from './fixture.mjs';
import './layout.mjs';

function expectSite(code, source, tag, declaration, run, policy = '') {
  const lines = source.split(/\r?\n/);
  const start = lines.findIndex(line => /^(component |commands \{)/.test(line));
  const offset = text => {
    const index = lines.findIndex(line => line.includes(text));
    assert.ok(start >= 0 && index > start, 'missing source site ' + text);
    return index - start;
  };
  const row = `{ tag = "${tag}"; line = ${offset(declaration)}; run_line = ${run ? offset(run) : 0}; policy = "${policy}" }`;
  assert.ok(code.replace(/\s+/g, ' ').includes(row), 'missing inspector position ' + row);
}

test('the getting-started component checks as a single module', async t => {
  const { flick, put } = await fixture(t);
  const guide = await readFile(new URL('./README.md', import.meta.url), 'utf8');
  const source = guide.match(/```flick\n(module Orders\.Field [\s\S]*?)```/);
  assert.ok(source, 'missing getting-started module');
  await put('Field', source[1]);
  await flick('check', '--warnings-as-errors');
});

test('the installed plugin expands both forms and the custom editor in authored Flick modules', async t => {
  const { cwd, flick, put, expand } = await fixture(t);
  await put('Filters', await sample('Filters'));
  await put('Explicit', await sample('Explicit', 'test'));
  await put('Validated', await sample('Validated', 'test'));
  await flick('fmt');
  await flick('fmt', '--check');
  await flick('check', '--warnings-as-errors');
  for (const name of ['Filters', 'Explicit']) {
    const code = await expand(name);
    const source = await readFile(join(cwd, 'src/Orders', name + '.fl'), 'utf8');
    assert.match(code, /plugin `ui-syntax`/);
    assert.match(code, /DraftChanged String \| Search \| Reset/);
    assert.match(code, /\bCore\.Next Model/);
    assert.equal(code.match(/Ui\.Node\.on_input DraftChanged/g)?.length, 1);
    assert.equal(code.match(/Ui\.Node\.on_submit Search/g)?.length, 1);
    assert.equal(code.match(/Ui\.Node\.on_click Reset/g)?.length, 1);
    assert.doesNotMatch(code, /on_click Search/);
    assert.match(code, /LocalRef = SearchField/);
    assert.match(code, /Focus LocalRef \| Scroll LocalRef/);
    assert.match(code, /Focus SearchField/);
    assert.match(code, /"data-local-ref"; value = \(local_name SearchField\)/);
    assert.match(code, /"Поиск заказов"/);
    expectSite(code, source, 'DraftChanged', 'bind = draft');
    expectSite(code, source, 'Search', name === 'Filters' ? 'on Search' : '| Search ->');
    expectSite(code, source, 'Reset', name === 'Filters' ? 'on Reset' : '| Reset ->');
  }
  const custom = await expand('Validated');
  assert.match(custom, /Edit String/);
  assert.match(custom, /Ui\.Node\.on_input Edit/);
  assert.doesNotMatch(custom, /DraftChanged/);
  assert.deepEqual((await readdir(join(cwd, 'src/Orders'))).sort(),
    ['Contract.fl', 'Explicit.fl', 'Filters.fl', 'Validated.fl']);
  await put('SchemaTest', `module Orders.SchemaTest

import Codec
import Orders.Explicit as Explicit
import Orders.Filters exposing (Model, Msg(..))
import Test exposing (expect, to)

suite "generated schema companions" {
  test "model and messages survive switching to explicit update" {
    let model = { draft = "Анна" }
    let encoded = Codec.encode_fln Model.schema model
    let decoded = encoded |> Result.bind (Codec.decode_fln Explicit.Model.schema)
    expect (Result.to_option decoded) |> to.equal (Some model)
    let edit = Codec.encode_fln Msg.schema (DraftChanged "Илья")
    let restored = edit |> Result.bind (Codec.decode_fln Explicit.Msg.schema)
    expect (Result.to_option restored) |> to.equal (Some (Explicit.DraftChanged "Илья"))
    let reset = Codec.encode_fln Explicit.Msg.schema Explicit.Reset
    let action = reset |> Result.bind (Codec.decode_fln Msg.schema)
    expect (Result.to_option action) |> to.equal (Some Reset)
  }
}
`, 'test');
  await flick('test', '--target', 'vm', '--forbid-only', '--warnings-as-errors');
});

test('focus and scroll use the declaring module’s closed set of local targets', async t => {
  const { put, flick, expand } = await fixture(t);
  const source = await sample('Filters');
  await put('Filters', source);
  await put('Internal', source.replace('module Orders.Filters', 'module Orders.Internal')
    .replace('  LocalRef,\n  local_name,\n', ''));
  await put('Other', source.replace('module Orders.Filters', 'module Orders.Other')
    .replace('run (Focus SearchField)', 'run (Focus SearchField), run (Scroll Notes)')
    .replace('button { type = Submit', 'input { ref = Notes }\n        button { type = Submit'));
  await flick('check', '--warnings-as-errors');
  const other = await expand('Other');
  assert.match(other, /LocalRef = SearchField \| Notes/);
  assert.match(other, /Scroll Notes/);
  assert.match(other, /Notes -> "Notes"/);
  const wrong = `module Orders.Invalid exposing (wrong)

import Orders.Filters as Filters
import Orders.Other as Other

wrong : Other.LocalRef -> Filters.Cmd
let wrong target = Filters.Scroll target
`;
  await put('Invalid', wrong);
  const hidden = `module Orders.Hidden exposing (wrong)

import Orders.Filters as Filters

wrong : Filters.Cmd
let wrong = Filters.Focus Filters.SearchField
`;
  await put('Hidden', hidden);
  await assert.rejects(flick('check', '--diagnostics', 'json'), failure => {
    const errors = failure.stderr.trim().split('\n').map(line => JSON.parse(line));
    const issue = errors.find(e => e.code === 'FLICK-T003' && e.message.includes('LocalRef'));
    assert.ok(issue, failure.stderr);
    assert.equal(wrong.slice(issue.range.start, issue.range.end), 'target');
    const privateRef = errors.find(e => e.code === 'FLICK-R005' && e.message.includes('SearchField'));
    assert.ok(privateRef, failure.stderr);
    assert.equal(hidden.slice(privateRef.range.start, privateRef.range.end), 'Filters.SearchField');
    return true;
  });
});

test('a negated comparison in a payload guard preserves Flick operator precedence', async t => {
  const { flick, put } = await fixture(t);
  const source = await sample('Validated', 'test');
  await put('Validated', source
    .replace('state {', 'props { disabled : Bool }\n  state {')
    .replace('if String.length', 'if not (value == "") && String.length')
    .replace('  view =', '  on Enter disabled = if not props.disabled then set { draft = disabled } else stay\n  view ='));
  await put('GuardTest', `module Orders.GuardTest

import Orders.Validated as Field
import Test exposing (expect, to)
import Ui.Core as Core

let edit value =
  let step = Field.update { disabled = false } { draft = "12" } (Field.Edit value)
  (Core.next_model step).draft

suite "payload predicates" {
  test "only a nonempty short value passes" {
    expect (edit "12345") |> to.equal "12"
    expect (edit "") |> to.equal "12"
    expect (edit "1234") |> to.equal "1234"
  }

  test "a prop label can match a payload name" {
    let update = Field.update { disabled = false } Field.init
    expect (Core.next_model (update (Field.Enter "42"))).draft |> to.equal "42"
  }
}
`, 'test');
  await flick('test', '--target', 'vm', '--forbid-only', '--warnings-as-errors');
});

test('two bound inputs share one typed delivery and preserve quoted punctuation', async t => {
  const { flick, put, expand } = await fixture(t);
  await put('Field', String.raw`module Orders.Field exposing (Props, Model, Msg(..), Output, Cmd, init, update, view, program)

import Ui.Component
import Ui.Core
import Ui.Node
import Ui.Syntax exposing (plugin component)

component Field {
  state { draft = "" }
  view = ui {
    row { gap = 8 }
      input { bind = draft; label = "Текст // ; } ]" } // local edit
      input { bind = draft }
  }
}
`.replaceAll('\n', '\r\n'));
  await flick('check', '--warnings-as-errors');
  const code = await expand('Field');
  assert.equal(code.match(/DraftChanged String/g)?.length, 1);
  assert.equal(code.match(/Ui\.Node\.on_input DraftChanged/g)?.length, 2);
  assert.match(code, /Текст \/\/ ; } \]/);
  assert.match(code, /"data-gap"/);
});

test('named requests remain pure and two service implementations can perform them', async t => {
  const { flick, put, expand } = await fixture(t);
  const source = await sample('Requests');
  await put('Requests', source);
  const original = await expand('Requests');
  expectSite(original, source, 'LoadOrders', 'command LoadOrders', 'run (LoadOrders', 'Latest');
  expectSite(original, source, 'ShipOrder', 'command ShipOrder', 'run (ShipOrder', 'Exhaust');
  await put('RequestsTest', `module Orders.RequestsTest

import Orders.Contract as Contract
import Orders.Requests as R exposing (Handlers)
import Ref
import Test exposing (expect, to)
import Ui.Core as Core

suite "typed commands" {
  test "only admitted work needs a service" {
    let calls = Ref.make 0
    let cmd = R.load_orders { query = "a" }
    let op = { query = "b"; id = "1042"; operation = "a"; version = 1 }
    let ship = R.ship_order op
    expect (R.policy (R.receipt op)) |> to.equal ("Receipt", Core.Exhaust)
    expect (R.policy cmd) |> to.equal ("LoadOrders", Core.Latest)
    expect (R.policy ship) |> to.equal ("ShipOrder", Core.Exhaust)
    let repo = {
      load_orders = fun _ ->
        Ref.update calls (+ 1)
        { count = 10; revision = 0 }
      ship_order = Contract.Committed _ 1
      receipt = Contract.Uncertain
    }
    let alternate = { ...repo; load_orders = fun _ -> { count = 20; revision = 0 } }
    expect (Ref.get calls) |> to.equal 0
    expect (provide Handlers repo { R.perform cmd }) |> to.equal (R.Loaded { count = 10; revision = 0 })
    expect (provide Handlers alternate { R.perform cmd }) |> to.equal (R.Loaded { count = 20; revision = 0 })
    expect (provide Handlers repo { R.perform ship }) |> to.equal (R.Shipped (Contract.Committed op 1))
    expect (Ref.get calls) |> to.equal 1
  }
}
`, 'test');
  await flick('test', '--target', 'vm', '--forbid-only', '--warnings-as-errors');
  await put('Requests', source.replace('Latest', 'Queue 0').replace('Exhaust', 'Concurrent  3')
    .replace('let load_orders', 'type Msg = Loaded Page | Shipped Outcome | Checked Outcome\n  let load_orders'));
  await flick('check', '--warnings-as-errors');
  const code = await expand('Requests');
  assert.match(code, /Ui\.Core\.Queue 0/);
  assert.match(code, /Ui\.Core\.Concurrent 3/);
  assert.match(code, /perform : \(Cmd ->\{Handlers\} Msg\)/);
  assert.match(code, /complete_load_orders : \(Page -> Msg\)/);
});

test('invalid policies, declarations, run bindings and results point at the offending tokens', async t => {
  const source = await sample('Requests');
  const cases = [
    ['Latest', 'Queue -1', /Expected Latest/, 'Queue'],
    ['Latest', 'Concurrent 0', /Concurrent requires/, '0'],
    ['Exhaust', 'Latest 3', /Expected Latest/, 'Latest'],
    ['command ShipOrder', 'command LoadOrders', /Duplicate command/, 'LoadOrders'],
    ['(LoadOrders filter)', '(Missing filter)', /Undeclared command/, 'Missing'],
    ['(LoadOrders filter)', '(LoadOrders other)', /Pass filter/, 'other'],
    ['(LoadOrders filter)', '(OrdersRepo.list filter)', /Expected a typed command/, '.'],
    ['let load_orders', 'type Msg = Loaded Int | Shipped Outcome | Checked Outcome\n  let load_orders', /LoadOrders returns Page but Loaded expects Int/, 'Loaded'],
    ['let load_orders', 'let perform', /Duplicate helper/, 'perform'],
    ['let ship_order', 'let complete_load_orders', /Duplicate helper/, 'complete_load_orders'],
    ['(ShipOrder shipment) Shipped', '(ShipOrder shipment) LoadOrders', /Result conflicts/, 'LoadOrders'],
    ['(ShipOrder shipment)', '(LoadOrders shipment)', /Duplicate run/, 'LoadOrders'],
    ['let ship_order shipment = run (ShipOrder shipment) Shipped', '', /Missing run/, 'ShipOrder'],
  ].map(([from, to, message, token]) => [source.replace(from, to), message, token]);
  await diagnostics(t, cases);
});

test('invalid bindings and malformed markup point at the authored attribute or element', async t => {
  const source = await sample('Filters');
  const cases = [
    ['bind = draft', 'bind = draft; on_input = Edit', /Replace bind.*on_input/, 'draft'],
    ['bind = draft', 'bind = draft; value = draft', /Replace bind/, 'draft'],
    ['bind = draft', 'bind = props.disabled', /local state/, 'props.disabled'],
    ['bind = draft', 'bind = orders.props.locked', /local state/, 'orders.props.locked'],
    ['bind = draft', 'bind = missing', /local state/, 'missing'],
    ['draft = ""', 'draft = 1', /String field/, 'draft'],
    ['bind = draft', 'bind = draft; bind = draft', /Duplicate input attribute/, 'bind'],
    ['maxlength = "100"', 'hidden = true', /Unknown input attribute/, 'hidden'],
    ['maxlength = "100"', 'maxlength = "100".bad', /field access/, '.'],
    ['type = Submit', 'type = Submit; on_click = Search', /only form/, 'Search'],
    ['on_click = Reset', 'on_click = service.save', /uppercase/, 'service.save'],
    ['row\n', 'row { gap = true }\n', /nonnegative integer/, 'true'],
    ['disabled = props.disabled', 'disabled = draft', /Expected a Bool/, 'draft'],
    ['button { type = Submit', 'input { ref = SearchField }\n        button { type = Submit', /Duplicate ref/, 'SearchField'],
    ['button { type = Submit', 'other { type = Submit', /Unsupported view element/, 'other'],
    ['maxlength = "100"', 'maxlength = "100" disabled = true', /Separate attributes/, 'disabled'],
  ].map(([from, to, message, token]) => [source.replace(from, to), message, token]);
  await diagnostics(t, cases);
});

test('message collisions and invalid transitions identify the authored handler', async t => {
  const source = await sample('Filters');
  const explicit = await sample('Explicit', 'test');
  const cases = [
    ['on Search', 'on DraftChanged', /Conflicting message constructor/, 'DraftChanged'],
    ['on Search', 'on Focus', /Conflicting message constructor/, 'Focus'],
    ['on Search', 'on Scroll', /Conflicting message constructor/, 'Scroll'],
    ['on Search', 'on SearchField', /Conflicting message constructor/, 'SearchField'],
    ['ref = SearchField', 'ref = Focus', /Ref conflicts with command/, 'Focus'],
    ['ref = SearchField', 'ref = Apply', /Output conflicts with ref/, 'Apply'],
    ['on Search', 'on Apply', /Conflicting message constructor/, 'Apply'],
    ['on Search', 'on Search draft', /Argument shadows/, 'draft'],
    ['on Search', 'on Search model', /Argument shadows/, 'model'],
    ['on Reset', 'on Search', /Conflicting message constructor/, 'Search'],
    ['props.disabled', 'props.other', /Unsupported value/, 'props.other'],
    ['emit (Apply draft)', 'OrdersRepo.list draft', /Expected set, emit or run/, 'OrdersRepo'],
    ['emit (Apply draft)', 'emit (Missing draft)', /Undeclared output/, 'Missing'],
    ['run (Focus SearchField)', 'run (Focus Other)', /Unknown focus target/, 'Other'],
    ['run (Focus SearchField)', 'run (Scroll Other)', /Unknown scroll target/, 'Other'],
    ['run (Focus SearchField)', 'run (Focus Other.SearchField)', /Unknown focus target/, 'Other.SearchField'],
    ['run (Focus SearchField)', 'set { draft = "again" }', /Multiple writes/, 'draft'],
    ['draft = ""', 'draft = ""; draft = "second"', /Duplicate field/, 'draft'],
  ].map(([from, to, message, token]) => [source.replace(from, to), message, token]);
  cases.push([explicit.replace('type Msg', 'on Search = stay\n  type Msg'), /Choose on handlers/, 'let']);
  cases.push([explicit.replace('Search | Reset', 'Search | DraftChanged String'), /Conflicting message/, 'DraftChanged']);
  cases.push([explicit.replace('Search | Reset', 'Search | | Reset'), /constructor after/, '|']);
  cases.push([explicit.replace('Search | Reset', 'Search | Reset |'), /constructor after/, '|']);
  await diagnostics(t, cases);
});

test('Flick enforces typed payloads and purity in authored component code', async t => {
  const compact = await sample('Filters');
  const explicit = await sample('Explicit', 'test');
  const impure = explicit.replace('import Ui.Component', 'import Ref\nimport Ui.Component')
    .replace('if props.disabled', 'let _ = Ref.make 0\n      if props.disabled');
  // Flick assigns the inferred service requirement to the update declaration.
  const update = impure.slice(impure.indexOf('let update'), impure.indexOf('\n\n  view'));
  await diagnostics(t, [
    [compact.replace('emit (Apply draft)', 'emit (Apply 123)'), /String/, '123', 'FLICK-T003'],
    [explicit.replace('Focus SearchField', 'Focus "SearchField"'), /LocalRef/, '"SearchField"', 'FLICK-T003'],
    [impure, /Alloc/, update, 'FLICK-E001'],
  ]);
});

test('the compiler rejects missing service access in a pure function', async t => {
  const { flick, put } = await fixture(t);
  await put('Requests', await sample('Requests'));
  const missing = `module Orders.Missing exposing (wrong)

import Orders.Requests as R

wrong : R.Cmd -> R.Msg
let wrong cmd = R.perform cmd
`;
  await put('Missing', missing);
  await assert.rejects(flick('check', '--diagnostics', 'json'), failure => {
    const diag = JSON.parse(failure.stderr);
    assert.equal(diag.code, 'FLICK-E001');
    assert.match(diag.message, /Handlers/);
    assert.equal(missing.slice(diag.range.start, diag.range.end), 'R.perform cmd');
    return true;
  });
});
