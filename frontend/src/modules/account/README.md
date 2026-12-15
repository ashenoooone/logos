# Account

Профиль менеджера (#4): имя и email.

## Публичный API

- `ProfilePanel` — экран `/profile`: `POST /account/name`, `POST /account/email` (письмо со ссылкой на новый адрес; до подтверждения вход по старому). Пароля у менеджера нет.
- `EmailConfirmationFlow` — экран `/email-confirmation`: токен из `#token=…`, `POST /account/email/confirm`; `410` — «Ссылка устарела».
