import assert from 'node:assert/strict';
import test from 'node:test';
import { diagnostics, fixture } from './fixture.mjs';

const contract = `module Orders.Table exposing (Input(..), Props, Config, Ports, server)

import Ui.Page
import Ui.Syntax exposing (plugin ports)

type alias Props = { count : Int }
  deriving Schema

ports OrdersTable {}
`;

const server = `module Orders.Server exposing (spec)

import Orders.Table exposing (Input(..), Props)
import Ui.Core
import Ui.Live
import Ui.Syntax exposing (plugin component)

type alias Model = { query : String; count : Int; secret : String }
type Msg = Filter String | Select Int
type alias View = String

component OrdersTable {
  props { page_size : Int }
  input Search String
  input GoTo Int

  let init props = { query = ""; count = props.page_size; secret = "server-only" }

  let receive = fun
    | Search value -> Filter value
    | GoTo page -> Select page

  let update model = fun
    | Filter query -> Ui.Core.stay { ...model; query; count = String.length query }
    | Select page -> Ui.Core.stay { ...model; count = page }

  let expose model = { count = model.count }
  let view model = "Заказы " ++ model.query
}
`;

test('server inputs generate typed public ports and a private live projection', async t => {
  const { put, flick } = await fixture(t);
  await put('Table', contract);
  await put('Server', server);
  await flick('fmt');
  await flick('check', '--warnings-as-errors');
  const { stdout } = await flick('expand', 'src/Orders/Table.fl', 'src/Orders/Server.fl');
  const blocks = stdout.split(/\n(?=\S+\.fl:\d+:\d+: plugin )/);
  const api = blocks.find(block => block.includes('Orders/Table.fl:') && block.includes('plugin `ui-syntax`'));
  const impl = blocks.find(block => block.includes('Orders/Server.fl:'));
  assert.ok(api && impl, stdout);
  assert.match(api, /type Input = Search String \| GoTo Int/);
  assert.match(api, /search = Search/);
  assert.match(api, /go_to = GoTo/);
  assert.doesNotMatch(api, /\b(Model|Msg|Filter|Select|query|secret|receive|spec)\b|server-only/);
  assert.match(impl, /Ui\.Live\.Spec/);
  await put('ServerTest', `module Orders.ServerTest

import Codec
import Orders.Server as Server
import Orders.Table as Table
import Test exposing (expect, to)
import Ui.Core as Core

suite "server component" {
  test "an event updates the private view and public count in a single projection" {
    let descriptor = Table.server { key = "main"; page_size = 25 }
    let live = Server.spec { page_size = descriptor.config.page_size }
    let initial = live.program.view live.program.init
    let orders = descriptor.connect initial.props
    expect orders.key |> to.equal "main"
    expect orders.props |> to.equal { count = 25 }
    expect (orders.go_to 2) |> to.equal (Table.GoTo 2)
    let input = orders.search "Анна"
    let bytes = Codec.encode_fln Table.Input.schema input
    let decoded = bytes |> Result.bind (Codec.decode_fln Table.Input.schema)
    expect (Result.to_option decoded) |> to.equal (Some (Table.Search "Анна"))
    let next = live.program.update live.program.init (live.receive input)
    let projected = live.program.view (Core.next_model next)
    expect projected.view |> to.equal "Заказы Анна"
    expect projected.props |> to.equal { count = 4 }
    let encoded = Codec.encode_fln Table.Props.schema projected.props
    expect (Result.map (String.contains "server-only") encoded) |> to.equal (Ok false)
    expect (Result.map (String.contains "Анна") encoded) |> to.equal (Ok false)
  }
}
`, 'test');
  await flick('test', '--target', 'vm', '--forbid-only', '--warnings-as-errors');
});

test('server declaration diagnostics identify the offending member in the authored module', async t => {
  const local = server.replace('import Orders.Table exposing (Input(..), Props)\n', '');
  const expose = 'let expose model = { count = model.count }';
  const cases = [
    ['input GoTo Int', 'input Search Int', /Duplicate input/, 'Search'],
    [expose, '', /requires let expose/, 'OrdersTable'],
    ['input GoTo Int', 'input GoTo', /Expected input/, 'input'],
    [expose, expose + '\n  ' + expose, /Duplicate let expose/, 'expose'],
    ['input GoTo Int', 'input GoTo Int\n  state { draft = "" }', /Invalid server member/, 'state'],
  ].map(([from, to, message, token], i) => {
    const name = 'OrdersTable' + i;
    const source = local.replace('OrdersTable', name).replace(from, to);
    return [source, message, token === 'OrdersTable' ? name : token];
  });
  await diagnostics(t, cases);
});

test('a single-module component can declare an initial message and command policy', async t => {
  const { put, flick } = await fixture(t);
  await put('Counter', `module Orders.Counter exposing (spec, Input(..), Props, Config, Ports, server, Msg(..), Cmd(..))

import Ui.Core as Core
import Ui.Live
import Ui.Page
import Ui.Syntax exposing (plugin component)

type alias Props = { value : Int }
type alias Model = Int
type alias View = String
type Msg = Fetch Int
type Cmd = Load Int
  deriving Eq, Show

component Counter {
  input Select Int
  let init _ = 0
  let receive = fun
    | Select n -> Fetch n
  let update model = fun
    | Fetch n -> Core.with_cmd (model + 1) (Load n)
  let commands = fun
    | Load _ -> ("load", Core.Latest)
  let mounted = [Fetch 1]
  let expose model = { value = model }
  let view = Int.to_string
}
`);
  await put('CounterTest', `module Orders.CounterTest

import Orders.Counter as Counter
import Test exposing (expect, to)
import Ui.Core as Core

suite "server commands" {
  test "mount is declarative and received inputs can return commands" {
    let descriptor = Counter.server { key = "counter" }
    let api = descriptor.connect { value = 0 }
    let live = Counter.spec ()
    let next = live.program.update live.program.init (live.receive (api.select 7))
    expect (Core.next_cmds next) |> to.equal [Counter.Load 7]
    expect (live.policy (Counter.Load 7)) |> to.equal ("load", Core.Latest)
    expect (List.length live.mounted) |> to.equal 1
    expect (live.program.view (Core.next_model next)) |> to.equal { props = { value = 1 }; view = "1" }
  }
}
`, 'test');
  await flick('test', '--target', 'vm', '--forbid-only', '--warnings-as-errors');
});

test('expose is pure and must return the closed public record', async t => {
  const { put, flick } = await fixture(t);
  await put('Table', contract);
  for (const [body, code] of [
    ['{ count = model.count; secret = model.secret }', 'FLICK-T003'],
    ['\n    let _ = Ref.make 0\n    { count = model.count }', 'FLICK-E001'],
  ]) {
    const source = server.replace('import Ui.Core', 'import Ref\nimport Ui.Core')
      .replace('let expose model = { count = model.count }', 'let expose model = ' + body);
    await put('Server', source);
    await assert.rejects(flick('check', '--diagnostics', 'json'), failure => {
      const diags = failure.stderr.trim().split('\n').map(line => JSON.parse(line));
      const issue = diags.find(d => d.code === code && d.path === 'src/Orders/Server.fl');
      assert.ok(issue, failure.stderr);
      const at = Buffer.from(source).subarray(issue.range.start, issue.range.end).toString();
      assert.match(at, /expose|secret|Ref\.make/);
      return true;
    });
  }
});

test('a split contract resolves one server and one public module in its compiler group', async t => {
  const { put, flick } = await fixture(t);
  const rejects = async message => {
    await assert.rejects(flick('check', '--diagnostics', 'json'), failure => {
      const diags = failure.stderr.trim().split('\n').map(line => JSON.parse(line));
      const issue = diags.find(d => d.code === 'FLICK-P036' && d.path === 'src/Orders/Table.fl'
        && message.test(d.message));
      assert.ok(issue, failure.stderr);
      const token = Buffer.from(contract).subarray(issue.range.start, issue.range.end);
      assert.equal(token.toString(), 'OrdersTable');
      return true;
    });
  };
  await put('Table', contract);
  await rejects(/Missing server component/);
  await put('Server', server);
  await put('Other', server.replace('module Orders.Server', 'module Orders.Other'));
  await rejects(/Ambiguous server component/);
  await put('Other', contract.replace('module Orders.Table', 'module Orders.Other'));
  await rejects(/Duplicate ports/);
});
