"""Подключение и независимый опрос каналов Telegram и ВК."""

from __future__ import annotations

import json
import logging
import os
import re
import threading
import uuid
from dataclasses import dataclass
from typing import Any
from urllib.error import HTTPError
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen

import urllib3
from sqlalchemy import select, update
from sqlalchemy.dialects.sqlite import insert
from urllib3.contrib.socks import SOCKSProxyManager

from logos_backend import clock, vk
from logos_backend.db import _create_engine, channels, immediate_transaction

logger = logging.getLogger(__name__)

API_BASE = "https://api.telegram.org"
# Формат токена BotFather: «<id бота>:<секрет>». Проверка до запроса не даёт
# подставить в URL Bot API произвольный путь.
TOKEN_PATTERN = re.compile(r"\d{1,20}:[A-Za-z0-9_-]{20,100}")
DEFAULT_NAME = "Telegram"
POLL_TIMEOUT_SECONDS = 25
REQUEST_TIMEOUT_SECONDS = 10
FILE_TIMEOUT_SECONDS = 60
IDLE_SECONDS = 2.0
RETRY_SECONDS = 5.0

CONNECTED = "connected"
ERROR = "error"
DISCONNECTED = "disconnected"

ERROR_TOKEN_INVALID = "token_invalid"
ERROR_CONFLICT = "conflict"


class InvalidTokenError(Exception):
    """Токен не похож на токен бота или отклонён Bot API."""


class LongPollAccessError(InvalidTokenError):
    """Ключ сообщества не даёт доступа к Long Poll."""


class TelegramConflictError(Exception):
    """Обновления бота уже забирает другое приложение (HTTP 409)."""


class BotUnavailableError(Exception):
    """Bot API недоступен или ответил неожиданно."""


class AlreadyConnectedError(Exception):
    """Канал уже подключён; сначала его нужно отключить."""


class ChannelNotFoundError(Exception):
    """Канал ещё ни разу не подключали."""


@dataclass(frozen=True)
class Channel:
    id: int
    provider: str
    can_reconnect: bool
    name: str
    bot_username: str
    status: str
    error: str | None
    updated_at: int


def _multipart(params: dict[str, Any], file: tuple[str, str, bytes]) -> tuple[bytes, str]:
    """Тело multipart/form-data: поля ``params`` и один файл ``(поле, имя, данные)``."""
    boundary = uuid.uuid4().hex
    field, name, content = file
    safe_name = re.sub(r'["\\\r\n]', "_", name)
    parts = [
        f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"\r\n\r\n{value}\r\n'.encode()
        for key, value in params.items()
    ]
    parts.append(
        f'--{boundary}\r\nContent-Disposition: form-data; name="{field}"; '
        f'filename="{safe_name}"\r\nContent-Type: application/octet-stream\r\n\r\n'.encode()
        + content
        + b"\r\n"
    )
    parts.append(f"--{boundary}--\r\n".encode())
    return b"".join(parts), f"multipart/form-data; boundary={boundary}"


def _telegram_request(
    url: str,
    timeout: float,
    data: bytes | None = None,
    content_type: str | None = None,
    *,
    limit: int | None = None,
) -> bytes:
    headers = {"Content-Type": content_type} if content_type else {}
    proxy = os.getenv("LOGOS_TELEGRAM_PROXY")
    try:
        if not proxy:
            with urlopen(Request(url, data=data, headers=headers), timeout=timeout) as response:
                content: bytes = response.read(limit)
                return content

        parsed = urllib3.util.parse_url(proxy)
        if parsed.scheme != "socks5h" or not parsed.host or not parsed.port:
            raise ValueError
        with SOCKSProxyManager(proxy) as client, client.request(
            "POST" if data is not None else "GET",
            url,
            body=data,
            headers=headers,
            timeout=timeout,
            retries=False,
            redirect=False,
            preload_content=False,
        ) as response:
            if response.status == 200:
                return response.read(limit)
            status = response.status
    except HTTPError as exc:
        status = exc.code
    except (urllib3.exceptions.HTTPError, OSError, ValueError) as exc:
        # URL запроса и прокси могут содержать секреты.
        logger.warning("Telegram: %s", type(exc).__name__)
        raise BotUnavailableError from None

    if data is not None:
        if status in (401, 404):
            raise InvalidTokenError
        if status == 409:
            raise TelegramConflictError
    logger.warning("Telegram: HTTP %s", status)
    raise BotUnavailableError


def _call(
    token: str,
    method: str,
    params: dict[str, Any],
    timeout: float,
    file: tuple[str, str, bytes] | None = None,
) -> Any:
    """Вызывает метод Bot API; ``file`` отправляется multipart-запросом.

    Исключения поднимаются ``from None``: исходная ошибка urllib содержит URL с
    токеном и не должна попасть в трассировку или лог.
    """
    if not TOKEN_PATTERN.fullmatch(token):
        raise InvalidTokenError
    if file is None:
        data = urlencode(params).encode()
        content_type = "application/x-www-form-urlencoded"
    else:
        data, content_type = _multipart(params, file)
    url = f"{API_BASE}/bot{token}/{method}"
    try:
        body = json.loads(_telegram_request(url, timeout, data, content_type))
    except ValueError:
        raise BotUnavailableError from None
    if not isinstance(body, dict) or body.get("ok") is not True:
        raise BotUnavailableError
    return body.get("result")


def download_file(token: str, file_id: str, max_bytes: int) -> bytes | None:
    """Скачивает файл через ``getFile``; ``None``, если он больше ``max_bytes``."""
    info = _call(token, "getFile", {"file_id": file_id}, REQUEST_TIMEOUT_SECONDS)
    if not isinstance(info, dict) or not isinstance(info.get("file_path"), str):
        raise BotUnavailableError
    if int(info.get("file_size") or 0) > max_bytes:
        return None
    url = f"{API_BASE}/file/bot{token}/{quote(info['file_path'])}"
    content = _telegram_request(url, FILE_TIMEOUT_SECONDS, limit=max_bytes + 1)
    return None if len(content) > max_bytes else content


def check_token(token: str) -> str:
    """Проверяет токен через ``getMe`` и возвращает имя бота без ``@``."""
    result = _call(token.strip(), "getMe", {}, REQUEST_TIMEOUT_SECONDS)
    if not isinstance(result, dict) or not isinstance(result.get("username"), str):
        raise BotUnavailableError
    return str(result["username"])


def _row_to_channel(row: Any) -> Channel:
    return Channel(
        id=row["id"],
        provider=row["provider"],
        can_reconnect=row["external_id"] is not None,
        name=str(row["name"]),
        bot_username=str(row["bot_username"]),
        status=str(row["status"]),
        error=row["error"],
        updated_at=int(row["updated_at"]),
    )


def list_channels() -> list[Channel]:
    engine = _create_engine()
    try:
        with engine.connect() as connection:
            rows = connection.execute(select(channels).order_by(channels.c.id)).mappings()
            return [_row_to_channel(row) for row in rows]
    finally:
        engine.dispose()


class WrongChannelError(Exception):
    """Токен принадлежит другому каналу."""


_connect_lock = threading.Lock()


def connect(
    token: str, name: str, provider: str = "telegram", channel_id: int | None = None
) -> Channel:
    token = token.strip()
    if provider == "vk":
        external_id, username, offset = vk.check_token(token)
    else:
        username = check_token(token)
        external_id = int(token.split(":")[0])
        if not 0 < external_id < 2**63:
            raise InvalidTokenError
        offset = 0

    engine = _create_engine()
    try:
        with _connect_lock:
            with engine.connect() as connection:
                existing = (
                    connection.execute(
                        select(channels).where(
                            channels.c.provider == provider, channels.c.external_id == external_id
                        )
                    )
                    .mappings()
                    .first()
                )
            if channel_id is not None and (not existing or existing["id"] != channel_id):
                raise WrongChannelError
            if existing and existing["status"] == CONNECTED:
                raise AlreadyConnectedError
            if provider == "telegram":
                _call(
                    token,
                    "deleteWebhook",
                    {"drop_pending_updates": "true"},
                    REQUEST_TIMEOUT_SECONDS,
                )
            now = clock.now_seconds()
            values = dict(
                name=name.strip() or username,
                bot_username=username,
                token=token,
                status=CONNECTED,
                error=None,
                update_offset=offset,
                connected_at=max(now, existing["connected_at"] + 1) if existing else now,
                updated_at=now,
            )
            with engine.begin() as connection:
                row = (
                    connection.execute(
                        insert(channels)
                        .values(provider=provider, external_id=external_id, **values)
                        .on_conflict_do_update(
                            index_elements=[channels.c.provider, channels.c.external_id],
                            set_=values,
                        )
                        .returning(*channels.c)
                    )
                    .mappings()
                    .one()
                )
                return _row_to_channel(row)
    finally:
        engine.dispose()


def disconnect(channel_id: int | None) -> Channel:
    engine = _create_engine()
    try:
        with immediate_transaction(engine) as connection:
            if channel_id is None:
                ids = (
                    connection.execute(
                        select(channels.c.id).where(channels.c.provider == "telegram")
                    )
                    .scalars()
                    .all()
                )
                if len(ids) != 1:
                    raise ChannelNotFoundError
                channel_id = ids[0]
            row = (
                connection.execute(
                    update(channels)
                    .where(channels.c.id == channel_id)
                    .values(
                        status=DISCONNECTED, token=None, error=None, updated_at=clock.now_seconds()
                    )
                    .returning(*channels.c)
                )
                .mappings()
                .first()
            )
            if row is None:
                raise ChannelNotFoundError
            return _row_to_channel(row)
    finally:
        engine.dispose()


def poll_once(channel_id: int = 1) -> bool:
    from logos_backend import inbox

    engine = _create_engine()
    try:
        active = select(channels).where(channels.c.id == channel_id, channels.c.status == CONNECTED)
        with engine.connect() as connection:
            row = connection.execute(active).mappings().first()
        if not row or not row["token"]:
            return False
        token, offset = row["token"], row["update_offset"]
        values: dict[str, Any]
        try:
            if row["provider"] == "vk":
                updates, offset = vk.poll(token, row["external_id"], offset)
            else:
                updates = _call(
                    token,
                    "getUpdates",
                    {"offset": offset, "timeout": POLL_TIMEOUT_SECONDS},
                    POLL_TIMEOUT_SECONDS + REQUEST_TIMEOUT_SECONDS,
                )
                if updates:
                    offset = max(item["update_id"] for item in updates) + 1
            for item in updates:
                inbox.store_update(row, item)
            if offset == row["update_offset"]:
                return True
            values = {"update_offset": offset}
        except (InvalidTokenError, TelegramConflictError) as exc:
            code = ERROR_TOKEN_INVALID if isinstance(exc, InvalidTokenError) else ERROR_CONFLICT
            values = {"status": ERROR, "error": code, "updated_at": clock.now_seconds()}
        with engine.begin() as connection:
            connection.execute(
                update(channels)
                .where(
                    channels.c.id == channel_id,
                    channels.c.status == CONNECTED,
                    channels.c.connected_at == row["connected_at"],
                )
                .values(**values)
            )
        return True
    finally:
        engine.dispose()


def _poll_channel(stop: threading.Event, channel_id: int) -> None:
    while not stop.is_set():
        try:
            if not poll_once(channel_id):
                return
        except Exception:
            logger.warning("Polling failed for channel %s, retrying", channel_id)
            stop.wait(RETRY_SECONDS)


def run_poller(stop: threading.Event) -> None:
    workers: dict[int, threading.Thread] = {}
    while not stop.is_set():
        try:
            workers = {key: worker for key, worker in workers.items() if worker.is_alive()}
            for channel in list_channels():
                if channel.status == CONNECTED and channel.id not in workers:
                    worker = threading.Thread(
                        target=_poll_channel, args=(stop, channel.id), daemon=True
                    )
                    worker.start()
                    workers[channel.id] = worker
        except Exception:
            logger.warning("Could not start channel polling")
        stop.wait(IDLE_SECONDS)
