# Headless frame budget · Бюджет кадра без окна

Use Flick 0.5.0, Rust, Git, Node.js and just. The [runner](../../desktop/runner/README.md)
extracts its [pinned VM](../../desktop/runner/lang.rev) on the first run.

```sh
just perf
just ratchet
node --test tools/perf/ratchet.test.mjs
# Short control run with the original Flick lists, on the same VM and host
DESKTOP_EXECUTOR=reference-list DESKTOP_WARMUP=1 DESKTOP_LIST_FRAMES=3 DESKTOP_FRAMES=36 just perf
# Debug the host
DESKTOP_PROFILE=debug DESKTOP_FRAMES=2 DESKTOP_WARMUP=1 just perf
```

## Boundary and verification

`just perf` builds release images and a release Rust host. It loads one VM
per scenario and samples 120 frames after five warmups. Each frame starts
at `EmbeddedVm::start_call` with its frame number and ends after the host
has decoded, compared and applied the projected rows and removed missing keys.
This includes VM execution, native operations, transfer and retained updates.
The timer excludes image loading, checks of the resulting screen and pixel
presentation. A passing run establishes a headless budget. It cannot establish
a display's refresh rate or interactive latency in Desk.

| Series | Work inside each frame | Independent expectations after each frame |
| --- | --- | --- |
| list | Generate 10,000 rows with stride 197, sort, filter and recompute text | All 8,000 visible IDs in order, active count, patches and every label |
| widgets | Recompute and diff 1,000 keyed labels | Stable IDs, patch count and all labels |
| stream | Aggregate 83 or 84 numbered events per virtual tick | Count and arithmetic sum for each batch, exactly 10,000 events per 120 ticks |
| history | Click Counter through the real mailbox, VM, Ui.Host log and commit receipt | Incremented text every frame, first and last quarter means, clean teardown |

Both [Columns.fl](src/Columns.fl) and [Frames.fl](src/Frames.fl) run on
Reference. The default `vm-int-columns` series opts into the Rust embed
service `host:int-columns`. Flick decides the input range, permutation,
sorting, predicate, projections, time windows and reductions. The service
operates on immutable packed integers, one native operation per call. It
counts occurrences for dense keys and falls back to comparison sort for
sparse or signed values. Each projected pair carries a little-endian i32
key, one byte of length and the decimal text. The stream returns two ordinary
tuples. Neither the VM service nor the host caches answers between frames.

`reference-list` keeps the original per-element Flick implementation as
a control. The change requires opting into bulk operations in the program
and registering the service in the embedder. Ordinary lists still use the
existing runtime. The host now retains decimal text in place by key across
both series. The separate history probe still runs the full application
on a worker thread, including scheduling and log traversal. It has no
8.3 ms gate.

## Reading reports and migrating

`bench/desktop/dist/results.json` contains raw nanoseconds, calls to
System alloc, alloc_zeroed and realloc, source revisions, toolchains and
profiles. Control and debug runs write `diagnostic.json` instead. Archive
each report before the next run. Use `DESKTOP_WARMUP`, `DESKTOP_FRAMES`
and `DESKTOP_LIST_FRAMES` to adjust the counts and `CARGO_TARGET_DIR` to
select the build cache. Compare runs with matching profiles, VM tier and
executor on a quiet machine. Times include scheduling stalls.

The [ratchet](../../tools/perf/ratchet.mjs) recomputes nearest-rank p50 and
p99 and mean allocation counts from raw frames. It rejects missing or
inconsistent data even in report mode. Each enforced [budget](../../tools/perf/budgets.json)
requires at least 100 release samples in the default series and p99 at or
below 8.3 ms. Establish repeatability on the same machine before enabling
a budget. The [workflow](../../.github/workflows/perf.yml) retains three
fresh processes as separate reports. Historical list reports cannot stand
in for an enforced column run. No application data migration is needed.

This is an opt-in embed service and a headless host representation change.
The portable update, view, binding lifetimes and replay rules are unchanged.
There is no new evaluation or ownership rule for the reference model or Lean.

## Измерение и переход

`just perf` запускает Reference через API встраивания. По умолчанию после
пяти кадров прогрева стенд измеряет 120 кадров каждого сценария. В серии
`vm-int-columns` программа Flick определяет диапазоны, порядок операций,
условие фильтра и агрегацию. Она вызывает операции Rust над столбцами через
`host:int-columns`. Хост сравнивает десятичные подписи по ключам и удаляет
исчезнувшие ячейки. Время от отправки номера кадра до этих изменений включает
вызовы службы и передачу результата. В этот интервал не входят загрузка
образа, проверка ответа и вывод пикселей.

Для перехода на столбцы нужно зарегистрировать службу в хосте и использовать
её операции в программе. Исходная реализация на списках доступна через
`DESKTOP_EXECUTOR=reference-list`. Обычные списки исполняются по-прежнему.
Изменений в переносимой модели, правилах воспроизведения и доказательствах
Lean нет. Миграция данных приложений не нужна.

В `bench/desktop/dist/results.json` хранятся исходные замеры, версии и число
выделений памяти на кадр. Отладочные и контрольные запуски пишут
`diagnostic.json`. Проверка `just ratchet` пересчитывает процентили и среднее
число выделений. Для включённого порога требуется не менее 100 кадров в
release и p99 до 8,3 мс включительно. Сравнивайте повторные замеры одного
исполнителя на одной машине. Задержки планировщика входят в результат.
Проба истории приложения учитывает очередь событий и не входит в три
целевых сценария. Бюджет без окна не гарантирует 120 кадров/с на дисплее.

## Release results · Результаты release

All three budgets are enforced. The [Linux run](https://github.com/bondiano/flick-ui/actions/runs/53276492234)
used UI `ba1db61894e0fc7295b1e818b2a45358ee86662c` and VM
[`bf5f71080efdedfc47b0037f7acfb0ed114cbfdc`](https://github.com/bondiano/flick-lang/commit/bf5f71080efdedfc47b0037f7acfb0ed114cbfdc).
One x64 Intel Xeon 6975P-C runner, Linux 7.0.0-1021-aws, Rust 1.100.1,
Flick 0.5.0. Three fresh processes with five warmups and 120 timed frames
each, seed 0, stride 197. Each timing cell below gives p50 / p99 in ms.
The budgets record the complete sample summary from the run with the
highest p99 for each workload. No frames were discarded after warmup.

| Workload | [Run 1](linux-x64/1.json) | [Run 2](linux-x64/2.json) | [Run 3](linux-x64/3.json) | Allocations per frame |
| --- | ---: | ---: | ---: | ---: |
| 10,000 rows | 0.260 / 0.357 | 0.265 / 0.303 | 0.263 / 0.348 | 203 |
| 1,000 widgets | 0.026 / 0.035 | 0.026 / 0.037 | 0.032 / 0.048 | 83 |
| Event stream | 0.016 / 0.041 | 0.017 / 0.040 | 0.020 / 0.044 | 120 |
| History probe | 0.965 / 1.201 | 0.934 / 0.993 | 0.932 / 0.997 | 5,419–5,422 |

Все три порога включены. В каждой ячейке таблицы приведены p50 и p99
в миллисекундах за отдельный запуск. Последний столбец показывает число
выделений памяти на кадр. Для каждого сценария в бюджете сохранены данные
запуска с наибольшим p99. Все 120 кадров каждого запуска вошли в расчёт.

### Repeatability · Повторные замеры

A [second Linux runner](https://github.com/bondiano/flick-ui/actions/runs/53279085705)
(Xeon Platinum 8370C) ran the enforced gate on UI
`cb6e5c18c88690f4dfa191813b06ca22048e4047` with the same VM. Worst p99
across three fresh processes was 0.440 / 0.069 / 0.059 ms for list,
widgets and stream.

The same revision ran on an M4 Max, Darwin 25.6.0 arm64, Rust 1.100.0,
Flick 0.5.0. All four reports retain the full series. The first run
overlapped builds and failed the list budget. The next three ran after
the builds finished. Each cell gives p50 / p99 in ms. The allocation counts
for the three workloads were identical to the Linux runs.

| M4 Max | List | Widgets | Stream | Gate |
| --- | ---: | ---: | ---: | --- |
| [Concurrent builds](m4-max-columns/1.json) | 0.532 / 15.328 | 0.051 / 5.396 | 0.030 / 0.185 | Fail |
| [Repeat 1](m4-max-columns/2.json) | 0.354 / 0.496 | 0.051 / 0.140 | 0.029 / 0.109 | Pass |
| [Repeat 2](m4-max-columns/3.json) | 0.349 / 0.475 | 0.050 / 0.086 | 0.029 / 0.070 | Pass |
| [Repeat 3](m4-max-columns/4.json) | 0.414 / 1.962 | 0.054 / 0.138 | 0.029 / 0.072 | Pass |

Ещё три прогона на втором Linux-раннере прошли с включённым порогом.
На M4 Max при параллельной сборке проверка отклонила список с p99
15,328 мс. Все три повтора после окончания сборок прошли. Ссылки в таблице
ведут на полные данные, включая неудачный запуск.

### Profiling · Профилирование

Before changing the representation, a separate Samply profile on an M4 Max
at UI `ec0499a54157fde043c11b5a251d8f9e91803a7c` (original VM below)
put 91.6% of weighted samples on the benchmark thread under
`EmbeddedVm::step`, 80.9% under Reference `Machine::step` and 15.9%
under `returned_frame`. These inclusive shares overlap. The three timed
list frames allocated 2,736,919 to 2,737,051 times each. To compare the
current executors with the same inputs, build with `just perf` first and
run from the repository root with Samply installed.

```sh
for executor in reference-list vm-int-columns; do
  samply record -s --unstable-presymbolicate -r 500 -o "bench/desktop/dist/$executor.json.gz" \
    "${CARGO_TARGET_DIR:-desktop/target}/release/desktop-perf" \
    bench/desktop/dist/library.fvm 1 36 desktop/runner/examples/dist/library.fvm 3 "$executor"
done
samply record -s --unstable-presymbolicate -r 500 -o bench/desktop/dist/columns.json.gz \
  "${CARGO_TARGET_DIR:-desktop/target}/release/desktop-perf" bench/desktop/dist/library.fvm 5 1200
```

A follow-up profile of 1,200 frames per workload (five warmups, no history
probe) attributed 44.5% of the benchmark thread's weighted samples to
`EmbeddedVm::step` and 32.1% to `Screen::verify`. The latter runs outside
the timed region. The sampled workload mix changed. Use these percentages
to locate remaining costs. Running the control
on the new release binary still took 2,736,959 allocations per list frame
on average over three measured frames, against 203 with columns.

Повторный профиль на 1 200 кадрах каждого сценария отнёс 44,5% выборок к
шагу ВМ и 32,1% к проверке результата за пределами таймера. На том же
бинарном файле исходный вариант списка потребовал в среднем 2 736 959
выделений памяти на кадр, вариант со столбцами — 203.

Профиль исходного варианта на M4 Max показал, что основное время уходит
на выполнение шагов интерпретатора. Поэтому новый вариант передаёт целые
столбцы за один вызов каждой операции. Повторный вызов того же экспорта
использует результат проверки графа до смены программы, прав или привязок.
Машины и нагрузка в исходной и новой сериях различаются. Делить их
показатели времени для оценки ускорения на одной машине нельзя.

## Original list series · Исходная серия со списками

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
cost changes over longer histories. The raw data is preserved for historical comparison.

Измерения сделаны под нагрузкой во время других сборок. В таблице приведены
миллисекунды и среднее число выделений памяти на кадр. Ни один из трёх
сценариев не уложился в 8,3 мс по p99. Самый дорогой сценарий за кадр
сортировал 10 000 строк и создавал текст для 8 000 видимых ячеек.
Для сравнения версий нужно повторить замеры на свободной машине. Средние
для первых и последних 30 кадров истории составили 37,376 и 27,284 мс.
Этого прогона недостаточно для оценки роста стоимости длинной истории.
