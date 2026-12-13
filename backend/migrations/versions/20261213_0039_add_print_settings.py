"""Печать справок ГИМС и водительской через PDF: переключатели админа.

Revision ID: 20261213_0039
Revises: 20261210_0038
Create Date: 2026-12-13

Одна строка с двумя флагами. Пока строки нет, программа берет значения по умолчанию
(ГИМС через PDF, водительская — как раньше). Существующие данные миграция не трогает.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op


revision: str = "20261213_0039"
down_revision: str | None = "20261210_0038"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TABLE = "print_settings"


def upgrade() -> None:
    # Первая миграция (Base.metadata.create_all) на пустой базе уже создает таблицу по моделям.
    if TABLE in sa.inspect(op.get_bind()).get_table_names():
        return
    op.create_table(
        TABLE,
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("pdf_gims", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("pdf_driver", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table(TABLE)
