// One supervisor per owner. The scheduler (DOM) or Ui.Host (managed roots)
// owns admission. This layer owns only execution, interruption and cleanup.
export function supervise({
  execute, observe, trace, onError = console.error, joinTimeoutMs = 5000, release,
}, complete, shutdown) {
  if (!Number.isFinite(joinTimeoutMs) || joinTimeoutMs <= 0) throw new RangeError('Invalid join timeout');
  const workers = new Map();
  const joining = new Map();
  const pending = [];
  const waiters = [];
  let quarantined = 0;
  let closed = false;
  let draining = false;
  let released;

  function stats() {
    let interrupted = 0;
    for (const work of workers.values()) if (work.controller?.signal.aborted) interrupted++;
    return { closed, workers: workers.size, joining: interrupted, quarantined };
  }

  function notify(type, { name, requestId, id, ticket }) {
    trace?.decision(type, ticket, id, workers.size);
    if (!observe) return;
    try { observe({ type, name, requestId, runId: id, active: workers.size, quarantined }); }
    catch (error) { onError(error); }
  }

  // A bounded close cannot promise that a non-cooperative worker stopped.
  // Keep the provider quarantined until the last real settlement.
  function settle() {
    if (workers.size || pending.length || draining) return;
    if (closed && !quarantined && !released) {
      released = Promise.resolve().then(release).catch(onError);
    }
    for (const done of waiters.splice(0)) done(released);
  }

  // A callback can submit, close or interrupt its own owner synchronously.
  // Publish a complete transition before draining reentrant requests.
  function dispatch(action) {
    pending.push(action);
    if (pending.length > 1) return;
    try {
      for (const step of pending) step();
    } finally {
      pending.length = 0;
      settle();
    }
  }

  function admit(run) {
    const { id, request, requestId } = run;
    const work = { run, id, name: request.name, requestId, ticket: run.ticket, controller: null, timer: null };
    workers.set(id, work);
    notify('admitted', work);
    const previous = joining.get(work.name);
    if (previous) previous.replacement = work;
    else if (!closed) start(work);
  }

  function finish(work, ok, value) {
    const { id, name, controller } = work;
    if (!workers.delete(id)) quarantined--;
    clearTimeout(work.timer);
    if (controller.signal.aborted || closed) {
      notify('stale', work);
      notify('joined', work);
      if (joining.get(name) === work) joining.delete(name);
      if (!ok && value !== controller.signal.reason && value?.name !== 'AbortError') {
        notify('cleanup-failed', work);
        onError(value);
      }
      if (!closed && work.replacement) start(work.replacement);
      return;
    }
    notify('joined', work);
    complete(work.run, ok, value);
  }

  function start(work) {
    notify('started', work);
    // An observer may have closed this owner before acquisition.
    if (closed) return;
    work.controller = new AbortController();
    const { run } = work;
    let task;
    trace?.decision('service', work.ticket, work.id, workers.size);
    try { task = execute(run.request.value, work.controller.signal, run); }
    catch (error) { task = Promise.reject(error); }
    Promise.resolve(task).then(
      result => dispatch(() => finish(work, true, result)),
      error => dispatch(() => finish(work, false, error)),
    );
  }

  function interrupt(id) {
    const work = workers.get(id);
    // A managed result can be waiting in the host mailbox after cleanup.
    if (!work || work.controller?.signal.aborted) return;
    notify('interrupted', work);
    if (!work.controller) {
      workers.delete(id);
      const previous = joining.get(work.name);
      if (previous) previous.replacement = null;
      notify('joined', work);
      return;
    }
    joining.set(work.name, work);
    work.controller.abort();
    work.timer = setTimeout(() => dispatch(() => {
      if (!workers.delete(id)) return;
      quarantined++;
      if (joining.get(work.name) === work) joining.delete(work.name);
      work.replacement = null;
      close();
      notify('timeout', work);
      onError(new Error('Command cleanup timed out: ' + work.name));
    }), joinTimeoutMs);
  }

  function idle() {
    if (!workers.size && !pending.length && !draining) return released ?? Promise.resolve();
    return new Promise(done => waiters.push(done));
  }

  function close() {
    if (!closed) {
      closed = true;
      draining = true;
      dispatch(() => {
        // Shutdown can be synchronous (DOM) or a final serialized host turn.
        const stop = shutdown();
        if (stop) Promise.resolve(stop).catch(onError).finally(() => { draining = false; settle(); });
        else draining = false;
      });
    }
    return idle();
  }

  return { admit, interrupt, idle, close, stats, dispatch, notify, get closed() { return closed; } };
}
