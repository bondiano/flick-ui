# Flick UI in a terminal

[Русский](README.ru.md)

Run `just setup` once from the repository root, then `just terminal` in a
TTY with Node.js 24 or newer. The [example](example/Demo.fl) starts on Add.
Press Enter, Tab twice, Enter and Ctrl+R. The counter shows 1. Lin moves
to the first row with selection and focus intact. Tab to the input and type.
Escape or Ctrl+C restores the previous terminal. The JS host imports Node
built-ins and the same Flick runtime as the rest of the workspace.

## Mount another program

Add `ui-terminal` and `ui-core` as path dependencies, select JS with
runtime `rt`, and export a function like `Demo.start`. It returns
`Terminal.Session` from `Terminal.mount program on_resize`. A program
with its own command driver can use `Terminal.attach root on_resize`.
The receiving host owns close. Each resize supplies columns and rows.
Return `Some msg` to record it as `FromSubscription "terminal.resize"`,
or `None` to relayout only.

From the application directory, set `terminal` to the path to this package
and substitute your own entry for `Demo.start`.

```sh
flick build --target js --profile debug --emit-ir=json --warnings-as-errors
node "$terminal/js/check.mjs" dist Demo.start
node "$terminal/js/run.mjs" dist Demo.start
```

The check walks resolved references from that entry in Flick 0.5.0 debug
IR, including helpers. It reports source paths and byte ranges for
`Ui.Node.Html`, pointer-only events and literal Web style/class attributes.
An unreachable Web view may coexist in another export. The launcher checks
again before entering raw mode. A plain `flick check` checks Flick types only.
For an embedded application use `await attach(session)` from
[js/terminal.mjs](js/terminal.mjs), call `refresh()` after external commits,
and await `done` or `close()`.

## Rendering and input

- Stacks and lists flow downwards. A row divides the width left after fixed
  widths and gaps among flexible children. Scroll containers clip vertically
  and keep the focused control visible. Text wraps by grapheme with a
  two-cell approximation for wide characters. A font or terminal may choose
  a different emoji width.
- Numeric `data-width`, `data-height`, `data-gap` and `data-pad` count cells.
  `color` and `background` accept the eight basic ANSI color names.
  `bold="true"` enables bold. Image uses `alt`, link shows its text and
  `href`. No command opens a link implicitly.
- Tab and Shift+Tab traverse enabled controls. ArrowDown and ArrowUp move
  focus. Enter or space activates a button. Inputs support printable text,
  Home, End, arrows, Backspace, Delete and Enter for submit. The nearest
  `on_key` receives text or a portable name such as `Ctrl+R`, `Shift+Tab` or
  `Alt+ArrowLeft`. Ctrl+C is reserved for cleanup.
- Each commit uses ordered `Ui.Host.snapshot` IDs and writes only changed
  cell ranges. Resize invalidates the viewport. Close releases the input
  decoder, resize subscription, signal handlers and Flick root. It restores
  the raw-mode setting and returns from the alternate screen.

`just test-terminal` runs strict checks, profile diagnostics, JS tests and
real pseudoterminal tests on macOS/Linux with Python 3. No display is needed.
