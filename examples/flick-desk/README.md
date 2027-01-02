# Flick Desk

[Русский](README.ru.md)

Flick Desk is a two-session VM example. The interface, state and session port
are Flick modules in [src](src). A native adapter supplies an optional local
process. The default fixture echoes a submitted prompt without invoking any CLI.

## Stock VM

From the repository root on macOS, build the [stock CLI and zgui](../../packages/ui-desktop-window/README.md).
The original 0.5.0 release predates the `host-document` import.

```sh
just stock-setup
export PATH="$PWD/.flick/stock/bin:$PATH"
export FLICK_STORE="$PWD/.flick/store" FLICK_NO_CHECKOUT_STD=1
cd examples/flick-desk/desktop
flick run --target vm
```

After setup, `just desk-stock` from the repository root also opens the app.
Both launchers share [store ownership and commands](src/Desk/Root.fl).
This entry uses local echo. Use the external runner for the live provider.

## External runner

From the repository root, use Flick 0.5.0, Rust with Cargo, Python 3 and a
checkout of `flick-lang` containing the pinned revision in
[prepare.sh](../../desktop/runner/prepare.sh). Set `FLICK_LANG` if it is
outside `../flick-lang`. Run `just setup` first to populate the package store.

```sh
bash examples/flick-desk/test.sh
bash examples/flick-desk/run.sh
```

Tests run Scene stories in three VM modes and the actual external desktop
runner with a scripted frame consumer. Python supplies the JSONL fixture.
These checks work on macOS and Linux without a display, zgui or Codex.
The release window launcher additionally prepares the pinned zgui checkout and uses
the system's native display. Flick 0.5.0's stock CLI does not supply
`host:desktop`. The app imports `ui-desktop` through its regular manifest
and the external runner installs the host. A headless test does not verify
native focus, input methods, accessibility, or the stock CLI window path.

Type in **Alpha**, switch to **Beta** and type another draft. **Reorder**
changes the list order. Return to Alpha and choose **Send** to see its echo.
Click the transcript heading to fold it. **Stop** cancels the active run.
**Close session** removes its row and transcript while another row remains.

## Window profile

Run `just desk-perf` on macOS with a visible Metal display, recent Xcode
command-line tools, Node.js and the tools above. Leave the Desk window on
the active desktop and do not interact with it. On macOS 14 and later the
fixture floats above normal windows while timing. It closes after
60 warmup and 600 measured Reorder clicks. For a shorter run use
`just desk-perf 20 120`. This always uses the local fixture. No live process
or system input automation is involved.

The driver uses the window's CADisplayLink on macOS 14 and later, requesting
up to 120 Hz. On older systems or without a display link, it sends the next
click immediately after submission. To measure that continuous load explicitly,
run `just desk-perf 60 600 unpaced`. The report records which clock ran.
Only the fixture generates clicks. Interactive `just desk` uses release builds
and still parks between events.

Each click goes through the active binding, VM, commit receipt and native
zgui tree. The driver checks row order and native button identities before
the next click. [Desk.App](src/Desk/App.fl) projects an order change only
when every other model field is unchanged. The [runner](../../desktop/runner/README.md)
moves the keyed subtrees. Drafts, transcript changes and selection switches
still go through full reconciliation.

The script prints the directory under `.flick/desk-profile` containing
`trace.csv` and `report.json`. The profiling build adds callbacks to an
isolated copy of the locked wgpu-hal Metal backend. It leaves the Cargo
registry and the regular window build intact.

- `inputToReceipt` includes the VM and the wakeup of the window thread.
  `frame`, `paint` and `acquire` overlap. Do not sum them.
- `gpuSpan` covers the first GPU start through the last GPU completion.
  `gpuBufferSum` sums command-buffer durations, which can overlap.
  `inputToGpuEnd` includes submission, queueing and GPU execution. Its
  measurement starts when the driver sends the click to the VM inbox.
  `gpuDeadlineMisses` counts samples over 8.3 ms.
- `deliveredFps` uses intervals between the first and last nonzero Metal
  [presentedTime](https://developer.apple.com/documentation/metal/mtldrawable/presentedtime)
  values. Zero means skipped. Missing callbacks invalidate the trace.
  `inputToPresent` also includes the compositor and display wait.
  `longIntervals` counts gaps over 12.5 ms (1.5 refreshes at 120 Hz).
  Display cadence, end-to-end latency and the separate [8.3 ms VM gate](../../bench/desktop/README.md)
  measure different things. Report the display mode, load and skipped count
  alongside the rate. One Reorder run says nothing about network latency.

## Optional live run

Only use a trusted Codex executable and a project you intend to share with
the configured provider. Sending a prompt can incur usage charges. Choose
both paths explicitly when launching the window.

```sh
bash examples/flick-desk/run.sh --live "$(command -v codex)" "$PWD"
```

The launcher prints the project and checks `--version`. Only **Send** starts
`codex exec --json --ephemeral --sandbox read-only --cd PROJECT -`. The child
receives the prompt through stdin without a shell. This adapter supports one
active run. Each submission starts a fresh ephemeral turn. The transcript
stays local to the app and is not automatically sent as context. Completed
`agent_message` items arrive incrementally, not token by token. Stderr is
drained and discarded. A rejected request, process failure and numeric exit
are distinct results.

For an opt-in smoke check, record the printed version, submit a harmless
prompt, switch to Beta and back, check that messages remain ordered in
Alpha and stop a second run. Check that closing the window during a run
reaps the child. Only CLI help and version (0.177.3) were checked locally
with the real executable. Automated tests use [provider.py](agent/tests/provider.py).

## Ownership and limits

- [Selection](src/Desk/Selection.fl) owns the selected ID and order.
  [Composer](src/Desk/Composer.fl) owns transient hints. A provided
  [Ui.Store](src/Desk/Sessions.fl) owns drafts and transcripts. A session ID
  and generation identify each subscription. Reordering or viewing another
  session leaves it active. Old events cannot update a replacement run.
- [Desk.Port](src/Desk/Port.fl) switches between deterministic and native
  commands after a frame is acknowledged. The worker wakes the VM through
  the runner inbox. No blocking pipe read runs on the VM thread.
- The [Unix worker](agent/src/worker.rs) uses nonblocking pipes. A bounded
  queue of 32 events applies backpressure. Limits per run are 16 KiB for
  stdin, 128 KiB per JSON line, 1 MiB for stdout, and 64 KiB of agent text.
  Each transcript retains its last 65,536 characters. Stop and shutdown
  cancel pending sends, kill the running child's process group and join
  the worker. The process service is specific to the external host.
