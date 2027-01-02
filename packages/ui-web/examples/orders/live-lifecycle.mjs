// One listener group per committed browser root. Never forward these signals
// as server inputs. The server independently decides whether a lease is valid.
import * as Life from './Ui/Lifecycle.js';

let nextTicket = 0;
const names = new Map(Object.entries({
  Mounted: Life.Mounted, Visible: Life.Visible, Hidden: Life.Hidden, Online: Life.Online,
  Offline: Life.Offline, Resumed: Life.Resumed, Closed: Life.Closed,
}).map(([name, event]) => [event._tag, name]));

export function observeScreen({ root, trace, suspend, resume, close, signal, win = window, doc = document }) {
  const lifetime = new AbortController();
  // The page has one screen ticket for all local roots. The server port has an
  // independent generation, absent from these local samples.
  const ticket = ++nextTicket;
  const generation = 1;
  let screen = Life.initial;
  let seq = 0;
  let attached = true;
  let frozen = false;
  function sample(input, origin) {
    if (screen.closed) return;
    const previous = screen;
    const transition = Life.step(screen)(input);
    screen = transition.state;
    const id = trace?.current ?? trace?.begin();
    const actions = transition.events.map(edge => names.get(edge._tag));
    const sequence = ++seq;
    try { trace?.sampleScreen?.({ input, previous, ticket, generation, seq: sequence, origin }); }
    catch { /* An optional observer cannot change a lifecycle decision. */ }
    for (const action of actions.length ? actions : ['Suppressed']) {
      trace?.record(id, 'lifecycle', { ticket, seq: sequence, generation, action, origin });
    }
    for (const action of actions) {
      if (action === 'Visible' || action === 'Hidden') root.setVisible(screen.visible);
      if (action === 'Hidden' || action === 'Offline' || (action === 'Mounted' && !screen.online && screen.visible)) suspend?.();
      if (action === 'Resumed') resume();
      if (action === 'Closed') {
        lifetime.abort();
        trace?.resource('observer-close', { ticket }, id);
        close();
      }
    }
  }
  const listen = (target, event, handler) => target.addEventListener(event, handler, { signal: lifetime.signal });
  const page = origin => sample(Life.Page(attached && !frozen), origin);
  listen(doc, 'visibilitychange', () => sample(Life.Visibility(!doc.hidden), 'visibilitychange'));
  listen(doc, 'freeze', () => { frozen = true; page('freeze'); });
  listen(doc, 'resume', () => { frozen = false; page('resume'); });
  listen(win, 'offline', () => sample(Life.Network(false), 'offline'));
  listen(win, 'online', () => sample(Life.Network(true), 'online'));
  listen(win, 'pagehide', event => {
    if (!event.persisted) return sample(Life.Close, 'pagehide');
    attached = false;
    page('pagehide');
  });
  listen(win, 'pageshow', event => {
    if (event.persisted) { attached = true; page('pageshow'); }
  });
  if (signal) listen(signal, 'abort', () => sample(Life.Close, 'close'));
  trace?.resource('observer-open', { ticket });
  sample(Life.Commit(!doc.hidden)(win.navigator.onLine), 'commit');
  return () => sample(Life.Close, 'close');
}
