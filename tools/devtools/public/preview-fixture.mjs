// The ledger belongs to a story, outside any replaceable component.
// A remount can retire a delivery, but cannot undo or reissue a shipment.
export function repository(story, event, render) {
  const subscribers = new Map();
  let active;
  let paused = false;
  let receipt = story === 'uncertain' ? '1042' : undefined;
  let reads = 0;
  let writes = 0;
  let mounts = 0;
  let closed = false;
  let queued;
  function refresh() { for (const notify of subscribers.values()) notify(); }
  function finish(outcome) {
    if (!active || closed) return;
    if (paused) { queued = outcome; return; }
    const run = active;
    active = queued = undefined;
    if (run.write && outcome === 'reply') receipt = undefined;
    run.send(outcome);
    refresh();
  }
  return {
    event, render,
    subscribe(owner, notify) {
      if (closed || subscribers.has(owner)) throw new Error('Invalid attachment');
      mounts++;
      subscribers.set(owner, notify);
      return () => subscribers.delete(owner);
    },
    start(owner, request, send) {
      if (closed || !subscribers.has(owner)) return;
      const write = request.action === 'write';
      if (receipt) {
        event('Pending shipment · check its receipt');
        send('lost');
        return;
      }
      if (write) { writes++; receipt = request.id; }
      else reads++;
      queued = undefined;
      active = { owner, send, write };
      refresh();
    },
    retire(owner) {
      if (active?.owner === owner) active = queued = undefined;
    },
    pause() {
      paused = !paused;
      if (!paused && queued) finish(queued);
      refresh();
    },
    resolve(deliver) {
      if (!receipt || active || closed || paused) return;
      const id = receipt;
      receipt = undefined;
      deliver(id);
      refresh();
    },
    finish,
    close() { closed = true; active = queued = undefined; subscribers.clear(); },
    stats() { return { reads, writes, receipt, mounts, subscriptions: subscribers.size, pending: !!active, paused }; },
  };
}
