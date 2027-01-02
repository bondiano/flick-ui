# Дочерние компоненты и контекст

[English](slots.md) · [Простые приложения](small-apps.ru.md)

Запустите `just dev` и откройте [два редактора и диалог](http://127.0.0.1:4174/?editors).
Введите разные значения в A и B. После **Reverse** поля меняются местами
вместе со своими черновиками. Enter в A открывает диалог с отправленным
значением. После подтверждения фокус возвращается в A.

## Что нужно ребёнку

В [примере](../ui-web/src/Ui/EditorExample.fl) ключ приходит как аргумент,
а подписи всех контролов задаёт страница. Редактор объявляет тип требуемого
окружения при создании программы.

```flick
type alias Labels = { field : String; review : String; accept : String }
type alias Draft = { key : String; value : String }

editor : String ->{Context.Read Labels} C.Program String Edit (N.Node Edit) (Action Unit Draft)
```

Внутри `editor` вызов `let labels : Labels = Context.read ()` получает
ближайшее значение целиком. Если забыть провайдер или пропустить поле
`review`, компилятор укажет на вызов редактора. Примеры ошибочных
привязок собраны в [SlotErrors.fl](fixtures/SlotErrors.fl).

Родитель передаёт окружение при каждом построении поддерева.
Внутри `Context.with_value` можно задать другое значение для части строк.
Уже собранная программа сохраняет то окружение, в котором её создали.
Поэтому конструируйте её внутри нужного блока при каждом обновлении.
Функции `view`, `update` и обработчики используют полученную проекцию
и остаются чистыми.

Типы записей в Flick структурные. Передавайте только нужные поля. Если
одинаковые по составу контексты разных страниц должны различаться,
оберните их в отдельные типы с закрытыми конструкторами. Так же можно
ограничить, кто вправе собрать контекст. Для изменяемого общего состояния
используйте [Ui.Store](src/Ui/Store.fl).

## Кто обрабатывает события

```flick
type alias Model = S.Choice String Bool
type alias Event = S.Choice Edit Decision
type alias Part = S.Part Msg Model Event Unit

view : Page -> List Part
let view page =
  let controls =
    S.content [
      N.action Reverse "Reverse",
      N.action Toggle "Toggle A",
      N.element N.Stack [{ name = "role"; value = "status" }] [] [N.text page.status],
    ]
  let labels = { field = "Order "; review = "Review "; accept = "Confirm" }
  Context.with_value labels (fun () ->
    let keys = if page.visible then page.keys else List.filter (!= "A") page.keys
    let rows = List.map (fun key -> S.child key (editor key) Submitted |> S.left) keys
    let modal =
      match page.pending with
      | None -> []
      | Some draft -> [S.child draft.key (dialog draft) Confirmed |> S.right]
    List.concat [[controls], rows, modal]
  )
```

В этом фрагменте `S` обозначает [Ui.Slot](src/Ui/Slot.fl).
`left` и `right` выбирают ветвь типа, порядок на экране задаёт список.
Один редактор хранит строку и получает `Edit`, диалог хранит `Bool`
и получает `Decision`. Родитель принимает `Submitted Draft` или
`Confirmed String`. Обработчик диалога нельзя случайно передать редактору.
Для одного типа детей достаточно `S.child`. Для трёх и более типов
вложите `Choice` и соответствующие вызовы `left` и `right`.

- Для обычной функции отображения достаточно `N.map` и `S.content`.
- Для собственной модели используйте `S.child key program route`.
  Повторная отправка того же значения даёт отдельное событие. Обновление
  props или замена `route` сами по себе ничего не отправляют.
- Для подписок и локального представления ошибки используйте
  `S.managed_child key program route { subscriptions; fallback }`.
  `S.map_command Focus` переводит локальную команду в тип драйвера
  приложения. Владельцем остаётся редактор.

[Сценарий с ценой](../ui-test/test/Ui/Test/SlotTest.fl) показывает обновление
props. Нетронутое поле следует входной цене. Если цена изменилась во время
ввода, редактор сохраняет черновик и предлагает принять входное значение.
[Форма Orders](../ui-web/examples/orders/test/Orders/SlotTest.fl) получает
только `disabled` и порт поиска. Отдельная сводка получает только счётчики.
Обе записи обработчиков, `on` и `let update`, проходят один сценарий.

## Сравнение двух вариантов API

Команда `just --command node tools/components/slot-probe.mjs` собирает
одну страницу дважды. [Скрипт](../../tools/components/slot-probe.mjs)
генерирует во временной копии именованные функции для обеих ветвей.
Оба варианта отправляют «Анна», открывают один и тот же путь диалога
и при неверной привязке подчёркивают `Confirmed`.

| Релизный модуль Flick 0.5.0 | Байт JS | Байт gzip | Ожидаемый тип обработчика в ошибке |
| --- | ---: | ---: | --- |
| Прямое размещение | 5 625 | 1 764 | `{ key : String; value : String } -> _` |
| Сгенерированные функции | 5 778 | 1 797 | `Draft -> Msg` |

Размеры указаны без зависимостей. Начните с прямого размещения. Если
конструкция повторяется, вынесите выбор ветви в функцию с явной сигнатурой,
как `row` в примере с ценой.

## Идентичность и воспроизведение

`S.app { name; init; update; view }` строит обычное [Ui.Tree](src/Ui/Tree.fl).
Пара из имени программы и ключа уникальна среди детей родителя.
Дубликат даёт сообщение `Duplicate slot Editor[A]` до публикации привязок.
Для смены типа ребёнка задайте другое имя или ключ. После удаления прежние
события, фокус и результаты команд теряют силу. Для перестановки в DOM
пометьте корневой элемент ребёнка через `N.keyed` с уникальным публичным
ключом. Граница компонента не создаёт обёртку в HTML.

При вводе в редакторе дерево сохраняет узлы соседей. С `Web.project_cached`
браузер повторно использует их представления. При обновлении родителя
дети получают актуальные props, контекст и обработчики.
См. [замеры ввода и перестановки](../../bench/web/slots.md).

| Где запускаем | Как воспроизводим |
| --- | --- |
| `Tree.mount app` | `Tree.replay app log` обрабатывает отдельные доставки ребёнку и родителю. |
| `Tree.managed app declare driver` | `Replay.tree app declare (Replay.record root)` проверяет фактические запуски с учётом политик. |
| `let program = Tree.program app` и `Web.client program` | `Log.replay program.update program.init log` повторяет внешние входы. Каждое обновление уже включает родительские доставки. Подписки и исполнение команд остаются задачей хоста. |

В [DevTools](../../tools/devtools/README.ru.md) выберите **editors**.
Путь `Orders/Editor[A]` сохраняется при перестановке, а после удаления и
повторной вставки меняется поколение. У диалога свой путь `Orders/Review[A]`.
Для проверки выполните `just contracts`, `just ci` и `just bundle-size`.
