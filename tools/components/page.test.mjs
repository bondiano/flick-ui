import assert from 'node:assert/strict';
import test from 'node:test';
import { diagnostics, fixture, sample } from './fixture.mjs';

// Only this closed record is visible to an authored page. The host's private
// Model, completion messages and services are deliberately absent.
async function components(t) {
  const project = await fixture(t);
  await project.put('Filters', await sample('Filters'));
  await project.put('Table', `module Orders.Table exposing (Input(..), Props, server)

import Ui.Page

type Input = Search String | GoTo Int
  deriving Eq, Show

type alias Props = { locked : Bool; counts : Int }
type alias Ports = { key : String; props : Props; search : String -> Input; go_to : Int -> Input }

server : { key : String; page_size : Int } -> Ui.Page.Server Int Props Ports
let server options = {
  key = options.key
  config = options.page_size
  connect = fun props -> { key = options.key; props; search = Search; go_to = GoTo }
}
`);
  await project.put('Count', `module Orders.Count exposing (client)

import Ui.Component
import Ui.Node as N
import Ui.Page

client : { counts : Int } -> Ui.Component.Client model msg cmd
let client props = Ui.Page.content (fun _ -> N.text (show props.counts))
`);
  return project;
}

const source = `module Orders.Page exposing (page)

import Orders.Count as Summary
import Orders.Filters as Box
import Orders.Table as Catalog
import Ui.Component exposing (Action)
import Ui.Page
import Ui.Syntax exposing (plugin ui)

page : Ui.Page.Page Int Catalog.Props Box.Model Box.Msg (Action Box.Cmd Catalog.Input)
let page = ui {
  let records = server (Catalog { key = "main"; page_size = 25 })
  stack { gap = 16 }
    heading "Заказы"
    client (Box {
      on_apply = records.search
      disabled = records.props.locked
    })
    client (Summary { counts = records.props.counts })
    records
}
`;

test('a single server slot connects typed client outputs and data using imported aliases', async t => {
  const { put, flick, expand } = await components(t);
  await put('Page', source);
  await flick('fmt');
  await flick('check', '--warnings-as-errors');
  const code = await expand('Page');
  assert.match(code, /Ui\.Page\.compose \(Catalog\.server/);
  assert.match(code, /Ui\.Page\.stack 16/);
  assert.match(code, /Ui\.Page\.heading "Заказы"/);
  assert.match(code, /Box\.client .*on_apply = \(records\)\.search/);
  assert.match(code, /Summary\.client .*counts = \(\(records\)\.props\)\.counts/);
  assert.equal(code.match(/Ui\.Page\.slot /g)?.length, 1);
  assert.equal(code.match(/Catalog\.server /g)?.length, 1);
  await put('PageTest', `module Orders.PageTest

import Orders.Filters as Box
import Orders.Page exposing (page)
import Orders.Table as Catalog
import Test exposing (expect, to)
import Ui.Component exposing (Action(..))
import Ui.Core as Core

suite "placement" {
  test "read-only props and repeated events" {
    expect page.key |> to.equal "main"
    expect page.config |> to.equal 25
    let blocked = page.layout { locked = true; counts = 0 }
    let edited = blocked.update Box.init (Box.DraftChanged "Илья")
    expect (Core.next_cmds edited) |> to.equal []
    let draft = Core.next_model edited
    expect (Core.next_cmds (blocked.update draft Box.Search)) |> to.equal []
    let ready = page.layout { locked = false; counts = 1 }
    let first = ready.update draft Box.Search
    let second = ready.update (Core.next_model first) Box.Search
    expect (Core.next_cmds first) |> to.equal [Emit (Catalog.Search "Илья")]
    expect (Core.next_cmds second) |> to.equal [Emit (Catalog.Search "Илья")]
  }
}
`, 'test');
  await flick('test', '--target', 'vm', '--forbid-only', '--warnings-as-errors');
});

test('bad page placements and private references underline the offending source', async t => {
  const cases = [
    ['records.props.locked', 'records.model', /Only public inputs/, 'model'],
    ['disabled = records.props.locked', 'bind = records.props.locked', /bind requires local/, 'bind'],
    ['records.search', 'records.props.locked', /requires a public input/, 'props'],
    ['records.props.locked', 'records.search', /Read public data/, 'search'],
    ['records.search', 'records.Loaded', /Only public inputs/, 'Loaded'],
    ['records.search', 'records.Resolved', /Only public inputs/, 'Resolved'],
    ['records.search', 'OrdersRepo.list', /cannot capture services/, 'OrdersRepo'],
    ['records.props.locked', 'other.props.locked', /public server instance/, 'other'],
    ['records.props.locked', 'read_secret ()', /cannot capture a service/, 'read_secret'],
    ['records.props.locked', 'records.props.locked.inner', /single public/, '.'],
    ['key = "main"; ', '', /stable key/, 'Catalog'],
    ['"main"', '""', /nonempty string/, '""'],
    ['page_size = 25', 'key = "again"', /unique prop/, 'key'],
    ['    records\n', '', /exactly once/, 'records'],
    ['    records\n', '    records\n    records\n', /Duplicate server slot/, 'records'],
    ['    records\n', '  records\n', /Align stack children/, 'records'],
    ['    records\n', '    other\n', /server slot records/, 'other'],
    ['gap = 16', 'gap = true', /nonnegative gap/, 'true'],
    ['records.search', 'records.loaded', /no field .loaded/, 'loaded', 'FLICK-T003'],
    ['records.search', 'records.resolved', /no field .resolved/, 'resolved', 'FLICK-T003'],
    ['records.props.counts', 'records.props.secret', /no field .secret/, 'secret', 'FLICK-T003'],
    ['records.search', 'records.go_to', /Int/, 'go_to', 'FLICK-T003'],
  ].map(([from, to, ...expected]) => [source.replace(from, to), ...expected]);
  await diagnostics(t, cases, components);
});

const layout = `module Orders.Layout exposing (view)

import Ui.Node exposing (Node)
import Ui.Syntax exposing (plugin ui)

view : String -> Node Unit
let view caption =
  let panel = Ui.Node.keyed "canvas" (Ui.Node.text caption)
  ui {
    stack
      text "Пример"
      node panel
      text "Below"
  }
`;

test('a standalone layout places a typed local node between two portable siblings', async t => {
  const { put, flick, expand } = await fixture(t);
  await put('Layout', layout);
  await flick('check', '--warnings-as-errors');
  const code = await expand('Layout');
  assert.match(code, /Ui\.Node\.stack[\s\S]*Ui\.Node\.text "Пример"[\s\S]*panel[\s\S]*Ui\.Node\.text "Below"/);
});

test('a node insertion is a leaf with one name, and a standalone layout has no component refs', async t => {
  await diagnostics(t, [
    [layout.replace('node panel', 'node "panel"'), /local node name/, '"panel"'],
    [layout.replace('node panel', 'node panel\n        text "Wrong"'), /another child/, 'text'],
    [layout.replace('node panel', 'input { ref = Field }'), /requires a component/, 'Field'],
  ]);
});
