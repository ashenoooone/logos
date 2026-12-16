"""Раздел «Каналы» администратора: Telegram и ВК (#5)."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from logos_backend import auth, channels, vk
from logos_backend.web_auth import require_administrator, require_csrf

MAX_TOKEN_LENGTH = 512
MAX_CHANNEL_NAME_LENGTH = 200

router = APIRouter()


class TokenRequest(BaseModel):
    token: str = Field(max_length=MAX_TOKEN_LENGTH)


class ConnectRequest(TokenRequest):
    channel_id: int | None = None
    name: str = Field(default="", max_length=MAX_CHANNEL_NAME_LENGTH)


def _json(content: dict[str, object], status_code: int = 200) -> JSONResponse:
    return JSONResponse(
        status_code=status_code, content=content, headers={"Cache-Control": "no-store"}
    )


def _channel_payload(channel: channels.Channel | None) -> dict[str, object]:
    """Состояние канала без токена; «ни разу не подключали» = ``disconnected``."""
    if channel is None:
        return {
            "provider": "telegram",
            "name": None,
            "bot_username": None,
            "status": channels.DISCONNECTED,
            "error": None,
            "updated_at": None,
        }
    return {
        "provider": channel.provider,
        "id": channel.id,
        "can_reconnect": channel.can_reconnect,
        "name": channel.name,
        "bot_username": channel.bot_username,
        "status": channel.status,
        "error": channel.error,
        "updated_at": datetime.fromtimestamp(channel.updated_at, tz=UTC).isoformat(),
    }


def _invalid_token() -> JSONResponse:
    return _json({"detail": "Invalid bot token", "field": "token"}, status_code=422)


def _unavailable() -> JSONResponse:
    return _json({"detail": "Bot API is unavailable"}, status_code=502)


@router.get("/admin/channels")
def get_channel(
    subject: Annotated[auth.Subject, Depends(require_administrator)],
) -> JSONResponse:
    items = channels.list_channels()
    telegram = next((item for item in items if item.provider == "telegram"), None)
    return _json(
        {
            "channels": [_channel_payload(item) for item in items],
            "channel": _channel_payload(telegram),
        }
    )


@router.post("/admin/channels/{provider}/check", dependencies=[Depends(require_csrf)])
def check_token(
    provider: Literal["telegram", "vk"],
    payload: TokenRequest,
    subject: Annotated[auth.Subject, Depends(require_administrator)],
) -> JSONResponse:
    """Проверяет токен без сохранения — кнопка «Проверить подключение»."""
    try:
        username = (
            vk.check_token(payload.token.strip())[1]
            if provider == "vk"
            else channels.check_token(payload.token)
        )
    except channels.LongPollAccessError:
        return _json({"detail": "VK Long Poll access denied", "field": "permissions"}, 422)
    except vk.SettingsError:
        return _json({"detail": "Enable VK Long Poll and message_new", "field": "settings"}, 422)
    except channels.InvalidTokenError:
        return _invalid_token()
    except (channels.BotUnavailableError, channels.TelegramConflictError):
        return _unavailable()
    return _json({"bot_username": username})


@router.post("/admin/channels/{provider}", dependencies=[Depends(require_csrf)])
def connect(
    provider: Literal["telegram", "vk"],
    payload: ConnectRequest,
    subject: Annotated[auth.Subject, Depends(require_administrator)],
) -> JSONResponse:
    """Подключает или переподключает бота; неверный токен канал не меняет."""
    try:
        channel = channels.connect(payload.token, payload.name, provider, payload.channel_id)
    except channels.WrongChannelError:
        return _json({"detail": "Wrong channel", "field": "channel_id"}, 422)
    except channels.LongPollAccessError:
        return _json({"detail": "VK Long Poll access denied", "field": "permissions"}, 422)
    except vk.SettingsError:
        return _json({"detail": "Enable VK Long Poll and message_new", "field": "settings"}, 422)
    except channels.InvalidTokenError:
        return _invalid_token()
    except channels.AlreadyConnectedError:
        return _json({"detail": "Channel is already connected"}, status_code=409)
    except (channels.BotUnavailableError, channels.TelegramConflictError):
        return _unavailable()
    return _json({"channel": _channel_payload(channel)})


@router.post("/admin/channels/telegram/disconnect", dependencies=[Depends(require_csrf)])
@router.post("/admin/channels/{channel_id:int}/disconnect", dependencies=[Depends(require_csrf)])
def disconnect(
    subject: Annotated[auth.Subject, Depends(require_administrator)],
    channel_id: int | None = None,
) -> JSONResponse:
    try:
        channel = channels.disconnect(channel_id)
    except channels.ChannelNotFoundError:
        return _json({"detail": "Channel not found"}, status_code=404)
    return _json({"channel": _channel_payload(channel)})
