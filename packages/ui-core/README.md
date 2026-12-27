# Portable MVU runtime

Import the qualified modules you need. [Ui.Core](src/Ui/Core.fl) defines
`Program`, `Next`, policies and structured instance paths. A program has a
name, initial Model, pure update and pure view. [Ui.Node](src/Ui/Node.fl)
provides the portable elements and maps event snapshots to messages.
The examples use ordinary Flick records, sum types and functions.

## Choose a root

- [Host.mount](src/Ui/Host.fl) builds one program. A direct root records the
  commands returned by each update. No command body runs. Use `Host.try_mount`
  for a fallible attachment. Its callback can register cleanup, but dispatch
  stays disabled until commit. An attachment error unwinds the acquired resources.
- [Component.mount_family](src/Ui/Component.fl) gives a parent and its immediate
  children distinct Model, message and command types. Only `Emit` reaches the
  parent. `Run` remains owned by the child.
- [Tree.mount and Tree.managed](src/Ui/Tree.fl) support recursive composition.
  A typed props value selects the component specification. Use application sum
  types for different Models and messages. Each instance sees only its own
  Model. See the [three-level example](test/Ui/TreeTest.fl) with two counters
  that have the same key under different parents.

A declaration name and a key identify a child within its parent. Moves and prop
changes keep the Model. Removing a child revokes its generation. Reinsertion
allocates a new one. Use unique sibling keys. An update or view defect or
`Tree.Failure owner reason` replaces the affected subtree with its fallback
until the key changes. The fallback should be passive. Report an application
command error with `Host.reject root run.id reason (Tree.Failure owner reason)`.
An exception in a driver's acquisition code is a host failure and ends the
attachment.

## Commands and subscriptions

Attach [Host.manage](src/Ui/Host.fl) to a fresh root before its first message.
The [driver](src/Ui/Effects.fl) has four fields.

| Field | Role |
| --- | --- |
| `root` | Root lifetime. Use `Tree.root_scope program.name` for a single program. |
| `describe` | Map each command value to its owner, stable declaration name, policy and original value. |
| `subscriptions` | Return keys from the current Model. An unchanged owner and name keep the same source ticket. |
| `perform` | Interpret committed changes. Keep handles by ID, implement cancellation and join synchronously and forward `Report` to the supervisor. |

For a recursive tree, `Tree.managed app declare perform` supplies the scopes
and subscriptions. The top-level `declare` function returns a name and a
policy for each constructor. Keep effect rows on the actual command functions.
The driver receives `Start run` once the pure scheduler admits work.
The in-memory host uses synchronous `State` callbacks. An asynchronous adapter
owns its workers and must complete their cleanup before returning from `Join`.
The [test-clock driver](../ui-test/src/Ui/Test/Play.fl) demonstrates cancellation.

| [Policy](src/Ui/Command.fl) | Reentry for one command name and one instance generation |
| --- | --- |
| `Exhaust` | Apply the message and ignore a start while busy. |
| `Latest` | Interrupt and join the previous run before starting its replacement. |
| `Queue n` | Keep one active run and up to n waiting. Promote the oldest on completion. |
| `Concurrent n` | Keep at most n active runs with no waiting. |

Use nonnegative bounds. Overflow reaches the supervisor. Call `Host.resolve`
or `Host.reject` with the run ID and mapped message. Use `Host.emit_source`
with the ticket from `Listen`. These paths reject expired IDs. `Host.enqueue`
buffers messages in order and `Host.flush` publishes a batch in one commit.
Direct deliveries drain earlier queued messages first. Close drops the queue,
revokes bindings and sources, interrupts and joins runs, and releases providers
from leaves to root. Reentrant cleanup and repeated close are safe.

## Stores and replay

[Ui.Store](src/Ui/Store.fl) exposes separate `Read model` and `Write msg`
services. Allocate a provider with `Store.create`, run the subtree under
`Store.with_provider` and bind its lifetime with `Store.bind` or
`Store.bind_scope`. `Store.mount` needs the read service at the call site.
The nearest provider shadows both services. For simultaneous unrelated
services, use distinct service declarations or a combined Model. Project
store messages through the pure reducer to keep replay independent of the
live provider. The [cart test](test/Ui/StoreTest.fl) updates two readers.
[Ui.Query](src/Ui/Query.fl) shares pending requests by query and argument,
ignores stale tickets and expires unused entries on logical ticks. Failed
results remain cached until invalidation or expiry.

[Ui.Log](src/Ui/Log.fl) stores deliveries without Models. `Log.replay`,
`Component.replay_family` and `Tree.replay` reconstruct pure updates and
their requested commands. On a managed root the log records admitted starts.
`Host.receipts` disambiguates concurrent completions. `Ui.Effects.timeline`
and `Ui.Command.history` expose sequence positions and run outcomes.
Use [Replay.managed or Replay.tree](../ui-test/README.md) to verify actual
starts with an inert driver.

## Export checked facts

From the repository root with the pinned compiler and store, run
`just contracts` to check the missing-provider diagnostic and compare
the optimized and debug projections against the [golden file](fixtures/Counter.facts.json).
To export one program directly, run the following in `packages/ui-core`.

```sh
node tools/export-facts.mjs --component Counter.counter --policy policy \
  --service read_cart --service reset_after --profile release \
  --out .flick/counter.facts.json src/Ui/Core.fl src/Ui/Node.fl fixtures/Counter.fl
```

The [exporter](tools/export-facts.mjs) combines checked interface rows and
backend IR. It accepts a literal exported Program, a record Model with simple
named fields, local non-generic message and command sums, named update and
view functions, and a static policy match. It reports direct reads, literal
keys and explicitly selected service functions with closed rows. Unsupported
declaration shapes fail the export. This is a package tool for explicit
Flick programs. It does not install a syntax plugin or generate native views.
