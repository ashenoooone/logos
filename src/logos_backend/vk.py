"""ВК API 5.199: сообщения сообщества, Bots Long Poll и документы."""

from __future__ import annotations

import json
from typing import Any
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from logos_backend import channels


class SettingsError(Exception):
    """В сообществе не включено получение сообщений."""


def _request(request: Request, timeout: int = 10, limit: int | None = None) -> Any:
    try:
        # Вложения и адреса загрузки приходят извне. Не следуем редиректам.
        url = urlsplit(request.full_url)
        if url.scheme != "https" or not (url.hostname or "").endswith(
            (".vk.com", ".vk.ru", ".vkuserphoto.ru", ".userapi.com", ".vk-cdn.net", ".vkuser.net")
        ):
            raise channels.BotUnavailableError
        with build_opener(_NoRedirect()).open(request, timeout=timeout) as response:
            if limit is not None:
                content = response.read(limit + 1)
                return content if len(content) <= limit else None
            body = json.load(response)
    except (OSError, ValueError):
        raise channels.BotUnavailableError from None
    if not isinstance(body, dict):
        raise channels.BotUnavailableError
    return body


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        return None


def call(token: str, method: str, **params: Any) -> Any:
    data = urlencode({**params, "access_token": token, "v": "5.199"}).encode()
    body = _request(Request(f"https://api.vk.com/method/{method}", data=data))
    if "response" in body:
        return body["response"]
    code = body.get("error", {}).get("error_code")
    if code == 15 and method in ("groups.getLongPollSettings", "groups.getLongPollServer"):
        raise channels.LongPollAccessError
    if code in (5, 7, 15, 27, 28, 100):
        raise channels.InvalidTokenError
    raise channels.BotUnavailableError


def check_token(token: str) -> tuple[int, str, int]:
    if not token:
        raise channels.InvalidTokenError
    permissions = call(token, "groups.getTokenPermissions")
    if not any(item.get("name") == "messages" for item in permissions.get("permissions", [])):
        raise channels.InvalidTokenError
    groups = call(token, "groups.getById").get("groups")
    if not groups or len(groups) != 1:
        raise channels.InvalidTokenError
    group = groups[0]
    group_id = int(group["id"])
    settings = call(token, "groups.getLongPollSettings", group_id=group_id)
    if not settings.get("is_enabled") or not settings.get("events", {}).get("message_new"):
        raise SettingsError
    server = call(token, "groups.getLongPollServer", group_id=group_id)
    return group_id, group.get("screen_name") or f"club{group_id}", int(server["ts"])


def poll(token: str, group_id: int, offset: int) -> tuple[list[dict[str, Any]], int]:
    server = call(token, "groups.getLongPollServer", group_id=group_id)
    params = urlencode(dict(act="a_check", key=server["key"], ts=offset, wait=25))
    result = _request(Request(f"{server['server']}?{params}"), timeout=35)
    if result.get("failed") == 3:
        return [], int(server["ts"])
    if "ts" not in result:
        raise channels.BotUnavailableError
    updates = []
    for event in result.get("updates", []):
        if event.get("type") != "message_new" or event.get("group_id") != group_id:
            continue
        obj = event["object"]
        msg = obj.get("message", obj)
        peer = msg.get("peer_id", 0)
        if not 0 < peer < 2_000_000_000 or peer != msg.get("from_id") or msg.get("out"):
            continue
        chat = {"type": "private", "id": peer, "first_name": f"ВК {peer}"}
        try:
            users = call(token, "users.get", user_ids=peer)
            if users:
                chat.update(
                    first_name=users[0].get("first_name"), last_name=users[0].get("last_name")
                )
        except (channels.InvalidTokenError, channels.BotUnavailableError):
            pass
        for index, attachment in enumerate(msg.get("attachments") or [{}]):
            # Одна строка на вложение, повтор события даёт те же ключи.
            mid = msg.get("conversation_message_id") or msg["id"]
            message: dict[str, Any] = dict(
                chat=chat, date=msg.get("date"), message_id=mid * 100 + index
            )
            text = msg.get("text") if index == 0 else None
            if attachment.get("type") == "photo" and attachment["photo"].get("sizes"):
                size = max(attachment["photo"]["sizes"], key=lambda s: s.get("width", 0))
                message.update(photo=[{"file_id": size["url"]}], caption=text)
            elif attachment.get("type") == "doc":
                doc = attachment["doc"]
                message.update(
                    document={
                        "file_id": doc.get("url", ""),
                        "file_name": doc.get("title"),
                        "file_size": doc.get("size"),
                    },
                    caption=text,
                )
            elif text:
                message["text"] = text
            updates.append({"message": message})
    return updates, int(result["ts"])


def download_file(url: str, limit: int) -> bytes | None:
    if not url.startswith("https://"):
        return None
    content: bytes | None = _request(Request(url), timeout=60, limit=limit)
    return content


def send(token: str, peer: int, message_id: int, text: str, file: tuple[str, bytes] | None) -> int:
    params: dict[str, Any] = dict(peer_id=peer, random_id=message_id, message=text)
    if file:
        name, content = file
        server = call(token, "docs.getMessagesUploadServer", peer_id=peer, type="doc")
        if not isinstance(server, dict) or not server.get("upload_url"):
            raise channels.BotUnavailableError
        data, content_type = channels._multipart({}, ("file", name, content))
        uploaded = _request(
            Request(server["upload_url"], data=data, headers={"Content-Type": content_type}),
            timeout=60,
        )
        if not uploaded.get("file"):
            raise channels.BotUnavailableError
        saved = call(token, "docs.save", file=uploaded["file"], title=name)
        doc = saved.get("doc") if isinstance(saved, dict) else None
        if not doc or not doc.get("owner_id") or not doc.get("id"):
            raise channels.BotUnavailableError
        params["attachment"] = f"doc{doc['owner_id']}_{doc['id']}"
    sent = call(token, "messages.send", **params)
    if not isinstance(sent, int) or sent <= 0:
        raise channels.BotUnavailableError
    return sent
