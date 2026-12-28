# Компоненты UI без заданного оформления

[English](README.md)

В корне репозитория запустите `just dev` и откройте [галерею](http://127.0.0.1:4174/kit).
Попробуйте поиск по документации, вкладки и выбор языка. Это локальные примеры.
Переход основного сайта документации на новые компоненты входит в [#14](https://github.com/bondiano/flick-ui/issues/14).

## Создание программы

Каждый пример ниже задаёт программу MVU. Выберите компонент и укажите уникальный
идентификатор. Для тестов используйте `Host.mount`, для браузера — `Web.application`
со схемой модели. Библиотека отвечает за поведение и атрибуты ARIA. Разметку,
цвета и видимую рамку фокуса задаёте вы.

```flick
import Ui.Kit as Kit
import Ui.Kit.Choice as Choice
import Ui.Kit.Controls as Controls
import Ui.Kit.Field as Field
import Ui.Kit.Overlay as Overlay
import Ui.Node as N

let language = Choice.program Choice.Select { id = "lang"; label = "Language"; items = ["EN", "RU"] }
let fruit = Choice.program Choice.Listbox { id = "fruit"; label = "Fruit"; items = ["Fig", "Pear"] }
let guide = Choice.program Choice.Tabs { id = "guide"; label = "Guide"; items = ["Start", "API"] }
let search = Choice.program Choice.Combobox { id = "search"; label = "Search"; items = ["API", "Install"] }
let actions = Choice.program Choice.Menu { id = "actions"; label = "Actions"; items = ["Copy", "Paste"] }
let theme = Choice.program Choice.Radio { id = "theme"; label = "Theme"; items = ["Dark", "Light"] }

let updates = Controls.program Controls.Checkbox "updates" false
  (fun attrs msg -> Controls.button attrs msg [N.text "Email updates"])
let sound = Controls.program Controls.Switch "sound" true
  (fun attrs msg -> Controls.button attrs msg [N.text "Sound"])

let email = Field.field_example
let contact = Field.form_example

let review = Overlay.example { mode = Overlay.Dialog; id = "review"; name = "Review" } "Publish?"
let remove = Overlay.example { mode = Overlay.AlertDialog; id = "delete"; name = "Delete" } "Delete draft?"
let info = Overlay.example { mode = Overlay.Popover; id = "info"; name = "Details" } "Version 1"
let saved = Overlay.example { mode = Overlay.Toast; id = "saved"; name = "Save" } "Draft saved"
let help = Overlay.example { mode = Overlay.Tooltip; id = "help"; name = "Help" } "Press F1"
```

## Клавиатура и фокус

| Компонент | Управление |
| --- | --- |
| Select | Пробел или Enter открывает список. Стрелки ↑/↓ или первые буквы выделяют вариант. Фокус остаётся на кнопке. Enter подтверждает выбор, Escape отменяет. |
| Listbox | Стрелки ↑/↓, Home, End или первые буквы перемещают фокус. Повтор буквы перебирает совпадения. Пробел или Enter подтверждает выбор. |
| Tabs | Стрелки ←/→, Home и End переключают вкладки и перемещают фокус. Tab переводит фокус в открытую панель. |
| Combobox | Ввод фильтрует варианты. Стрелки ↑/↓ выделяют вариант, Enter выбирает его, Escape закрывает список. Фокус остаётся в поле. |
| Menu | Enter, пробел или ↓ открывает меню. Навигация работает по стрелкам ↑/↓ и первым буквам. После выбора или Escape фокус возвращается на кнопку. |
| Radio group | Стрелки меняют выбор и фокус. Пробел выбирает текущий вариант. В порядке обхода по Tab участвует одна радиокнопка. |
| Checkbox | Пробел или Enter меняет `aria-checked`. Подпись остаётся прежней. |
| Switch | Пробел или Enter переключает состояние и сохраняет фокус. |
| Field | Ввод обновляет значение в модели. Уход из поля запускает проверку. Enter отправляет данные. |
| Form | Enter или кнопка отправки запускает проверку и переводит фокус на первое поле с ошибкой. |
| Dialog | Фокус переходит на Close. Tab и Shift+Tab обходят элементы окна по кругу. Escape возвращает фокус на кнопку открытия. |
| Alert dialog | Сначала фокус получает безопасное действие. Tab остаётся в окне. Escape отменяет удаление. |
| Popover | Пробел или Enter открывает панель и переводит фокус на Close. Tab позволяет выйти из панели. Escape возвращает фокус на кнопку открытия. |
| Toast | Область с `aria-live="polite"` сообщает об изменении без переноса фокуса. Кнопка Close скрывает уведомление. |
| Tooltip | Подсказка появляется при фокусе или наведении. Escape скрывает её. Сама подсказка не получает фокус. |

## Своя разметка

При замене части компонента сохраните её ключ, атрибуты и обработчики.
Например, можно заменить содержимое панели, сохранив её связь со вкладкой.

```flick
render : Choice.Render
let render part spec =
  match part with
  | Choice.Panel i -> N.Element { ...spec; children = [N.text ("Article " ++ show i)] }
  | Choice.Trigger -> N.Element spec
  | Choice.Group -> N.Element spec
  | Choice.Item _ -> N.Element spec

let articles = Choice.custom Choice.Tabs { id = "articles"; label = "Read"; items = ["A", "B"] } render
```

- [Controls](src/Ui/Kit/Controls.fl) передаёт вашему рендереру атрибуты и сообщение активации. Сохраняйте доступное имя при изменении состояния.
- [Field](src/Ui/Kit/Field.fl) содержит примеры отдельного поля почты и контактной формы. Вызов `Field.parts prefix description model descriptor` возвращает части `label`, `input []`, `description` и `issue`. Функция `Field.program prefix spec emit view` использует [Ui.Form](../ui-router/src/Ui/Form.fl). Обработчик отправки получает проверенные данные и номер попытки. Верните `Form.Accepted` или `Form.Rejected` с этим номером. В примере наружу передаётся только номер.
- [Overlay](src/Ui/Kit/Overlay.fl) позволяет собрать окно через `Overlay.program spec render` из частей `trigger`, `panel`, `description`, `close` и `confirm`. Кнопку закрытия диалога помещайте внутрь окна. У уведомления она должна находиться за пределами области оповещения.

## Выполнение команд после обновления дерева

В [тесте Scene](test/Ui/ChoiceTest.fl) импортируйте `Ui.Host`, `Ui.Core`, `Ui.Test.Scene`
и `Ui.Test.Story` под именами Host, Core, Scene и Story. Возьмите список `fruit` из примера выше.
После нажатия «p» фокус должен перейти на Pear, а выбранным останется Fig.

```flick
let root = Host.mount fruit
Scene.focus root (Scene.Id "fruit-0")
let _ = Scene.key root (Scene.Id "fruit-0") "p"
let commands = Story.commands root (Core.root_path "fruit")
List.each (fun cmd -> Scene.command root (Kit.command cmd)) commands
Scene.expect_focus root (Scene.Id "fruit-1")
Scene.expect_attr root (Scene.Id "fruit-1") "aria-selected" (Some "false")
Host.close root
```

В [браузерном примере](../../tools/devtools/public/kit.mjs) функция `command` загружается из
скомпилированного модуля `Ui.Kit`, а [hostCommand](../ui-web/js/commands.mjs) — из DOM-хоста.
Берите `project` и `validate` из той же сборки Flick, что и приложение.

```js
mount(container, app, {
  project, validate,
  onCommand(cmd) {
    const operation = command(cmd);
    if (operation.op === 'emit') container.dataset.value = operation.value;
    else hostCommand(container, operation);
  },
});
```

`Focus id` перемещает фокус. `Position popupId anchorId` размещает меню, панель или
подсказку относительно кнопки. Scene проверяет оба идентификатора без измерения
геометрии. Обрабатывайте `Emit id value` в родительском компоненте. Галерея сохраняет
последнее значение в атрибуте контейнера.

DOM поддерживает все 15 компонентов. Для терминала проверка допускает select,
tabs, field, checkbox, radio и switch. При создании компонента вызовите
`Choice.for_host`, `Overlay.for_host` или `Kit.supported Kit.Terminal "form"` и обработайте
`Err` на месте. Работа над терминальным рендерером идёт в [#19](https://github.com/bondiano/flick-ui/issues/19).

Запустите `just e2e-js` для тестов JS и браузера. Команда `just bundle-size`
проверяет лимит размера релизной сборки [одного select](src/Ui/Kit/Select.fl).
