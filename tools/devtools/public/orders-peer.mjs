// Wrap only this laboratory page's transport. Delayed deliveries obey the
// socket lifetime. A lost frame closes its peer to exercise normal recovery.
export function laboratory(token, enabled, live, signal) {
  let socket, delay = 0, lose = false;
  function openSocket(url) {
    const target = new URL(url);
    target.searchParams.set('peer', token);
    const peer = socket = new WebSocket(target);
    const timers = new Set();
    let due = 0;
    peer.addEventListener('message', event => {
      if (lose) {
        lose = false;
        event.stopImmediatePropagation();
        peer.close();
        return;
      }
      if (!delay && !timers.size) return;
      event.stopImmediatePropagation();
      if (timers.size >= 32) return peer.close();
      const now = performance.now();
      due = Math.max(due, now + delay);
      const timer = setTimeout(() => {
        timers.delete(timer);
        if (peer.readyState === WebSocket.OPEN) peer.onmessage?.(event);
      }, due - now);
      timers.add(timer);
    });
    peer.addEventListener('close', () => {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      if (socket === peer) socket = undefined;
    });
    return peer;
  }

  if (enabled && !live) {
    const original = window.fetch;
    window.fetch = async (input, options) => {
      const response = await original(input, options);
      if (typeof input === 'string' && input.startsWith('/orders/') && !signal.aborted) {
        if (delay) await new Promise(resolve => setTimeout(resolve, delay));
        options?.signal?.throwIfAborted();
        if (lose) {
          lose = false;
          await response.body?.cancel();
          throw new Error('Simulated response loss');
        }
      }
      return response;
    };
    signal.addEventListener('abort', () => { window.fetch = original; });
  }
  signal.addEventListener('abort', () => { delay = 0; lose = false; socket = undefined; });
  function fault(name, { ms }) {
    if (!enabled || signal.aborted) throw new Error('Faults disabled');
    if (name === 'simulate_latency') delay = ms;
    if (name === 'simulate_loss') lose = true;
    if (name === 'disconnect') {
      if (!socket) throw new Error('No live socket');
      socket.close();
    }
    return { latencyMs: delay, lossArmed: lose, disconnected: name === 'disconnect' };
  }

  return { openSocket, fault };
}
