// One driver per mounted owner. Supply Ui.Command from the application's own
// build and call submit from the post-commit command sink. describe returns
// the Flick (name, policy) pair. execute(command, signal, run) must settle
// only after cleanup, including on abort. resolve(value, run) and reject(error,
// run) synchronously deliver live completions. Close on owner teardown, then
// await close() outside the worker before releasing application resources.
export function createDriver({
  scheduler, describe, execute, resolve, reject, observe, onError = console.error,
  owner = { path: [], generation: -1 }, joinTimeoutMs = 5000,
}) {
  if (!Number.isFinite(joinTimeoutMs) || joinTimeoutMs <= 0) throw new RangeError('Invalid join timeout');
  // Read tags from the same Flick build. Admission, queue promotion and
  // run IDs stay in Ui.Command.
  const started = scheduler.Started(null)._tag;
  const ended = scheduler.Ended(0)(scheduler.Interrupted)._tag;
  const ignored = scheduler.Ignored(null)._tag;
  let state = scheduler.empty;
  let nextRequest = 0;
  let closed = false;
  const workers = new Map();
  const joining = new Map();
  const pending = [];
  const waiters = [];

  function notify(type, request, runId) {
    if (!observe) return;
    try { observe({ type, name: request.name, requestId: request.value.id, runId }); }
    catch (error) { onError(error); }
  }

  // Callbacks may synchronously submit more work or close their owner.
  // Publish a complete scheduler transition before draining those requests.
  function dispatch(action) {
    pending.push(action);
    if (pending.length > 1) return;
    try {
      for (const step of pending) step();
    } finally {
      pending.length = 0;
      if (!workers.size) for (const done of waiters.splice(0)) done();
    }
  }

  function transition(next, deliver) {
    const [events, current] = scheduler.take_events(next);
    state = current;
    for (const event of events) {
      if (event._tag === started) {
        const run = event._0;
        const work = { run, controller: null, timer: null };
        workers.set(run.id, work);
        notify('admitted', run.request, run.id);
        const previous = joining.get(run.request.name);
        if (previous) previous.replacement = work;
        else if (!closed) start(work);
      } else if (event._tag === ended) {
        if (event._1._tag === scheduler.Interrupted._tag) interrupt(workers.get(event._0));
        // Only a completion accepted by Ui.Command can reach its owner.
        // Commit it before starting any promotion in the same transition.
        else deliver?.(event._0);
      } else {
        notify(event._tag === ignored ? 'ignored' : 'overflow', event._0);
      }
    }
    return events.length;
  }

  function submit(command) {
    if (closed) return;
    const [name, policy] = describe(command);
    const request = { name, policy, owner, value: { id: nextRequest++, command } };
    dispatch(() => {
      if (closed) return;
      notify('requested', request);
      if (!transition(scheduler.submit(request)(state))) notify('queued', request);
    });
  }

  function start(work) {
    const { id, request } = work.run;
    const { command, id: requestId } = request.value;
    const run = { id, requestId, request: { ...request, value: command } };
    const finish = (ok, value) => dispatch(() => {
      if (!workers.delete(id)) return;
      clearTimeout(work.timer);
      if (work.controller.signal.aborted) {
        notify('stale', request, id);
        notify('joined', request, id);
        if (joining.get(request.name) === work) joining.delete(request.name);
        if (!ok && value !== work.controller.signal.reason && value?.name !== 'AbortError') {
          // A worker can throw while releasing resources. Report that error
          // to the supervisor without delivering it to the new application run.
          notify('cleanup-failed', request, id);
          onError(value);
        }
        if (!closed && work.replacement) start(work.replacement);
        return;
      }
      const end = ok ? scheduler.finish(id) : scheduler.fail(id)('failed');
      notify('joined', request, id);
      transition(end(state), acceptedId => {
        if (acceptedId !== id) return;
        notify(ok ? 'resolved' : 'failed', request, id);
        if (!closed) {
          try { (ok ? resolve : reject)(value, run); }
          catch (error) { onError(error); }
        }
      });
    });
    notify('started', request, id);
    // A synchronous observer can close this owner before acquisition. Let
    // the queued interrupt join the unstarted work without invoking a write.
    if (closed) return;
    work.controller = new AbortController();
    let task;
    try { task = execute(command, work.controller.signal, run); }
    catch (error) { task = Promise.reject(error); }
    Promise.resolve(task).then(result => finish(true, result), error => finish(false, error));
  }

  function interrupt(work) {
    const { id, request } = work.run;
    notify('interrupted', request, id);
    if (!work.controller) {
      // Superseded while the preceding worker was still joining. Keep at most
      // one pending replacement, even for long bursts of Latest requests.
      workers.delete(id);
      const previous = joining.get(request.name);
      if (previous) previous.replacement = null;
      notify('joined', request, id);
      return;
    }
    joining.set(request.name, work);
    work.controller.abort();
    work.timer = setTimeout(() => dispatch(() => {
      if (!workers.delete(id)) return;
      joining.delete(request.name);
      // A non-cooperative worker cannot be forcibly stopped by JS. Fence the
      // entire owner so a replacement never overlaps an unconfirmed cleanup.
      close();
      notify('timeout', request, id);
      onError(new Error('Command cleanup timed out: ' + request.name));
    }), joinTimeoutMs);
  }

  function idle() {
    if (!workers.size && !pending.length) return Promise.resolve();
    return new Promise(done => waiters.push(done));
  }

  function close() {
    if (!closed) {
      closed = true;
      dispatch(() => transition(scheduler.close(state)));
    }
    return idle();
  }

  return { submit, close, idle };
}
