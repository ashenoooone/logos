"""HTTP-слой «Входящих» (#6): диалоги, переписка, ответы, вложения.

Доступно только менеджерам (ADR-0007: администратор «Входящие» не видит).
Файл ответа приходит сырым телом запроса (имя и подпись — в query), чтобы не
тянуть python-multipart ради одного поля.
"""

from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field

from logos_backend import comments, inbox, transfers
from logos_backend.web_account import Manager
from logos_backend.web_auth import require_csrf

MAX_FILE_NAME_LENGTH = 255
MAX_FILTER_NAME_LENGTH = 50

router = APIRouter()


class ReplyBody(BaseModel):
    text: str = Field(max_length=inbox.MAX_TEXT_LENGTH)


class SortBody(BaseModel):
    sort: Literal["newest", "oldest", "unread"]


class CommentBody(BaseModel):
    text: str = Field(max_length=comments.MAX_TEXT_LENGTH)


class Filters(BaseModel):
    """Значения внутри фильтра — ИЛИ, разные фильтры — И (ADR-0007)."""

    channel: list[Annotated[str, Field(pattern=r"^(telegram|vk|channel:[1-9][0-9]*)$")]] = Field(
        default=[], max_length=100
    )
    tag: list[int] = Field(default=[], max_length=100)
    status: list[Literal["unread", "read"]] = Field(default=[], max_length=2)


class SavedFilterBody(BaseModel):
    name: str = Field(max_length=MAX_FILTER_NAME_LENGTH)
    filters: Filters


class TransferBody(BaseModel):
    to_manager_id: int
    comment: str = Field(max_length=transfers.MAX_COMMENT_LENGTH)


def _json(content: dict[str, object], status_code: int = 200) -> JSONResponse:
    return JSONResponse(
        status_code=status_code, content=content, headers={"Cache-Control": "no-store"}
    )


def _not_found() -> JSONResponse:
    return _json({"detail": "Conversation not found"}, status_code=404)


def _field_error(field: str, detail: str) -> JSONResponse:
    return _json({"detail": detail, "field": field}, status_code=422)


@router.get("/conversations")
def list_conversations(subject: Manager, q: str = "") -> JSONResponse:
    return _json(inbox.list_conversations(subject.id, q))


@router.get("/managers")
def list_colleagues(subject: Manager) -> JSONResponse:
    """Активные коллеги для передачи обращения (#16)."""
    return _json({"managers": transfers.colleagues(subject.id)})


@router.post("/conversations/{conversation_id}/transfer", dependencies=[Depends(require_csrf)])
def transfer_conversation(
    conversation_id: int, payload: TransferBody, subject: Manager
) -> JSONResponse:
    """Передаёт обращение коллеге; комментарий обязателен."""
    try:
        transfers.transfer(conversation_id, subject.id, payload.to_manager_id, payload.comment)
    except transfers.ConversationNotFoundError:
        return _not_found()
    except transfers.InvalidCommentError:
        return _field_error("comment", "Comment must not be blank")
    except transfers.InvalidTargetError:
        return _field_error("to_manager_id", "Manager is not on shift or unavailable")
    except transfers.TransferPendingError:
        return _json({"detail": "Transfer is already pending"}, status_code=409)
    return _json({"status": "ok"})


@router.post(
    "/conversations/{conversation_id}/transfer/accept", dependencies=[Depends(require_csrf)]
)
def accept_transfer(conversation_id: int, subject: Manager) -> JSONResponse:
    """Новый ответственный принимает обращение."""
    return _resolve_transfer(conversation_id, subject.id, accept=True)


@router.post(
    "/conversations/{conversation_id}/transfer/return", dependencies=[Depends(require_csrf)]
)
def return_transfer(conversation_id: int, subject: Manager) -> JSONResponse:
    """Возвращает обращение прежнему владельцу с тем же комментарием."""
    return _resolve_transfer(conversation_id, subject.id, accept=False)


def _resolve_transfer(conversation_id: int, manager_id: int, *, accept: bool) -> JSONResponse:
    action = transfers.accept if accept else transfers.return_to_previous
    try:
        action(conversation_id, manager_id)
    except transfers.NoPendingTransferError:
        return _json({"detail": "No pending transfer"}, status_code=409)
    except transfers.TransferForbiddenError:
        return _json({"detail": "Transfer belongs to another manager"}, status_code=403)
    except transfers.TransferConflictError:
        return _json({"detail": "Transfer was already resolved"}, status_code=409)
    return _json({"status": "ok"})


@router.get("/conversations/preferences")
def get_preferences(subject: Manager) -> JSONResponse:
    return _json(inbox.get_preferences(subject.id))


@router.put("/conversations/preferences/sort", dependencies=[Depends(require_csrf)])
def set_sort(payload: SortBody, subject: Manager) -> JSONResponse:
    inbox.set_sort(subject.id, payload.sort)
    return _json(inbox.get_preferences(subject.id))


@router.post("/conversations/saved-filters", dependencies=[Depends(require_csrf)])
def save_filter(payload: SavedFilterBody, subject: Manager) -> JSONResponse:
    name = payload.name.strip()
    if not name:
        return _field_error("name", "Name must not be blank")
    inbox.save_filter(subject.id, name, payload.filters.model_dump())
    return _json(inbox.get_preferences(subject.id))


@router.delete("/conversations/saved-filters/{filter_id}", dependencies=[Depends(require_csrf)])
def delete_filter(filter_id: int, subject: Manager) -> JSONResponse:
    inbox.delete_filter(subject.id, filter_id)
    return _json(inbox.get_preferences(subject.id))


@router.get("/conversations/{conversation_id}/messages")
def get_conversation(conversation_id: int, subject: Manager) -> JSONResponse:
    try:
        return _json(inbox.get_conversation(conversation_id))
    except inbox.ConversationNotFoundError:
        return _not_found()


@router.get("/conversations/{conversation_id}/client-history")
def get_client_history(conversation_id: int, subject: Manager) -> JSONResponse:
    try:
        return _json(inbox.client_history(conversation_id))
    except inbox.ConversationNotFoundError:
        return _not_found()


@router.post("/conversations/{conversation_id}/read", dependencies=[Depends(require_csrf)])
def mark_read(conversation_id: int, subject: Manager) -> JSONResponse:
    try:
        inbox.mark_read(conversation_id)
    except inbox.ConversationNotFoundError:
        return _not_found()
    return _json({"status": "ok"})


@router.post("/conversations/{conversation_id}/pin", dependencies=[Depends(require_csrf)])
def pin(conversation_id: int, subject: Manager) -> JSONResponse:
    """Закрепляет диалог у менеджера; предел — ``inbox.PIN_LIMIT`` (#12)."""
    try:
        return _json({"pinned_at": inbox.pin(subject.id, conversation_id)})
    except inbox.ConversationNotFoundError:
        return _not_found()
    except inbox.PinLimitError:
        return _json({"detail": "Pin limit reached", "limit": inbox.PIN_LIMIT}, status_code=409)


@router.delete("/conversations/{conversation_id}/pin", dependencies=[Depends(require_csrf)])
def unpin(conversation_id: int, subject: Manager) -> JSONResponse:
    inbox.unpin(subject.id, conversation_id)
    return _json({"status": "ok"})


@router.get("/conversations/{conversation_id}/comments")
def list_comments(conversation_id: int, subject: Manager) -> JSONResponse:
    """Внутренний тред команды (#15); коллеги — для подсказки @упоминания."""
    try:
        return _json(comments.list_comments(conversation_id, subject.id))
    except comments.ConversationNotFoundError:
        return _not_found()


@router.post("/conversations/{conversation_id}/comments", dependencies=[Depends(require_csrf)])
def add_comment(conversation_id: int, payload: CommentBody, subject: Manager) -> JSONResponse:
    """Комментарий остаётся внутри системы и клиенту не отправляется (#15)."""
    text = payload.text.strip()
    if not text:
        return _field_error("text", "Text must not be blank")
    try:
        return _json({"comment": comments.add_comment(conversation_id, subject.id, text)})
    except comments.ConversationNotFoundError:
        return _not_found()


@router.post("/conversations/{conversation_id}/messages", dependencies=[Depends(require_csrf)])
def reply(conversation_id: int, payload: ReplyBody, subject: Manager) -> JSONResponse:
    text = payload.text.strip()
    if not text:
        return _field_error("text", "Text must not be blank")
    try:
        return _json({"message": inbox.reply(conversation_id, text, subject.id)})
    except inbox.ConversationNotFoundError:
        return _not_found()


@router.post("/conversations/{conversation_id}/files", dependencies=[Depends(require_csrf)])
async def reply_with_file(
    conversation_id: int,
    request: Request,
    subject: Manager,
    name: Annotated[str, Query(min_length=1, max_length=MAX_FILE_NAME_LENGTH)],
    text: Annotated[str, Query(max_length=inbox.MAX_CAPTION_LENGTH)] = "",
) -> JSONResponse:
    """Ответ с файлом; размер ограничен ``MAX_UPLOAD_BYTES`` в ``app``."""
    content = await request.body()
    if not content:
        return _field_error("file", "File must not be empty")
    try:
        message = await run_in_threadpool(
            inbox.reply,
            conversation_id,
            text.strip(),
            subject.id,
            (name.strip() or "file", content),
        )
    except inbox.ConversationNotFoundError:
        return _not_found()
    return _json({"message": message})


@router.post("/messages/{message_id}/retry", dependencies=[Depends(require_csrf)])
def retry(message_id: int, subject: Manager) -> JSONResponse:
    try:
        return _json({"message": inbox.retry(message_id)})
    except inbox.NotRetryableError:
        return _json({"detail": "Message is not failed"}, status_code=409)


@router.get("/messages/{message_id}/attachment", response_model=None)
def get_attachment(message_id: int, subject: Manager) -> FileResponse | JSONResponse:
    """Отдаёт вложение после проверки сессии.

    Фото Telegram всегда JPEG и показываются в диалоге. Документ от клиента
    может оказаться HTML со скриптом, поэтому он отдаётся только на скачивание
    как ``application/octet-stream`` и под ``sandbox``.
    """
    found = inbox.attachment(message_id)
    if found is None or not found[0].is_file():
        return _json({"detail": "Attachment not found"}, status_code=404)
    path, name, kind = found
    photo = kind == "photo"
    return FileResponse(
        path,
        media_type="image/jpeg" if photo else "application/octet-stream",
        filename=name,
        content_disposition_type="inline" if photo else "attachment",
        headers={
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "sandbox; default-src 'none'",
        },
    )
