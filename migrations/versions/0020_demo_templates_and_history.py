"""Общие шаблоны и прошлое обращение из ВКонтакте для демо второй итерации."""

import os

from alembic import op
from sqlalchemy import insert, select

from logos_backend import clock
from logos_backend.db import conversations, managers, messages, reply_templates
from logos_backend.demo_seed import DEMO_CHAT_ID_BASE

revision = "0020"
down_revision = "0019"


def upgrade() -> None:
    if os.environ.get("LOGOS_DEMO_SEED") != "1":
        return
    db = op.get_bind()
    client = db.execute(
        select(conversations.c.name, conversations.c.client_key).where(
            conversations.c.chat_id == DEMO_CHAT_ID_BASE,
            conversations.c.channel == "telegram",
        )
    ).first()
    if client is None:
        return

    now = clock.now_seconds()
    if db.scalar(select(reply_templates.c.id).limit(1)) is None:
        for email, name, text in (
            ("anna@demo.logos", "Приветствие", "Здравствуйте, {клиент}! Чем можем помочь?"),
            ("igor@demo.logos", "Статус заказа", "Заказ №{номер} привезём {дата}."),
        ):
            author = db.scalar(select(managers.c.id).where(managers.c.email_normalized == email))
            if author is not None:
                db.execute(
                    insert(reply_templates).values(
                        name=name, text=text, manager_id=author, created_at=now
                    )
                )

    chat_id = DEMO_CHAT_ID_BASE + 100
    if db.scalar(select(conversations.c.id).where(conversations.c.chat_id == chat_id)):
        return
    at = now - 3 * 24 * 60 * 60
    dialog = db.execute(
        insert(conversations)
        .values(
            chat_id=chat_id,
            name=client.name,
            client_key=client.client_key,
            channel="vk",
            created_at=at,
            last_message_at=at,
        )
        .returning(conversations.c.id)
    ).scalar_one()
    db.execute(
        insert(messages).values(
            conversation_id=dialog,
            direction="in",
            kind="text",
            text="Можно забрать заказ самостоятельно?",
            created_at=at,
            read_at=at,
        )
    )


def downgrade() -> None:
    # Не удаляем шаблоны и диалог, которые могли изменить после миграции.
    pass
