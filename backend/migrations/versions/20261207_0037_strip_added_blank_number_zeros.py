"""Номера бланков: убрать нули, которые программа добавила к введённым номерам.

Revision ID: 20261207_0037
Revises: 20261205_0036
Create Date: 2026-12-07

До этой версии партия получала ширину номера не меньше 6 цифр, и номер добивался нулями
после серии: серия 6863 с номерами 8501–8508 легла в базу как 6863008501–6863008508, хотя
на бланке напечатано 68638501. Такие полные номера уходили в документы и в XML МИАЦ.

Миграция исправляет партии, которые заводили вручную с серией и шириной 6, если начальный
номер партии короче 6 цифр: ширина становится длиной начального номера, полные номера
бланков партии собираются заново (серия + номер без добавленных нулей). Партии без серии
не трогаем: оператор мог вписать «000001» сам, и по базе этого уже не отличить. Партии
автонумерации (ширина 7) не трогаем. Партию, у которой новый номер совпал бы с номером
другой партии того же медцентра и типа, оставляем как есть.

Откат ничего не меняет: исправленные номера совпадают с бланками, а вернуть нули только
исправленным партиям, не задев заведённые после, по базе нельзя.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op


revision: str = "20261207_0037"
down_revision: str | None = "20261205_0036"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


AUTO_NUMBER_BATCH_COMMENT = "Автонумерация по сокращению услуги"
OLD_WIDTH = 6


def _full_number(series: str, value: int, width: int) -> str:
    return f"{series}{int(value):0{width}d}"


def _rewrite(bind, *, to_width) -> None:
    batches = bind.execute(
        sa.text(
            """
            SELECT id, center_id, blank_type, series, number_from, number_width
            FROM blank_batches
            WHERE series IS NOT NULL AND btrim(series) <> ''
              AND (comment IS NULL OR comment <> :auto)
            ORDER BY id
            """
        ),
        {"auto": AUTO_NUMBER_BATCH_COMMENT},
    ).mappings().all()

    for batch in batches:
        natural_width = len(str(int(batch["number_from"])))
        new_width = to_width(int(batch["number_width"] or 0), natural_width)
        if new_width is None or new_width == batch["number_width"]:
            continue
        series = str(batch["series"]).strip()
        forms = bind.execute(
            sa.text("SELECT id, number_value FROM blank_forms WHERE batch_id = :batch_id"),
            {"batch_id": batch["id"]},
        ).mappings().all()
        renamed = {form["id"]: _full_number(series, form["number_value"], new_width) for form in forms}
        if renamed:
            clash = bind.execute(
                sa.text(
                    """
                    SELECT 1 FROM blank_forms
                    WHERE blank_type = :blank_type
                      AND center_id IS NOT DISTINCT FROM :center_id
                      AND batch_id <> :batch_id
                      AND full_number = ANY(:numbers)
                    LIMIT 1
                    """
                ),
                {
                    "blank_type": batch["blank_type"],
                    "center_id": batch["center_id"],
                    "batch_id": batch["id"],
                    "numbers": list(renamed.values()),
                },
            ).first()
            if clash is not None:
                continue
            # Сначала временные номера: внутри партии старый номер одного бланка может
            # совпасть с новым номером другого.
            bind.execute(
                sa.text("UPDATE blank_forms SET full_number = '~' || id::text WHERE batch_id = :batch_id"),
                {"batch_id": batch["id"]},
            )
            bind.execute(
                sa.text("UPDATE blank_forms SET full_number = :number WHERE id = :id"),
                [{"id": form_id, "number": number} for form_id, number in renamed.items()],
            )
        bind.execute(
            sa.text("UPDATE blank_batches SET number_width = :width WHERE id = :batch_id"),
            {"width": new_width, "batch_id": batch["id"]},
        )


def upgrade() -> None:
    _rewrite(
        op.get_bind(),
        to_width=lambda width, natural: natural if width == OLD_WIDTH and natural < OLD_WIDTH else None,
    )


def downgrade() -> None:
    pass
