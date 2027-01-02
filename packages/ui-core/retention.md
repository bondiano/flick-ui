# Recording and live history

Choose the policy when constructing a [Ui.Live](src/Ui/Live.fl) registry.
The policy applies independently to each admitted port. Both modes keep the
current application Model and scheduler until close or expiry. Keep only the
newest registry in a long-lived host. An observer retaining a previous registry
also retains that registry's history and Models.

## Complete recording

`Live.empty settings` is the default. Every nonempty batch is retained from the
initial snapshot, including the ID of the completed run when present. There
is no cap or automatic archival. Memory grows with the sum of payload sizes
and replay visits every delivery. `Live.replay` returns the complete projection,
messages and actual starts. It returns `Evicted earliest` after any prefix loss
and `RecordingStopped` on recording failure. An exporter requiring the entire
session must propagate these errors.

The in-memory [Ui.Host](src/Ui/Host.fl), [Ui.Log](src/Ui/Log.fl) and managed
test recordings remain complete. Each log entry has a sequence, path, source,
message and commands. The initial Model stays outside the entries. Appending
to the public forward list in `Log.record` copies the prefix, so long complete
recordings have quadratic cumulative append work. Command history and the
effect timeline are also complete in a managed root. `Cmd.since` reads only
the new event count for planner transitions. `Cmd.take_events` drains the
history and starts a fresh comparison interval. A live slot drains these
events after each commit and does not keep a second list of command starts.

## Bounded diagnostics

Pass `Live.bounded settings limits` to the same host. Supply explicit nonnegative
limits, for example 128 entries, 262144 suffix bytes and 65536 checkpoint bytes.
There is no implicit bounded policy. `entries` counts indivisible commits, so a
multi-message input keeps its original revision and completion order. Pure,
region-free `message_size`, `model_size` and `command_size` functions return
payload bytes in the application's encoding. Use data values and static
functions that capture no root, view, model history or resource. A negative
size or a byte sum outside the signed 32-bit range stops the recording. Budget using the following logical costs.

| Item | Charged bytes |
| --- | --- |
| Batch | 16 for revision and receipt, plus 8 and the encoded payload per message |
| Checkpoint | 32 for metadata, plus the encoded Model and all active and queued requests |
| Request | 32 for run and policy metadata, plus UTF-8 declaration name and encoded command |

The slot's port and owner are shared with live state. These counts describe the
recording, excluding allocator overhead, the live application, temporary replay
values and transport buffers. Full mode reports -1 for unmeasured byte counts.

When either suffix limit would be exceeded, fold the oldest complete batches
into one private schema-1 checkpoint. A two-list FIFO avoids traversing the
whole retained suffix on each eviction. Each discarded batch runs through pure
update once more. Snapshot sizing visits active and queued commands. An entry
larger than the entire suffix budget advances the checkpoint through that entry.
`oversized` and `last_oversized_bytes` expose the loss and cost. A zero-entry
window keeps just the checkpoint. If measurement fails or the new checkpoint
does not fit, release the recording and stop recording for that port. The
committed transition, pending commands and application state remain valid.
No incomplete snapshot is published and recording never silently restarts.

## Reading an interval

`Live.window access port registry` rechecks authorization and expiry. For a
running recorder, `earliest` and `latest` are inclusive absolute revisions.
The earliest revision is the checkpoint itself. A stopped recorder reports an
empty interval and `stopped = true`. Read a cursor with
`Live.replay_at spec access (port, schema, revision) registry` using the same
deterministic update and policy declarations. A paused reader must handle
`Evicted earliest`, `Future latest`, `Incompatible schema`, expired or replaced
ports and recording failure. Never substitute a later revision for a requested
one. The result contains the projection, scoped deliveries and scheduler events
after the checkpoint through that revision, with the remaining runs and queue.
It cannot be installed into a live registry. Inspection is private and can
contain sensitive command values.

The checkpoint preserves the Model, owner path and generation through its
slot, current requests, FIFO order, original command values, policy and next
run ID. Completion IDs route to the original port. Replaying a replacement or
queue promotion creates descriptions only. Source notifications use the
message sampled at commit time. No provider or listener is acquired by replay.
For in-memory planners, `Effects.checkpoint` separately captures active owners,
source tickets, next ticket and scheduler without the old timeline.
`Effects.replay_from 1` returns pure planner data with no driver, root, cleanup
or external handles. A schema mismatch returns `None`.

Detaching retains an authorized slot only until its grace deadline. Close or
expiry drops the slot, checkpoint and suffix together. The host releases
external subscriptions and workers by lifetime identity. Transport resend and
durable operation receipts have their own owners and retention policies.
Evicting diagnostics has no authority to settle a write, issue a new operation
key or retry an unresolved shipment.
