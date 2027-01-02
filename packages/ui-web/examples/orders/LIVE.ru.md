# Заказы на Flick. Компоненты, эффекты и Void

Пример и дальнейшие предложения для [#45](https://github.com/bondiano/flick-ui/issues/45) и [#48](https://github.com/bondiano/flick-ui/issues/48).
Пользователь ищет «Анна», отправляет заказ 1042 и сразу вводит «Илья».
После разрыва связи нужно восстановить результат операции, сохранив новый черновик.

| Что открыть | Что работает сейчас |
| --- | --- |
| [Страница с размещением](src/Orders/LivePage.fl) | `just orders-void` запускает эту страницу [внутри Void](void/README.md) |
| [Права и жизненный цикл](SHARING.ru.md) | Две таблицы получают разные выборки и действия. Возврат на экран сохраняет черновик и проверяет неизвестную отгрузку |
| [Инспектор](../../../../tools/devtools/ORDERS.ru.md) | Показывает строку, источник, решение по команде, данные сервера и изменения DOM |
| [Серверная таблица](src/Orders/LiveServer.fl) | Загружает заказы при монтировании и перечитывает страницу после поступления или отгрузки заказа |
| [HTTP-демо](README.md) | `just orders` запускает Go и браузерный клиент с заменой HTML таблицы |
| [Filters](src/Orders/Filters.fl) и [Explicit](test/Orders/Explicit.fl) | `state`, `bind` и одна форма с короткими `on` или явным `let update` |
| [Requests](src/Orders/Requests.fl) | Именованные команды и типы результатов. В браузере `Latest` и `Exhaust` управляют HTTP-запросами |
| [Orders.Work](src/Orders/Work.fl) | Чистые переходы, политики, сервис `OrdersRepo` и исполнение команд на Flick 0.5.0 |
| [Orders.WorkTest](test/Orders/WorkTest.fl) | `just orders-test` проверяет эту модель на виртуальных часах и отдельно запускает HTTP-демо в Chromium |
| [Orders.Upgrade](http/src/Orders/Upgrade.fl) | Компилируемая фабрика маршрута WebSocket. Авторизацию и обработчик соединения передаёт приложение |

Страницу `ui`, обе формы `component`, публичные `ports` и блок `commands`
обрабатывает один [Wasm-плагин на Flick](../../../../tools/components/README.md).
В разделе 3 сначала показана рабочая таблица из примера Void. Дальше отдельно
разобраны предложения для серверной разметки, внешних операций и нативных виджетов.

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

type alias Offer = { id : String; revision : Int; lose : Bool }
  deriving Schema

type alias Props = {
  locked : Bool
  unknown : Bool
  settled : String
  issued : Int
  notice : String
  counts : Counts
  page : Int
  pages : Int
} deriving Schema

ports OrdersTable {}
```

[Orders.LiveServer](src/Orders/LiveServer.fl) импортирует `Input(..)` и `Props`
из `Orders.Table`. Приватные типы `Model`, `Msg` и `Cmd`, переходы и политики
команд находятся в [Orders.Work](src/Orders/Work.fl). Плагин проверяет
`subscriptions` как чистую функцию `Model -> List (Life.Subscription Msg)`.

```flick
unknown : Work.Phase -> Bool
let unknown = fun
  | Work.Unknown _ -> true
  | Work.Idle | Work.Loading | Work.ReadFailed | Work.Writing _ | Work.Checking _ -> false

component OrdersTable {
  props { page_size : Int }
  input Search String
  input SlowSearch String
  input GoTo Int
  input Ship String
  input ShipAt Offer
  input Sync Unit

  let init props = Work.initial props.page_size

  let receive = fun
    | Search value | SlowSearch value -> Work.Search value
    | GoTo page -> Work.GoTo page
    | Ship id -> Work.Ship id
    | ShipAt offer -> Work.ShipAt offer.id offer.revision
    | Sync _ -> Work.Sync

  let update = Work.update
  let commands = Work.policy

  let subscriptions model =
    if Work.locked model.phase then
      []
    else
      [
        Life.mounted Work.Refresh,
        OrdersFeed.invalidated Work.Refresh,
      ]

  let expose model =
    match model.result with
    | None -> { ...Table.initial; settled = model.settled; issued = model.issued; notice = model.notice }
    | Some page -> {
      locked = model.phase != Work.Idle
      settled = model.settled
      issued = model.issued
      notice = model.notice
      unknown = unknown model.phase
      counts = { total = page.total; shipped = page.shipped }
      page = model.filter.page
      pages = page.pages
    }

  let view model =
    let rows = Option.with_default [] (Option.map Repository.public_rows model.result)
    { revision = model.revision; rows; present = Option.is_some model.result }
}
```

Из `input` плагин создаёт публичные конструкторы `Input` и поля
записи `Ports`, включая `search`, `go_to`, `ship_at` и `sync`. Параметр `page_size` и ключ размещения `key`
образуют `Config`. В приватном модуле плагин собирает `spec` для
[Ui.Live](../../../ui-core/src/Ui/Live.fl). Чтобы посмотреть его, выполните
`just orders-expand` в корне проекта.

### Первая загрузка и подписка на изменения

1. При создании экземпляра `Work.initial` задаёт фильтр и оставляет
   `result = None`. В первом переходе `Live.mount` доставляет сообщение
   `Work.Refresh` из `Life.mounted`. `Work.update` запрашивает `Load filter`
   с политикой `Latest`.
2. Хост берёт фактический запуск из `Command.starts`, читает страницу из
   [Orders.Repository](src/Orders/Repository.fl) и передаёт `Work.Loaded`
   в `Live.resolve` с тем же портом и ID запуска. Первый [кадр](src/Orders/Wire.fl)
   содержит [публичные строки и действия](WIRE.ru.md) вместе с `Props` готовой страницы с ревизией 0. Промежуточные
   состояния загрузки и ключи операций остаются на сервере.
3. `orders.search "Анна"` передаёт `Search "Анна"` через `receive`. Сообщение
   `Work.Search "Анна"` открывает первую страницу с новым фильтром.
   Каждый завершённый запрос увеличивает ревизию, даже если строки те же.
4. После изменения каталога приложение вызывает `Live.notify`. Для каждой
   таблицы рантайм проверяет подписки её текущей модели. Если таблица
   слушает этот источник, `Work.Refresh` перечитывает **её** фильтр и страницу.
   У вкладки, которая сейчас отправляет заказ, подписки временно пусты.
   Она обновится один раз по сообщению `Work.Resolved` с результатом операции.

[Orders.Feed](src/Orders/Feed.fl) задаёт имя источника. Уведомление говорит
только о том, что данные могли измениться. В нём нет строк из чужой выборки.

```flick
let changes = Life.source "orders.invalidated"
let invalidated = Life.on changes
```

`Life.mounted` действует один раз на поколение. При разрыве связи таблица
ещё 30 секунд слушает изменения без отправки кадров. `Live.resume` возвращает
последнюю страницу без нового чтения. После истечения срока создаётся новый
экземпляр. Его первая загрузка увидит и события, пришедшие в отсутствие вкладок.

Для компонента без подписок блок можно опустить. Старое объявление
`let mounted = [...]` продолжает работать. При переходе на `let subscriptions`
перенесите начальные сообщения в `Life.mounted` и уберите `let mounted`.

### Предложение для серверной разметки

Сейчас [Orders.TableView](src/Orders/TableView.fl) строит одну таблицу
из публичных строк. В HTTP-демо её отображает [Orders.Server.render](src/Orders/Server.fl),
в live-демо это делает браузер. Ниже показан возможный вариант
`view` с отображением промежуточных фаз для асинхронного хранилища.
Серверный блок `ui` с этой разметкой пока не поддерживается.

```flick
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

### Контракт команд

| Действие | Решение рантайма | Результат |
| --- | --- | --- |
| `Load filter` | `Latest` для таблицы | Завершение отменённого чтения отбрасывается по run ID |
| `ShipOrder op` | `Exhaust` для таблицы и проверка фазы в `update` | Одновременно отправляется один заказ |
| `Receipt op` | Отдельный `Exhaust` | Уточняет исход той же операции |
| `Focus SearchField` | Один раз на клиенте после commit | При размонтировании цель теряет силу |

В этом примере общая блокировка отгрузки выбрана для простоты. Если нужны параллельные отправки разных строк, каждому заказу нужен свой владелец работы. Перемещение между страницами не должно терять сведения об уже принятой операции.

В демонстрации Void хранилище находится в памяти. Для подключения внешней службы
в `Orders.Work` есть следующий интерфейс и исполнитель, проверенный в [WorkTest](test/Orders/WorkTest.fl).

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
Если сокет уже открыт приложением, используйте `live.attach request duplex`.
[Протокол и ограничения](TRANSPORT.ru.md) описывают смену соединения,
подтверждение ревизии и условия отправки одной строки вместо таблицы.

Кнопка «Добавить заказ №1043» обращается к маршруту Void из `api`.

```flick
Router.route (Some Method.POST) "/api/orders/received" live.receive_order
```

После проверки Origin и сессии хост сам добавляет заказ Елены Зайцевой
и уведомляет слушателей. Повторный запрос возвращает тот же `204` без
добавления строки и без рассылки. Браузер получает обновление по WebSocket.
Браузер посылает `Search`, `GoTo`, `ShipAt` и `Sync`. Для `ShipAt` он передаёт
номер заказа и ревизию видимой строки. Сервер отклоняет устаревшее действие.
Результат снимает блокировку в пределах того же поколения, когда совпадают
и номер заказа в `settled`, и ревизия нажатия в `issued`. После потери поколения новая таблица сама
по себе ничего не подтверждает. Браузер показывает номер для ручной проверки.
В демо `SlowSearch` задерживает чтение, а флаг `lose` в `ShipAt` имитирует
потерю ответа склада. Затем `Sync` проверяет квитанцию той же операции.

`LiveRoutes.maintain` управляет очередью из 64 сообщений и исполнителями
в области жизни сервера. Для чтения исполнитель получает снимок каталога.
Сокеты и данные авторизации остаются в приложении. Перед отгрузкой,
сверкой и публикацией хост заново проверяет доступ. Изменение демо-каталога
и запись результата происходят в одном `Ref.modify`, отправка кадра идёт
после выхода из него. Для внешней БД вынесите ввод-вывод в исполнитель
и зафиксируйте операцию в транзакции.

**Что обязан сделать прикладной слой**

1. `Repo.for_session` связывает методы сервиса с проверенной сессией. Реализация слоя может требовать `Database` и `Async`. Фильтр и номер страницы проходят проверку. При чтении приложение выдаёт для доступного действия стабильную идентичность операции, привязанную к заказу, версии и владельцу. Она остаётся на сервере.
2. `ship_once` проверяет права и версию в транзакции, сохраняет результат по ключу операции. Для внешней доставки можно записать задачу в транзакционный outbox и передать тот же ключ исполнителю. Подпись «Отправлен» допустима, когда её подтверждает договорённый бизнес-результат. При постановке в очередь нужен отдельный статус.
3. `lookup` проверяет результат операции у авторитетного источника. Если его нет или он неясен, возвращает `Uncertain`. Пустой результат поиска не подтверждает отгрузку.
4. После разрыва **браузер ↔ Void** у сервера уже может быть результат. Восстановить публичную проекцию, не повторяя запись. После разрыва **Void ↔ внешняя служба** сам сервер может получить `Uncertain`. Тогда `Sync` запрашивает `Receipt`. При полном перезапуске приложения для восстановления нужны сохранённые сведения об операциях.
5. Асинхронный адаптер исполняет только `Start run`, возвращает сообщение через `Live.resolve` с исходным портом и ID запуска и отменяет работу по `Interrupt`. `Join` завершает очистку. [Ui.Effects.Driver](../../../ui-core/src/Ui/Effects.fl) сейчас принимает синхронный callback с `State`. Подключать сетевой обработчик напрямую вместо этого callback нельзя. Исполнение сессии, фибры, очередь и протокол остаются задачей серверного адаптера.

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

При возврате из кэша страниц браузера [клиент](live.mjs) заново подключается с последней применённой ревизией. Если тот же экземпляр вернулся в фазе `Unknown`, клиент отправляет `Sync` после подтверждения кадра. При `Writing` или `Checking` он ждёт текущего результата. Нативный хост может привязать тот же переход к `Life.resumed`.

### Общая граница для Summary

В [Summary.fl](src/Orders/Summary.fl) приходят два публичных числа.
[Ui.OrdersProgress](../../src/Ui/OrdersProgress.fl) задаёт версию виджета,
схему этих чисел, допустимые события `Inspect` и `Dismiss` и подпись индикатора.

```flick
import Ui.OrdersProgress as Progress

let summary counts =
  Progress.view Progress.Web Progress.web {
    key = "progress"
    props = counts
    on_output = None
  }
```

[Ui.Widget](../../../ui-core/src/Ui/Widget.fl) связывает тип платформы и
виджета с типами данных и событий. Компилятор указывает на место вызова,
если передать неподдерживаемую платформу, добавить приватное поле к данным
или указать обработчик с неверным типом аргумента. Для интерактивного
варианта используйте `on_output = Some Received`, где конструктор
`Received` принимает `Progress.Output`. В этом примере индикатор только
показывает состояние, поэтому обратный канал отключён.

`Progress.web` требует реализации для браузера. `Progress.optional` разрешает
оставить видимую подпись при отсутствии адаптера. На платформе без виджета
используйте `Progress.fallback "progress" counts`. В этом случае хост
получит только узел со статусом и текстом.

### Фокус и сохранение файла

Оба клиента Orders используют [локальный реестр](../../local.md). Команды
`Focus SearchField` и `Scroll SearchField` принимают ссылку своего компонента.
У формы поиска при сбросе сначала меняется значение поля. Затем браузер
переводит в него фокус. Ответа от сервера для этого ждать не нужно.
При перестановке ключ сохраняет цель. Удаление и вставка того же ключа
создают новую цель. Запоздалый вызов вернёт `replaced`.

На странице `/live.html` нажмите «Сохранить пример счёта №1042».
[Локальная кнопка](invoice.mjs) открывает диалог выбора файла в обработчике
нажатия. В файле только демонстрационный текст. Отмените сохранение и
попробуйте снова. При отказе или отсутствии поддержки на странице появится
объяснение, а кнопка останется доступной. [Модель](src/Orders/Invoice.fl)
хранит номер попытки и результат. В историю не попадают путь и доступ к файлу.
Ни ответ сервера, ни воспроизведение истории не могут открыть диалог.

### DOM. Доступ к настоящему элементу

[Адаптер DOM](../../js/widgets.mjs) регистрируется у приложения. Только
после успешной отрисовки или принятия серверного HTML он получает пустой
контейнер с `data-flick-preserve`. В [тесте виджета](../../test/widgets.mjs)
показаны регистрация, создание и освобождение элементов.

```js
import * as widgetHost from './web/widgets.mjs';
import { widgets } from './widgets.mjs';

const options = { project, validate, widgets: widgets(widgetHost) };
```

У контейнера остаются ключ и атрибуты хоста. Адаптер управляет дочерними
элементами. Когда ширина становится меньше 240 CSS-пикселей, индикатор
становится тоньше. При этом черновик, выделение и журнал не меняются.
Хост отключает `ResizeObserver` при скрытии и создаёт новый при показе.
При сбое остаётся текстовый статус. Подробнее о [контракте и проверках
наблюдателя](../../widgets.md#private-descendants-and-resize).

При сборке `just orders-build` проверяет [реестр](widgets.mjs) по ссылкам
на обязательные виджеты в IR Flick. Для отсутствующего адаптера, другой
платформы или версии диагностика указывает на `Progress.web` в `Summary.fl`.
Передайте `options` в `mount`. Изменение чисел обновляет тот же
элемент `progress`. При перестановке ключ сохраняет владельца. При удалении
старый обработчик теряет право отправлять события, в том числе после
возвращения элемента с тем же ключом. На сервере, в Scene и при воспроизведении
журнала доступна та же подпись без обращения к DOM. Содержимое серверной
таблицы не участвует в выборе адаптера.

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

[Текущий мобильный ABI](../../../../targets/README.md) поддерживает схему демонстрационного приложения. Для Orders уже есть [примеры снимков и действий v1](WIRE.ru.md). В мобильном адаптере предстоит сопоставить их со строками SwiftUI и Compose и проверить привязки событий. HTML-таблица подходит только браузерной реализации. Для мобильного клиента нужна проекция списка, например SwiftUI List или Compose LazyColumn.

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

В браузере журнал различает `Mounted`, `Projected` и `Resumed`. Событие
`OrdersFeed` подтверждает ответ склада в инициировавшей вкладке. На сервере
`Orders.LiveServer.loads` восстанавливает список реально запущенных чтений
из журнала `Live.replay`. Можно проверить число обращений и фильтры без
повторного чтения данных. Содержимое фильтров остаётся на сервере.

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

Запустите `just orders-scenario` для [сценария по виртуальным часам](SCENARIO.ru.md)
и `just orders-trace` для [записи взаимодействия](../../trace.md) с Go и Chromium.
Идентификатор действия связывает запрос, поколение, запуск команды и ревизию.
Длительности измеряются на каждом хосте отдельно. Путь с ключами, текст
поиска, секреты сессии и ключ операции в обычную телеметрию не попадают.

`just orders-void-test` запускает [приложение Void](void/README.md) и проверяет
Origin, отзыв сессии и работу таблицы в двух вкладках. [LiveServerTest](test/Orders/LiveServerTest.fl)
проверяет начальную загрузку, фильтры подписчиков, повторную доставку события,
отгрузку и восстановление до истечения срока жизни экземпляра.
[HTTP-тест](orders.test.mjs) перезапускает процесс с файлом квитанций.
[Chromium с отдельным Go-хостом](live-browser.test.mjs) проверяет перезапуск,
доставку одной строки, ввод и сохранение индикатора. [Тесты виджетов](../../test/widgets.mjs)
считают создания, обновления, приостановки и освобождения ресурсов.
Перезапуск самого Void и работа GPU-адаптера в эту проверку не входят.
