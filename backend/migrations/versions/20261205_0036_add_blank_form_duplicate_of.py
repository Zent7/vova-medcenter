"""Дубликат справки: новый бланк ссылается на первоначальный бланк обращения.

Revision ID: 20261205_0036
Revises: 20261205_0035
Create Date: 2026-12-05

blank_forms.duplicate_of_form_id — бланк выдан дубликатом утраченной справки, а ссылка ведёт
на первоначальный бланк того же обращения. Его серия и номер видны в истории бланков и уходят
в XML МИАЦ (isDuplicated, duplicateId). У выданных раньше бланков ссылки нет (NULL): это
обычная выдача. Удалённый очисткой первоначальный бланк обнуляет ссылку (ON DELETE SET NULL).
Откат удаляет столбец: бланки дубликатов остаются выданными, но без ссылки на первоначальный.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op


revision: str = "20261205_0036"
down_revision: str | None = "20261205_0035"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


COLUMN = "duplicate_of_form_id"
INDEX = "ix_blank_forms_duplicate_of_form_id"
FOREIGN_KEY = "fk_blank_forms_duplicate_of_form_id_blank_forms"


def upgrade() -> None:
    # Первая миграция (Base.metadata.create_all) на пустой базе создаёт таблицу по текущим
    # моделям уже со столбцом, его индексом и внешним ключом, поэтому добавляем только то,
    # чего нет.
    inspector = sa.inspect(op.get_bind())
    columns = {column["name"] for column in inspector.get_columns("blank_forms")}
    if COLUMN not in columns:
        op.add_column("blank_forms", sa.Column(COLUMN, sa.Integer(), nullable=True))
        op.create_foreign_key(
            FOREIGN_KEY,
            "blank_forms",
            "blank_forms",
            [COLUMN],
            ["id"],
            ondelete="SET NULL",
        )
    indexes = {index["name"] for index in inspector.get_indexes("blank_forms")}
    if INDEX not in indexes:
        op.create_index(INDEX, "blank_forms", [COLUMN])


def downgrade() -> None:
    # Индекс и внешний ключ уходят вместе со столбцом.
    op.drop_column("blank_forms", COLUMN)
