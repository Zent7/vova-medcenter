"""Настройки уведомлений ntfy, которые админ задает в программе.

Revision ID: 20261210_0038
Revises: 20261207_0037
Create Date: 2026-12-10

Одна строка: сервер ntfy, топик и необязательный токен. Пока топик не задан, действуют
переменные окружения NTFY_*. Существующие данные миграция не трогает.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op


revision: str = "20261210_0038"
down_revision: str | None = "20261207_0037"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TABLE = "notification_settings"


def upgrade() -> None:
    # Первая миграция (Base.metadata.create_all) на пустой базе уже создает таблицу по моделям.
    if TABLE in sa.inspect(op.get_bind()).get_table_names():
        return
    op.create_table(
        TABLE,
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("ntfy_url", sa.String(length=255), nullable=False, server_default="https://ntfy.sh"),
        sa.Column("ntfy_topic", sa.String(length=64), nullable=True),
        sa.Column("ntfy_token", sa.String(length=255), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table(TABLE)
