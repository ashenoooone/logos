"""«Входящие» (#6): приём сообщений Telegram и ВК, диалоги, прочитанность, ответы.

Решения ADR-0007: только личные чаты с ботом; текст, фото и документы, прочие
типы — «неподдерживаемое сообщение»; прочитанность общая на компанию;
«доставлено» = успешный ответ Bot API, иначе «Не доставлено» и ручной повтор.
Вложения лежат файлами в ``attachments/`` рядом с SQLite.
"""

from __future__ import annotations

import json
import logging
import uuid
from collections.abc import Mapping
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from sqlalchemy import and_, func, select, update
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.engine import Connection, RowMapping
from sqlalchemy.exc import IntegrityError

from logos_backend import channels, clock, tags, transfers, vk
from logos_backend.config import get_database_path
from logos_backend.db import (
    _create_engine,
    conversations,
    immediate_transaction,
    inbox_preferences,
    managers,
    messages,
    pinned_conversations,
    saved_filters,
)
from logos_backend.db import channels as channel_table

logger = logging.getLogger(__name__)

# Bot API: getFile скачивает до 20 МБ. Тот же предел для файлов ответа, хотя
# sendDocument принимает до 50 МБ: файл целиком держится в памяти запроса.
MAX_FILE_BYTES = 20 * 1024 * 1024
MAX_TEXT_LENGTH = 4096  # sendMessage: 1-4096 символов
MAX_CAPTION_LENGTH = 1024  # подпись к документу: 0-1024 символа

IN = "in"
OUT = "out"
SENDING = "sending"
DELIVERED = "delivered"
FAILED = "failed"
CHANNEL_NAME = (channel_table.c.name + " (@" + channel_table.c.bot_username + ")").label(
    "channel_name"
)

SORTS = ("newest", "oldest", "unread")  # ADR-0007; по умолчанию newest
PIN_LIMIT = 5  # #12: не больше пяти закреплённых диалогов у менеджера

# #13: обращение = всплеск переписки клиента; пауза больше суток начинает новое.
APPEAL_GAP_SECONDS = 24 * 60 * 60
TOPIC_MAX_LENGTH = 80
CLOSED = "closed"


class ConversationNotFoundError(Exception):
    """Диалога нет."""


class PinLimitError(Exception):
    """Достигнут предел закреплённых диалогов."""


class NotRetryableError(Exception):
    """Повторить можно только недоставленный ответ."""


def attachments_dir() -> Path:
    return get_database_path().absolute().parent / "attachments"


def _save_file(content: bytes) -> str:
    directory = attachments_dir()
    directory.mkdir(parents=True, exist_ok=True)
    name = uuid.uuid4().hex
    (directory / name).write_bytes(content)
    return name


def _iso(timestamp: int) -> str:
    return datetime.fromtimestamp(timestamp, tz=UTC).isoformat()


def _client_name(chat: dict[str, Any]) -> str:
    full = " ".join(str(chat.get(key) or "").strip() for key in ("first_name", "last_name"))
    if full.strip():
        return full.strip()
    if chat.get("username"):
        return f"@{chat['username']}"
    return f"Клиент {chat.get('id')}"


def client_key(name: str) -> str:
    """Ключ клиента для общего таймлайна: имя без учёта регистра (#13)."""
    return name.strip().casefold()


def _parse(message: dict[str, Any]) -> tuple[str, str | None, str | None, int | None]:
    """Тип, file_id, имя и размер файла входящего сообщения."""
    photo = message.get("photo")
    if isinstance(photo, list) and photo and isinstance(photo[-1], dict):
        largest = photo[-1]  # Bot API отдаёт размеры по возрастанию
        return "photo", str(largest.get("file_id")), "photo.jpg", largest.get("file_size")
    document = message.get("document")
    if isinstance(document, dict):
        name = str(document.get("file_name") or "file")
        return "document", str(document.get("file_id")), name, document.get("file_size")
    if isinstance(message.get("text"), str):
        return "text", None, None, None
    return "unsupported", None, None, None


def _known(channel_id: int, chat_id: int, message_id: int) -> bool:
    engine = _create_engine()
    try:
        with engine.connect() as connection:
            return (
                connection.execute(
                    select(messages.c.id)
                    .join(conversations, conversations.c.id == messages.c.conversation_id)
                    .where(
                        conversations.c.channel_id == channel_id,
                        conversations.c.chat_id == chat_id,
                        messages.c.direction == IN,
                        messages.c.telegram_message_id == message_id,
                    )
                ).first()
                is not None
            )
    finally:
        engine.dispose()


def _touch_conversation(
    connection: Connection,
    channel: RowMapping,
    chat_id: int,
    name: str,
    at: int,
    *,
    update_last_message: bool = True,
) -> int:
    """Создаёт диалог, обновляя его время только для реальных сообщений."""
    key = client_key(name or "")
    values: dict[str, Any] = {
        "chat_id": chat_id,
        "name": name or "",
        "channel": channel["provider"],
        "channel_id": channel["id"],
        "client_key": key,
        "created_at": at,
    }
    changes: dict[str, Any] = {"name": name, "client_key": key}
    if update_last_message:
        changes["last_message_at"] = func.max(conversations.c.last_message_at, at)
    statement = (
        insert(conversations)
        .values(**values, last_message_at=at)
        .on_conflict_do_update(
            index_elements=[conversations.c.channel_id, conversations.c.chat_id], set_=changes
        )
    )
    return int(connection.execute(statement.returning(conversations.c.id)).scalar_one())


def _is_start_command(text: str) -> bool:
    """Совпадает с командным токеном Python split и форматом имени бота Telegram."""
    token = text.strip().split(maxsplit=1)
    if not token:
        return False
    command = token[0].casefold()
    if command == "/start":
        return True
    if not command.startswith("/start@") or len(command) == 7:
        return False
    return all(
        character.isascii() and (character.isalnum() or character == "_")
        for character in command[7:]
    )


def store_update(channel: RowMapping, update_: dict[str, Any]) -> None:
    """Сохраняет входящее сообщение канала; прочее игнорирует."""
    message = update_.get("message")
    if not isinstance(message, dict):
        return
    chat = message.get("chat")
    if not isinstance(chat, dict) or chat.get("type") != "private":
        return
    chat_id, message_id = int(chat["id"]), int(message["message_id"])
    if _known(channel["id"], chat_id, message_id):
        return

    kind, file_id, file_name, file_size = _parse(message)
    file_path = None
    if file_id is not None:
        try:
            content = (
                vk.download_file(file_id, MAX_FILE_BYTES)
                if channel["provider"] == "vk"
                else channels.download_file(channel["token"], file_id, MAX_FILE_BYTES)
            )
        except (channels.BotUnavailableError, channels.InvalidTokenError):
            logger.warning("Could not download an attachment")
            content = None
        if content is not None:
            file_path = _save_file(content)
            file_size = len(content)

    at = int(message.get("date") or clock.now_seconds())
    text = message.get("text") if kind == "text" else message.get("caption")
    start = (
        channel["provider"] == "telegram"
        and kind == "text"
        and isinstance(text, str)
        and _is_start_command(text)
    )
    engine = _create_engine()
    try:
        with immediate_transaction(engine) as connection:
            if not connection.scalar(
                select(channel_table.c.id).where(
                    channel_table.c.id == channel["id"],
                    channel_table.c.status == channels.CONNECTED,
                    channel_table.c.connected_at == channel["connected_at"],
                )
            ):
                if file_path:
                    (attachments_dir() / file_path).unlink(missing_ok=True)
                return
            conversation_id = _touch_conversation(
                connection, channel, chat_id, _client_name(chat), at, update_last_message=not start
            )
            if start:
                return
            connection.execute(
                insert(messages).values(
                    conversation_id=conversation_id,
                    direction=IN,
                    telegram_message_id=message_id,
                    kind=kind,
                    text=text if isinstance(text, str) else None,
                    file_name=file_name,
                    file_size=file_size,
                    file_path=file_path,
                    created_at=at,
                )
            )
    except IntegrityError:
        if file_path:
            (attachments_dir() / file_path).unlink(missing_ok=True)
    finally:
        engine.dispose()


def _message_payload(row: Mapping[str, Any]) -> dict[str, object]:
    file = None
    if row["file_name"] is not None:
        file = {
            "name": row["file_name"],
            "size": row["file_size"],
            "available": row["file_path"] is not None,
        }
    return {
        "id": row["id"],
        "direction": row["direction"],
        "kind": row["kind"],
        "text": row["text"],
        "file": file,
        "status": row["status"],
        "created_at": _iso(int(row["created_at"])),
        "author": row["author"],
    }


def _unread_filter() -> Any:
    return and_(messages.c.direction == IN, messages.c.read_at.is_(None))


def list_conversations(manager_id: int, query: str | None = None) -> dict[str, object]:
    """Все диалоги; поиск по имени клиента и тексту ограничивает диалоги, не счётчики.

    ``pinned_at`` — время закрепления у текущего менеджера (#12), иначе ``None``.
    """
    search = (query or "").strip().casefold()
    inner = messages.alias("inner")
    pinned_at = (
        select(pinned_conversations.c.pinned_at)
        .where(
            pinned_conversations.c.conversation_id == conversations.c.id,
            pinned_conversations.c.manager_id == manager_id,
        )
        .scalar_subquery()
    )
    last_id = (
        select(func.max(inner.c.id))
        .where(inner.c.conversation_id == conversations.c.id)
        .scalar_subquery()
    )
    unread = (
        select(func.count())
        .select_from(inner)
        .where(
            inner.c.conversation_id == conversations.c.id,
            inner.c.direction == IN,
            inner.c.read_at.is_(None),
        )
        .scalar_subquery()
    )
    statement = (
        select(
            conversations.c.id.label("conversation_id"),
            conversations.c.name,
            conversations.c.channel,
            conversations.c.channel_id,
            CHANNEL_NAME,
            conversations.c.last_message_at,
            unread.label("unread_count"),
            pinned_at.label("pinned_at"),
            *[column for column in messages.c if column.name != "conversation_id"],
            managers.c.name.label("manager_name"),
        )
        .select_from(
            conversations.outerjoin(channel_table).outerjoin(messages, messages.c.id == last_id)
        )
        .outerjoin(managers, messages.c.manager_id == managers.c.id)
        .order_by(conversations.c.last_message_at.desc(), conversations.c.id.desc())
    )
    if search:
        engine = _create_engine()
        try:
            with engine.connect() as connection:
                texts = connection.execute(
                    select(messages.c.conversation_id, messages.c.text)
                    .where(messages.c.text.is_not(None))
                    .union_all(select(conversations.c.id, conversations.c.name))
                ).all()
        finally:
            engine.dispose()
        # ponytail: casefold в Python — SQLite LOWER не знает кириллицу; FTS при росте объёма.
        conversation_ids = {
            int(conversation_id)
            for conversation_id, text in texts
            if search in str(text).casefold()
        }
        statement = statement.where(conversations.c.id.in_(conversation_ids))
    engine = _create_engine()
    try:
        with engine.connect() as connection:
            rows = connection.execute(statement).mappings().all()
            last_incoming_id, incoming_total = connection.execute(
                select(func.max(messages.c.id), func.count()).where(messages.c.direction == IN)
            ).one()
            unread_total = connection.execute(
                select(func.count()).where(
                    messages.c.direction == IN,
                    messages.c.read_at.is_(None),
                )
            ).scalar_one()
            tag_map = tags.conversation_tag_map(connection)
            options = [
                {
                    "id": item.id,
                    "provider": item.provider,
                    "name": f"{item.name} (@{item.bot_username})",
                }
                for item in connection.execute(
                    select(
                        channel_table.c.id,
                        channel_table.c.provider,
                        channel_table.c.name,
                        channel_table.c.bot_username,
                    )
                )
            ]
    finally:
        engine.dispose()
    items = [
        {
            "id": row["conversation_id"],
            "provider": row["channel"],
            "channel_id": row["channel_id"],
            "channel_name": row["channel_name"],
            "name": row["name"],
            "last_message_at": _iso(int(row["last_message_at"])),
            "unread_count": int(row["unread_count"]),
            "last_message": _message_payload(
                {**row, "author": row["name"] if row["direction"] == IN else row["manager_name"]}
            )
            if row["id"] is not None
            else None,
            "tags": tag_map.get(int(row["conversation_id"]), []),
            "pinned_at": _iso(int(row["pinned_at"])) if row["pinned_at"] is not None else None,
        }
        for row in rows
    ]
    return {
        "conversations": items,
        "channels": options,
        "unread_total": int(unread_total),
        "last_incoming_id": last_incoming_id,
        "incoming_total": int(incoming_total),
    }


def get_conversation(conversation_id: int) -> dict[str, object]:
    """Диалог со всей перепиской по порядку."""
    engine = _create_engine()
    try:
        with engine.connect() as connection:
            conversation = (
                connection.execute(
                    select(
                        conversations, CHANNEL_NAME, channel_table.c.status.label("channel_status")
                    )
                    .outerjoin(channel_table)
                    .where(conversations.c.id == conversation_id)
                )
                .mappings()
                .first()
            )
            rows = (
                connection.execute(
                    select(*messages.c, managers.c.name.label("manager_name"))
                    .select_from(
                        messages.outerjoin(managers, messages.c.manager_id == managers.c.id)
                    )
                    .where(messages.c.conversation_id == conversation_id)
                    .order_by(messages.c.id)
                )
                .mappings()
                .all()
            )
            conversation_tags = tags.conversation_tag_map(connection).get(conversation_id, [])
            assignment = transfers.state(connection, conversation_id)
    finally:
        engine.dispose()
    if conversation is None:
        raise ConversationNotFoundError
    return {
        "conversation": {
            "id": conversation["id"],
            "provider": conversation["channel"],
            "channel_id": conversation["channel_id"],
            "channel_name": conversation["channel_name"],
            "channel_status": conversation["channel_status"],
            "channel": conversation["channel"],
            "name": conversation["name"],
            "tags": conversation_tags,
            "assignee": assignment["assignee"],
            "transfer": assignment["transfer"],
        },
        "transfers": assignment["transfers"],
        "messages": [
            _message_payload(
                {
                    **row,
                    "author": (
                        conversation["name"] if row["direction"] == IN else row["manager_name"]
                    ),
                }
            )
            for row in rows
        ],
    }


def _appeal_topic(text: object, file_name: object) -> str | None:
    topic = " ".join(str(text or file_name or "").split())
    if not topic:
        return None
    return topic if len(topic) <= TOPIC_MAX_LENGTH else topic[: TOPIC_MAX_LENGTH - 1].rstrip() + "…"


def client_history(conversation_id: int) -> dict[str, object]:
    """Прошлые обращения клиента общим таймлайном по всем каналам (#13).

    Обращение — всплеск переписки: пауза больше ``APPEAL_GAP_SECONDS`` начинает
    новое. Текущее (последнее, ещё не закрытое паузой) обращение в историю не
    попадает. Тема — первое входящее сообщение обращения, статус прошлого —
    ``closed``.
    """
    engine = _create_engine()
    try:
        with engine.connect() as connection:
            conversation = (
                connection.execute(
                    select(conversations.c.name, conversations.c.client_key).where(
                        conversations.c.id == conversation_id
                    )
                )
                .mappings()
                .first()
            )
            if conversation is None:
                raise ConversationNotFoundError
            rows = (
                connection.execute(
                    select(
                        messages.c.direction,
                        messages.c.text,
                        messages.c.file_name,
                        messages.c.created_at,
                        conversations.c.id.label("conversation_id"),
                        conversations.c.channel,
                        CHANNEL_NAME,
                    )
                    .select_from(messages.join(conversations).outerjoin(channel_table))
                    .where(conversations.c.client_key == conversation["client_key"])
                    .order_by(messages.c.created_at, messages.c.id)
                )
                .mappings()
                .all()
            )
    finally:
        engine.dispose()

    appeals: list[dict[str, Any]] = []
    last_by_dialog: dict[int, dict[str, Any]] = {}
    for row in rows:
        at = int(row["created_at"])
        previous = last_by_dialog.get(row["conversation_id"])
        if previous is None or at - int(previous["ended_at"]) > APPEAL_GAP_SECONDS:
            appeals.append(
                {
                    "conversation_id": int(row["conversation_id"]),
                    "channel": row["channel"],
                    "channel_name": row["channel_name"],
                    "started_at": at,
                    "ended_at": at,
                    "topic": None,
                }
            )
            last_by_dialog[row["conversation_id"]] = appeals[-1]
        appeal = last_by_dialog[row["conversation_id"]]
        appeal["ended_at"] = at
        if appeal["topic"] is None and row["direction"] == IN:
            appeal["topic"] = _appeal_topic(row["text"], row["file_name"])

    now = clock.now_seconds()
    past = [appeal for appeal in appeals if now - int(appeal["ended_at"]) > APPEAL_GAP_SECONDS]
    return {
        "client": {"name": conversation["name"]},
        "appeals": [
            {
                "id": f"{appeal['conversation_id']}:{appeal['started_at']}",
                "conversation_id": appeal["conversation_id"],
                "channel": appeal["channel"],
                "channel_name": appeal["channel_name"],
                "topic": appeal["topic"] or "Без темы",
                "status": CLOSED,
                "started_at": _iso(int(appeal["started_at"])),
                "ended_at": _iso(int(appeal["ended_at"])),
            }
            for appeal in reversed(past)
        ],
    }


def mark_read(conversation_id: int) -> None:
    """Помечает входящие диалога прочитанными — для всех менеджеров сразу."""
    engine = _create_engine()
    try:
        with engine.begin() as connection:
            exists = connection.execute(
                select(conversations.c.id).where(conversations.c.id == conversation_id)
            ).first()
            if exists is None:
                raise ConversationNotFoundError
            connection.execute(
                update(messages)
                .where(messages.c.conversation_id == conversation_id, _unread_filter())
                .values(read_at=clock.now_seconds())
            )
    finally:
        engine.dispose()


def pin(manager_id: int, conversation_id: int) -> str:
    """Закрепляет диалог у менеджера (#12); повторный вызов время не меняет."""
    engine = _create_engine()
    try:
        with immediate_transaction(engine) as connection:
            exists = connection.execute(
                select(conversations.c.id).where(conversations.c.id == conversation_id)
            ).first()
            if exists is None:
                raise ConversationNotFoundError
            existing = connection.execute(
                select(pinned_conversations.c.pinned_at).where(
                    pinned_conversations.c.manager_id == manager_id,
                    pinned_conversations.c.conversation_id == conversation_id,
                )
            ).scalar()
            if existing is not None:
                return _iso(int(existing))
            pinned = connection.execute(
                select(func.count())
                .select_from(pinned_conversations)
                .where(pinned_conversations.c.manager_id == manager_id)
            ).scalar_one()
            if int(pinned) >= PIN_LIMIT:
                raise PinLimitError
            at = clock.now_seconds()
            connection.execute(
                insert(pinned_conversations).values(
                    manager_id=manager_id, conversation_id=conversation_id, pinned_at=at
                )
            )
    finally:
        engine.dispose()
    return _iso(at)


def unpin(manager_id: int, conversation_id: int) -> None:
    """Снимает закрепление; повторный вызов ничего не меняет."""
    engine = _create_engine()
    try:
        with engine.begin() as connection:
            connection.execute(
                pinned_conversations.delete().where(
                    pinned_conversations.c.manager_id == manager_id,
                    pinned_conversations.c.conversation_id == conversation_id,
                )
            )
    finally:
        engine.dispose()


def _load_message(message_id: int) -> RowMapping | None:
    engine = _create_engine()
    try:
        with engine.connect() as connection:
            return (
                connection.execute(
                    select(
                        *messages.c,
                        conversations.c.chat_id,
                        channel_table.c.provider,
                        channel_table.c.token,
                    )
                    .select_from(
                        messages.join(conversations).outerjoin(
                            channel_table,
                            and_(
                                channel_table.c.id == conversations.c.channel_id,
                                channel_table.c.status == channels.CONNECTED,
                            ),
                        )
                    )
                    .where(messages.c.id == message_id)
                )
                .mappings()
                .first()
            )
    finally:
        engine.dispose()


def _send(row: RowMapping) -> int:
    """Отправляет ответ через канал диалога; возвращает message_id или поднимает ошибку."""
    token = row["token"]
    if token is None:
        raise channels.BotUnavailableError
    if row["provider"] == "vk":
        file = (
            (row["file_name"], (attachments_dir() / row["file_path"]).read_bytes())
            if row["file_path"]
            else None
        )
        return vk.send(token, row["chat_id"], row["id"], row["text"] or "", file)
    if row["file_path"] is not None:
        content = (attachments_dir() / row["file_path"]).read_bytes()
        result = channels._call(
            token,
            "sendDocument",
            {"chat_id": row["chat_id"], "caption": row["text"] or ""},
            channels.FILE_TIMEOUT_SECONDS,
            file=("document", str(row["file_name"]), content),
        )
    else:
        result = channels._call(
            token,
            "sendMessage",
            {"chat_id": row["chat_id"], "text": row["text"]},
            channels.REQUEST_TIMEOUT_SECONDS,
        )
    if not isinstance(result, dict) or not isinstance(result.get("message_id"), int):
        raise channels.BotUnavailableError
    return int(result["message_id"])


def _deliver(message_id: int) -> dict[str, object]:
    row = _load_message(message_id)
    assert row is not None
    values: dict[str, Any]
    try:
        values = {"status": DELIVERED, "telegram_message_id": _send(row)}
    except (
        channels.BotUnavailableError,
        channels.TelegramConflictError,
        channels.InvalidTokenError,
        OSError,
    ):
        values = {"status": FAILED}
    engine = _create_engine()
    try:
        with engine.begin() as connection:
            saved = (
                connection.execute(
                    select(*messages.c, managers.c.name.label("manager_name"))
                    .select_from(
                        messages.outerjoin(managers, messages.c.manager_id == managers.c.id)
                    )
                    .where(messages.c.id == message_id)
                )
                .mappings()
                .one()
            )
            updated = (
                connection.execute(
                    update(messages)
                    .where(messages.c.id == message_id)
                    .values(**values)
                    .returning(*messages.c)
                )
                .mappings()
                .one()
            )
            return _message_payload({**updated, "author": saved["manager_name"]})
    finally:
        engine.dispose()


def reply(
    conversation_id: int,
    text: str,
    manager_id: int,
    file: tuple[str, bytes] | None = None,
) -> dict[str, object]:
    """Сохраняет ответ с автором и сразу отправляет его."""
    file_path = _save_file(file[1]) if file else None
    now = clock.now_seconds()
    engine = _create_engine()
    try:
        with immediate_transaction(engine) as connection:
            if not connection.scalar(
                update(conversations)
                .where(conversations.c.id == conversation_id)
                .values(last_message_at=func.max(conversations.c.last_message_at, now))
                .returning(conversations.c.id)
            ):
                raise ConversationNotFoundError
            message_id = connection.execute(
                insert(messages)
                .values(
                    conversation_id=conversation_id,
                    direction=OUT,
                    manager_id=manager_id,
                    kind="document" if file else "text",
                    text=text or None,
                    file_name=file[0] if file else None,
                    file_size=len(file[1]) if file else None,
                    file_path=file_path,
                    status=SENDING,
                    created_at=now,
                )
                .returning(messages.c.id)
            ).scalar_one()
    except ConversationNotFoundError:
        if file_path:
            (attachments_dir() / file_path).unlink(missing_ok=True)
        raise
    finally:
        engine.dispose()
    return _deliver(int(message_id))


def retry(message_id: int) -> dict[str, object]:
    """Повторно отправляет недоставленный ответ; двойной повтор отсекает блокировка."""
    engine = _create_engine()
    try:
        with immediate_transaction(engine) as connection:
            claimed = connection.execute(
                update(messages)
                .where(
                    messages.c.id == message_id,
                    messages.c.direction == OUT,
                    messages.c.status == FAILED,
                )
                .values(status=SENDING)
            ).rowcount
    finally:
        engine.dispose()
    if claimed != 1:
        raise NotRetryableError
    return _deliver(message_id)


def attachment(message_id: int) -> tuple[Path, str, str] | None:
    """Путь, имя и тип сохранённого файла сообщения."""
    engine = _create_engine()
    try:
        with engine.connect() as connection:
            row = connection.execute(
                select(messages.c.file_path, messages.c.file_name, messages.c.kind).where(
                    messages.c.id == message_id
                )
            ).first()
    finally:
        engine.dispose()
    if row is None or row.file_path is None or row.file_name is None:
        return None
    return attachments_dir() / str(row.file_path), str(row.file_name), str(row.kind)


def get_preferences(manager_id: int) -> dict[str, object]:
    """Сортировка и сохранённые наборы фильтров менеджера (#7)."""
    engine = _create_engine()
    try:
        with engine.connect() as connection:
            sort = connection.execute(
                select(inbox_preferences.c.sort).where(inbox_preferences.c.manager_id == manager_id)
            ).scalar()
            rows = connection.execute(
                select(saved_filters.c.id, saved_filters.c.name, saved_filters.c.filters)
                .where(saved_filters.c.manager_id == manager_id)
                .order_by(saved_filters.c.id)
            ).all()
    finally:
        engine.dispose()
    return {
        "sort": sort or SORTS[0],
        "saved_filters": [
            {"id": row_id, "name": name, "filters": json.loads(filters)}
            for row_id, name, filters in rows
        ],
    }


def set_sort(manager_id: int, sort: str) -> None:
    engine = _create_engine()
    try:
        with engine.begin() as connection:
            connection.execute(
                insert(inbox_preferences)
                .values(manager_id=manager_id, sort=sort)
                .on_conflict_do_update(
                    index_elements=[inbox_preferences.c.manager_id], set_={"sort": sort}
                )
            )
    finally:
        engine.dispose()


def save_filter(manager_id: int, name: str, filters: dict[str, object]) -> None:
    """Сохраняет набор фильтров; то же название перезаписывает набор."""
    encoded = json.dumps(filters, ensure_ascii=False)
    engine = _create_engine()
    try:
        with engine.begin() as connection:
            connection.execute(
                insert(saved_filters)
                .values(
                    manager_id=manager_id,
                    name=name,
                    filters=encoded,
                    created_at=clock.now_seconds(),
                )
                .on_conflict_do_update(
                    index_elements=[saved_filters.c.manager_id, saved_filters.c.name],
                    set_={"filters": encoded},
                )
            )
    finally:
        engine.dispose()


def delete_filter(manager_id: int, filter_id: int) -> None:
    engine = _create_engine()
    try:
        with engine.begin() as connection:
            connection.execute(
                saved_filters.delete().where(
                    saved_filters.c.id == filter_id, saved_filters.c.manager_id == manager_id
                )
            )
    finally:
        engine.dispose()
