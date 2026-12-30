import { createSignal, For } from 'solid-js'
import { render } from 'solid-js/web'

function fresh(_, i) {
  const [label, setLabel] = createSignal('Row ' + (i + 1))
  const [selected, setSelected] = createSignal(false)
  return { label, setLabel, selected, setSelected }
}
function App() {
  const [rows, setRows] = createSignal([])
  function update() {
    for (let i = 0; i < rows().length; i += 10) rows()[i].setLabel(s => s + ' !')
  }
  function swap() {
    if (rows().length < 999) return
    const copy = rows().slice()
    copy[1] = rows()[998]
    copy[998] = rows()[1]
    setRows(copy)
  }
  return <div>
    <button onClick={() => setRows(Array.from({ length: 1000 }, fresh))}>Create</button>
    <button onClick={update}>Update</button>
    <button onClick={swap}>Swap</button>
    <button onClick={() => setRows([])}>Clear</button>
    <div><For each={rows()}>{row =>
      <button onClick={() => row.setSelected(x => !x)}>{row.label() + (row.selected() ? ' *' : '')}</button>
    }</For></div>
  </div>
}
render(App, document.querySelector('#app'))
