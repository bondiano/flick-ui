import { supervise } from './workers.mjs';

// One driver per mounted owner. Submit from the post-commit command sink.
// Supply Ui.Command from the application's own build. Admission, queue
// promotion and run IDs stay in Flick, including after synchronous reentry.
export function createDriver(options) {
  const {
    scheduler, describe, resolve, reject, onError = console.error, trace, sources,
    owner = { path: [], generation: -1 },
  } = options;
  const started = scheduler.Started(null)._tag;
  const ended = scheduler.Ended(0)(scheduler.Interrupted)._tag;
  const ignored = scheduler.Ignored(null)._tag;
  const tickets = trace && new WeakMap();
  let state = scheduler.empty;
  let nextRequest = 0;
  const pool = supervise(options, complete, () => {
    for (const request of scheduler.waiting(state)) notify('discarded', request);
    transition(scheduler.close(state));
  });

  function notify(type, request, id) {
    pool.notify(type, { name: request.name, requestId: request.value.id, id, ticket: tickets?.get(request.value) });
  }

  function transition(next, deliver) {
    const [events, current] = scheduler.take_events(next);
    state = current;
    for (const event of events) {
      if (event._tag === started) {
        const { id, request } = event._0;
        pool.admit({ id, requestId: request.value.id, ticket: tickets?.get(request.value),
          request: { ...request, value: request.value.command } });
      } else if (event._tag === ended) {
        if (event._1._tag === scheduler.Interrupted._tag) pool.interrupt(event._0);
        // Commit the accepted completion before starting any queue promotion.
        else deliver?.(event._0);
      } else {
        notify(event._tag === ignored ? 'ignored' : 'overflow', event._0);
      }
    }
    return events.length;
  }

  function submit(command) {
    if (pool.closed) return;
    const [name, policy] = describe(command);
    const request = { name, policy, owner, value: { id: nextRequest++, command } };
    if (trace) tickets.set(request.value, trace.command(trace.current ?? trace.begin(), request,
      request.value.id, sources?.[name]));
    pool.dispatch(() => {
      if (pool.closed) return;
      notify('requested', request);
      if (!transition(scheduler.submit(request)(state))) notify('queued', request);
    });
  }

  function complete(run, ok, value) {
    const end = ok ? scheduler.finish(run.id) : scheduler.fail(run.id)('failed');
    transition(end(state), acceptedId => {
      if (acceptedId !== run.id) return;
      pool.notify(ok ? 'resolved' : 'failed', { ...run, name: run.request.name });
      if (!pool.closed) {
        try {
          const deliver = ok ? resolve : reject;
          if (trace) trace.with(run.ticket.trace, () => deliver(value, run));
          else deliver(value, run);
        } catch (error) { onError(error); }
      }
    });
  }

  return { submit, close: pool.close, idle: pool.idle, stats: pool.stats };
}
