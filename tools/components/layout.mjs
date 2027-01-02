import assert from 'node:assert/strict';
import test from 'node:test';
import { diagnostics, fixture } from './fixture.mjs';

const toolbar = `module Orders.Toolbar exposing (Props, Model, Msg(..), Output(..), Cmd, init, update, view, program)

import Ui.Component
import Ui.Core
import Ui.Node
import Ui.Syntax exposing (plugin component)

component Toolbar {
  state { draft = "Анна" }
  output Apply String
  on Search = emit (Apply draft)
  on Reset = set { draft = "" }

  view = ui {
    form { on_submit = Search }
      row { gap = 8; padding = 4; align = Center; wrap = true }
        input {
          key = "query"
          bind = draft
          label = "Поиск заказов по номеру или имени клиента"
          width = 160
          height = 32
        }
        button { key = "search"; type = Submit; width = 96; height = 28 } (text "Найти")
        button { key = "reset"; on_click = Reset; width = 96; height = 28 } (text "Сбросить")
  }
}
`;

test('a wrapping toolbar lowers to the hand-written Flick form, keys and bindings', async t => {
  const { put, expand, flick } = await fixture(t, { web: true });
  await put('Toolbar', toolbar);
  const code = await expand('Toolbar');
  assert.match(code, /Ui\.Node\.keyed "query"/);
  assert.match(code, /Ui\.Node\.on_input DraftChanged/);
  assert.match(code, /"data-cross"; value = "center"/);
  assert.doesNotMatch(code, /style=|display:|flex-/);
  await put('LayoutTest', `module Orders.LayoutTest

import Orders.Toolbar as Toolbar
import Test exposing (expect, to)
import Ui.Core as Core
import Ui.Host as Host exposing (BindingId(..))
import Ui.Html as Html
import Ui.Node as N
import Ui.ToolbarExample as Plain

suite "orders toolbar layout" {
  test "keys, controls, inputs, reset and submit" {
    let program = Toolbar.program ()
    let expected = Html.render (Plain.form Plain.app.init)
    expect (Result.is_ok expected) |> to.equal true
    expect (Html.render (program.view program.init)) |> to.equal expected
    let baseline : Core.Program Plain.Model Plain.Msg (N.Node Plain.Msg) Unit = {
      name = "Plain"
      init = Plain.app.init
      update = fun model _ -> Core.stay model
      view = Plain.form
    }
    let plain = Host.mount baseline
    let root = Host.mount program
    expect (Host.snapshot root) |> to.equal (Host.snapshot plain)
    Host.close plain
    expect (Host.binding_ids root) |> to.equal [BindingId 0, BindingId 1, BindingId 2]
    let _ = Host.dispatch root (BindingId 1) (N.InputEvent "Илья")
    expect (Host.model root).draft |> to.equal "Илья"
    expect (Host.dispatch root (BindingId 0) N.SubmitEvent) |> to.equal N.PreventDefault
    let _ = Host.dispatch root (BindingId 2) N.ClickEvent
    expect (Host.model root).draft |> to.equal ""
    Host.close root
  }
}
`, 'test');
  await flick('test', '--target', 'vm', '--forbid-only', '--warnings-as-errors');
});

test('layout diagnostics underline the authored value or unsupported attribute', async t => {
  await diagnostics(t, [
    ['align = Center', 'align = Middle', /Expected Start/, 'Middle'],
    ['width = 160', 'width = 0', /Expected Fill/, '0'],
    ['padding = 4', 'padding = 65536', /integer padding/, '65536'],
    ['wrap = true', 'wrap = 1', /row wrapping/, '1'],
    ['row {', 'stack {', /Unknown stack attribute/, 'wrap'],
    ['height = 32', 'height = "100%"', /integer height/, '"100%"'],
    ['key = "query"', 'key = true', /String value/, 'true'],
  ].map(([from, to, message, token]) => [toolbar.replace(from, to), message, token]));
});
