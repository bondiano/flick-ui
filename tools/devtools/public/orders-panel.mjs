export function inspector({ book, live, pair, enabled, sources, signal, aliases, rows }) {
  const panel = document.createElement('section');
  panel.id = 'orders-inspector';
  panel.lang = 'en';
  panel.setAttribute('aria-label', 'Orders inspector');
  panel.innerHTML = `
    <link rel="stylesheet" href="/public/orders.css">
    <div class="controls">
      <strong>Flick / Orders</strong>
      <button id="pick" aria-pressed="false">Pick element</button>
      <button id="resume-inspection" disabled>Return to live</button>
      <output id="inspection-mode">Live</output>
      <details><summary>Pair MCP</summary>
        <label>X-Flick-Inspect <input type="text" readonly id="pairing-code"></label>
      </details>
    </div>
    <div id="picked-source">Pick a row, filter or chart to see its owner.</div>
    <div class="columns">
      <div>
        <h2>Interactions</h2>
        <div id="interactions"></div>
        <button id="newer">Newer</button> <button id="older">Older</button>
      </div>
      <div>
        <h2 id="interaction-source">Waiting for the first interaction</h2>
        <p id="diagnosis"></p>
        <label>Evidence
          <select id="inspection-tool">
            <option value="get_trace">Trace by host</option>
            <option value="explain_render">Why did it render?</option>
            <option value="explain_command">What happened to the command?</option>
            <option value="get_network_patches">Network and rows</option>
            <option value="get_performance">Bytes and timing</option>
            <option value="get_state">Public projection</option>
          </select>
        </label>
        <button id="earlier">Previous</button> <button id="later">Next</button>
        <pre id="inspection-evidence"></pre>
        <p id="window-status"></p>
        <details id="regression">
          <summary>Preview offline regression</summary>
          <p>Review the proposed assertions before sharing. Only synthetic Orders values are supported.</p>
          <pre id="regression-preview"></pre>
          <button id="regression-download" disabled>Download JSON</button>
        </details>
      </div>
    </div>
    <div class="controls" id="laboratory" hidden>
      <strong>Isolated peer</strong>
      <label>Latency <select id="latency"><option value="0">Off</option>
        <option value="250">250 ms</option><option value="1000">1 s</option></select></label>
      <button id="loss">Drop next reply</button>
      <button id="disconnect-peer">Disconnect</button>
      <button id="reorder">Move last order first</button>
      <output id="fault-status" role="status"></output>
    </div>`;
  document.body.append(panel);
  const el = id => panel.querySelector('#' + id);
  const write = (id, value) => { el(id).textContent = value; };
  let picking = false, offset = 0, cursor = 0, active, picked;
  el('pairing-code').value = pair;
  el('pairing-code').onclick = event => event.target.select();
  el('laboratory').hidden = !enabled;
  el('disconnect-peer').hidden = el('reorder').hidden = !live;

  function highlight(key) {
    for (const row of rows()) row.toggleAttribute('data-inspected', !!key && aliases.get(row) === key);
  }
  function toggle() {
    picking = !picking;
    el('pick').setAttribute('aria-pressed', String(picking));
    write('pick', picking ? 'Cancel picking' : 'Pick element');
  }
  el('pick').onclick = toggle;
  document.addEventListener('click', event => {
    const target = event.target;
    if (panel.contains(target)) return;
    const row = target.closest('tbody tr');
    const key = aliases.get(row);
    const ship = target.closest('[data-ship]');
    if (!picking) {
      if (ship) book.clicked(key);
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    toggle();
    const filter = target.closest('form');
    const chart = target.closest('[data-summary]');
    const source = filter ? target.matches('input') ? sources.DraftChanged :
      target.matches('[type=button]') ? sources.Reset : sources.Search :
      chart ? sources.widget : ship ? sources.Ship : sources.table;
    if (!filter && !chart && !target.closest('[data-server],#orders')) {
      write('picked-source', 'No inspected owner for this element.');
      return;
    }
    const match = book.match(key, source);
    const generation = filter ? source.generation : chart ? match?.widget?.generation : book.current?.state?.generation;
    picked = key;
    if (match) book.call('show_entry', { seq: match.seq });
    highlight(key);
    write('picked-source', [source.path, !filter && !chart && 'server', key, 'generation ' + (generation ?? 'unobserved'),
      locationOf(source), source.message].filter(Boolean).join(' · '));
  }, { capture: true, signal });

  function locationOf(source) {
    if (!source) return '';
    const owner = source.server ? ' · server ' + source.server.module + ':' + source.server.line : '';
    const location = source.line ? source.module + ':' + source.line : source.module;
    return source.owner + ' · ' + location + ' · ' + source.binding + owner;
  }
  let content;
  function preview() {
    content = undefined;
    if (!el('regression').open) return;
    try {
      content = JSON.stringify(book.call('export_regression'), null, 2);
      write('regression-preview', content);
    } catch (error) { write('regression-preview', error.message); }
    el('regression-download').disabled = !content;
  }
  el('regression').ontoggle = preview;
  el('regression-download').onclick = () => {
    if (!content) return;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
    link.download = 'orders-regression.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 0);
  };
  function render() {
    if (signal.aborted) return;
    const entry = book.selected ?? book.current;
    if (!entry) return;
    if (active !== entry.trace) { cursor = 0; active = entry.trace; }
    const history = !!book.selected;
    write('inspection-mode', history ? 'Snapshot #' + entry.seq + ' · app still live' : 'Live');
    el('resume-inspection').disabled = !history;
    for (const button of panel.querySelectorAll('#laboratory button, #laboratory select')) button.disabled = history;
    const list = book.call('get_trace', { cursor: offset });
    write('window-status', 'Earliest #' + list.earliest + ' · ' + list.dropped + ' evicted · ' +
      list.bytes + ' / ' + list.maxBytes + ' bytes' + (entry.seq < list.earliest ? ' · pinned snapshot only' : ''));
    preview();
    el('newer').disabled = offset === 0;
    el('older').disabled = list.next === null;
    el('interactions').replaceChildren(...list.items.map(item => {
      const button = document.createElement('button');
      button.textContent = ['#' + item.seq, item.tag, item.key, item.revision != null && 'r' + item.revision]
        .filter(Boolean).join(' · ');
      button.setAttribute('aria-current', String(entry.seq === item.seq));
      button.onclick = () => { picked = undefined; book.call('show_entry', { seq: item.seq }); };
      return button;
    }));
    const command = book.call('explain_command');
    const view = book.call('explain_render');
    write('interaction-source', ['#' + entry.seq, entry.tag, locationOf(entry.source), entry.key].filter(Boolean).join(' · '));
    write('diagnosis', [command.certainty === 'unknown' && 'Outcome unknown', command.repository === 'unknown' ? null : 'Repository ' + command.repository,
      command.response !== 'unobserved' && 'Reply ' + command.response, command.target,
      command.decision, view.view, ...command.gaps, command.nextStep].filter(Boolean).join(' · '));
    const tool = el('inspection-tool').value;
    const data = book.call(tool, tool === 'get_trace' ? { cursor, trace: entry.trace } : { cursor });
    write('inspection-evidence', JSON.stringify(data, null, 2));
    el('earlier').disabled = cursor === 0;
    el('later').disabled = data.next == null;
    highlight(history ? picked ?? entry.key : undefined);
  }
  el('resume-inspection').onclick = () => { picked = undefined; offset = cursor = 0; book.call('resume'); };
  el('inspection-tool').onchange = () => { cursor = 0; render(); };
  el('earlier').onclick = () => { cursor = Math.max(0, cursor - 16); render(); };
  el('later').onclick = () => { cursor += 16; render(); };
  el('newer').onclick = () => { offset = Math.max(0, offset - 16); render(); };
  el('older').onclick = () => { offset += 16; render(); };
  function fault(name, args) {
    try {
      const result = book.call(name, args);
      write('fault-status', result.lossArmed ? 'Loss armed' : result.disconnected ? 'Disconnected' : result.latencyMs + ' ms');
    } catch (error) { write('fault-status', error.message); }
  }
  el('latency').onchange = event => fault('simulate_latency', { ms: Number(event.target.value) });
  el('loss').onclick = () => fault('simulate_loss');
  el('disconnect-peer').onclick = () => fault('disconnect');
  el('reorder').onclick = async () => {
    if (!enabled || !live || book.selected) return;
    const reply = await fetch('/api/orders/reorder', { method: 'POST', signal }).catch(() => undefined);
    if (!signal.aborted) write('fault-status', reply?.ok ? 'Reorder requested' : 'Reorder unavailable');
  };
  return {
    render,
    close() {
      highlight();
      panel.textContent = 'Inspection closed. Open a new Orders page to pair again.';
    },
  };
}
