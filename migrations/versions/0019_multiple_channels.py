"""Несколько Telegram-ботов и сообществ ВК."""

import sqlalchemy as sa
from alembic import op

revision = "0019"
down_revision = "0018"


def upgrade() -> None:
    with op.batch_alter_table("channels") as batch:
        batch.drop_constraint("ck_channels_single", type_="check")
        batch.add_column(
            sa.Column("provider", sa.Text(), nullable=False, server_default="telegram")
        )
        batch.add_column(sa.Column("external_id", sa.Integer()))
        batch.create_unique_constraint("uq_channel_identity", ["provider", "external_id"])
    # У отключённого бота токен уже стёрт. Имя может перейти другому боту.
    op.execute(
        "UPDATE channels SET external_id = CAST(substr(token, 1, instr(token, ':') - 1) AS INTEGER)"
        " WHERE token IS NOT NULL"
    )
    with op.batch_alter_table(
        "conversations", naming_convention={"uq": "uq_%(table_name)s_%(column_0_name)s"}
    ) as batch:
        batch.drop_constraint("uq_conversations_chat_id", type_="unique")
        batch.add_column(sa.Column("channel_id", sa.Integer()))
        batch.create_foreign_key("fk_conversation_channel", "channels", ["channel_id"], ["id"])
        batch.create_unique_constraint("uq_channel_chat", ["channel_id", "chat_id"])
    op.execute(
        "UPDATE conversations SET channel_id = (SELECT id FROM channels WHERE id=1)"
        " WHERE channel='telegram'"
    )


def downgrade() -> None:
    if op.get_bind().scalar(
        sa.text("SELECT count(*) FROM channels WHERE id != 1 OR provider != 'telegram'")
    ):
        raise RuntimeError("Откат потеряет привязку диалогов к каналам")
    with op.batch_alter_table("conversations") as batch:
        batch.drop_constraint("uq_channel_chat", type_="unique")
        batch.drop_constraint("fk_conversation_channel", type_="foreignkey")
        batch.drop_column("channel_id")
        batch.create_unique_constraint("uq_conversations_chat_id", ["chat_id"])
    with op.batch_alter_table("channels") as batch:
        batch.drop_constraint("uq_channel_identity", type_="unique")
        batch.drop_column("provider")
        batch.drop_column("external_id")
        batch.create_check_constraint("ck_channels_single", "id = 1")
