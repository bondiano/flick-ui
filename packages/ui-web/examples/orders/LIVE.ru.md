# Заказы на Flick. Компоненты, эффекты и Void

Пример и дальнейшие предложения для [#45](https://github.com/bondiano/flick-ui/issues/45) и [#48](https://github.com/bondiano/flick-ui/issues/48).
Пользователь ищет «Анна», отправляет заказ 1042 и сразу вводит «Илья».
После разрыва связи нужно восстановить результат операции, сохранив новый черновик.

| Что открыть | Что работает сейчас |
| --- | --- |
| [Страница с размещением](src/Orders/LivePage.fl) | `just orders-void` запускает эту страницу [внутри Void](void/README.md) |
| [Серверная таблица](src/Orders/LiveServer.fl) | Сохраняет фильтр, номер страницы и поколение, публикует отгрузку участникам |
| [HTTP-демо](README.md) | `just orders` запускает Go и браузерный клиент с заменой HTML таблицы |
| [Filters](src/Orders/Filters.fl) и [Explicit](test/Orders/Explicit.fl) | `state`, `bind` и одна форма с короткими `on` или явным `let update` |
| [Requests](src/Orders/Requests.fl) | Именованные команды и типы результатов. В браузере `Latest` и `Exhaust` управляют HTTP-запросами |
| [Orders.Work](src/Orders/Work.fl) | Чистые переходы, политики, сервис `OrdersRepo` и исполнение команд на Flick 0.5.0 |
| [Orders.WorkTest](test/Orders/WorkTest.fl) | `just orders-test` проверяет эту модель на виртуальных часах и отдельно запускает HTTP-демо в Chromium |
| [Orders.Upgrade](http/src/Orders/Upgrade.fl) | Компилируемая фабрика маршрута WebSocket. Авторизацию и обработчик соединения передаёт приложение |

Страницу `ui`, обе формы `component`, публичные `ports` и блок `commands`
обрабатывает один [Wasm-плагин на Flick](../../../../tools/components/README.md).
В разделе 3 сначала показана рабочая таблица из примера Void. Дальше отдельно
разобраны предложения для подписок, внешних операций и нативных виджетов.

## 1. Как читается страница

```flick
let orders_page = ui {
  let orders = server (OrdersTable { key = "main"; page_size = 25 })

  stack { gap = 16 }
    heading "Заказы"

    client (Filters {
      on_apply = orders.search
      disabled = orders.props.locked
    })

    client (Summary {
      counts = orders.props.counts
    })

    orders
}
```

`orders` — описание одного экземпляра. Выражение в `let` не открывает сокет. Экземпляр монтируется в позиции `orders` в дереве. Идентичность задают родитель, имя и ключ. Позиция строки при сортировке в ключ не входит.

- `orders.search` принимает строку. Каждый вызов доставляет событие, даже при повторном поиске «Анна».
- `orders.props` содержит только объявленную публичную проекцию последнего commit. Счётчики и номер страницы обновляются вместе с таблицей. У браузера нет доступа к `orders.model`.
- `disabled` блокирует отправку формы. Печатать можно даже при сверке операции. При обрыве связи хост отдельно блокирует сетевые действия до восстановления.
- `Summary` получает числа. Как их нарисовать, выбирает клиентский хост.

## 2. Клиент. Простой вариант с on

```flick
component Filters {
  props { disabled : Bool }
  state { draft = "" }
  output Apply String

  on Search =
    if props.disabled then stay
    else emit (Apply draft)

  on Reset =
    if props.disabled then stay
    else batch [
      set { draft = "" },
      emit (Apply ""),
      run (Focus SearchField),
    ]

  view = ui {
    form { on_submit = Search }
      row { gap = 8 }
        input {
          ref = SearchField
          label = "Поиск заказов"
          placeholder = "Номер или клиент"
          bind = draft
        }
        button { type = Submit; disabled = props.disabled } (text "Найти")
        button { type = Button; disabled = props.disabled; on_click = Reset }
          text "Сбросить"
  }
}
```

`bind = draft` создаёт единственное типизированное сообщение для локального поля. В журнале виден переход `DraftChanged` с исходной строкой. Обычная телеметрия не содержит текст. Enter и кнопка проходят через один `on_submit`. Завершение композиции IME не должно отправлять форму.

`batch` описывает один чистый переход. Публикация модели и привязок предшествует запуску `Focus`. В аргументах используется входной снимок, поэтому Reset явно посылает пустую строку. `SearchField` — типизированное имя в пределах текущего экземпляра. Это позволяет подставить DOM focus, SwiftUI FocusState или Compose FocusRequester.

Для проверки каждого вводимого значения меняется только поле и появляется один обработчик.

```flick
input { value = draft; on_input = Edit; label = "Поиск заказов" }

on Edit value =
  if String.length value <= 100 then set { draft = value }
  else stay
```

Два писателя `bind` и `on_input` для одного значения дают ошибку в месте объявления. В короткой форме `on` порождает варианты сообщения и ветви `update`. В длинной форме автор пишет `let update` сам. Один компонент выбирает одну форму для пользовательских сообщений. Генерируемые привязки компилятор обрабатывает внутри обеих форм.

## 3. Серверный компонент OrdersTable

### Рабочий пример Void

В [Orders.Table](src/Orders/Table.fl) живёт публичный контракт. Страница импортирует
его как `OrdersTable`. Автор описывает данные, доступные клиентам, и их схему.
Порты плагин собирает по имени компонента в том же проекте.

```flick
import Ui.Page
import Ui.Syntax exposing (plugin ports)

type alias Counts = { total : Int; shipped : Int }
  deriving Schema

type alias Props = { locked : Bool; counts : Counts; page : Int; pages : Int }
  deriving Schema

ports OrdersTable {}
```

В [Orders.LiveServer](src/Orders/LiveServer.fl) объявлены приватные типы
`Model`, `Msg` и `View`. Этот модуль импортирует `Input(..)` и `Props` из
`Orders.Table` и подключает `Ui.Syntax exposing (plugin component)`.
Вот сам компонент. Вспомогательные функции `select`, `pages` и `shipped`
написаны на обычном Flick в том же модуле.

```flick
component OrdersTable {
  props { page_size : Int }
  input Search String
  input GoTo Int
  input Ship String

  let init props = select Server.program.init props.page_size 1

  let receive = fun
    | Search value -> Filter value
    | GoTo page -> Select page
    | Ship id -> Shipped id

  let update model = fun
    | Filter value ->
      let table = Server.transition model.table (Server.Search value)
      Core.stay (select table model.size 1)
    | Select page -> Core.stay { ...model; page }
    | Shipped id -> Core.stay (select (shipped model.table id) model.size model.page)

  let expose model = {
    locked = false
    counts = {
      total = List.length model.matching
      shipped = List.length (List.filter (_.status == Server.Shipped) model.matching)
    }
    page = model.page
    pages = pages model
  }

  let view model =
    if model.page < 1 || model.page > pages model then
      { ready = []; html = Err "invalid page" }
    else
      let rows = List.take model.size (List.drop ((model.page - 1) * model.size) model.matching)
      {
        ready = List.map .id (List.filter (_.status == Server.Ready) rows)
        html = Server.render { query = ""; orders = rows }
      }
}
```

При компиляции `input` задаёт один конструктор с аргументом именованного типа.
В публичном модуле появляются тип `Input` и функции `search`, `go_to`, `ship`
в записи `Ports`. Имя функции переводится в `snake_case`. Параметр
`page_size` из `props` вместе с ключом размещения `key` образует `Config`.
Функция `server` связывает эту конфигурацию с портами.

В приватном модуле плагин собирает `spec` для [Ui.Live](../../../ui-core/src/Ui/Live.fl).
При подключении новой вкладки адаптер задаёт начальную таблицу из текущего
хранилища. Поэтому новая вкладка сразу видит уже отправленные заказы.

1. `orders.search "Анна"` создаёт `Search "Анна"`. После проверки сессии
   `receive` преобразует его в приватное сообщение `Filter "Анна"`.
2. `update` вычисляет выборку и открывает первую страницу. Оба результата,
   `expose model` и `view model`, относятся к одной ревизии.
3. `expose` возвращает ровно `Props`. Из `view` адаптер берёт HTML для
   [кадра WebSocket](src/Orders/Wire.fl). Список `ready` остаётся у сервера.
4. Для `Ship` адаптер сначала проверяет владельца, видимость и статус строки,
   затем отсутствие квитанции о предыдущей отгрузке. Только после этого он
   рассылает `Shipped` всем экземплярам. Каждый сохраняет свой фильтр.

В этом примере команды не нужны, их типом служит `Unit`. Для компонента
с командами объявите тип `Cmd` в модуле и задайте в блоке
`let commands = Work.policy`, если используете политику из
[Orders.Work](src/Orders/Work.fl). Исполнение команд остаётся у хоста.
Необязательный список `let mounted = [Work.Refresh]` задаёт сообщения
первого перехода при монтировании. Для этого примера с `Work` тип сообщения
компонента должен совпадать с `Work.Msg`. Восстановление существующего
экземпляра через `Live.resume` не повторяет этот переход.

### Предложение для подписок и внешнего хранилища

Следующий фрагмент описывает возможный API. Плагин пока не принимает
`let subscriptions` и показанную ниже серверную разметку `ui` с таблицей.
В работающем примере приложение само вызывает `Live.broadcast`, а HTML
строит [Orders.Server.render](src/Orders/Server.fl).

В варианте с внешним хранилищем логика переходов находится в [Orders.Work](src/Orders/Work.fl). У таблицы только один внешний вход `Search String`. Внутренние `Loaded` и `Resolved` поступают через рантайм по ID запущенной команды. Браузер может нажать зарегистрированную кнопку, но не может прислать произвольный `Work.Msg`.

```flick
component OrdersTable {
  props { page_size : Int }
  input Search String

  let init props = Work.initial props.page_size
  let receive = fun
    | Search query -> Work.Search query

  let update = Work.update
  let commands = Work.policy

  let subscriptions model = [
    Life.mounted Work.Refresh,
    OrdersFeed.invalidated Work.Refresh,
  ]

  let expose model = {
    locked = Work.locked model.phase
    counts = Option.map (fun page ->
      { shipped = page.shipped; total = page.total }
    ) model.result
  }

  let view model = ui {
    stack { gap = 12 }
      status { live = Polite } (text model.notice)
      phase_controls model.phase
      match model.result with
      | None -> empty
      | Some page ->
        stack
          orders_table (model.phase == Work.Idle) page.rows
          pagination {
            current = model.filter.page
            pages = page.pages
            disabled = model.phase != Work.Idle
            on_change = Work.GoTo
          }
  }
}

let phase_controls = fun
  | Work.Idle -> ui { empty }
  | Work.Loading -> ui { text "Загрузка…" }
  | Work.ReadFailed -> ui {
      button { on_click = Work.Refresh } (text "Повторить загрузку")
    }
  | Work.Writing _ -> ui { text "Отправляем заказ…" }
  | Work.Checking _ -> ui { text "Проверяем результат…" }
  | Work.Unknown _ -> ui {
      button { on_click = Work.Sync } (text "Синхронизировать")
    }

let orders_table enabled rows = ui {
  table
    thead
      tr
        th (text "Заказ")
        th (text "Клиент")
        th (text "Сумма")
        th (text "Действие")
    tbody (List.map (order_row enabled) rows)
  if List.is_empty rows then text "Заказы не найдены" else empty
}

let order_row enabled order = ui {
  tr { key = order.id }
    td (text ("#" ++ order.id))
    td (text order.customer)
    td (text order.amount)
    td
      match order.status with
      | Work.AwaitingPayment -> text "Ожидает оплаты"
      | Work.Shipped -> text "Отправлен"
      | Work.Ready _ ->
        button {
          label = "Отправить заказ " ++ order.id
          disabled = not enabled
          on_click = Work.Ship order.id
        } (text "Отправить")
}
```

В предложенном API `Life.mounted` срабатывает один раз после первого commit. Восстановление соединения с живым экземпляром не запускает его повторно. `OrdersFeed` принадлежит приложению и фильтрует события по правам. Изменение данных вызывает перечитывание страницы. Частые уведомления можно объединять. Во время записи и сверки их поглощает последующее чтение.

### Контракт команд

| Действие | Решение рантайма | Результат |
| --- | --- | --- |
| `Load filter` | `Latest` для таблицы | Завершение отменённого чтения отбрасывается по run ID |
| `ShipOrder op` | `Exhaust` для таблицы и проверка фазы в `update` | Одновременно отправляется один заказ |
| `Receipt op` | Отдельный `Exhaust` | Уточняет исход той же операции |
| `Focus SearchField` | Один раз на клиенте после commit | При размонтировании цель теряет силу |

В этом примере общая блокировка отгрузки выбрана для простоты. Если нужны параллельные отправки разных строк, каждому заказу нужен свой владелец работы. Перемещение между страницами не должно терять сведения об уже принятой операции.

Точный код исполнения из `Orders.Work` использует обычные сервисы Flick.

```flick
service OrdersRepo =
  list : Filter -> Option Page
  ship_once : Shipment -> Outcome
  lookup : Shipment -> Outcome

perform : Cmd ->{OrdersRepo} Msg
let perform = fun
  | Load filter -> Loaded (OrdersRepo.list filter)
  | ShipOrder op -> Resolved op (OrdersRepo.ship_once op)
  | Receipt op -> Resolved op (OrdersRepo.lookup op)
```

`None` при чтении означает ошибку. Пустая страница — `Some` с пустым `rows`. Пример сводит подтверждённые записи к `Committed` и перечитывает страницу. Если приложению нужно применить уже полученный результат, можно разделить подтверждение с данными и без них, как в `Void.Submit.Contract`.

## 4. Встраивание в Void

Возьмём [роутер Conduit](https://github.com/rogerok/flick-void/blob/main/examples/conduit/server/src/Conduit/Server/App.fl#L22-L37) и [границу ответственности из ADR-0004](https://github.com/rogerok/flick-void/blob/main/docs/adr/0004-backend-and-contract-scope-over-flick-ui.md). Единственный listener, middleware, авторизация, транзакции и завершение приложения остаются в Void.

В [запускаемом примере](void/src/Main.fl) используется следующий фрагмент.

```flick
let live = LiveRoutes.create (Sessions.authorize sessions)
let handler =
  Router.router Router.config (api ++ live.routes ++ [files])
  |> Sessions.bootstrap sessions
  |> Security.protect_origin Security.AllRequests Origin.strict_policy
  |> security_headers
```

`GET /orders/live` передаёт управление [Orders.Upgrade](http/src/Orders/Upgrade.fl).
[Серверный адаптер](http/src/Orders/LiveRoutes.fl) проверяет сессию при открытии,
получении действия и публикации снимка. Хост запускает `LiveRoutes.maintain live`
в области жизни сервера. [Описание запуска](void/README.md) поясняет обработку
ответа `101` на Go. В демонстрации отгрузка и рассылка выполняются в памяти.

Дальнейшая интеграция с БД и внешней службой потребует отдельного адаптера
для выполнения команд `Orders.Work` и получения событий хранилища.

**Что обязан сделать прикладной слой**

1. `Repo.for_session` связывает методы сервиса с проверенной сессией. Реализация слоя может требовать `Database` и `Async`. Фильтр и номер страницы проходят проверку. При чтении приложение выдаёт для доступного действия стабильную идентичность операции, привязанную к заказу, версии и владельцу. Она остаётся на сервере.
2. `ship_once` проверяет права и версию в транзакции, сохраняет результат по ключу операции. Для внешней доставки можно записать задачу в транзакционный outbox и передать тот же ключ исполнителю. Подпись «Отправлен» допустима, когда её подтверждает договорённый бизнес-результат. При постановке в очередь нужен отдельный статус.
3. `lookup` проверяет результат операции у авторитетного источника. Если его нет или он неясен, возвращает `Uncertain`. Пустой результат поиска не подтверждает отгрузку.
4. После разрыва **браузер ↔ Void** у сервера уже может быть результат. Восстановить публичную проекцию, не повторяя запись. После разрыва **Void ↔ внешняя служба** сам сервер может получить `Uncertain`. Тогда `Sync` запрашивает `Receipt`. При полном перезапуске приложения для восстановления нужны сохранённые сведения об операциях.
5. Асинхронный адаптер исполняет только `Start run`, возвращает сообщение через `Host.resolve root run.id` и отменяет работу по `Interrupt`. `Join` завершает очистку. [Ui.Effects.Driver](../../../ui-core/src/Ui/Effects.fl) сейчас принимает синхронный callback с `State`. Подключать сетевой обработчик напрямую вместо этого callback нельзя. Исполнение сессии, фибры, очередь и протокол остаются задачей серверного адаптера.

## 5. Клиентские эффекты и жизненный цикл

Критерий выбора API простой. Команда делает что-то один раз. Подписка нужна, пока нас интересуют события. Если библиотека или платформа создаёт объект, который надо обновлять и освобождать, им владеет адаптер виджета.

| Задача | Что пишет автор | Владелец исполнения |
| --- | --- | --- |
| Фокус, прокрутка, экспорт накладной | `run (Focus SearchField)`, `run (ExportInvoice id)` | Локальный драйвер после commit |
| Изменение размера, видимость сцены, уведомления о заказах | `subscriptions model` | Источник с ключом, подписка и отписка |
| График в DOM, SwiftUI, Compose или wgpu | `Summary { counts }` | Адаптер хоста или его декларативный рендерер |

`update` не читает часы, DOM и БД. Типы эффектов стоят на функциях исполнителя. В профиль хоста входят только доступные ему операции. Например, у браузерного адаптера может быть `Focus`, у серверного — `OrdersRepo`. Если операция требует прямого жеста пользователя, хост должен обработать её в допустимый момент локального события или показать отдельную кнопку подтверждения. Сетевой ответ не даёт нового жеста.

Работу удобно привязывать к трём разным срокам жизни.

| Событие | Реакция |
| --- | --- |
| Узел смонтирован после commit | Приобрести ресурс и подписаться один раз. До публикации событий нет |
| Изменились props | Обновить данные существующего объекта. Сохранить фокус и идентичность |
| Экран временно скрыт | Приостановить дорогой рисунок и наблюдение. Разрешить повторное появление |
| Экран снова виден | Сверить ревизию и незавершённые операции. Не повторять отгрузку |
| Узел удалён или владелец закрыт | Отменить слушателей и ненужное чтение, освободить ресурс ровно один раз |

Если идентификатор строки появился вновь, поколение уже другое. Старый callback отбрасывается даже при совпадающем `id`. Перемещение живого узла по ключу сохраняет поколение. Реконструкция модели по журналу никогда не вызывает `mount`, `run` или `dispose`.

### Когда нужен свой эффект

Допустим, по кнопке «Скачать накладную» клиент должен открыть системное окно сохранения. Для этого можно определить собственную команду и зарегистрировать исполнитель в клиентском приложении. Вариант API для отдельного клиентского компонента выглядит так.

```flick
component InvoiceButton {
  props { order_id : String }
  state { busy = false; notice = "" }

  command ExportInvoice String -> ExportResult using Exhaust

  on Download =
    batch [set { busy = true }, run (ExportInvoice props.order_id) Finished]

  on Finished result =
    set { busy = false; notice = export_message result }

  view = ui {
    row
      button { disabled = busy; on_click = Download } (text "Скачать накладную")
      text notice
  }
}
```

Форма `run ... Finished` задаёт конструктор ответного сообщения. В журнал попадают имя команды, аргументы по схеме и результат. Внешний объект или захват окружения остаётся в исполнителе. При компиляции это можно свести к обычным `Cmd` и `perform` из раздела 3. Для прямого открытия системного диалога нужна отдельная поддержка пользовательского жеста. Более простой вариант для web — авторизованная ссылка на загрузку.

Для обновления списка после возвращения на экран предлагается клиентская подписка `subscriptions = [Life.resumed Resume]`. Её выход можно связать с отдельным публичным входом таблицы. Вход `Resume` на сервере проверяет фазу. При `Unknown` он делает `Sync`, при `Writing` или `Checking` ждёт текущего результата, при устаревшей ревизии запрашивает `Refresh`. Нативный callback сам не решает, нужно ли повторять команду.

### Общая граница для Summary

```flick
type alias Counts = { shipped : Int; total : Int }

component Summary {
  props { counts : Option Counts }

  view = ui {
    match props.counts with
    | None -> empty
    | Some c ->
      stack
        text (show c.shipped ++ " из " ++ show c.total ++ " отправлено")
        HostWidget OrdersProgress { key = "progress"; counts = c }
  }
}
```

`HostWidget` здесь обозначает типизированную регистрацию представления. В переносимой части хранятся только данные и описания событий. Выбор платформы сделан при сборке приложения. Если доступен только текст, он всё равно передаёт смысл индикатора. Отсутствие обязательного адаптера стоит диагностировать при сборке.

### DOM. Доступ к настоящему элементу

Для фокуса уже есть [hostCommand](../../js/commands.mjs), который ищет элемент внутри корня. Для собственного виджета нужен отдельный объект на время жизни узла. В примере порт `mount` выдаёт браузерный адаптер. Хост передаёт ему пустой контейнер [с data-flick-preserve](../../js/tree.mjs), которым управляет только виджет.

```js
export function mountProgress(element, first) {
  const meter = element.ownerDocument.createElement("progress");
  meter.setAttribute("aria-label", "Отправлено заказов");
  element.replaceChildren(meter);
  let live = true;
  const observer = new ResizeObserver(([entry]) => {
    if (live) meter.classList.toggle("compact", entry.contentRect.width < 240);
  });
  const update = ({ shipped, total }) => {
    meter.max = Math.max(total, 1);
    meter.value = shipped;
  };
  update(first);
  observer.observe(element);
  return {
    update,
    dispose() {
      if (!live) return;
      live = false;
      observer.disconnect();
      meter.remove();
    },
  };
}
```

Изменение ширины влияет только на локальный стиль. Серверу оно не посылается. Для событий, меняющих пользовательскую модель, адаптер получает ограниченный `dispatch` с проверкой поколения. [ResizeObserver.disconnect](https://developer.mozilla.org/en-US/docs/Web/API/ResizeObserver/disconnect) снимает наблюдение.

### iOS. Свой SwiftUI-компонент

```swift
struct OrdersProgress: View {
    let shipped: Int
    let total: Int
    let visible: (Bool) -> Void
    @Environment(\.scenePhase) private var phase
    @State private var appeared = false

    var body: some View {
        ProgressView(value: Double(shipped), total: Double(max(total, 1)))
            .onAppear {
                appeared = true
                visible(phase == .active)
            }
            .onChange(of: phase) { _, next in
                visible(appeared && next == .active)
            }
            .onDisappear {
                appeared = false
                visible(false)
            }
    }
}
```

Пример и дальнейшие предложения для SwiftUI с двухаргументным `onChange`. [ScenePhase](https://developer.apple.com/documentation/swiftui/scenephase) относится к сцене, а появление и исчезновение — к конкретному представлению. Хост объединяет повторные события видимости. Исчезновение индикатора не закрывает сессию таблицы. Владелец экрана отдельно завершает её при окончательном закрытии. Точка сравнения в проекте — [App.swift](../../../../targets/apple/Sources/App.swift).

### Android. Compose и владелец экрана

```kotlin
@Composable
fun OrdersProgress(shipped: Int, total: Int, visible: (Boolean) -> Unit) {
    val owner = LocalLifecycleOwner.current
    val notify by rememberUpdatedState(visible)
    DisposableEffect(owner) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_START -> notify(true)
                Lifecycle.Event.ON_STOP -> notify(false)
                else -> Unit
            }
        }
        owner.lifecycle.addObserver(observer)
        onDispose {
            owner.lifecycle.removeObserver(observer)
            notify(false)
        }
    }
    LinearProgressIndicator(progress = { shipped.toFloat() / maxOf(total, 1) })
}
```

[DisposableEffect](https://developer.android.com/develop/ui/compose/side-effects) удерживает подписку на время присутствия узла. Поворот экрана может пересоздать наблюдателя. Корень сессии живёт в `ViewModel` и закрывается в `onCleared`, как в [MainActivity.kt](../../../../targets/android/app/src/main/kotlin/MainActivity.kt). Событие «видим» здесь означает STARTED, в примере SwiftUI выбрано active. Если для работы нужен именно интерактивный экран, на Android следует согласовать контракт с RESUMED.

[Текущий мобильный ABI](../../../../targets/README.md) поддерживает схему демонстрационного приложения. Для Orders нужны новые проверяемые проекции и привязки событий. SwiftUI и Compose получают публичные строки с устойчивыми ключами и токенами действий. HTML-таблица подходит только браузерной реализации. Для мобильного клиента нужна проекция списка, например SwiftUI List или Compose LazyColumn.

### Desktop. Индикатор на существующем Ui.Wgpu

У VM уже есть [регистрация шейдера и Gpu.surface](../../../ui-wgpu/README.md#a-fragment-shader-in-flick). Для числового значения от 0 до 100 можно один раз зарегистрировать полосу заполнения. Показан фрагмент модуля для VM.

```flick
import Ui.Shader as S
import Ui.Wgpu as Gpu

config : Gpu.Config
let config =
  let edge = S.mul S.value (S.fraction 1 100)
  let fill = S.clamp01 (S.mul (S.sub edge S.x) (S.scalar 200))
  let color = S.mix (S.rgb 43 49 63) (S.rgb 43 192 147) fill
  { ...Gpu.defaults; shaders = [Gpu.shader "orders-progress" color] }

let progress percent =
  Gpu.surface { name = "orders-progress"; height = 12; value = percent }
```

Доля для пустой выборки равна нулю. Хост пересчитывает число при изменении props. Устройство, буферы и pipeline остаются у VM. Для таблицы на этом хосте нужны `row` и `stack`. Для существующего корня используют `Gpu.run_root` с собственным драйвером. Нынешнее окно требует нативного события для проверки commit. Для поступающих из сети обновлений потребуется пробуждение окна. Произвольная сцена из [#28](https://github.com/bondiano/flick-ui/issues/28) здесь не требуется.

## 6. Проверка и отладка

Из корня репозитория запустите `just orders-test`. В [WorkTest](test/Orders/WorkTest.fl) `Play.attach` запускает команды по виртуальным часам, а реализация `OrdersRepo` заменена тестовой. `Replay.managed` сверяет фактические запуски и завершения без повторного вызова сервиса.

В тесте внешнего сервиса ожидается такая цепочка событий.

```text
Filters       DraftChanged × 4                 0 сетевых событий
Filters       Search → Apply("Анна")           1 событие
OrdersTable   Search → Load → Loaded           Latest
OrdersTable   Ship("1042") → ShipOrder         Exhaust
OrdersTable   Resolved Uncertain               Unknown
Filters       DraftChanged                     ввод продолжается
OrdersTable   Sync → Receipt → Committed       0 повторных ShipOrder
OrdersTable   Load → Loaded                    1 отгрузка
Summary       counts changed                   обновление после commit
```

Для диагностики связывайте interaction ID, путь компонента, generation, run ID и ревизию. Время БД и время браузерного кадра измеряются локально. Текст поиска, секреты сессии и ключ операции в обычную телеметрию не попадают.

`just orders-void-test` запускает [приложение Void](void/README.md) и проверяет
Origin, отзыв сессии и работу таблицы в двух вкладках. [LiveServerTest](test/Orders/LiveServerTest.fl)
проверяет доступ при возобновлении, отгрузку и истечение срока жизни экземпляра.
Для перезапуска процесса, доставки патчей, скрытия экрана и удаления виджета
во время работы нужны отдельные проверки. Нужны счётчики вызовов mount, update, dispose, регистраций слушателей и живых GPU-ресурсов. Ни один из этих сценариев не покрывается одним тестом HTTP-демо.
