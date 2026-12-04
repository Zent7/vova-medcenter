"""Название пачки бланков: пачке можно присвоить имя, по которому оператор её находит.

Revision ID: 20261204_0032
Revises: 20261119_0031
Create Date: 2026-12-04

blank_batch_parts.name — необязательное название пачки («Иванова», «Кабинет 2»). У уже
созданных пачек названия нет (NULL), их по-прежнему зовут «Пачка N». Номера, остатки и
история выдачи не меняются. Откат удаляет столбец вместе с присвоенными названиями.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op


revision: str = "20261204_0032"
down_revision: str | None = "20261119_0031"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Первая миграция (Base.metadata.create_all) на пустой базе создаёт таблицу по текущим
    # моделям уже со столбцом name, поэтому добавляем его только там, где его нет.
    columns = {column["name"] for column in sa.inspect(op.get_bind()).get_columns("blank_batch_parts")}
    if "name" not in columns:
        op.add_column("blank_batch_parts", sa.Column("name", sa.String(length=120), nullable=True))


def downgrade() -> None:
    op.drop_column("blank_batch_parts", "name")
