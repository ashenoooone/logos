# Channels

Раздел администратора «Каналы» (#5): `GET /admin/channels`, `POST /admin/channels/{provider}/check`, `POST /admin/channels/{provider}`, `POST /admin/channels/{id}/disconnect`.

## Публичный API

- `ChannelsPanel` — карточки Telegram-ботов и сообществ ВК (подключён / ошибка / не подключён), форма подключения по токену с проверкой, переподключение, отключение. Статус опрашивается раз в 10 с.

Токен API не возвращает; в форме поле скрыто. Доступ проверяет guard маршрута; `401` сбрасывает сессию.
