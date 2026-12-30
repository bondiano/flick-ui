# Заказы внутри Void

Из корня `flick-ui` выполните `just setup`, затем `just orders-void`. Откройте
напечатанный локальный адрес. Корневой маршрут ведёт на `/live.html`.
Для остановки нажмите Ctrl+C. Проверки HTTP и Chromium запускаются через
`just orders-void-test`.

[Сборка](build.sh) при первом запуске скачивает
[rogerok/flick-void на фиксированной ревизии](https://github.com/rogerok/flick-void/tree/258490da0e56e1cab67bb965d8b73aa886a030d1)
в `.flick/orders-void`. Пакеты [void-auth и void-security](flick.toml)
используют те же зависимости Flick 0.5.0, что и [обычный хост](../host/flick.lock).
Скрипт копирует его lock-файл и проверяет установку с `--locked --offline`.
Последующие сборки используют локальный checkout. Для основного `just ci`
скачивать Void не требуется.

## Где находится компонент

[Страница](../src/Orders/LivePage.fl) получает `orders.search` и `orders.props`
из [публичного контракта](../src/Orders/Table.fl) через `ports OrdersTable {}`.
[Серверный компонент](../src/Orders/LiveServer.fl) объявляет входы `Search`,
`GoTo`, `Ship` и выбирает публичные данные в `let expose model`. При сборке
плагин создаёт `spec` для `Ui.Live`. [Маршрут Void](../http/src/Orders/LiveRoutes.fl)
отвечает за доступ к этому компоненту и доставку событий по WebSocket.
[Описание API](../LIVE.ru.md) показывает весь переход от поиска до обновления таблицы.

## Как увидеть подписки

1. Откройте страницу в двух вкладках. В журнале каждой появится `Mounted`.
   Подписка `Life.mounted Work.Refresh` запускает первое чтение каталога.
2. Найдите «Зайцева» в первой вкладке. Затем введите «Илья» без Enter.
3. Во второй вкладке нажмите «Добавить заказ №1043». Void примет событие
   склада. В первой вкладке отобразится Елена Зайцева, в поле останется
   «Илья». Во второй вкладке будет семь заказов.
4. Отключитесь и подключитесь в течение 30 секунд. Журнал покажет `Resumed`.
   Таблица сохранит фильтр, новая загрузка при монтировании не потребуется.

Демонстрационный маршрут `POST /api/orders/received` требует действующей
сессии и своего Origin. Сервер сам задаёт данные заказа. Повторный запрос
возвращает `204` без изменения каталога. Для каждого слушателя
`OrdersFeed.invalidated Work.Refresh` запускает чтение с его фильтром.
Результат приходит по WebSocket вместе с обновлёнными счётчиками.

## Встраивание

[Приложение](src/Main.fl) использует схему
[Conduit.Server.App](https://github.com/rogerok/flick-void/blob/258490da0e56e1cab67bb965d8b73aa886a030d1/examples/conduit/server/src/Conduit/Server/App.fl#L22-L37).
Void предоставляет библиотеки для приложения на `Http.Router`. Весь трафик
обслуживает один вызов `Http.Server.serve`. Существующие маршруты API
сохраняются, затем подключается WebSocket, последней идёт статика.

```flick
let live = LiveRoutes.create (Sessions.authorize sessions)
let received = Router.route (Some Method.POST) "/api/orders/received" live.receive_order
let handler =
  Router.router Router.config (api ++ [received] ++ live.routes ++ [files])
  |> Sessions.bootstrap sessions
  |> Security.protect_origin Security.AllRequests Origin.strict_policy
  |> security_headers
```

Создавайте [маршруты](../http/src/Orders/LiveRoutes.fl) один раз при запуске.
В примере после старта сервера `LiveRoutes.maintain live` раз в секунду
освобождает отсоединённые экземпляры с истёкшим сроком. Если у приложения
уже есть планировщик, вызывайте из него `live.expire ()`. Дедлайн также
проверяется при каждом обращении к таблице.

В своём приложении передайте функцию проверки текущей сессии и полномочий.
Она возвращает `Ok owner` со стабильным идентификатором пользователя либо
`Err response`. Проверяйте Origin и при GET с обновлением до WebSocket.
Храните данные сессии на сервере.

В Flick 0.5.0 для Go функция
[`Response.set_headers`](https://github.com/bondiano/flick-lang/blob/v0.5.0/runtime-go/flickrt/http_response.go#L236-L249)
создаёт копию ответа и теряет
[обработчик обновления протокола](https://github.com/bondiano/flick-lang/blob/v0.5.0/runtime-go/flickrt/http_websocket.go#L172-L174).
Поэтому `security_headers` оставляет успешный ответ `101 Switching Protocols`
без изменений. К остальным ответам, включая отказы в доступе, применяется
`Void.Security.Middleware.apply_security_headers`. Проверки Origin и прав
пользователя выполняются до обновления протокола и при работе с соединением.

[Демонстрационная реализация](src/VoidOrders/Sessions.fl) работает на
`127.0.0.1` без базы данных. При открытии страницы она выдаёт анонимную
сессию `Void.Auth.Session.stored` на 30 минут. Cookie имеет `HttpOnly` и
`SameSite=Strict`. В памяти остаются до 128 записей с производными ключами.
`GET /api/health` проверяет доступность приложения. `POST /api/logout`
с корректным Origin отзывает сессию. При следующем открытии страницы
пользователь получит новую анонимную сессию. Для приложения с учётными
записями замените выдачу анонимной сессии входом и политикой доступа хоста.

[Тесты](void.test.mjs) проверяют middleware, cookie, отзыв доступа и
[общий сценарий](../live-check.mjs) работы с таблицей в Chromium.
