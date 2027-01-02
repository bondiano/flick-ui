// Display plain text only, including messages and paths supplied by the app.
export function panel(roots) {
  const field = id => document.getElementById(id);
  const selector = field('root');
  const path = field('instance');
  const tag = field('tag');
  const active = () => roots.get(selector.value);
  const print = (name, value) => { field(name).textContent = JSON.stringify(value, null, 2); };
  for (const id of roots.keys()) selector.add(new Option(id, id));

  function render() {
    const { call, cursor, pending } = active();
    const seq = cursor ?? undefined;
    const paths = call('list_instances', { seq });
    const previous = path.value;
    path.replaceChildren(new Option('All paths', ''), ...paths.map(p => new Option(p, p)));
    if (paths.includes(previous)) path.value = previous;
    const rows = call('list_entries', { path: path.value, tag: tag.value });
    field('status').textContent = cursor === null ? 'Live' : `Paused at #${cursor} · ${pending} held`;
    field('resume').disabled = cursor === null;
    const log = field('log');
    log.replaceChildren();
    if (!rows.length) log.textContent = 'No matching messages';
    for (const row of rows) {
      const button = document.createElement('button');
      const runs = row.runs.map(run => ' ↳ ' + JSON.stringify(run.command) + ' · ' + run.status);
      button.textContent = [`#${row.seq}  ${row.path} / ${row.tag}`, ...runs].join('\n');
      button.setAttribute('aria-current', String(row.seq === cursor));
      button.onclick = () => call('show_entry', { seq: row.seq });
      log.append(button);
    }
    const selected = seq ?? call('count_entries') - 1;
    const instance = path.value || (selected >= 0 ? call('get_entry', { seq: selected }).path : paths[0]);
    const args = { path: paths.includes(instance) ? instance : paths[0], seq: selected };
    print('state', call('get_state', args));
    print('chain', selected < 0 ? [] : call('get_chain', args));
    print('changes', selected < 0 ? [] : call('diff_state', args));
  }

  selector.onchange = path.onchange = tag.oninput = render;
  field('resume').onclick = () => active().call('resume');
  const remove = Array.from(roots.values(), root => root.subscribe(render));
  render();
  return () => remove.forEach(fn => fn());
}

export function connect(id, root, pair) {
  const params = new URLSearchParams({ root: id });
  if (pair) params.set('pair', pair);
  const stream = new EventSource('/events?' + params);
  if (pair) {
    // A disconnected inspection session must never silently reattach.
    stream.onerror = () => { stream.close(); root.close(); };
    stream.addEventListener('expired', stream.onerror);
  }
  stream.onmessage = async event => {
    const { name, args, session, id } = JSON.parse(event.data);
    const reply = { session, id };
    try {
      reply.data = await root.call(name, args);
    } catch (e) {
      reply.error = e.message;
    }
    await fetch('/reply', { method: 'POST', body: JSON.stringify(reply) });
  };
  return () => stream.close();
}
