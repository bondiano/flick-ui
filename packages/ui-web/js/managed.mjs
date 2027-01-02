import { runPromise } from '@flick-lang/runtime/rt/facade';
import { supervise } from './workers.mjs';

// One Ui.Host program and provider. Host.manage owns admission and the log.
// Never submit these commands to a second scheduler in the DOM host.
export async function mountManaged(options) {
  const { Host, Core, Log, Effects, Command, program, describe, failure, onError = console.error } = options;
  const owner = { path: Core.root_path(program.name), generation: -1 };
  const start = Effects.Start(null)._tag;
  const interrupt = Effects.Interrupt(0)._tag;
  const report = Effects.Report(owner)('')._tag;
  let root;
  const pool = supervise(options, complete, () => root && post(() => {
    requests?.discard();
    return Host.close(root);
  }));
  let tail = Promise.resolve();
  const outbox = [];
  const { trace, sources } = options;
  const requests = (options.observe || trace) && admissions(Command, pool.notify, trace, sources);

  // The synchronous State callback only captures committed plans. No service
  // or provider is owned by the host. Drain after the turn, on the supervisor.
  function drain() {
    pool.dispatch(() => {
      for (const change of outbox.splice(0)) {
        if (change._tag === start) {
          const run = change._0;
          pool.admit({ ...run, ...requests?.take(run.request) });
        } else if (change._tag === interrupt) pool.interrupt(change._0);
        else if (change._tag === report) onError(new Error(change._1));
        // Host Join retires the ticket. A normal worker already settled before
        // posting completion. An interruption gates replacement on real cleanup.
      }
    });
  }

  // Serialize only host operations. Never await the service in this mailbox:
  // a replacement or close must remain able to interrupt a blocked call.
  function post(task, delivery = false, interaction) {
    const turn = tail.then(async () => {
      try {
        const value = await runPromise(task);
        if (delivery && requests) {
          const activity = await runPromise(() => Host.activity(root));
          requests.collect(Effects.commands(activity), interaction);
        }
        return value;
      } finally { drain(); }
    });
    tail = turn.catch(error => {
      void pool.close();
      onError(error);
    });
    return turn;
  }

  function complete(run, ok, value) {
    const { id, request } = run;
    post(function* () {
      const accepted = !pool.closed && (yield (ok ? Host.resolve(root)(id)(value)
        : Host.reject(root)(id)('failed')(failure(value, run))));
      pool.notify(accepted ? (ok ? 'resolved' : 'failed') : 'stale',
        { name: request.name, id, requestId: run.requestId, ticket: run.ticket });
    }, true, run.ticket?.trace);
  }

  const driver = {
    root: owner,
    describe(value) {
      const [name, policy] = describe(value);
      return { owner, value, name, policy };
    },
    subscriptions: () => [],
    perform(change) { outbox.push(change); },
  };
  try {
    root = await runPromise(() => Host.mount(program));
    if (!await post(() => Host.manage(root)(driver))) throw new Error('Cannot attach command driver');
  } catch (error) {
    await pool.close();
    throw error;
  }

  async function idle() {
    // Completions can admit a successor. Include those turns and workers.
    for (;;) {
      const current = tail;
      await current;
      await pool.idle();
      if (tail === current) return;
    }
  }

  return {
    send: msg => post(() => pool.closed ? false : Host.send(root)(Log.FromHandler)(msg), true,
      trace?.current ?? trace?.begin()),
    model: () => post(() => Host.model(root)),
    recording: () => post(function* () {
      return { log: yield Host.log(root), receipts: yield Host.receipts(root) };
    }),
    close: pool.close,
    stats: pool.stats,
    idle,
  };
}

// The managed scheduler keeps a reference to the original Request when a
// queued command starts. Observe after commit so describe remains pure. No
// payload or path enters the observer, and tracing is opt-in.
function admissions(Command, notify, trace, sources) {
  const started = Command.Started(null)._tag;
  const ignored = Command.Ignored(null)._tag;
  const overflow = Command.Overflow(null)._tag;
  const ids = new Map();
  let next = 0;
  let cursor = 0;
  function request(value, interaction, decision) {
    if (ids.has(value)) return;
    const requestId = next++;
    const ticket = trace?.command(interaction, value, requestId, sources?.[value.name]);
    const metadata = { name: value.name, requestId, ticket };
    if (!decision || decision === 'queued') ids.set(value, { requestId, ticket });
    notify('requested', metadata);
    if (decision) notify(decision, metadata);
  }
  return {
    discard() {
      for (const [request, metadata] of ids) notify('discarded', { name: request.name, ...metadata });
      ids.clear();
    },
    // History retains the Request. Only a queued request still needs a
    // separate ticket here once admission has transferred it to the worker.
    take(value) {
      const ticket = ids.get(value);
      ids.delete(value);
      return ticket;
    },
    collect(state, interaction) {
      const events = Command.history(state);
      for (; cursor < events.length; cursor++) {
        const event = events[cursor];
        if (event._tag === started) request(event._0.request, interaction);
        else if (event._tag === ignored) request(event._0, interaction, 'ignored');
        else if (event._tag === overflow) request(event._0, interaction, 'overflow');
      }
      for (const queued of Command.waiting(state)) request(queued, interaction, 'queued');
    },
  };
}
