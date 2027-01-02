# Headless frame budget · Бюджет кадра без окна

Follow the [VM source setup](../../desktop/runner/README.md), then run from
the repository root with Node.js available.

```sh
just perf
just ratchet
# Quick diagnostic run with an unoptimized Rust host
DESKTOP_PROFILE=debug DESKTOP_FRAMES=2 DESKTOP_WARMUP=1 just perf
node --test tools/perf/ratchet.test.mjs
```

`just perf` builds release Flick images and, by default, a release Rust host.
It runs one deterministic series per scenario after five warmup frames and
samples 120 frames. Set `DESKTOP_WARMUP` and `DESKTOP_FRAMES` to change this.
Use `DESKTOP_LIST_FRAMES` to shorten only the expensive sort during diagnostics.
Repeat the command in fresh processes on a quiet machine. Archive
`bench/desktop/dist/results.json` before the next run. It contains the raw
samples, machine, source revisions, toolchains and profiles.
`CARGO_TARGET_DIR` can select an existing build cache.

## Measurement

Flick 0.5.0's public embed API uses Reference. Each scenario loads once.
The timed path starts at submitting the input and ends after the Rust
host has applied the returned cells. It excludes VM loading, validation of
the result and window presentation. The benchmark binary counts calls to
System alloc, alloc_zeroed and realloc. These are allocation counts, not
net live bytes. Percentiles use nearest ranks. Do not mix executor or
profile series, or interpret a VM budget as measured display refresh.

| Series | Work inside each frame | Independent checks |
| --- | --- | --- |
| list | Permute 10,000 rows with stride 197, sort, filter and recompute text | All 8,000 visible IDs in order and each text value |
| widgets | Recompute and apply 1,000 keyed labels | Stable IDs, patch count and all labels |
| stream | Fold 83 or 84 numbered events each tick over a virtual 120 Hz clock | Count and arithmetic sum for each batch, exactly 10,000 events per 120 ticks |
| history | Click Counter through the real mailbox, VM, Ui.Host log and commit receipt | Incremented text every frame, first and last quarter means, clean teardown |

The first three series isolate projection and retained cell updates. The
separate history probe includes worker scheduling. The message log appends
to a list, and command delivery traverses prior entries. Compare the first
and last quarters of a long history independently of the three targets.

## Regression policy and migration

[Budgets](../../tools/perf/budgets.json) start in report mode. Missing or
invalid data is a failure even there. On a named reference machine, require
repeated release runs of at least 100 measured frames before setting
`enforce` for one workload. Once enabled, a p99 above 8.3 ms fails
`just ratchet`. Keep the old raw report before changing VM revision,
executor, compiler settings or workload. Start a new series and re-establish
the baseline on that machine. There is no migration of application data.

## Как читать результаты

`just perf` собирает образ Flick в release и запускает Reference через
публичный embed API. По умолчанию на сценарий приходится пять кадров
прогрева и 120 измеренных кадров. Результаты и исходные замеры лежат
в `bench/desktop/dist/results.json`. Перед повтором сохраните копию файла.
Время отсчитывается от передачи входа до применения изменений в хосте.
Запуск VM и вывод пикселей не входят в замер. Считаются выделения памяти
и перераспределения, а не изменение числа занятых байтов.

Сценарии проверяют сортировку и фильтрацию 10 000 строк, изменения текста
1 000 виджетов и обработку 10 000 событий за виртуальную секунду.
Отдельный прогон счётчика сравнивает начало и конец истории реального
корня. Сравнивать стоит серии одного профиля и исполнителя.

Сейчас пороги справочные. На эталонной машине после повторяемых release-
прогонов минимум по 100 кадров можно включить `enforce` для конкретного
сценария. Тогда `just ratchet` отклонит p99 выше 8,3 мс. При смене VM,
профиля или нагрузки исходные результаты сохраняют и начинают новую
серию. Бюджет кадра VM сам по себе не подтверждает 120 кадров/с в окне.
