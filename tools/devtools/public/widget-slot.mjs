export function widgetSlot(stage, output, report) {
  let version = 0;
  let closed = false;
  let cleanups = [];
  function release() {
    for (const dispose of cleanups.splice(0).reverse()) {
      try { dispose(); } catch (error) { report(error.message); }
    }
  }
  async function replace(load) {
    if (closed) return;
    const id = ++version;
    try {
      const adapter = await load();
      if (id !== version) return;
      release();
      adapter.attach({ stage, output, cleanup: fn => cleanups.push(fn) });
    } catch (error) {
      if (id !== version) return;
      release();
      output.textContent = 'Stage size unavailable';
      report('Widget failed · ' + error.message);
    }
  }
  return {
    replace,
    close() { closed = true; version++; release(); },
  };
}
