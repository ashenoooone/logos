"""Схема SQLite, доступ к ней и проверки готовности.

Здесь описаны Core-таблицы, создание первого администратора, проверка
мигрированной схемы и общий помощник пишущей транзакции.
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

from sqlalchemy import (
    URL,
    CheckConstraint,
    Column,
    ForeignKey,
    Index,
    Integer,
    MetaData,
    String,
    Table,
    UniqueConstraint,
    create_engine,
    event,
    insert,
    inspect,
    select,
    text,
)
from sqlalchemy.engine import Connection, Engine
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.pool import NullPool

from logos_backend.config import get_database_path

ADMINISTRATORS_TABLE = "administrators"
ADMINISTRATORS_COLUMNS = frozenset({"id", "login", "password_hash"})

MANAGERS_TABLE = "managers"
# Историческая колонка managers.password_hash теперь служит только признаком активации:
# NULL — ожидает приглашение, непустое значение — активен. Пароль менеджеру не задаётся.
MANAGER_ACTIVATED = "activated"
SESSIONS_TABLE = "sessions"
ONE_TIME_LINKS_TABLE = "one_time_links"
LOGIN_ATTEMPTS_TABLE = "login_attempts"
PASSWORD_RESET_REQUESTS_TABLE = "password_reset_requests"
EMAIL_CHANGES_TABLE = "email_changes"
CHANNELS_TABLE = "channels"
CONVERSATIONS_TABLE = "conversations"
MESSAGES_TABLE = "messages"
MANAGER_OTP_CODES_TABLE = "manager_otp_codes"
MANAGER_OTP_REQUESTS_TABLE = "manager_otp_requests"
TAGS_TABLE = "tags"
CONVERSATION_TAGS_TABLE = "conversation_tags"
INBOX_PREFERENCES_TABLE = "inbox_preferences"
SAVED_FILTERS_TABLE = "saved_filters"
PINNED_CONVERSATIONS_TABLE = "pinned_conversations"
REPLY_TEMPLATES_TABLE = "reply_templates"
CLIENT_NOTES_TABLE = "client_notes"
CONVERSATION_COMMENTS_TABLE = "conversation_comments"
CONVERSATION_TRANSFERS_TABLE = "conversation_transfers"
AUDIT_EVENTS_TABLE = "audit_events"

REQUIRED_TABLES = frozenset(
    {
        CONVERSATIONS_TABLE,
        MESSAGES_TABLE,
        CONVERSATION_TRANSFERS_TABLE,
        AUDIT_EVENTS_TABLE,
        ADMINISTRATORS_TABLE,
        MANAGERS_TABLE,
        SESSIONS_TABLE,
        ONE_TIME_LINKS_TABLE,
        LOGIN_ATTEMPTS_TABLE,
        PASSWORD_RESET_REQUESTS_TABLE,
        EMAIL_CHANGES_TABLE,
        CHANNELS_TABLE,
        TAGS_TABLE,
        CONVERSATION_TAGS_TABLE,
        INBOX_PREFERENCES_TABLE,
        SAVED_FILTERS_TABLE,
        MANAGER_OTP_CODES_TABLE,
        MANAGER_OTP_REQUESTS_TABLE,
        REPLY_TEMPLATES_TABLE,
        PINNED_CONVERSATIONS_TABLE,
        CLIENT_NOTES_TABLE,
        CONVERSATION_COMMENTS_TABLE,
    }
)

metadata = MetaData()

administrators = Table(
    ADMINISTRATORS_TABLE,
    metadata,
    Column("id", Integer, primary_key=True),
    Column("login", String, nullable=False),
    Column("password_hash", String, nullable=False),
)

managers = Table(
    MANAGERS_TABLE,
    metadata,
    Column("id", Integer, primary_key=True),
    Column("name", String, nullable=False),
    Column("email", String, nullable=False),
    Column("email_normalized", String, nullable=False, unique=True),
    Column("password_hash", String, nullable=True),
    Column("on_shift", Integer, nullable=False, server_default="1"),
    Column("created_at", Integer, nullable=False),
    CheckConstraint("length(trim(name)) > 0", name="ck_managers_name_not_blank"),
    CheckConstraint("length(trim(email)) > 0", name="ck_managers_email_not_blank"),
)

login_attempts = Table(
    LOGIN_ATTEMPTS_TABLE,
    metadata,
    Column("scope", String, primary_key=True),
    Column("identifier", String, primary_key=True),
    Column("failed_count", Integer, nullable=False),
    Column("locked_until", Integer, nullable=True),
    Column("updated_at", Integer, nullable=False),
    CheckConstraint(
        "scope IN ('administrator', 'manager')",
        name="ck_login_attempts_scope",
    ),
    CheckConstraint("failed_count >= 0", name="ck_login_attempts_count"),
)

manager_otp_codes = Table(
    MANAGER_OTP_CODES_TABLE,
    metadata,
    Column(
        "manager_id", Integer, ForeignKey("managers.id", ondelete="CASCADE"), primary_key=True
    ),
    Column("code_hash", String, nullable=False),
    Column("created_at", Integer, nullable=False),
    Column("expires_at", Integer, nullable=False),
    Column("attempts", Integer, nullable=False, default=0),
    Column("last_requested_at", Integer, nullable=False),
    CheckConstraint("attempts >= 0 AND attempts <= 5", name="ck_manager_otp_attempts"),
    CheckConstraint("expires_at > created_at", name="ck_manager_otp_expiry"),
)

manager_otp_requests = Table(
    MANAGER_OTP_REQUESTS_TABLE,
    metadata,
    Column("email_normalized", String, primary_key=True),
    Column("requested_at", Integer, nullable=False),
)

sessions = Table(
    SESSIONS_TABLE,
    metadata,
    Column("id", Integer, primary_key=True),
    Column("token_hash", String, nullable=False, unique=True),
    Column(
        "administrator_id",
        Integer,
        ForeignKey("administrators.id", ondelete="CASCADE"),
        nullable=True,
    ),
    Column(
        "manager_id",
        Integer,
        ForeignKey("managers.id", ondelete="CASCADE"),
        nullable=True,
    ),
    Column("created_at", Integer, nullable=False),
    Column("expires_at", Integer, nullable=False),
    CheckConstraint(
        "(administrator_id IS NOT NULL AND manager_id IS NULL) "
        "OR (administrator_id IS NULL AND manager_id IS NOT NULL)",
        name="ck_sessions_single_owner",
    ),
    CheckConstraint("expires_at > created_at", name="ck_sessions_expiry"),
)

one_time_links = Table(
    ONE_TIME_LINKS_TABLE,
    metadata,
    Column("id", Integer, primary_key=True),
    Column("token_hash", String, nullable=False, unique=True),
    Column(
        "manager_id",
        Integer,
        ForeignKey("managers.id", ondelete="CASCADE"),
        nullable=False,
    ),
    Column("purpose", String, nullable=False),
    Column("created_at", Integer, nullable=False),
    Column("expires_at", Integer, nullable=False),
    Column("consumed_at", Integer, nullable=True),
    Column("revoked_at", Integer, nullable=True),
    CheckConstraint(
        "purpose IN ('invitation', 'password_reset')",
        name="ck_one_time_links_purpose",
    ),
    CheckConstraint("expires_at > created_at", name="ck_one_time_links_expiry"),
)

password_reset_requests = Table(
    PASSWORD_RESET_REQUESTS_TABLE,
    metadata,
    Column("email_normalized", String, primary_key=True),
    Column("requested_at", Integer, nullable=False),
)

# Одна неподтверждённая смена email на менеджера; подтверждение удаляет строку.
email_changes = Table(
    EMAIL_CHANGES_TABLE,
    metadata,
    Column("id", Integer, primary_key=True),
    Column(
        "manager_id",
        Integer,
        ForeignKey("managers.id", ondelete="CASCADE"),
        nullable=False,
        unique=True,
    ),
    Column("token_hash", String, nullable=False, unique=True),
    Column("new_email", String, nullable=False),
    Column("new_email_normalized", String, nullable=False),
    Column("created_at", Integer, nullable=False),
    Column("expires_at", Integer, nullable=False),
    CheckConstraint("expires_at > created_at", name="ck_email_changes_expiry"),
)

# Отключение очищает токен, сохраняя привязку переписки.
channels = Table(
    CHANNELS_TABLE,
    metadata,
    Column("id", Integer, primary_key=True),
    Column("name", String, nullable=False),
    Column("bot_username", String, nullable=False),
    Column("token", String, nullable=True),
    Column("status", String, nullable=False),
    Column("error", String, nullable=True),
    Column("update_offset", Integer, nullable=False),
    Column("connected_at", Integer, nullable=False),
    Column("updated_at", Integer, nullable=False),
    Column("provider", String, nullable=False, server_default="telegram"),
    Column("external_id", Integer),
    UniqueConstraint("provider", "external_id", name="uq_channel_identity"),
    CheckConstraint(
        "status IN ('connected', 'error', 'disconnected')", name="ck_channels_status"
    ),
)

# Диалог = личный чат клиента с конкретным ботом.
conversations = Table(
    CONVERSATIONS_TABLE,
    metadata,
    Column("id", Integer, primary_key=True),
    Column("chat_id", Integer, nullable=False),
    Column("channel_id", Integer, ForeignKey("channels.id")),
    UniqueConstraint("channel_id", "chat_id", name="uq_channel_chat"),
    Column("name", String, nullable=False),
    Column(
        "assignee_manager_id",
        Integer,
        ForeignKey("managers.id", ondelete="SET NULL"),
        nullable=True,
    ),
    # Канал диалога и ключ клиента для общего таймлайна обращений (#13).
    # Клиент по имени: объединение одного человека между каналами не определено.
    Column("channel", String, nullable=False, server_default="telegram"),
    Column("client_key", String, nullable=False, server_default=""),
    Column("created_at", Integer, nullable=False),
    Column("last_message_at", Integer, nullable=False),
)

Index("ix_conversations_client_key", conversations.c.client_key)

# Передача обращения (#16): текущая запись решает статус диалога —
# «Ожидает принятия» (pending), «Принято» (accepted) или «Возвращено» (returned).
conversation_transfers = Table(
    CONVERSATION_TRANSFERS_TABLE,
    metadata,
    Column("id", Integer, primary_key=True),
    Column(
        "conversation_id",
        Integer,
        ForeignKey("conversations.id", ondelete="CASCADE"),
        nullable=False,
    ),
    Column(
        "from_manager_id",
        Integer,
        ForeignKey("managers.id", ondelete="SET NULL"),
        nullable=True,
    ),
    Column("to_manager_id", Integer, ForeignKey("managers.id"), nullable=False),
    Column("comment", String, nullable=False),
    Column("status", String, nullable=False),
    Column("created_at", Integer, nullable=False),
    Column("resolved_at", Integer, nullable=True),
    CheckConstraint(
        "status IN ('pending', 'accepted', 'returned')", name="ck_transfers_status"
    ),
    CheckConstraint("length(trim(comment)) > 0", name="ck_transfers_comment"),
)

Index(
    "ix_conversation_transfers_conversation",
    conversation_transfers.c.conversation_id,
    conversation_transfers.c.id,
)

# Входящие (direction='in') прочитаны, когда read_at задан; у исходящих — status.
messages = Table(
    MESSAGES_TABLE,
    metadata,
    Column("id", Integer, primary_key=True),
    Column(
        "conversation_id",
        Integer,
        ForeignKey("conversations.id", ondelete="CASCADE"),
        nullable=False,
    ),
    Column("telegram_message_id", Integer, nullable=True),
    Column("direction", String, nullable=False),
    Column("manager_id", Integer, ForeignKey("managers.id", ondelete="SET NULL"), nullable=True),
    Column("kind", String, nullable=False),
    Column("text", String, nullable=True),
    Column("file_name", String, nullable=True),
    Column("file_size", Integer, nullable=True),
    Column("file_path", String, nullable=True),
    Column("status", String, nullable=True),
    Column("created_at", Integer, nullable=False),
    Column("read_at", Integer, nullable=True),
)

# Тег (#8): имя уникально без учёта регистра; manager_id NULL — стандартный тег.
tags = Table(
    TAGS_TABLE,
    metadata,
    Column("id", Integer, primary_key=True),
    Column("name", String, nullable=False),
    Column("name_normalized", String, nullable=False, unique=True),
    Column("manager_id", Integer, ForeignKey("managers.id", ondelete="CASCADE"), nullable=True),
    Column("created_at", Integer, nullable=False),
)

# Шаблон ответа (#11): общий на компанию; менеджер меняет и удаляет только свои.
reply_templates = Table(
    REPLY_TEMPLATES_TABLE,
    metadata,
    Column("id", Integer, primary_key=True),
    Column("name", String, nullable=False),
    Column("text", String, nullable=False),
    Column(
        "manager_id",
        Integer,
        ForeignKey("managers.id", ondelete="CASCADE"),
        nullable=False,
    ),
    Column("created_at", Integer, nullable=False),
)

conversation_tags = Table(
    CONVERSATION_TAGS_TABLE,
    metadata,
    Column(
        "conversation_id",
        Integer,
        ForeignKey("conversations.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    Column("tag_id", Integer, ForeignKey("tags.id", ondelete="CASCADE"), primary_key=True),
)

# Сортировка «Входящих» и сохранённые наборы фильтров — свои у каждого менеджера (#7).
inbox_preferences = Table(
    INBOX_PREFERENCES_TABLE,
    metadata,
    Column(
        "manager_id", Integer, ForeignKey("managers.id", ondelete="CASCADE"), primary_key=True
    ),
    Column("sort", String, nullable=False),
)

saved_filters = Table(
    SAVED_FILTERS_TABLE,
    metadata,
    Column("id", Integer, primary_key=True),
    Column("manager_id", Integer, ForeignKey("managers.id", ondelete="CASCADE"), nullable=False),
    Column("name", String, nullable=False),
    Column("filters", String, nullable=False),
    Column("created_at", Integer, nullable=False),
    UniqueConstraint("manager_id", "name", name="uq_saved_filters_name"),
)

# Закреплённые диалоги (#12): свои у каждого менеджера, не больше PIN_LIMIT в inbox.
pinned_conversations = Table(
    PINNED_CONVERSATIONS_TABLE,
    metadata,
    Column(
        "manager_id", Integer, ForeignKey("managers.id", ondelete="CASCADE"), primary_key=True
    ),
    Column(
        "conversation_id",
        Integer,
        ForeignKey("conversations.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    Column("pinned_at", Integer, nullable=False),
)

Index(
    "ix_pinned_conversations_conversation",
    pinned_conversations.c.conversation_id,
)

# Заметки о клиентах (#14): автор — менеджер; видимость team/private.
client_notes = Table(
    CLIENT_NOTES_TABLE,
    metadata,
    Column("id", Integer, primary_key=True),
    Column(
        "conversation_id",
        Integer,
        ForeignKey("conversations.id", ondelete="CASCADE"),
        nullable=False,
    ),
    Column("manager_id", Integer, ForeignKey("managers.id", ondelete="SET NULL"), nullable=True),
    Column("text", String, nullable=False),
    Column("visibility", String, nullable=False),
    Column("version", Integer, nullable=False),
    Column("created_at", Integer, nullable=False),
    Column("updated_at", Integer, nullable=False),
    CheckConstraint("length(trim(text)) > 0", name="ck_client_notes_text_not_blank"),
    CheckConstraint("visibility IN ('team', 'private')", name="ck_client_notes_visibility"),
    CheckConstraint("version >= 1", name="ck_client_notes_version"),
)

Index("ix_client_notes_conversation", client_notes.c.conversation_id)

# Внутренние комментарии команды (#15). Отдельная от messages таблица: не уходят
# клиенту, не попадают в счётчики и выгрузку переписки. ``mentions`` — JSON
# [{"id","name"}] с именем на момент отправки: удалённого коллегу показываем
# как «пользователь не найден».
conversation_comments = Table(
    CONVERSATION_COMMENTS_TABLE,
    metadata,
    Column("id", Integer, primary_key=True),
    Column(
        "conversation_id",
        Integer,
        ForeignKey("conversations.id", ondelete="CASCADE"),
        nullable=False,
    ),
    Column("manager_id", Integer, ForeignKey("managers.id", ondelete="SET NULL"), nullable=True),
    Column("text", String, nullable=False),
    Column("mentions", String, nullable=False),
    Column("created_at", Integer, nullable=False),
    CheckConstraint(
        "length(trim(text)) > 0", name="ck_conversation_comments_text_not_blank"
    ),
)

Index(
    "ix_conversation_comments_conversation",
    conversation_comments.c.conversation_id,
)

# Журнал действий (#18): снимок имени и IP на момент события. Внешних ключей
# нет — запись переживает переименование и удаление сотрудника.
audit_events = Table(
    AUDIT_EVENTS_TABLE,
    metadata,
    Column("id", Integer, primary_key=True),
    Column("occurred_at", Integer, nullable=False),
    Column("actor_kind", String, nullable=False),
    Column("actor_id", Integer, nullable=False),
    Column("actor_name", String, nullable=False),
    Column("action", String, nullable=False),
    Column("description", String, nullable=False),
    Column("ip", String, nullable=False),
    CheckConstraint(
        "actor_kind IN ('administrator', 'manager')", name="ck_audit_events_actor_kind"
    ),
)

Index("ix_audit_events_occurred", audit_events.c.occurred_at)

Index(
    "uq_one_time_links_active",
    one_time_links.c.manager_id,
    one_time_links.c.purpose,
    unique=True,
    sqlite_where=text("consumed_at IS NULL AND revoked_at IS NULL"),
)


class DatabaseNotReadyError(Exception):
    """База данных недоступна или её схема не мигрирована."""


class AlreadyInitializedError(Exception):
    """Первый администратор уже существует."""


class StorageError(Exception):
    """Администратора не удалось сохранить по причине, отличной от указанных выше."""


def database_url() -> URL:
    """Строит URL SQLite с безопасным экранированием настроенного пути к файлу."""
    return URL.create("sqlite", database=str(get_database_path().absolute()))


def _enable_foreign_keys(dbapi_connection: Any, connection_record: Any) -> None:
    cursor = dbapi_connection.cursor()
    try:
        cursor.execute("PRAGMA foreign_keys=ON")
    finally:
        cursor.close()


def _create_engine() -> Engine:
    engine = create_engine(
        database_url(),
        poolclass=NullPool,
        connect_args={"timeout": 30},
    )
    event.listen(engine, "connect", _enable_foreign_keys)
    return engine


@contextmanager
def immediate_transaction(engine: Engine) -> Iterator[Connection]:
    """Пишущая транзакция SQLite с блокировкой записи до чтения.

    ``BEGIN IMMEDIATE`` берёт блокировку записи сразу, поэтому другой писатель
    не сможет зафиксировать изменение между проверкой прочитанной строки и
    записью решения. Нужна там, где проверка и запись обязаны быть атомарны.
    Исключение внутри блока откатывает транзакцию.
    """
    connection = engine.connect()
    try:
        connection.exec_driver_sql("BEGIN IMMEDIATE")
        try:
            yield connection
        except BaseException:
            connection.rollback()
            raise
        else:
            connection.commit()
    finally:
        connection.close()


def _schema_ready(connection: Connection) -> bool:
    inspector = inspect(connection)
    table_names = set(inspector.get_table_names())
    if not table_names.issuperset(REQUIRED_TABLES):
        return False
    columns = {column["name"] for column in inspector.get_columns(ADMINISTRATORS_TABLE)}
    return columns >= ADMINISTRATORS_COLUMNS


def is_database_ready() -> bool:
    """Возвращает, существует ли требуемая сервису мигрированная схема."""
    engine = _create_engine()
    try:
        with engine.connect() as connection:
            return _schema_ready(connection)
    except (SQLAlchemyError, OSError):
        return False
    finally:
        engine.dispose()


def create_first_admin(login: str, password_hash: str) -> None:
    """Сохраняет единственного первого администратора или завершается ошибкой, не меняя данные."""
    engine = _create_engine()
    try:
        try:
            with engine.connect() as connection:
                ready = _schema_ready(connection)
        except (SQLAlchemyError, OSError) as exc:
            raise DatabaseNotReadyError("Database is not ready. Apply migrations first.") from exc

        if not ready:
            raise DatabaseNotReadyError("Database is not ready. Apply migrations first.")

        try:
            with engine.begin() as connection:
                connection.execute(
                    insert(administrators).values(id=1, login=login, password_hash=password_hash)
                )
        except IntegrityError as exc:
            if _administrator_exists(engine):
                raise AlreadyInitializedError("The first administrator already exists.") from exc
            raise StorageError("Could not store the administrator.") from exc
        except SQLAlchemyError as exc:
            raise StorageError("Could not store the administrator.") from exc
    finally:
        engine.dispose()


def _administrator_exists(engine: Engine) -> bool:
    try:
        with engine.connect() as connection:
            return connection.execute(select(administrators.c.id)).first() is not None
    except SQLAlchemyError:
        return False
