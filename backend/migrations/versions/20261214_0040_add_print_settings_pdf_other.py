"""Печать через PDF: переключатель остальных документов Word и Excel.

Revision ID: 20261214_0040
Revises: 20261213_0039
Create Date: 2026-12-14

Колонка pdf_other: справки, выписки и анкеты Word и Excel открываются PDF-ом поверх программы,
как договор. По умолчанию включено; выключить — откат без выкладки.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op


revision: str = "20261214_0040"
down_revision: str | None = "20261213_0039"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TABLE = "print_settings"
COLUMN = "pdf_other"


def upgrade() -> None:
    # На пустой базе первая миграция (Base.metadata.create_all) уже создала колонку по модели.
    columns = {column["name"] for column in sa.inspect(op.get_bind()).get_columns(TABLE)}
    if COLUMN in columns:
        return
    op.add_column(TABLE, sa.Column(COLUMN, sa.Boolean(), nullable=False, server_default=sa.true()))


def downgrade() -> None:
    op.drop_column(TABLE, COLUMN)
