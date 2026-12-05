"""Удаление пачки бланков: её номера возвращаются в «Без пачки».

Revision ID: 20261205_0034
Revises: 20261204_0033
Create Date: 2026-12-05

blank_batch_parts.deleted_at — когда пачку удалили. Удалённая пачка пропадает из вкладки
«Пачки» и из списка «Пачка оператора», её номера становятся номерами «Без пачки». Ссылку на
пачку номера сохраняют: автоподбор «Без пачки» идёт по собственному порядку удалённой пачки
и не перескакивает через её свободные номера. У существующих пачек столбец пуст (NULL), и они
работают как раньше.

Откат отвязывает номера от удалённых пачек и стирает сами пачки: прежний код не знает об
удалении, и иначе удалённая пачка вернулась бы в список рядом с новой пачкой из тех же номеров.
Номера удалённых пачек остаются номерами «Без пачки».
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op


revision: str = "20261205_0034"
down_revision: str | None = "20261204_0033"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


parts_table = sa.table(
    "blank_batch_parts",
    sa.column("id", sa.Integer()),
    sa.column("deleted_at", sa.DateTime(timezone=True)),
)
forms_table = sa.table("blank_forms", sa.column("batch_part_id", sa.Integer()))


def upgrade() -> None:
    # Первая миграция (Base.metadata.create_all) на пустой базе создаёт таблицу по текущим
    # моделям уже со столбцом deleted_at, поэтому добавляем его только там, где его нет.
    columns = {column["name"] for column in sa.inspect(op.get_bind()).get_columns("blank_batch_parts")}
    if "deleted_at" not in columns:
        op.add_column("blank_batch_parts", sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    deleted_part_ids = sa.select(parts_table.c.id).where(parts_table.c.deleted_at.is_not(None))
    bind.execute(
        sa.update(forms_table).where(forms_table.c.batch_part_id.in_(deleted_part_ids)).values(batch_part_id=None)
    )
    bind.execute(sa.delete(parts_table).where(parts_table.c.deleted_at.is_not(None)))
    op.drop_column("blank_batch_parts", "deleted_at")
