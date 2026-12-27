# UI reference model

From the repository root, run `just setup` with Flick 0.5.0 and pnpm installed.
Install elan and the toolchain pinned in [lean-toolchain](../../formal/lean-toolchain).
The Lean project uses only the standard library.

- `just lean` builds the model and proofs with warnings treated as errors.
- `just model` builds Lean, runs the acceptance examples and compares the same
  generated traces on Lean, the Flick VM and Flick JS with the `rt` runtime.

## What Lean checks

[Runtime.lean](../../formal/Runtime.lean) contains both the executable transitions
and the proofs. [Main.lean](../../formal/Main.lean) exercises the model. The proofs
apply to the reference model. They do not establish correctness of the compiler,
the Flick runtimes, the browser or a host's implementation of cleanup callbacks.

| Property | Theorem and scope |
| --- | --- |
| Replay | `replay_deterministic` quantifies over any pure update, initial state and list of messages. Recording emits a log of messages and starts, keeping observations separate. Replaying only the messages reconstructs every intermediate state and ordered start list. |
| Lifetime | `release_acquired` proves that every key acquired by one attachment occurs once in its release trace for close, mismatch or failed mount. `release_once` proves that releasing the resulting scope again produces an empty trace. Keys are unique within a scope. A replacement attachment has its own scope. |
| Policies | `policy_bounds` covers every finite sequence of submissions, completions at arbitrary positions and closes for one instance and one named command. Exhaust and Latest allow one active run, Queue n allows one active run and n waiting, and Concurrent n allows n active runs with no waiting. `step_bounded` establishes the inductive step. |
| View consistency | `hole_consistency` proves that applying edits to an old list of observable slots yields the fresh render. Equality suppresses a write. The edit list sets the final length. A slot can itself contain a keyed list. The theorem assumes the observed slot values are correct and leaves dependency discovery to the renderer. |

The examples cover an uncommitted event during a failed mount, a click while
Exhaust is busy, replacement with a pending load and rejection of an invalid
chunk, and close with a queued message and an active command. The model also
checks counter text updates, keyed instance moves and removal, subscription
retention, nearest cart provider and cleanup, snapshot adoption and mismatch,
and an effect-free replay of three clicks and a resolution. The model uses
lists of path segments and FIFO inboxes. It represents the host's decision to
adopt or replace an attachment explicitly. Browser markup validation and
compile-time store requirements have separate implementation tests.

## Differential checks

[The driver](../../formal/differential.mjs) enumerates all sequences of up to
three actions from `irfcxs` and every subsequence of longer scenarios for queue
pressure, reverse completion, stale subscriptions and late delivery. Each trace
starts with a policy letter. The [Flick adapter](../../formal/runner/src/Main.fl)
mounts a new counter with `Ui.Host.manage`. It dispatches real bindings,
resolves active run IDs and attempts to reuse the first subscription ticket.

| Code | Meaning |
| --- | --- |
| `e`, `l`, `q`, `p`, `z`, `n` | Exhaust, Latest, Queue 2, Concurrent 2, Queue 0, Concurrent 0 |
| `i`, `r`, `x` | Increment and request a reset command, reset immediately, send an unknown binding |
| `f`, `b` | Resolve the oldest or newest active run, or try a stale ID |
| `s`, `c` | Emit a reset through subscription ticket zero, close |

For example, `qiiiif` submits four requests and resolves the first. Its starts
are `1,2`, its active value is `2`, its backlog is `3` and one overflow was
reported. Run `formal/.lake/build/bin/model qiiiif` to see the model output.
Each line contains the input, count, number of delivered messages, text
updates, live bindings, ordered starts from the log, active values, waiting
values, overflow count and live subscription tickets, separated by slashes.

A mismatch fails the command and reports a shortest failing subsequence of
the witness with the same policy. Every such subsequence is in the corpus.
A separate control injects an extra Exhaust start into a copy of the results
and checks that the diagnostic reduces the longer case to `eii`. The control
does not change either implementation or the observations used for comparison.
