# Desktop VM runner · Внешний хост VM

The Rust workspace under `desktop/` links the public `flick_vm::embed` API from
a [pinned revision](lang.rev) based on Flick 0.5.0. The host owns the event loop. Stock `flick run` has no
`host:desktop` provider. Use the external runner for these examples or the [stock VM package](../../packages/ui-desktop-window/README.md) for a document window.

From the repository root with Flick 0.5.0, Rust and Git:

```sh
export FLICK_NO_CHECKOUT_STD=1
# export FLICK_LANG=/path/to/flick-lang
bash desktop/runner/prepare.sh
flick install --locked --project desktop/runner/examples
flick build --project desktop/runner/examples --target vm --warnings-as-errors
cargo test --locked --manifest-path desktop/Cargo.toml -p flick-desktop-runner
cargo build --locked --manifest-path desktop/Cargo.toml --bin flick-desktop-runner
runner="${CARGO_TARGET_DIR:-desktop/target}/debug/flick-desktop-runner"
image=desktop/runner/examples/dist/library.fvm
"$runner" "$image" Counter 0:click 0:click
"$runner" "$image" Editors 3:input:Beta2 0:click 1:click 1:click
```

Preparation extracts the pinned source revision into ignored
`.flick/desktop-lang` using Git archive. It prefers a local `FLICK_LANG`
(default `../flick-lang`) containing that commit. Otherwise it fetches only
the pinned revision into temporary storage. When upgrading, the previous
archive is preserved with its revision as a suffix. The headless command prints the
initial frame, one frame per argument and final resource counts. Scripted
events must produce a commit. The input format is `binding:event[:value]`.
Counter goes from 0 to 2. Editors changes B, reverses A and B, removes B,
then creates a new B. The [renderer](../renderer/) owns native windows.

## Integrating an application

- Add the VM-only path dependency `ui-desktop` from [flick/](flick/). Export
  a `main : Unit ->{IO, Alloc, State} Unit` calling `Ui.Desktop.run program`.
  `run_with program execute` passes each new command to `execute` after
  acknowledgement. It can return a message in `Some` or return `None`.
- `run_service program execute poll` also handles host notifications.
  `Ui.Desktop.request name payload` reaches the callback installed by
  `Runner::launch_with`. Return promptly on the VM thread. Background
  producers may post `Inbox::poll()` to have the guest read a result.
  With an existing root use `run_service_root root execute poll` and defer
  `close_root root` in the owning scope.
- For a model change that only permutes keyed siblings, register
  `Ui.Host.track_order root project`. The pure callback compares the old
  and new models. Return `Some { path = [0, 1]; keys }` for the second
  element under the single root element, with every new child key in
  order. Return `None` if any content, attribute, event payload or handler
  behavior changes. Paths use child indices after flattening fragments.
  Invalid paths and incomplete permutations use regular reconciliation.
  Batched deliveries and missed commits always send full frames.
- The guest calls `host:desktop.reorder` with a parent ID and the ordered
  child IDs. The runner validates the permutation against the last accepted
  preorder and moves complete subtrees before offering the usual receipt.
  Rebuild the external runner when updating the guest package. An older
  runner lacks this host function.
- `Runner::launch(image, module, wake)` starts one worker under the VM's
  untrusted sandbox. Link errors report `Error::Launch`. The worker runs
  Reference in 32,768-fuel slices. At a suspended host call it parks on
  a condition variable. The wake callback only schedules main-thread work.
- Read `try_frame()` on the window thread. Each frame carries a full copied
  preorder projection with stable IDs, parent (-1 for a root), tag, text,
  attributes and event bindings. The renderer owns the diff. Call
  `frame.accept()` after successful apply to publish bindings. Rejecting or
  dropping the receipt closes the session with `Attach` on first commit
  or `Commit` later. A wake without a frame can signal worker exit.
- `Inbox::send` accepts the current binding ID and event name. Supported
  names are `click input submit key focus blur enter leave`. Input and key
  use the string payload. The FIFO holds 64 items including poll requests.
  `Full` rejects the newest item, `Revoked` rejects stale bindings and
  `Closed` rejects late producers. A commit drops queued stale events.
- `Runner::close()` revokes all emitters, clears the queue, wakes a parked
  worker independently of capacity and joins it once. Guest cleanup runs in
  the scope finalizer. A non-cooperating guest gets at most 128 additional
  slices before shutdown. Host callbacks must never wait for the UI thread.
  `Stats` counts accepted commits, VM steps, finalizers, reported live host
  objects and post-shutdown VM heap slots.

## Запуск и жизненный цикл

Команды выше собирают образ из Flick 0.5.0 и запускают его без окна. Путь
к локальному репозиторию языка задаётся через `FLICK_LANG`. Скрипт извлекает
закреплённую в [lang.rev](lang.rev) ревизию на основе 0.5.0. Если её нет
локально, скрипт скачивает её во временный каталог. Предыдущий архив
сохраняется с хешем в имени, рабочая копия языка остаётся без изменений. Стандартная CLI
не предоставляет `host:desktop`. Для окна используется отдельный рендерер.

Приложение вызывает `Ui.Desktop.run`, для команд есть `run_with`, для
фоновых результатов — `run_service`. Поток VM засыпает в ожидании события
или подтверждения кадра. Только после `accept()` рендерер публикует привязки.
В очереди 64 места. При переполнении отправитель получает `Full`, при отзыве
привязки — `Revoked`, после закрытия — `Closed`. Закрытие будит поток даже
при полной очереди. Повторный вызов возвращает сохранённый результат.
Тесты проверяют счётчик, перестановку полей, отказ при подключении,
завершение VM и освобождение узлов и привязок.
