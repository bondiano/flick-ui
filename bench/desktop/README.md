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

## Observed release run · Результаты замера

[Raw samples](m4-max-reference.json) from UI
`e95bfdd0dba385d825a4b8ac2f14757638b43188` and VM
`cdc54a7aff95c688db2ad49ae2a5711d6c28968f`. Apple M4 Max, Darwin 25.6.0
arm64, Rust 1.100.0, Flick 0.5.0, embed Reference. Both images and the host
used release builds. One run with seed 0, stride 197, five warmup frames
and 120 recorded frames per scenario. The machine was heavily loaded,
with simultaneous compilation. Use these wall times as observations only.
None of the three target series met 8.3 ms at p99.

| Workload | p50 ms | p99 ms | Mean allocations per frame |
| --- | ---: | ---: | ---: |
| 10,000 rows | 5751.660 | 17197.126 | 2,737,151.32 |
| 1,000 widgets | 62.617 | 289.113 | 43,254.61 |
| Event stream | 0.201 | 29.548 | 959.33 |
| History probe | 24.905 | 227.230 | 5,421.28 |

The history probe averaged 37.376 ms for the first 30 frames and
27.284 ms for the last 30. A single noisy run cannot establish how the
cost changes over longer histories. To check the saved report directly,
run `node tools/perf/ratchet.mjs bench/desktop/m4-max-reference.json`.

Измерения сделаны под нагрузкой во время других сборок. В таблице приведены
миллисекунды и среднее число выделений памяти на кадр. Ни один из трёх
сценариев не уложился в 8,3 мс по p99. Самый дорогой сценарий за кадр
сортировал 10 000 строк и создавал текст для 8 000 видимых ячеек.
Для сравнения версий нужно повторить замеры на свободной машине. Средние
для первых и последних 30 кадров истории составили 37,376 и 27,284 мс.
Этого прогона недостаточно для оценки роста стоимости длинной истории.
