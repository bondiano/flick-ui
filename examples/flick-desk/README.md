# Flick Desk

[Русский](README.ru.md)

Flick Desk is a two-session VM example. The interface, state and session port
are Flick modules in [src](src). A native adapter supplies an optional local
process. The default fixture echoes a submitted prompt without invoking any CLI.

## Run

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
The window launcher additionally prepares the pinned zgui checkout and uses
the system's native display. Flick 0.5.0's stock CLI does not supply
`host:desktop`. The app imports `ui-desktop` through its regular manifest
and the external runner installs the host. A headless test does not verify
native focus, input methods, accessibility, or the stock CLI window path.

Type in **Alpha**, switch to **Beta** and type another draft. **Reorder**
changes the list order. Return to Alpha and choose **Send** to see its echo.
Click the transcript heading to fold it. **Stop** cancels the active run.
**Close session** removes its row and transcript while another row remains.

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
