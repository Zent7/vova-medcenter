"""Бизнес-логика учёта номерных бланков.

Сервис отвечает за:
* создание партии бланков (массовое создание blank_forms внутри диапазона);
* выдачу следующего свободного номера в транзакции с блокировкой строки
  (SELECT ... FOR UPDATE SKIP LOCKED);
* пометку бланка как испорченного;
* идемпотентную выдачу номера для одного и того же документа.

Сервис не зависит от FastAPI — его легко вызывать из любого роутера или
другого сервиса (например, из `services/document_generator.py`).
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date, datetime, timezone
from typing import Iterable

from sqlalchemy import Integer, and_, case, cast, delete, func, not_, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models.blank_form import (
    BLANK_BATCH_PART_NAME_MAX_LENGTH,
    BLANK_STATUS_CANCELLED,
    BLANK_STATUS_FREE,
    BLANK_STATUS_ISSUED,
    BLANK_STATUS_SPOILED,
    BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE,
    BLANK_TYPE_GIMS_MEDICAL_CERTIFICATE,
    BLANK_TYPE_GUARD_MEDICAL_CERTIFICATE,
    BLANK_TYPE_LMK_MEDICAL_CERTIFICATE,
    NUMBERED_BLANK_TYPES,
    BlankBatch,
    BlankBatchPart,
    BlankForm,
    BlankType,
)
from app.models.client import Client
from app.models.client_document import ClientDocument
from app.models.audit_log import AuditLog
from app.models.document_journal import DocumentJournalEntry
from app.models.document_template import DocumentTemplate
from app.models.encounter import Encounter
from app.models.generated_document import GeneratedDocument
from app.models.medical_record import MedicalRecordEntry
from app.models.user import User
from app.services.audit import write_audit_log


AUTO_NUMBER_BATCH_COMMENT = "Автонумерация по сокращению услуги"
AUTO_NUMBER_LOCK_NAMESPACE = 1_870_341_624

# Справки на обычной бумаге (ГТО, 095у, 29Н и др.) получают автономер и хранятся
# в том же типе «Водительская», потому что у их шаблонов такой blank_type. В
# разделе «Бланки» их показываем отдельно, чтобы в «Водительской» были только
# ВУ. Это виртуальный тип: в базе его нет, он лишь фильтр и группа для списков.
BLANK_VIEW_PAPER_CERTIFICATES = "paper_certificates"
BLANK_VIEW_PAPER_CERTIFICATES_NAME = "Справки на бумаге"

# Серии автономеров справок; совпадает с CERTIFICATE_PRINT_SERIES_OPTIONS и
# CHAIRMAN_AUTO_CREATE_BLANK_SERIES в frontend/public/demo/app.js (ЛМК, ГИМС и
# 4026 — свои типы бланков, сюда не входят). Регистр в базе бывает любой:
# фронтенд пишет серию так, как её выбрали или ввели.
_PAPER_CERTIFICATE_SERIES_BASE = (
    "070У", "071У", "072У", "082У", "086У", "086у (М)", "086у (Ж)", "095У",
    "001 ГСУ", "989Н", "342Н", "ГТО", "ГТ", "ГС", "БАСС", "СПОРТ", "СЭМД", "СЭНД",
    "ЭКГ", "ЭКГР", "ЭКГН", "29Н", "ПРОФ", "ДРАГ", "МОРСКАЯ", "13082", "13098",
)
PAPER_CERTIFICATE_SERIES = tuple(
    sorted({variant for base in _PAPER_CERTIFICATE_SERIES_BASE for variant in (base, base.lower(), base.capitalize())})
)


def is_paper_certificate_series(series: str | None, batch_comment: str | None) -> bool:
    """Автономер справки на бумаге: партия автонумерации и серия справки."""

    return batch_comment == AUTO_NUMBER_BATCH_COMMENT and (series or "") in PAPER_CERTIFICATE_SERIES


def _auto_batch_ids():
    return select(BlankBatch.id).where(BlankBatch.comment == AUTO_NUMBER_BATCH_COMMENT)


def _paper_certificate_forms():
    return and_(BlankForm.series.in_(PAPER_CERTIFICATE_SERIES), BlankForm.batch_id.in_(_auto_batch_ids()))


def _not_paper_certificate_forms():
    return or_(
        BlankForm.series.is_(None),
        BlankForm.series.not_in(PAPER_CERTIFICATE_SERIES),
        BlankForm.batch_id.is_(None),
        BlankForm.batch_id.not_in(_auto_batch_ids()),
    )


def _paper_certificate_batches():
    return and_(
        BlankBatch.comment == AUTO_NUMBER_BATCH_COMMENT,
        BlankBatch.series.in_(PAPER_CERTIFICATE_SERIES),
    )


def _not_paper_certificate_batches():
    return or_(
        BlankBatch.comment.is_(None),
        BlankBatch.comment != AUTO_NUMBER_BATCH_COMMENT,
        BlankBatch.series.is_(None),
        BlankBatch.series.not_in(PAPER_CERTIFICATE_SERIES),
    )


class BlankServiceError(Exception):
    """Базовая ошибка сервиса бланков."""


class NoFreeBlankError(BlankServiceError):
    """Свободных бланков для выдачи не осталось."""


class BlankRangeOverlapError(BlankServiceError):
    """Диапазон номеров пересекается с уже существующим."""


class BlankRangeInvalidError(BlankServiceError):
    """Невалидный диапазон номеров."""


class BlankPartsExistError(BlankServiceError):
    """Партия уже разбита на пачки."""


class BlankPartNotFoundError(BlankServiceError):
    """Пачки нет: её удалили сами или вместе с партией, или очисткой бланков."""


class BlankPartGoneError(BlankServiceError):
    """Номер просят из пачки, которой уже нет: окно печати открыли до её удаления."""


class BlankPartNameInvalidError(BlankServiceError):
    """Название пачки не подходит: слишком длинное."""


class BlankNotFreeError(BlankServiceError):
    """Бланк уже выдан, испорчен или аннулирован и не может быть выбран."""


class BlankIssuanceContextError(BlankServiceError):
    """Недостаточно контекста для выдачи номерного бланка."""


class BlankDuplicateError(BlankServiceError):
    """Дубликат не выдать: нет первоначального бланка или новый бланк не подходит."""


def resolve_blank_type_for_series(blank_type: str, series: str | None) -> str:
    """Correct legacy generic requests for specialized LMK and GIMS series."""

    if str(blank_type or "").strip() != BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE:
        return blank_type

    normalized_series = str(series or "").strip().casefold()
    if normalized_series.startswith(("лмк", "lmk")):
        return BLANK_TYPE_LMK_MEDICAL_CERTIFICATE
    if normalized_series.startswith(("гимс", "gims")):
        return BLANK_TYPE_GIMS_MEDICAL_CERTIFICATE
    return blank_type


def normalize_lookup_series(blank_type: str, series: str | None) -> str | None:
    """Убирает из поиска «серию», которая на самом деле называет тип бланка.

    На типографских бланках ЛМК серия не печатается — там только номер, а
    слово «ЛМК» в окне печати означает тип документа. Партии таких бланков
    заводятся без серии, поэтому фильтр `series = 'ЛМК'` не совпал бы ни с
    одним заведённым номером и «Найти номер» ничего не находил.
    """

    if str(blank_type or "").strip() != BLANK_TYPE_LMK_MEDICAL_CERTIFICATE:
        return series
    if str(series or "").strip().casefold().startswith(("лмк", "lmk")):
        return None
    return series


@dataclass
class IssueRequest:
    blank_type: str
    client_id: int
    center_id: int | None
    encounter_id: int | None
    generated_document_id: int | None
    client_document_id: int | None
    user_id: int | None


def format_full_number(series: str | None, number_value: int, width: int) -> str:
    """Собирает полный номер бланка с ведущими нулями."""

    width = max(1, int(width or 1))
    body = f"{int(number_value):0{width}d}"
    series_part = (series or "").strip()
    return f"{series_part}{body}" if series_part else body


def detect_number_width(value: str | int | None, fallback: int = 1) -> int:
    """Ширина номера — ровно столько цифр, сколько оператор ввёл.

    «000001» даёт ширину 6, «8501» — ширину 4. Нули номер получает только те,
    что оператор вписал сам: в декабре 2026 года ширина была не меньше 6, и
    партия серии 6863 с номерами 8501–8508 легла в базу как 6863008501–6863008508.
    """

    if value is None:
        return fallback
    text = str(value).strip()
    if not text:
        return fallback
    digits = "".join(ch for ch in text if ch.isdigit())
    return len(digits) or fallback


def batch_number_width(number_from_input: str | int | None, number_to_input: str | int | None) -> int:
    """Ширина номеров партии по введённым границам, без добавленных нулей.

    Ширину задаёт начальный номер: «1»–«100» остаются 1…100, «0001»–«0100»
    остаются 0001…0100. Конечный номер расширяет её только своими ведущими
    нулями («1»–«0100» → 0001…0100).
    """

    width = detect_number_width(number_from_input)
    to_text = "".join(ch for ch in str(number_to_input or "") if ch.isdigit())
    if to_text.startswith("0"):
        width = max(width, len(to_text))
    return width


def parse_number_input(value: str | int | None) -> int:
    """Преобразует строковое представление номера в целое число.

    Допустимы значения вида ``"000001"`` — ведущие нули отбрасываются для
    хранения в базе, но сохраняются в ширине номера для последующей
    сборки полного номера.
    """

    if value is None:
        raise BlankRangeInvalidError("Не указан номер")
    if isinstance(value, int):
        return int(value)
    text = str(value).strip()
    if not text:
        raise BlankRangeInvalidError("Не указан номер")
    digits = "".join(ch for ch in text if ch.isdigit())
    if not digits:
        raise BlankRangeInvalidError(f"Номер должен быть числом: {value!r}")
    return int(digits)


def list_blank_types(db: Session) -> list[BlankType]:
    order_by_code = case(
        {code: index for index, (code, _name) in enumerate(NUMBERED_BLANK_TYPES)},
        value=BlankType.code,
        else_=len(NUMBERED_BLANK_TYPES),
    )
    return list(
        db.execute(
            select(BlankType)
            .where(BlankType.is_active.is_(True))
            .order_by(order_by_code, BlankType.id.asc())
        ).scalars()
    )


def get_blank_type(db: Session, code: str) -> BlankType | None:
    return db.execute(select(BlankType).where(BlankType.code == code)).scalar_one_or_none()


def _aggregate_status_counts(rows: Iterable[tuple[int, str, int]]) -> dict[int, dict[str, int]]:
    result: dict[int, dict[str, int]] = {}
    for batch_id, status, count in rows:
        bucket = result.setdefault(
            batch_id,
            {
                "free": 0,
                "issued": 0,
                "spoiled": 0,
                "cancelled": 0,
            },
        )
        if status in bucket:
            bucket[status] = int(count or 0)
    return result


def list_batches(
    db: Session,
    *,
    blank_type: str | None = None,
    center_id: int | None = None,
) -> list[tuple[BlankBatch, dict[str, int]]]:
    query = (
        select(BlankBatch)
        .where(BlankBatch.deleted_at.is_(None))
        .order_by(BlankBatch.created_at.desc(), BlankBatch.id.desc())
    )
    if blank_type == BLANK_VIEW_PAPER_CERTIFICATES:
        query = query.where(
            BlankBatch.blank_type == BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE,
            _paper_certificate_batches(),
        )
    elif blank_type:
        query = query.where(BlankBatch.blank_type == blank_type)
        if blank_type == BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE:
            query = query.where(_not_paper_certificate_batches())
    if center_id is not None:
        query = query.where(BlankBatch.center_id == center_id)
    batches = list(db.execute(query).scalars())

    if not batches:
        return []

    batch_ids = [batch.id for batch in batches]
    rows = db.execute(
        select(BlankForm.batch_id, BlankForm.status, func.count(BlankForm.id))
        .where(BlankForm.batch_id.in_(batch_ids))
        .group_by(BlankForm.batch_id, BlankForm.status)
    ).all()
    counts = _aggregate_status_counts(rows)

    result: list[tuple[BlankBatch, dict[str, int]]] = []
    for batch in batches:
        result.append((batch, counts.get(batch.id, {"free": 0, "issued": 0, "spoiled": 0, "cancelled": 0})))
    return result


def create_batch(
    db: Session,
    *,
    blank_type: str,
    series: str | None,
    number_from_input: str | int,
    number_to_input: str | int,
    received_at: date | None,
    comment: str | None,
    center_id: int | None,
    user_id: int | None,
) -> BlankBatch:
    blank_type_record = get_blank_type(db, blank_type)
    if blank_type_record is None or not blank_type_record.is_active:
        raise BlankServiceError(f"Неизвестный тип бланка: {blank_type}")

    number_from = parse_number_input(number_from_input)
    number_to = parse_number_input(number_to_input)
    if number_to < number_from:
        raise BlankRangeInvalidError("Конечный номер партии меньше начального")
    quantity = number_to - number_from + 1
    if quantity <= 0:
        raise BlankRangeInvalidError("Партия не должна быть пустой")

    width = batch_number_width(number_from_input, number_to_input)
    series_clean = (series or "").strip() or None

    # Проверка пересечения диапазонов в рамках того же center+series+type.
    overlap = db.execute(
        select(BlankForm.full_number)
        .where(
            and_(
                BlankForm.blank_type == blank_type,
                BlankForm.center_id.is_(center_id) if center_id is None else BlankForm.center_id == center_id,
                BlankForm.series.is_(series_clean) if series_clean is None else BlankForm.series == series_clean,
                BlankForm.number_value >= number_from,
                BlankForm.number_value <= number_to,
            )
        )
        .limit(1)
    ).scalar_one_or_none()
    if overlap is not None:
        raise BlankRangeOverlapError(
            f"Диапазон пересекается с уже существующим номером {overlap}"
        )

    batch = BlankBatch(
        center_id=center_id,
        blank_type=blank_type,
        series=series_clean,
        number_from=number_from,
        number_to=number_to,
        number_width=width,
        quantity=quantity,
        received_at=received_at,
        comment=comment,
        created_by_user_id=user_id,
    )
    db.add(batch)
    db.flush()

    forms = [
        BlankForm(
            batch_id=batch.id,
            center_id=center_id,
            blank_type=blank_type,
            series=series_clean,
            number_value=value,
            full_number=format_full_number(series_clean, value, width),
            status=BLANK_STATUS_FREE,
        )
        for value in range(number_from, number_to + 1)
    ]
    db.bulk_save_objects(forms)

    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise BlankRangeOverlapError(
            "Один из номеров уже существует в базе. Партия не создана."
        ) from exc

    write_audit_log(
        db,
        entity_type="blank_batch",
        entity_id=batch.id,
        action="create",
        user_id=user_id or 1,
        center_id=center_id,
        payload_json={
            "blank_type": blank_type,
            "series": series_clean,
            "number_from": number_from,
            "number_to": number_to,
            "quantity": quantity,
        },
    )
    return batch


def _lock_batch(db: Session, batch_id: int) -> BlankBatch | None:
    """Партия под блокировкой строки: создание и удаление её пачек идут по одному."""

    return db.execute(select(BlankBatch).where(BlankBatch.id == batch_id).with_for_update()).scalar_one_or_none()


def _deleted_part_ids():
    return select(BlankBatchPart.id).where(BlankBatchPart.deleted_at.is_not(None))


def _without_active_part():
    """Условие: номер не входит ни в одну действующую пачку.

    Это номера «Без пачки»: в пачку их не брали или их пачку удалили.
    """

    return or_(BlankForm.batch_part_id.is_(None), BlankForm.batch_part_id.in_(_deleted_part_ids()))


def _require_active_part(db: Session, part_id: int) -> None:
    """Окно печати могли открыть до удаления пачки: из удалённой пачки номер не выдаём."""

    part = db.get(BlankBatchPart, part_id)
    if part is None or part.deleted_at is not None:
        raise BlankPartGoneError(
            "Этой пачки больше нет: её удалили. Выберите свою пачку или «Без пачки» заново"
        )


def normalize_batch_part_name(value: str | None) -> str | None:
    """Название пачки одной строкой без лишних пробелов; пустое значит «без названия»."""

    if value is None:
        return None
    cleaned = " ".join("".join(char if char.isprintable() else " " for char in str(value)).split())
    if not cleaned:
        return None
    if len(cleaned) > BLANK_BATCH_PART_NAME_MAX_LENGTH:
        raise BlankPartNameInvalidError(
            f"Название пачки длиннее {BLANK_BATCH_PART_NAME_MAX_LENGTH} символов. Сократите его"
        )
    return cleaned


def split_batch_into_parts(
    db: Session,
    *,
    batch_id: int,
    pack_size: int | None = None,
    ranges: list[tuple[int, int]] | None = None,
    names: list[str | None] | None = None,
    user_id: int | None,
) -> list[BlankBatchPart]:
    """Делает пачки из номеров партии: по заданным диапазонам или поровну.

    Пачка — непрерывный диапазон номеров, который берёт себе один оператор.
    Диапазоны задаются произвольно: из партии 1–10 можно сделать пачки 2–4 и
    6–8. Номера, не вошедшие ни в одну пачку (1, 5, 9, 10), остаются
    свободными без пачки: оператор берёт их, выбрав «Без пачки» в окне печати,
    а позже из них можно сделать новые пачки. Пачки одной партии не
    пересекаются. Размер пачки (pack_size) делит поровну всю партию, поэтому
    подходит только партии, у которой ещё нет пачек.
    ``names`` — названия пачек по порядку диапазонов; пустое название оставляет пачку без него.
    Номера удалённых пачек — тоже номера без пачки: новая пачка забирает их наравне с
    остальными, а номер удалённой пачки новой пачке не достаётся.
    """

    # Два оператора могут нажать кнопку одновременно. Блокировка партии
    # сериализует проверку пересечений с её пачками и создание новых.
    batch = _lock_batch(db, batch_id)
    if batch is None or batch.deleted_at is not None:
        raise BlankServiceError("Партия не найдена")
    if (pack_size is None) == (ranges is None):
        raise BlankRangeInvalidError("Укажите диапазоны пачек или размер пачки")
    if pack_size is not None and pack_size < 1:
        raise BlankRangeInvalidError("Размер пачки должен быть больше нуля")
    batch_parts = list(
        db.execute(
            select(BlankBatchPart)
            .where(BlankBatchPart.batch_id == batch.id)
            .order_by(BlankBatchPart.number_from.asc(), BlankBatchPart.id.asc())
        ).scalars()
    )
    existing_parts = [part for part in batch_parts if part.deleted_at is None]
    deleted_part_ids = [part.id for part in batch_parts if part.deleted_at is not None]

    range_specs = list(ranges) if ranges is not None else []
    if pack_size is not None:
        if existing_parts:
            raise BlankPartsExistError("Партия уже разбита на пачки")
        number_from = batch.number_from
        while number_from <= batch.number_to:
            number_to = min(number_from + pack_size - 1, batch.number_to)
            range_specs.append((number_from, number_to))
            number_from = number_to + 1

    def label(number_from: int, number_to: int) -> str:
        first = format_full_number(batch.series, number_from, batch.number_width)
        if number_from == number_to:
            return first
        return f"{first}–{format_full_number(batch.series, number_to, batch.number_width)}"

    # Проверяем все пачки до первой записи: ошибочная пачка не должна
    # оставлять в партии частично распределённые номера.
    if not range_specs:
        raise BlankRangeInvalidError("Укажите номера хотя бы одной пачки")
    for number_from, number_to in range_specs:
        if number_from < batch.number_from or number_to > batch.number_to:
            raise BlankRangeInvalidError("Номера пачки должны находиться в диапазоне партии")
        if number_from > number_to:
            raise BlankRangeInvalidError("Первый номер пачки не может быть больше последнего")
    ordered = sorted(range_specs)
    for (previous_from, previous_to), (number_from, number_to) in zip(ordered, ordered[1:]):
        if number_from <= previous_to:
            raise BlankRangeInvalidError(
                f"Пачки не должны пересекаться: {label(previous_from, previous_to)} и {label(number_from, number_to)}"
            )
    for number_from, number_to in range_specs:
        for existing in existing_parts:
            if number_from <= existing.number_to and existing.number_from <= number_to:
                raise BlankPartsExistError(
                    f"Номера {label(max(number_from, existing.number_from), min(number_to, existing.number_to))} "
                    f"уже в пачке {existing.part_no}"
                )
    # Партия заводит все свои номера сразу; пропадают они только при очистке
    # бланков. Пачка из одних удалённых номеров была бы пустой.
    for number_from, number_to in range_specs:
        has_numbers = db.execute(
            select(BlankForm.id)
            .where(
                BlankForm.batch_id == batch.id,
                BlankForm.number_value >= number_from,
                BlankForm.number_value <= number_to,
            )
            .limit(1)
        ).first()
        if has_numbers is None:
            removed = (
                f"Номера {label(number_from, number_to)} в партии больше нет: его удалили очисткой"
                if number_from == number_to
                else f"Номеров {label(number_from, number_to)} в партии больше нет: их удалили очисткой"
            )
            raise BlankRangeInvalidError(f"{removed}. Укажите другие номера пачки")
    if names is not None and len(names) != len(range_specs):
        raise BlankPartNameInvalidError("Названий пачек должно быть столько же, сколько пачек")
    part_names = [normalize_batch_part_name(name) for name in names] if names is not None else [None] * len(range_specs)

    # Номер удалённой пачки остаётся занятым: в истории и журнале «Пачка 3» — всегда одна пачка.
    # Тот же номер окно разбивки берёт из next_part_numbers.
    next_part_no = max((existing.part_no for existing in batch_parts), default=0) + 1
    without_part = (
        or_(BlankForm.batch_part_id.is_(None), BlankForm.batch_part_id.in_(deleted_part_ids))
        if deleted_part_ids
        else BlankForm.batch_part_id.is_(None)
    )
    parts: list[BlankBatchPart] = []
    for (number_from, number_to), part_name in zip(range_specs, part_names):
        part = BlankBatchPart(
            batch_id=batch.id,
            part_no=next_part_no + len(parts),
            number_from=number_from,
            number_to=number_to,
            name=part_name,
        )
        db.add(part)
        db.flush()
        db.execute(
            update(BlankForm)
            .where(
                BlankForm.batch_id == batch.id,
                without_part,
                BlankForm.number_value >= number_from,
                BlankForm.number_value <= number_to,
            )
            .values(batch_part_id=part.id)
        )
        parts.append(part)

    payload: dict[str, object] = {
        "pack_size": pack_size,
        "parts": len(parts),
        "ranges": [{"number_from": start, "number_to": end} for start, end in range_specs],
    }
    if any(part_names):
        payload["names"] = part_names
    write_audit_log(
        db,
        entity_type="blank_batch",
        entity_id=batch.id,
        action="split_parts",
        user_id=user_id or 1,
        center_id=batch.center_id,
        payload_json=payload,
    )
    return parts


def get_batch_part(db: Session, part_id: int) -> tuple[BlankBatchPart, BlankBatch]:
    """Действующая пачка вместе с её партией; удалённой пачки и пачек удалённой партии нет."""

    part = db.get(BlankBatchPart, part_id)
    batch = db.get(BlankBatch, part.batch_id) if part is not None else None
    if part is None or part.deleted_at is not None or batch is None or batch.deleted_at is not None:
        raise BlankPartNotFoundError("Пачка не найдена. Обновите страницу")
    return part, batch


def delete_batch_part(db: Session, *, part_id: int, user_id: int | None) -> dict[str, object]:
    """Удаляет пачку: все её номера становятся номерами «Без пачки».

    Свободные номера пачки оператор берёт пунктом «Без пачки» в окне печати, или из них
    делают новую пачку. Выданные, испорченные и аннулированные номера и история выдачи не
    меняются. Номера сохраняют ссылку на удалённую пачку: автоподбор «Без пачки» идёт по её
    собственному порядку, поэтому её выданные номера не заставляют пропускать свободные
    номера без пачки, а её свободные номера не пропускаются из-за чужих выданных.
    """

    part, batch = get_batch_part(db, part_id)
    # Пачки партии создаются и удаляются по одной операции за раз (см. split_batch_into_parts).
    # Пачку перечитываем уже под блокировкой: её могли удалить, пока мы ждали.
    _lock_batch(db, batch.id)
    part = db.execute(
        select(BlankBatchPart).where(BlankBatchPart.id == part_id).execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if part is None or part.deleted_at is not None:
        raise BlankPartNotFoundError("Пачка не найдена. Обновите страницу")

    by_status = {
        status: int(count or 0)
        for status, count in db.execute(
            select(BlankForm.status, func.count(BlankForm.id))
            .where(BlankForm.batch_part_id == part.id)
            .group_by(BlankForm.status)
        ).all()
    }
    part.deleted_at = datetime.now(timezone.utc)
    db.flush()

    result: dict[str, object] = {
        "id": part.id,
        "batch_id": batch.id,
        "part_no": part.part_no,
        "name": part.name,
        "number_from": part.number_from,
        "number_to": part.number_to,
        "free_count": by_status.get(BLANK_STATUS_FREE, 0),
        "issued_count": by_status.get(BLANK_STATUS_ISSUED, 0),
    }
    write_audit_log(
        db,
        entity_type="blank_batch_part",
        entity_id=part.id,
        action="delete",
        user_id=user_id or 1,
        center_id=batch.center_id,
        payload_json={
            "batch_id": batch.id,
            "part_no": part.part_no,
            "name": part.name,
            "number_from": part.number_from,
            "number_to": part.number_to,
            "forms_by_status": by_status,
        },
    )
    return result


def rename_batch_part(db: Session, *, part_id: int, name: str | None, user_id: int | None) -> BlankBatchPart:
    """Присваивает пачке название, меняет его или убирает, если название пустое.

    Номера пачки, её остатки и выбор пачки операторами не меняются: название только
    помогает найти свою пачку в списке «Пачка оператора».
    """

    part, batch = get_batch_part(db, part_id)
    new_name = normalize_batch_part_name(name)
    old_name = part.name
    if new_name == old_name:
        return part
    part.name = new_name
    db.flush()
    write_audit_log(
        db,
        entity_type="blank_batch_part",
        entity_id=part.id,
        action="rename",
        user_id=user_id or 1,
        center_id=batch.center_id,
        payload_json={"batch_id": batch.id, "part_no": part.part_no, "old_name": old_name, "name": new_name},
    )
    return part


def next_part_numbers(db: Session, batch_ids: Iterable[int]) -> dict[int, int]:
    """Номер следующей пачки каждой разбитой партии, как его даст split_batch_into_parts.

    Удалённые пачки учитываются: их номера новым пачкам не достаются. Партии,
    которую не разбивали, здесь нет: её первая пачка — «Пачка 1».
    """

    ids = list(batch_ids)
    if not ids:
        return {}
    rows = db.execute(
        select(BlankBatchPart.batch_id, func.max(BlankBatchPart.part_no))
        .where(BlankBatchPart.batch_id.in_(ids))
        .group_by(BlankBatchPart.batch_id)
    ).all()
    return {batch_id: int(last_part_no or 0) + 1 for batch_id, last_part_no in rows}


def list_batch_parts_with_counts(db: Session, batch_ids: Iterable[int]) -> dict[int, list[dict[str, object]]]:
    """Действующие пачки по партиям с остатками: сколько свободных и выданных бланков в каждой.

    Удалённых пачек здесь нет: их номера показываются как номера «Без пачки».
    """

    ids = list(batch_ids)
    if not ids:
        return {}
    parts = list(
        db.execute(
            select(BlankBatchPart)
            .where(BlankBatchPart.batch_id.in_(ids), BlankBatchPart.deleted_at.is_(None))
            .order_by(BlankBatchPart.batch_id.asc(), BlankBatchPart.part_no.asc())
        ).scalars()
    )
    if not parts:
        return {}
    rows = db.execute(
        select(BlankForm.batch_part_id, BlankForm.status, func.count(BlankForm.id))
        .where(BlankForm.batch_part_id.in_([part.id for part in parts]))
        .group_by(BlankForm.batch_part_id, BlankForm.status)
    ).all()
    counts: dict[int, dict[str, int]] = {}
    for part_id, status, count in rows:
        counts.setdefault(part_id, {})[status] = int(count)

    result: dict[int, list[dict[str, object]]] = {}
    for part in parts:
        part_counts = counts.get(part.id, {})
        result.setdefault(part.batch_id, []).append(
            {
                "id": part.id,
                "part_no": part.part_no,
                "name": part.name,
                "number_from": part.number_from,
                "number_to": part.number_to,
                "free_count": part_counts.get(BLANK_STATUS_FREE, 0),
                "issued_count": part_counts.get(BLANK_STATUS_ISSUED, 0),
            }
        )
    return result


def list_unassigned_free_ranges(db: Session, batch_ids: Iterable[int]) -> dict[int, list[dict[str, int]]]:
    """Свободные номера партий, не вошедшие ни в одну пачку, сжатые в диапазоны.

    Из партии 1–10 с пачками 2–4 и 6–8 получится 1, 5 и 9–10. У партии без
    пачек это все её свободные номера. Номера удалённой пачки тоже здесь.
    Подряд идущие номера — один диапазон: номер минус его порядковый номер в
    партии одинаков у всего диапазона.
    """

    ids = list(batch_ids)
    if not ids:
        return {}
    position = func.row_number().over(partition_by=BlankForm.batch_id, order_by=BlankForm.number_value)
    numbered = (
        select(
            BlankForm.batch_id.label("batch_id"),
            BlankForm.number_value.label("number_value"),
            (BlankForm.number_value - position).label("island"),
        )
        .where(
            BlankForm.batch_id.in_(ids),
            _without_active_part(),
            BlankForm.status == BLANK_STATUS_FREE,
        )
        .subquery()
    )
    first_number = func.min(numbered.c.number_value)
    rows = db.execute(
        select(numbered.c.batch_id, first_number, func.max(numbered.c.number_value), func.count())
        .group_by(numbered.c.batch_id, numbered.c.island)
        .order_by(numbered.c.batch_id.asc(), first_number.asc())
    ).all()
    result: dict[int, list[dict[str, int]]] = {}
    for batch_id, number_from, number_to, count in rows:
        result.setdefault(batch_id, []).append(
            {"number_from": int(number_from), "number_to": int(number_to), "free_count": int(count)}
        )
    return result


def record_manual_pick(db: Session, *, form: BlankForm, user_id: int | None) -> None:
    """Пишет в историю, что номер выбран вручную, а не взят следующим по порядку."""

    write_audit_log(
        db,
        entity_type="blank_form",
        entity_id=form.id,
        action="manual_pick",
        user_id=user_id or 1,
        center_id=form.center_id,
        payload_json={
            "full_number": form.full_number,
            "series": form.series,
            "blank_type": form.blank_type,
            "batch_id": form.batch_id,
            "batch_part_id": form.batch_part_id,
        },
    )


def manual_pick_form(db: Session, *, form_id: int, user_id: int | None) -> BlankForm:
    """Оператор вписал номер вручную: бланк берём только свободный из заведённой партии."""

    form = db.execute(
        select(BlankForm)
        .where(BlankForm.id == form_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if form is None:
        raise BlankServiceError("Бланк не найден")
    if form.status != BLANK_STATUS_FREE:
        raise BlankNotFreeError(f"Бланк {form.full_number} уже не свободен")
    batch = db.get(BlankBatch, form.batch_id)
    if batch is None or batch.deleted_at is not None or batch.comment == AUTO_NUMBER_BATCH_COMMENT:
        raise BlankServiceError("Ручной номер должен принадлежать заведённой партии бланков")
    record_manual_pick(db, form=form, user_id=user_id)
    return form


def list_forms(
    db: Session,
    *,
    blank_type: str | None = None,
    batch_id: int | None = None,
    status: str | None = None,
    center_id: int | None = None,
    search: str | None = None,
    limit: int = 200,
) -> list[BlankForm]:
    query = _build_forms_query(
        blank_type=blank_type,
        batch_id=batch_id,
        status=status,
        center_id=center_id,
        search=search,
    )
    query = query.order_by(BlankForm.number_value.asc(), BlankForm.id.asc()).limit(limit)
    return list(db.execute(query).scalars())


def _build_forms_query(
    *,
    blank_type: str | None = None,
    batch_id: int | None = None,
    status: str | None = None,
    center_id: int | None = None,
    search: str | None = None,
):
    query = select(BlankForm)
    if blank_type == BLANK_VIEW_PAPER_CERTIFICATES:
        query = query.where(
            BlankForm.blank_type == BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE,
            _paper_certificate_forms(),
        )
    elif blank_type:
        query = query.where(BlankForm.blank_type == blank_type)
        if blank_type == BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE:
            query = query.where(_not_paper_certificate_forms())
    if batch_id is not None:
        query = query.where(BlankForm.batch_id == batch_id)
    if status:
        query = query.where(BlankForm.status == status)
    if center_id is not None:
        query = query.where(BlankForm.center_id == center_id)
    search_clean = (search or "").strip()
    if search_clean:
        like = f"%{search_clean}%"
        query = query.outerjoin(Client, Client.id == BlankForm.client_id).outerjoin(
            GeneratedDocument, GeneratedDocument.id == BlankForm.generated_document_id
        )
        query = query.where(
            or_(
                BlankForm.full_number.ilike(like),
                Client.last_name.ilike(like),
                Client.first_name.ilike(like),
                Client.middle_name.ilike(like),
                GeneratedDocument.file_name.ilike(like),
            )
        )
    return query


def list_forms_page(
    db: Session,
    *,
    blank_type: str | None = None,
    batch_id: int | None = None,
    status: str | None = None,
    center_id: int | None = None,
    search: str | None = None,
    limit: int = 50,
    offset: int = 0,
) -> tuple[list[BlankForm], int]:
    query = _build_forms_query(
        blank_type=blank_type,
        batch_id=batch_id,
        status=status,
        center_id=center_id,
        search=search,
    )
    total = int(db.execute(select(func.count()).select_from(query.subquery())).scalar_one() or 0)
    order_by_type = case(
        {code: index for index, (code, _name) in enumerate(NUMBERED_BLANK_TYPES)},
        value=BlankForm.blank_type,
        else_=len(NUMBERED_BLANK_TYPES),
    )
    items = list(
        db.execute(
            query.order_by(order_by_type, BlankForm.number_value.asc(), BlankForm.id.asc())
            .offset(offset)
            .limit(limit)
        ).scalars()
    )
    return items, total


def stats(db: Session, *, center_id: int | None = None) -> list[dict[str, object]]:
    types = list_blank_types(db)
    if not types:
        return []
    type_codes = [bt.code for bt in types]

    query = select(BlankForm.blank_type, BlankForm.status, func.count(BlankForm.id)).where(
        BlankForm.blank_type.in_(type_codes)
    )
    if center_id is not None:
        query = query.where(BlankForm.center_id == center_id)
    rows = db.execute(query.group_by(BlankForm.blank_type, BlankForm.status)).all()

    by_type: dict[str, dict[str, int]] = {
        bt.code: {"free": 0, "issued": 0, "spoiled": 0, "cancelled": 0} for bt in types
    }
    for blank_type, status, count in rows:
        if blank_type in by_type and status in by_type[blank_type]:
            by_type[blank_type][status] = int(count or 0)

    # Справки на бумаге считаем отдельно и вычитаем из «Водительской».
    paper_query = select(BlankForm.status, func.count(BlankForm.id)).where(
        BlankForm.blank_type == BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE,
        _paper_certificate_forms(),
    )
    if center_id is not None:
        paper_query = paper_query.where(BlankForm.center_id == center_id)
    paper = {"free": 0, "issued": 0, "spoiled": 0, "cancelled": 0}
    for status, count in db.execute(paper_query.group_by(BlankForm.status)).all():
        if status in paper:
            paper[status] = int(count or 0)
    driver_bucket = by_type.get(BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE)
    if driver_bucket is not None:
        for status, count in paper.items():
            driver_bucket[status] = max(0, driver_bucket[status] - count)

    result = []
    for bt in types:
        bucket = by_type.get(bt.code, {"free": 0, "issued": 0, "spoiled": 0, "cancelled": 0})
        total = sum(bucket.values())
        result.append(
            {
                "blank_type": bt.code,
                "blank_type_name": bt.name,
                "total": total,
                **bucket,
            }
        )
        if bt.code == BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE:
            result.append(
                {
                    "blank_type": BLANK_VIEW_PAPER_CERTIFICATES,
                    "blank_type_name": BLANK_VIEW_PAPER_CERTIFICATES_NAME,
                    "total": sum(paper.values()),
                    **paper,
                }
            )
    return result


def _not_auto_numbered():
    """Условие: номер заведён партией, а не создан автонумерацией.

    Автономер создаёт окно печати, когда серии нет в заведённых партиях, и не
    расходует его, если печать не состоялась: свободные остатки такой серии
    остаются в базе. Строгому бланку (ВУ) они не подходят: его номер обязан быть
    на настоящем типографском бланке из заведённой партии.
    """

    auto_batches = select(BlankBatch.id).where(BlankBatch.comment == AUTO_NUMBER_BATCH_COMMENT)
    return or_(BlankForm.batch_id.is_(None), BlankForm.batch_id.not_in(auto_batches))


def _not_certificate_series():
    """Условие: серия не справочная (ГТО, 095У, СЭМД и т.д.), даже если партия заведена вручную.

    Строгому бланку ВУ такие серии не подходят: их печатают отдельными справками, а в
    окне водительской комиссии они попадали в список серий.
    """

    return or_(BlankForm.series.is_(None), BlankForm.series.not_in(PAPER_CERTIFICATE_SERIES))


def list_free_series(
    db: Session,
    *,
    blank_type: str,
    center_id: int | None = None,
    strict_only: bool = False,
) -> list[dict[str, object]]:
    # Серию, в которой остались только пропускаемые номера, окну печати не
    # предлагаем: иначе оно застревает на ней, хотя подобрать номер уже нельзя.
    query = select(BlankForm).where(
        BlankForm.blank_type == blank_type,
        BlankForm.status == BLANK_STATUS_FREE,
    )
    if strict_only:
        query = query.where(_not_auto_numbered(), _not_certificate_series())
    if center_id is not None:
        query = query.where(BlankForm.center_id == center_id)
    skip_used = _skip_used_numbers(db, blank_type=blank_type, center_id=center_id)
    if skip_used is not None:
        query = query.where(skip_used)
    forms = list(
        db.execute(query.order_by(BlankForm.number_value.asc(), BlankForm.id.asc()).limit(1000)).scalars()
    )
    grouped: dict[str | None, dict[str, object]] = {}
    for form in forms:
        bucket = grouped.setdefault(
            form.series,
            {
                "series": form.series,
                "free_count": 0,
                "next_form_id": form.id,
                "next_full_number": form.full_number,
            },
        )
        bucket["free_count"] = int(bucket["free_count"]) + 1
    return sorted(
        grouped.values(),
        key=lambda item: ((item["series"] or "") == "", item["series"] or ""),
    )


def _skip_used_numbers(
    db: Session,
    *,
    blank_type: str,
    center_id: int | None,
):
    """Условие для запроса свободных бланков: не предлагать номера, по которым уже была печать.

    Автоподбор идёт дальше наибольшего номера, который в той же партии уже
    выдавали, портили, аннулировали или освобождали, как автонумерация
    водительской и тракторной справок. Освобождённый номер остаётся свободным
    и виден в разделе «Бланки», но сам не предлагается. Считаем по партии, а не
    по серии: партию с меньшими номерами, заведённую позже, пропускать нельзя.
    В разбитой партии у каждой пачки свой порядок: выдача 501 из второй
    пачки не должна пропускать свободные 1–500 первой пачки. Удалённая пачка
    сохраняет свой порядок: её номера ссылаются на неё и после удаления.
    Возвращает None, если ограничивать нечего.
    """

    released_ids = select(AuditLog.entity_id).where(
        AuditLog.entity_type == "blank_form",
        AuditLog.action == "release",
    )
    query = (
        select(BlankForm.batch_id, BlankForm.batch_part_id, func.max(BlankForm.number_value))
        .where(
            BlankForm.blank_type == blank_type,
            or_(BlankForm.status != BLANK_STATUS_FREE, BlankForm.id.in_(released_ids)),
        )
        .group_by(BlankForm.batch_id, BlankForm.batch_part_id)
    )
    if center_id is not None:
        query = query.where(BlankForm.center_id == center_id)

    conditions = []
    for batch_id, part_id, used_up_to in db.execute(query).all():
        if used_up_to is None:
            continue
        in_batch = BlankForm.batch_id.is_(None) if batch_id is None else BlankForm.batch_id == batch_id
        # У номера без пачки сравнение batch_part_id = N даёт в SQL не «ложь», а NULL, и NOT(...)
        # отбрасывал такой номер: выдача 6 из пачки 6–8 прятала от «Без пачки» свободные 1 и 5.
        in_part = (
            BlankForm.batch_part_id.is_(None)
            if part_id is None
            else and_(BlankForm.batch_part_id.is_not(None), BlankForm.batch_part_id == part_id)
        )
        conditions.append(and_(in_batch, in_part, BlankForm.number_value <= used_up_to))
    return not_(or_(*conditions)) if conditions else None


def _outside_parts():
    """Условие: номер заведённой партии, не вошедший ни в одну действующую пачку.

    Такие номера оператор берёт, выбрав «Без пачки» вместо своей пачки; среди
    них и номера удалённых пачек. Остатки автонумерации сюда не входят: «Без
    пачки» — это заведённые бланки.
    """

    return and_(_without_active_part(), _not_auto_numbered())


def get_next_free_form(
    db: Session,
    *,
    blank_type: str,
    center_id: int | None = None,
    series: str | None = None,
    strict_only: bool = False,
    batch_part_id: int | None = None,
    outside_parts: bool = False,
) -> BlankForm | None:
    query = (
        select(BlankForm)
        .where(
            BlankForm.blank_type == blank_type,
            BlankForm.status == BLANK_STATUS_FREE,
        )
        .order_by(BlankForm.number_value.asc(), BlankForm.id.asc())
        .limit(1)
    )
    if strict_only:
        query = query.where(_not_auto_numbered(), _not_certificate_series())
    if batch_part_id is not None:
        _require_active_part(db, batch_part_id)
        query = query.where(BlankForm.batch_part_id == batch_part_id)
    if outside_parts:
        query = query.where(_outside_parts())
    if center_id is not None:
        query = query.where(BlankForm.center_id == center_id)
    lookup_series = normalize_lookup_series(blank_type, series)
    series_clean = (lookup_series or "").strip()
    if lookup_series is not None:
        query = query.where(BlankForm.series == (series_clean or None))
    skip_used = _skip_used_numbers(db, blank_type=blank_type, center_id=center_id)
    if skip_used is not None:
        query = query.where(skip_used)
    return db.execute(query).scalar_one_or_none()


def get_form_by_printed_number(
    db: Session,
    *,
    blank_type: str,
    center_id: int | None,
    series: str,
    number_input: str | int,
    strict_only: bool = False,
    batch_part_id: int | None = None,
    outside_parts: bool = False,
) -> BlankForm | None:
    """Находит конкретный типографский бланк без выбора следующего номера.

    Для строгого бланка (ВУ) вписанный вручную номер должен быть из заведённой партии.
    Пустая серия означает партии, заведённые без серии. У ЛМК серия на бланке не
    печатается, и номер ищется в партиях с любой серией.

    Окно печати пачку не передаёт: номер, вписанный вручную, ищется во всех пачках и
    среди номеров без пачки. С пачкой номер ищется только в ней, с «Без пачки» —
    только среди номеров, не вошедших ни в одну действующую пачку.
    """

    lookup_series = normalize_lookup_series(blank_type, series)
    series_clean = (lookup_series or "").strip()
    number_value = parse_number_input(number_input)
    query = select(BlankForm).where(
        BlankForm.blank_type == blank_type,
        BlankForm.number_value == number_value,
    )
    if lookup_series is not None or blank_type != BLANK_TYPE_LMK_MEDICAL_CERTIFICATE:
        query = query.where(BlankForm.series == (series_clean or None))
    if strict_only:
        query = query.where(_not_auto_numbered(), _not_certificate_series())
    if batch_part_id is not None:
        _require_active_part(db, batch_part_id)
        query = query.where(BlankForm.batch_part_id == batch_part_id)
    if outside_parts:
        query = query.where(_outside_parts())
    if center_id is not None:
        query = query.where(BlankForm.center_id == center_id)
    return db.execute(query.order_by(BlankForm.id.asc()).limit(1)).scalar_one_or_none()


def create_auto_number_form(
    db: Session,
    *,
    blank_type: str,
    center_id: int | None,
    series: str,
    user_id: int | None = None,
) -> BlankForm:
    """Создаёт следующий свободный номер для серий без заранее заведённых бланков."""

    series_clean = (series or "").strip()
    if not series_clean:
        raise BlankRangeInvalidError("Для автонумерации укажите серию или сокращение услуги")

    blank_type_record = get_blank_type(db, blank_type)
    if blank_type_record is None or not blank_type_record.is_active:
        raise BlankServiceError(f"Неизвестный тип бланка: {blank_type}")

    # Автоматические номера образуют одну последовательность внутри медцентра,
    # независимо от типа справки и её серии. Строгие бланки из вручную
    # заведённых партий в этот счётчик не входят.
    #
    # PostgreSQL advisory lock не позволяет двум параллельным запросам получить
    # один и тот же следующий номер, даже если они создают разные серии.
    if db.get_bind().dialect.name == "postgresql":
        db.execute(
            select(
                func.pg_advisory_xact_lock(
                    cast(AUTO_NUMBER_LOCK_NAMESPACE, Integer),
                    cast(int(center_id or 0), Integer),
                )
            )
        )

    batch = db.execute(
        select(BlankBatch)
        .where(
            BlankBatch.deleted_at.is_(None),
            BlankBatch.blank_type == blank_type,
            BlankBatch.center_id.is_(center_id) if center_id is None else BlankBatch.center_id == center_id,
            BlankBatch.series == series_clean,
            BlankBatch.comment == AUTO_NUMBER_BATCH_COMMENT,
        )
        .order_by(BlankBatch.id.asc())
        .limit(1)
        .with_for_update()
    ).scalar_one_or_none()
    if batch is None:
        batch = BlankBatch(
            center_id=center_id,
            blank_type=blank_type,
            series=series_clean,
            number_from=1,
            number_to=0,
            number_width=7,
            quantity=0,
            received_at=date.today(),
            comment=AUTO_NUMBER_BATCH_COMMENT,
            created_by_user_id=user_id,
        )
        db.add(batch)
        db.flush()

    max_number = db.execute(
        select(func.max(BlankForm.number_value))
        .join(BlankBatch, BlankBatch.id == BlankForm.batch_id)
        .where(
            BlankBatch.comment == AUTO_NUMBER_BATCH_COMMENT,
            BlankForm.center_id.is_(center_id) if center_id is None else BlankForm.center_id == center_id,
        )
    ).scalar_one_or_none()
    next_number = int(max_number or 0) + 1

    form = BlankForm(
        batch_id=batch.id,
        center_id=center_id,
        blank_type=blank_type,
        series=series_clean,
        number_value=next_number,
        full_number=format_full_number(series_clean, next_number, 7),
        status=BLANK_STATUS_FREE,
    )
    db.add(form)
    try:
        batch.number_to = max(batch.number_to or 0, next_number)
        batch.quantity = int(batch.quantity or 0) + 1
        db.flush()
    except IntegrityError as exc:
        raise BlankRangeOverlapError("Не удалось присвоить уникальный номер. Повторите попытку.") from exc

    write_audit_log(
        db,
        entity_type="blank_form",
        entity_id=form.id,
        action="auto_create",
        user_id=user_id or 1,
        center_id=center_id,
        payload_json={
            "blank_type": blank_type,
            "series": series_clean,
            "full_number": form.full_number,
        },
    )
    return form


def spoil_form(
    db: Session,
    *,
    form_id: int,
    reason: str | None,
    user_id: int | None,
) -> BlankForm:
    form = db.get(BlankForm, form_id)
    if form is None:
        raise BlankServiceError("Бланк не найден")
    if form.status != BLANK_STATUS_FREE:
        raise BlankServiceError(
            "Помечать как испорченный можно только свободный бланк. "
            "Для выданных используйте аннулирование документа."
        )

    form.status = BLANK_STATUS_SPOILED
    form.spoiled_at = datetime.utcnow()
    form.spoiled_by_user_id = user_id
    form.spoiled_reason = (reason or "").strip() or None
    db.flush()

    write_audit_log(
        db,
        entity_type="blank_form",
        entity_id=form.id,
        action="spoil",
        user_id=user_id or 1,
        center_id=form.center_id,
        payload_json={
            "blank_type": form.blank_type,
            "full_number": form.full_number,
            "reason": form.spoiled_reason,
        },
    )
    return form


def release_form(
    db: Session,
    *,
    form_id: int,
    user_id: int | None,
) -> BlankForm:
    """Возвращает ошибочно выданный, но не использованный номер в свободные."""

    form = db.execute(
        select(BlankForm).where(BlankForm.id == form_id).with_for_update()
    ).scalar_one_or_none()
    if form is None:
        raise BlankServiceError("Бланк не найден")
    if form.status != BLANK_STATUS_ISSUED:
        raise BlankServiceError("Освободить можно только выданный бланк")

    released_at = datetime.utcnow()
    release_reason = "Номер освобождён: печать была запущена по ошибке"
    previous_links = {
        "client_id": form.client_id,
        "encounter_id": form.encounter_id,
        "generated_document_id": form.generated_document_id,
        "client_document_id": form.client_document_id,
        "duplicate_of_form_id": form.duplicate_of_form_id,
    }

    generated_query = select(GeneratedDocument).where(GeneratedDocument.blank_form_id == form.id)
    if form.generated_document_id is not None:
        generated_query = select(GeneratedDocument).where(
            or_(
                GeneratedDocument.blank_form_id == form.id,
                GeneratedDocument.id == form.generated_document_id,
            )
        )
    generated_documents = list(db.execute(generated_query).scalars())
    generated_document_ids: list[int] = []
    for document in generated_documents:
        generated_document_ids.append(document.id)
        document.blank_form_id = None
        document.blank_number_snapshot = None
        if document.document_number == form.full_number:
            document.document_number = None
        if document.cancelled_at is None:
            document.cancelled_at = released_at
            document.cancelled_by_user_id = user_id
            document.cancelled_reason = release_reason

    if generated_document_ids:
        journal_entries = db.execute(
            select(DocumentJournalEntry).where(
                DocumentJournalEntry.generated_document_id.in_(generated_document_ids),
                DocumentJournalEntry.deleted_at.is_(None),
            )
        ).scalars()
        for entry in journal_entries:
            entry.deleted_at = released_at

    client_document_query = select(ClientDocument).where(ClientDocument.blank_form_id == form.id)
    if form.client_document_id is not None:
        client_document_query = select(ClientDocument).where(
            or_(
                ClientDocument.blank_form_id == form.id,
                ClientDocument.id == form.client_document_id,
            )
        )
    for document in db.execute(client_document_query).scalars():
        document.blank_form_id = None
        document.blank_number_snapshot = None

    if form.encounter_id is not None:
        conclusion = f"Выдан номерной бланк медицинского заключения №{form.full_number}"
        entries = db.execute(
            select(MedicalRecordEntry).where(
                MedicalRecordEntry.encounter_id == form.encounter_id,
                MedicalRecordEntry.doctor_role_id == "document",
                MedicalRecordEntry.conclusion == conclusion,
            )
        ).scalars()
        for entry in entries:
            db.delete(entry)

    form.status = BLANK_STATUS_FREE
    form.client_id = None
    form.encounter_id = None
    form.generated_document_id = None
    form.client_document_id = None
    form.issued_at = None
    form.issued_by_user_id = None
    form.cancelled_at = None
    form.cancelled_by_user_id = None
    form.cancelled_reason = None
    # Свободный номер ничьим дубликатом не служит: его выдадут заново.
    form.duplicate_of_form_id = None
    db.flush()

    write_audit_log(
        db,
        entity_type="blank_form",
        entity_id=form.id,
        action="release",
        user_id=user_id or 1,
        center_id=form.center_id,
        payload_json={
            "blank_type": form.blank_type,
            "full_number": form.full_number,
            **previous_links,
        },
    )
    return form


def clear_center_blanks(
    db: Session,
    *,
    center_id: int,
    user_id: int | None,
) -> dict[str, int]:
    """Стирает учёт номерных бланков медцентра, чтобы начать нумерацию заново.

    Номера удаляются из базы, а не помечаются: у blank_forms нет deleted_at, и
    уникальный ключ «медцентр + тип + номер» не дал бы завести тот же диапазон
    повторно. Партии помечаются удалёнными. Сформированные документы остаются —
    у них снимается только ссылка на номер, напечатанный номер сохраняется в
    blank_number_snapshot. Автонумерация по сокращению услуги после очистки
    снова начинается с единицы.
    """

    center_batch_ids = select(BlankBatch.id).where(BlankBatch.center_id == center_id)
    center_forms = or_(BlankForm.center_id == center_id, BlankForm.batch_id.in_(center_batch_ids))
    center_form_ids = select(BlankForm.id).where(center_forms)

    status_counts = {
        status: int(count or 0)
        for status, count in db.execute(
            select(BlankForm.status, func.count(BlankForm.id)).where(center_forms).group_by(BlankForm.status)
        ).all()
    }

    detached_generated = db.execute(
        update(GeneratedDocument)
        .where(GeneratedDocument.blank_form_id.in_(center_form_ids))
        .values(blank_form_id=None)
        .execution_options(synchronize_session=False)
    ).rowcount
    detached_client = db.execute(
        update(ClientDocument)
        .where(ClientDocument.blank_form_id.in_(center_form_ids))
        .values(blank_form_id=None)
        .execution_options(synchronize_session=False)
    ).rowcount
    forms_deleted = db.execute(
        delete(BlankForm).where(center_forms).execution_options(synchronize_session=False)
    ).rowcount
    # Пачки ссылаются на бланки, поэтому удаляются после них.
    db.execute(
        delete(BlankBatchPart)
        .where(BlankBatchPart.batch_id.in_(center_batch_ids))
        .execution_options(synchronize_session=False)
    )
    batches_deleted = db.execute(
        update(BlankBatch)
        .where(BlankBatch.center_id == center_id, BlankBatch.deleted_at.is_(None))
        .values(deleted_at=datetime.utcnow())
        .execution_options(synchronize_session=False)
    ).rowcount
    db.flush()

    result = {
        "batches_deleted": int(batches_deleted or 0),
        "forms_deleted": int(forms_deleted or 0),
        "documents_detached": int(detached_generated or 0) + int(detached_client or 0),
    }
    write_audit_log(
        db,
        entity_type="center",
        entity_id=center_id,
        action="clear_blanks",
        user_id=user_id or 1,
        center_id=center_id,
        payload_json={**result, "forms_by_status": status_counts},
    )
    return result


def clear_free_center_blanks(
    db: Session,
    *,
    center_id: int,
    user_id: int | None,
) -> dict[str, int]:
    """Удаляет свободные номера медцентра, чтобы завести партии заново.

    В отличие от clear_center_blanks выданные, испорченные и аннулированные
    номера остаются вместе с историей выдачи и ссылками документов. Свободные
    номера удаляются из базы, поэтому тот же диапазон можно завести повторно.
    Пачки и партии, в которых не осталось ни одного номера, удаляются; партия с
    выданными номерами остаётся и показывает ноль свободных. Освобождённый
    номер тоже свободный и удаляется вместе с остальными.
    """

    center_batch_ids = select(BlankBatch.id).where(BlankBatch.center_id == center_id)
    free_forms = and_(
        or_(BlankForm.center_id == center_id, BlankForm.batch_id.in_(center_batch_ids)),
        BlankForm.status == BLANK_STATUS_FREE,
    )
    free_form_ids = select(BlankForm.id).where(free_forms)

    free_by_type = {
        blank_type: int(count or 0)
        for blank_type, count in db.execute(
            select(BlankForm.blank_type, func.count(BlankForm.id)).where(free_forms).group_by(BlankForm.blank_type)
        ).all()
    }

    # Свободный номер документам не принадлежит, но ссылка могла остаться в
    # старых данных; без неё внешний ключ не даст удалить номер.
    detached_generated = db.execute(
        update(GeneratedDocument)
        .where(GeneratedDocument.blank_form_id.in_(free_form_ids))
        .values(blank_form_id=None)
        .execution_options(synchronize_session=False)
    ).rowcount
    detached_client = db.execute(
        update(ClientDocument)
        .where(ClientDocument.blank_form_id.in_(free_form_ids))
        .values(blank_form_id=None)
        .execution_options(synchronize_session=False)
    ).rowcount
    forms_deleted = db.execute(
        delete(BlankForm).where(free_forms).execution_options(synchronize_session=False)
    ).rowcount

    db.execute(
        delete(BlankBatchPart)
        .where(
            BlankBatchPart.batch_id.in_(center_batch_ids),
            ~select(BlankForm.id).where(BlankForm.batch_part_id == BlankBatchPart.id).exists(),
        )
        .execution_options(synchronize_session=False)
    )
    batches_deleted = db.execute(
        update(BlankBatch)
        .where(
            BlankBatch.center_id == center_id,
            BlankBatch.deleted_at.is_(None),
            ~select(BlankForm.id).where(BlankForm.batch_id == BlankBatch.id).exists(),
        )
        .values(deleted_at=datetime.utcnow())
        .execution_options(synchronize_session=False)
    ).rowcount
    db.flush()

    result = {
        "batches_deleted": int(batches_deleted or 0),
        "forms_deleted": int(forms_deleted or 0),
        "documents_detached": int(detached_generated or 0) + int(detached_client or 0),
    }
    write_audit_log(
        db,
        entity_type="center",
        entity_id=center_id,
        action="clear_free_blanks",
        user_id=user_id or 1,
        center_id=center_id,
        payload_json={**result, "free_by_type": free_by_type},
    )
    return result


# Номер бланка хранится в INTEGER: номера больше этого в базе нет.
MAX_BLANK_NUMBER_VALUE = 2_147_483_647


@dataclass(frozen=True)
class BlankClearRange:
    """Номера медцентра для выборочной очистки: один номер или диапазон.

    Номера одного типа бланка от number_from до number_to включительно; у одного
    номера они равны. series_spellings=None — любая серия, иначе написания
    серии, которые есть в медцентре: серию сравниваем без учёта регистра, потому
    что справки хранят её так, как её выбрали или ввели («086У» или «086у»).
    """

    blank_type: str
    number_from: int
    number_to: int
    series: str | None = None
    series_spellings: tuple[str, ...] | None = None

    def as_payload(self) -> dict[str, object]:
        return {
            "blank_type": self.blank_type,
            "series": self.series,
            "number_from": self.number_from,
            "number_to": self.number_to,
        }


def _center_forms_condition(center_id: int):
    """Номера медцентра: его собственные и номера его партий, как у полной очистки."""

    center_batch_ids = select(BlankBatch.id).where(BlankBatch.center_id == center_id)
    return or_(BlankForm.center_id == center_id, BlankForm.batch_id.in_(center_batch_ids))


def _clear_type_condition(blank_type: str):
    """Тип бланка как в фильтре раздела: справки на бумаге отдельно от «Водительской»."""

    if blank_type == BLANK_VIEW_PAPER_CERTIFICATES:
        return and_(BlankForm.blank_type == BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE, _paper_certificate_forms())
    if blank_type == BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE:
        return and_(BlankForm.blank_type == blank_type, _not_paper_certificate_forms())
    return BlankForm.blank_type == blank_type


def _clear_range_condition(clear_range: BlankClearRange):
    conditions = [
        _clear_type_condition(clear_range.blank_type),
        BlankForm.number_value >= clear_range.number_from,
        BlankForm.number_value <= clear_range.number_to,
    ]
    if clear_range.series_spellings is not None:
        conditions.append(BlankForm.series.in_(clear_range.series_spellings))
    return and_(*conditions)


def _parse_clear_number(value: str | int | None) -> int:
    """Номер из окна очистки: только цифры.

    parse_number_input отбрасывает всё, кроме цифр: «АА000005» стал бы номером 5
    любой серии, а «5-10» — номером 510. Для удаления так нельзя, серию вводят в
    отдельное поле.
    """

    if isinstance(value, int):
        return value
    text = str(value or "").strip()
    if not text:
        raise BlankRangeInvalidError("Не указан номер")
    if not re.fullmatch(r"[0-9]+", text):
        raise BlankRangeInvalidError(f"Номер вводите только цифрами, без серии: {text}")
    return int(text)


def resolve_clear_range(
    db: Session,
    *,
    center_id: int,
    blank_type: str | None,
    series: str | None,
    number_from: str | int | None,
    number_to: str | int | None,
) -> BlankClearRange:
    """Проверяет выбор из окна очистки: тип бланка, серию и номер или диапазон.

    Пустой number_to — один номер number_from. Пустая серия — любая серия.
    """

    blank_type_code = str(blank_type or "").strip()
    if not blank_type_code:
        raise BlankRangeInvalidError("Выберите тип бланка")
    if blank_type_code != BLANK_VIEW_PAPER_CERTIFICATES and get_blank_type(db, blank_type_code) is None:
        raise BlankRangeInvalidError(f"Неизвестный тип бланка: {blank_type_code}")

    first = _parse_clear_number(number_from)
    last = first if str("" if number_to is None else number_to).strip() == "" else _parse_clear_number(number_to)
    if first < 0 or last < 0:
        raise BlankRangeInvalidError("Номер не может быть отрицательным")
    if last < first:
        raise BlankRangeInvalidError("Последний номер диапазона меньше первого")
    if first > MAX_BLANK_NUMBER_VALUE:
        raise BlankRangeInvalidError(f"Слишком большой номер: {first}")
    last = min(last, MAX_BLANK_NUMBER_VALUE)

    series_clean = str(series or "").strip()
    lookup_type = (
        BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE if blank_type_code == BLANK_VIEW_PAPER_CERTIFICATES else blank_type_code
    )
    # «ЛМК» в поле серии называет тип бланка: на бланках ЛМК серии нет.
    if normalize_lookup_series(lookup_type, series_clean) is None:
        series_clean = ""
    spellings: tuple[str, ...] | None = None
    if series_clean:
        target = series_clean.casefold()
        existing = db.execute(
            select(BlankForm.series)
            .where(
                _center_forms_condition(center_id),
                _clear_type_condition(blank_type_code),
                BlankForm.series.is_not(None),
            )
            .distinct()
        ).scalars()
        spellings = tuple(sorted({value for value in existing if value.strip().casefold() == target}))

    return BlankClearRange(
        blank_type=blank_type_code,
        number_from=first,
        number_to=last,
        series=series_clean or None,
        series_spellings=spellings,
    )


def preview_center_blanks_clear(
    db: Session,
    *,
    center_id: int,
    clear_range: BlankClearRange | None = None,
) -> dict[str, object]:
    """Сколько номеров и в каких статусах попадёт под очистку; ничего не меняет.

    Окно очистки показывает это до подтверждения. Без диапазона считаются все
    номера медцентра, как у полной очистки.
    """

    condition = _center_forms_condition(center_id)
    if clear_range is not None:
        condition = and_(condition, _clear_range_condition(clear_range))

    counts = {
        BLANK_STATUS_FREE: 0,
        BLANK_STATUS_ISSUED: 0,
        BLANK_STATUS_SPOILED: 0,
        BLANK_STATUS_CANCELLED: 0,
    }
    total = 0
    for status, count in db.execute(
        select(BlankForm.status, func.count(BlankForm.id)).where(condition).group_by(BlankForm.status)
    ).all():
        total += int(count or 0)
        if status in counts:
            counts[status] = int(count or 0)

    preview: dict[str, object] = {"total": total, **counts, "first_number": None, "last_number": None, "series": []}
    if clear_range is not None and total:
        numbers = select(BlankForm.full_number).where(condition).limit(1)
        preview["first_number"] = db.execute(
            numbers.order_by(BlankForm.number_value.asc(), BlankForm.id.asc())
        ).scalar_one_or_none()
        preview["last_number"] = db.execute(
            numbers.order_by(BlankForm.number_value.desc(), BlankForm.id.desc())
        ).scalar_one_or_none()
        preview["series"] = sorted(
            set(db.execute(select(BlankForm.series).where(condition).distinct()).scalars()),
            key=lambda value: (value is not None, value or ""),
        )
    return preview


def clear_center_blank_range(
    db: Session,
    *,
    center_id: int,
    clear_range: BlankClearRange,
    only_free: bool,
    user_id: int | None,
) -> dict[str, int]:
    """Удаляет из базы один номер или диапазон номеров медцентра.

    only_free — как «Очистить свободные»: удаляются только свободные номера, а
    выданные, испорченные и аннулированные остаются вместе с историей выдачи.
    Иначе — как «Очистить бланки»: номера удаляются в любом статусе, документы
    остаются и теряют только ссылку на номер (напечатанный номер хранится в
    blank_number_snapshot). Удалённые номера можно завести заново. Пачки и
    партии, в которых после этого не осталось номеров, удаляются; другие партии
    медцентра не трогаются.
    """

    in_range = and_(_center_forms_condition(center_id), _clear_range_condition(clear_range))
    targets = and_(in_range, BlankForm.status == BLANK_STATUS_FREE) if only_free else in_range
    target_ids = select(BlankForm.id).where(targets)

    status_counts = {
        status: int(count or 0)
        for status, count in db.execute(
            select(BlankForm.status, func.count(BlankForm.id)).where(in_range).group_by(BlankForm.status)
        ).all()
    }
    touched = db.execute(select(BlankForm.batch_id, BlankForm.batch_part_id).where(targets).distinct()).all()
    batch_ids = sorted({batch_id for batch_id, _part_id in touched if batch_id is not None})
    part_ids = sorted({part_id for _batch_id, part_id in touched if part_id is not None})

    detached_generated = db.execute(
        update(GeneratedDocument)
        .where(GeneratedDocument.blank_form_id.in_(target_ids))
        .values(blank_form_id=None)
        .execution_options(synchronize_session=False)
    ).rowcount
    detached_client = db.execute(
        update(ClientDocument)
        .where(ClientDocument.blank_form_id.in_(target_ids))
        .values(blank_form_id=None)
        .execution_options(synchronize_session=False)
    ).rowcount
    forms_deleted = db.execute(
        delete(BlankForm).where(targets).execution_options(synchronize_session=False)
    ).rowcount

    emptied_batch_ids: list[int] = []
    if batch_ids:
        emptied_batch_ids = list(
            db.execute(
                select(BlankBatch.id).where(
                    BlankBatch.id.in_(batch_ids),
                    BlankBatch.deleted_at.is_(None),
                    ~select(BlankForm.id).where(BlankForm.batch_id == BlankBatch.id).exists(),
                )
            ).scalars()
        )
    # Номера ссылаются на пачки, поэтому пустые пачки удаляются после номеров.
    if part_ids or emptied_batch_ids:
        db.execute(
            delete(BlankBatchPart)
            .where(
                or_(BlankBatchPart.id.in_(part_ids), BlankBatchPart.batch_id.in_(emptied_batch_ids)),
                ~select(BlankForm.id).where(BlankForm.batch_part_id == BlankBatchPart.id).exists(),
            )
            .execution_options(synchronize_session=False)
        )
    if emptied_batch_ids:
        db.execute(
            update(BlankBatch)
            .where(BlankBatch.id.in_(emptied_batch_ids))
            .values(deleted_at=datetime.utcnow())
            .execution_options(synchronize_session=False)
        )
    db.flush()

    result = {
        "batches_deleted": len(emptied_batch_ids),
        "forms_deleted": int(forms_deleted or 0),
        "documents_detached": int(detached_generated or 0) + int(detached_client or 0),
        "forms_kept": (
            sum(count for status, count in status_counts.items() if status != BLANK_STATUS_FREE) if only_free else 0
        ),
    }
    write_audit_log(
        db,
        entity_type="center",
        entity_id=center_id,
        action="clear_free_blanks" if only_free else "clear_blanks",
        user_id=user_id or 1,
        center_id=center_id,
        payload_json={**result, "range": clear_range.as_payload(), "forms_by_status": status_counts},
    )
    return result


def issue_next_blank(
    db: Session,
    *,
    blank_type: str,
    client_id: int,
    center_id: int | None,
    encounter_id: int | None = None,
    generated_document_id: int | None = None,
    client_document_id: int | None = None,
    user_id: int | None = None,
) -> BlankForm:
    """Выдаёт следующий свободный номер бланка.

    Идемпотентность:
    * если ``generated_document_id`` уже привязан к бланку — возвращаем его
      без новой выдачи;
    * аналогично для ``client_document_id``.
    """

    if center_id is None:
        raise BlankIssuanceContextError(
            "Нельзя выдать номерной бланк без center_id. Сформируйте документ в контексте обращения."
        )
    if encounter_id is None:
        raise BlankIssuanceContextError(
            "Нельзя выдать номерной бланк без encounter_id. Сформируйте документ по уже оформленному обращению."
        )

    if generated_document_id is not None:
        existing = db.execute(
            select(BlankForm).where(BlankForm.generated_document_id == generated_document_id)
        ).scalar_one_or_none()
        if existing is not None:
            return existing
    if client_document_id is not None:
        existing = db.execute(
            select(BlankForm).where(BlankForm.client_document_id == client_document_id)
        ).scalar_one_or_none()
        if existing is not None:
            return existing

    blank_type_record = get_blank_type(db, blank_type)
    if blank_type_record is None or not blank_type_record.is_active:
        raise BlankServiceError(f"Неизвестный тип бланка: {blank_type}")

    # PostgreSQL: SELECT ... FOR UPDATE SKIP LOCKED — конкурентные транзакции
    # пропускают заблокированные строки и выдают разные номера.
    query = (
        select(BlankForm)
        .where(
            BlankForm.blank_type == blank_type,
            BlankForm.status == BLANK_STATUS_FREE,
        )
        .where(_not_auto_numbered())
        .order_by(BlankForm.number_value.asc(), BlankForm.id.asc())
        .limit(1)
        .with_for_update(skip_locked=True)
    )
    if center_id is not None:
        query = query.where(BlankForm.center_id == center_id)
    skip_used = _skip_used_numbers(db, blank_type=blank_type, center_id=center_id)
    if skip_used is not None:
        query = query.where(skip_used)

    form: BlankForm | None = db.execute(query).scalar_one_or_none()
    if form is None:
        raise NoFreeBlankError(
            f"Нет свободных бланков для типа «{blank_type_record.name}». "
            "Добавьте новую партию в разделе «Бланки»."
        )

    form.status = BLANK_STATUS_ISSUED
    form.client_id = client_id
    form.encounter_id = encounter_id
    form.generated_document_id = generated_document_id
    form.client_document_id = client_document_id
    form.issued_at = datetime.utcnow()
    form.issued_by_user_id = user_id
    db.flush()

    write_audit_log(
        db,
        entity_type="blank_form",
        entity_id=form.id,
        action="issue",
        user_id=user_id or 1,
        center_id=form.center_id,
        payload_json={
            "blank_type": form.blank_type,
            "full_number": form.full_number,
            "batch_id": form.batch_id,
            "batch_part_id": form.batch_part_id,
            "client_id": client_id,
            "encounter_id": encounter_id,
            "generated_document_id": generated_document_id,
            "client_document_id": client_document_id,
        },
    )
    return form


def _issued_to_same_encounter(original: BlankForm, form: BlankForm) -> bool:
    return (
        original.status == BLANK_STATUS_ISSUED
        and original.blank_type == form.blank_type
        and original.client_id == form.client_id
        and original.encounter_id == form.encounter_id
    )


def _duplicate_root(db: Session, form: BlankForm) -> BlankForm:
    """Первый бланк цепочки: дубликат дубликата ссылается на тот же первоначальный бланк."""

    seen = {form.id}
    while form.duplicate_of_form_id is not None and form.duplicate_of_form_id not in seen:
        original = db.get(BlankForm, form.duplicate_of_form_id)
        if original is None or not _issued_to_same_encounter(original, form):
            break
        seen.add(original.id)
        form = original
    return form


def find_duplicate_original(
    db: Session,
    *,
    blank_type: str,
    client_id: int,
    encounter_id: int,
) -> BlankForm | None:
    """Первоначальный бланк, дубликат которого печатают в этом обращении.

    Дубликат печатают в обращении, где справка уже выдана: в нём осмотры и заключение.
    Берём последний выданный обращению бланк и идём по ссылкам до первого, поэтому и второй
    дубликат ссылается на первоначальный бланк: его серию и номер МИАЦ ждёт в duplicateId.
    """

    latest = db.execute(
        select(BlankForm)
        .where(
            BlankForm.blank_type == blank_type,
            BlankForm.client_id == client_id,
            BlankForm.encounter_id == encounter_id,
            BlankForm.status == BLANK_STATUS_ISSUED,
        )
        .order_by(BlankForm.issued_at.desc().nulls_last(), BlankForm.id.desc())
        .limit(1)
    ).scalar_one_or_none()
    return _duplicate_root(db, latest) if latest is not None else None


def duplicate_original_of(db: Session, form: BlankForm) -> BlankForm | None:
    """Первоначальный бланк, дубликатом которого выдан этот бланк, или None.

    Ссылка действует, пока первоначальный бланк выдан тому же обращению: освобождённый
    номер выдадут другому пациенту, и дубликатом его бланк больше не считается.
    """

    if form.duplicate_of_form_id is None:
        return None
    original = db.get(BlankForm, form.duplicate_of_form_id)
    if original is None or not _issued_to_same_encounter(original, form):
        return None
    return original


DUPLICATE_NEEDS_NEW_BLANK = "Дубликат печатают на новом бланке. Нажмите «Найти номер», чтобы взять свободный номер."


def _duplicate_original_for_issue(
    db: Session,
    *,
    form: BlankForm,
    original_form_id: int,
    client_id: int,
    encounter_id: int,
) -> BlankForm:
    original = db.get(BlankForm, original_form_id)
    if (
        original is None
        or original.status != BLANK_STATUS_ISSUED
        or original.blank_type != form.blank_type
        or original.client_id != client_id
        or original.encounter_id != encounter_id
    ):
        raise BlankDuplicateError(
            "Первоначальный бланк не найден среди выданных этому обращению. Откройте окно печати заново."
        )
    root = _duplicate_root(db, original)
    if form.id in {original.id, root.id}:
        raise BlankDuplicateError(DUPLICATE_NEEDS_NEW_BLANK)
    return root


def issue_specific_blank(
    db: Session,
    *,
    form_id: int,
    blank_type: str,
    client_id: int,
    center_id: int | None,
    encounter_id: int | None = None,
    generated_document_id: int | None = None,
    client_document_id: int | None = None,
    user_id: int | None = None,
    allow_reuse: bool = False,
    duplicate_of_form_id: int | None = None,
) -> BlankForm:
    """Выдаёт выбранный оператором номер.

    duplicate_of_form_id — печать дубликата: выданный этому обращению первоначальный бланк.
    Новый бланк получает ссылку на первый бланк цепочки дубликатов. Сторона того же
    дубликата (оборот после лицевой) снова берёт уже выданный ему номер.
    """

    if center_id is None:
        raise BlankIssuanceContextError(
            "Нельзя выдать номерной бланк без center_id. Сформируйте документ в контексте обращения."
        )
    if encounter_id is None:
        raise BlankIssuanceContextError(
            "Нельзя выдать номерной бланк без encounter_id. Сформируйте документ по уже оформленному обращению."
        )

    # /forms/next и /forms/exact только показывают номер. Пока оператор
    # заполнял окно, другой мог его выдать. Перечитываем строку под блокировкой,
    # включая уже загруженный в identity map экземпляр из document_generator.
    form = db.execute(
        select(BlankForm)
        .where(BlankForm.id == form_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if form is None:
        raise BlankServiceError("Бланк не найден")
    if form.blank_type != blank_type:
        raise BlankServiceError("Выбранный бланк не соответствует типу документа")
    if form.center_id != center_id:
        raise BlankServiceError("Выбранный бланк относится к другому медцентру")
    batch = db.get(BlankBatch, form.batch_id)
    if batch is None or batch.deleted_at is not None:
        raise BlankServiceError("Партия выбранного бланка недоступна")
    original = (
        _duplicate_original_for_issue(
            db,
            form=form,
            original_form_id=duplicate_of_form_id,
            client_id=client_id,
            encounter_id=encounter_id,
        )
        if duplicate_of_form_id is not None
        else None
    )
    if (
        allow_reuse
        and form.status == BLANK_STATUS_ISSUED
        and form.client_id == client_id
        and form.encounter_id == encounter_id
    ):
        # Обычной справкой выданный номер задним числом дубликатом не становится.
        if original is not None and form.duplicate_of_form_id != original.id:
            raise BlankDuplicateError(DUPLICATE_NEEDS_NEW_BLANK)
        return form
    if form.status != BLANK_STATUS_FREE:
        raise BlankServiceError("Выбранный бланк уже занят. Найдите следующий свободный номер.")

    form.status = BLANK_STATUS_ISSUED
    form.client_id = client_id
    form.encounter_id = encounter_id
    form.generated_document_id = generated_document_id
    form.client_document_id = client_document_id
    form.issued_at = datetime.utcnow()
    form.issued_by_user_id = user_id
    form.duplicate_of_form_id = original.id if original is not None else None
    db.flush()

    payload_json = {
        "blank_type": form.blank_type,
        "full_number": form.full_number,
        "batch_id": form.batch_id,
        "batch_part_id": form.batch_part_id,
        "client_id": client_id,
        "encounter_id": encounter_id,
        "generated_document_id": generated_document_id,
        "client_document_id": client_document_id,
        "mode": "specific",
    }
    if original is not None:
        payload_json["duplicate_of_form_id"] = original.id
        payload_json["duplicate_of_full_number"] = original.full_number
    write_audit_log(
        db,
        entity_type="blank_form",
        entity_id=form.id,
        action="issue",
        user_id=user_id or 1,
        center_id=form.center_id,
        payload_json=payload_json,
    )
    return form


def cancel_for_generated_document(
    db: Session,
    *,
    generated_document_id: int,
    reason: str | None,
    user_id: int | None,
) -> BlankForm | None:
    form = db.execute(
        select(BlankForm).where(BlankForm.generated_document_id == generated_document_id)
    ).scalar_one_or_none()
    if form is None or form.status != BLANK_STATUS_ISSUED:
        return form

    form.status = BLANK_STATUS_CANCELLED
    form.cancelled_at = datetime.utcnow()
    form.cancelled_by_user_id = user_id
    form.cancelled_reason = (reason or "").strip() or None
    db.flush()

    write_audit_log(
        db,
        entity_type="blank_form",
        entity_id=form.id,
        action="cancel",
        user_id=user_id or 1,
        center_id=form.center_id,
        payload_json={
            "blank_type": form.blank_type,
            "full_number": form.full_number,
            "generated_document_id": generated_document_id,
            "reason": form.cancelled_reason,
        },
    )
    return form


def spoil_for_generated_document(
    db: Session,
    *,
    generated_document_id: int,
    reason: str | None,
    user_id: int | None,
) -> BlankForm | None:
    document = db.get(GeneratedDocument, generated_document_id)
    form = db.get(BlankForm, document.blank_form_id) if document is not None and document.blank_form_id else None
    if form is None:
        form = db.execute(
            select(BlankForm).where(BlankForm.generated_document_id == generated_document_id)
        ).scalar_one_or_none()
    if form is None:
        return None
    if form.status != BLANK_STATUS_ISSUED:
        return form

    form.status = BLANK_STATUS_SPOILED
    form.spoiled_at = datetime.utcnow()
    form.spoiled_by_user_id = user_id
    form.spoiled_reason = (reason or "").strip() or "Испорчен при печати"
    db.flush()

    if document is not None and document.cancelled_at is None:
        document.cancelled_at = datetime.utcnow()
        document.cancelled_by_user_id = user_id
        document.cancelled_reason = form.spoiled_reason
        db.flush()

    write_audit_log(
        db,
        entity_type="blank_form",
        entity_id=form.id,
        action="spoil_after_print",
        user_id=user_id or 1,
        center_id=form.center_id,
        payload_json={
            "blank_type": form.blank_type,
            "full_number": form.full_number,
            "generated_document_id": generated_document_id,
            "reason": form.spoiled_reason,
        },
    )
    return form



def resolve_required_blank_type(
    template: DocumentTemplate,
    *,
    print_variant: str | None = None,
) -> str | None:
    if str(print_variant or "").strip().casefold() in {"guard", "chod"}:
        return BLANK_TYPE_GUARD_MEDICAL_CERTIFICATE
    if str(print_variant or "").strip().casefold() == "gims":
        return BLANK_TYPE_GIMS_MEDICAL_CERTIFICATE
    if str(print_variant or "").strip().casefold() in {"lmk", "lmk_title", "lmk_certificate"}:
        return BLANK_TYPE_LMK_MEDICAL_CERTIFICATE

    if not template.requires_numbered_blank:
        return None

    blank_type = (template.blank_type or "").strip()
    if not blank_type:
        raise BlankServiceError(
            f"Для шаблона {template.name!r} включен номерной бланк, но не задан blank_type."
        )
    return blank_type


def reuse_blank_for_existing_document(
    db: Session,
    *,
    blank_type: str,
    client_id: int,
    encounter_id: int | None,
    template_id: int,
) -> BlankForm | None:
    """Если для этого клиента/encounter/template уже выдавался номер — возвращаем его."""

    query = (
        select(BlankForm)
        .join(GeneratedDocument, GeneratedDocument.id == BlankForm.generated_document_id)
        .where(
            BlankForm.blank_type == blank_type,
            BlankForm.status.in_([BLANK_STATUS_ISSUED, BLANK_STATUS_CANCELLED]),
            GeneratedDocument.client_id == client_id,
            GeneratedDocument.template_id == template_id,
        )
        .order_by(GeneratedDocument.id.desc())
        .limit(1)
    )
    if encounter_id is not None:
        query = query.where(GeneratedDocument.encounter_id == encounter_id)
    else:
        query = query.where(GeneratedDocument.encounter_id.is_(None))
    return db.execute(query).scalar_one_or_none()


def enrich_form_for_read(
    db: Session, form: BlankForm
) -> dict[str, object]:
    """Готовит словарь под BlankFormRead с подтянутыми полями для UI."""

    payload = {
        "id": form.id,
        "batch_id": form.batch_id,
        "batch_part_id": form.batch_part_id,
        "center_id": form.center_id,
        "blank_type": form.blank_type,
        "series": form.series,
        "number_value": form.number_value,
        "full_number": form.full_number,
        "status": form.status,
        "client_id": form.client_id,
        "encounter_id": form.encounter_id,
        "client_document_id": form.client_document_id,
        "generated_document_id": form.generated_document_id,
        "issued_at": form.issued_at,
        "issued_by_user_id": form.issued_by_user_id,
        "spoiled_at": form.spoiled_at,
        "spoiled_by_user_id": form.spoiled_by_user_id,
        "spoiled_reason": form.spoiled_reason,
        "cancelled_at": form.cancelled_at,
        "cancelled_by_user_id": form.cancelled_by_user_id,
        "cancelled_reason": form.cancelled_reason,
        "client_full_name": None,
        "document_label": None,
        "issued_by_name": None,
        "duplicate_of_form_id": None,
        "duplicate_of_full_number": None,
        "duplicate_of_issued_at": None,
        "is_paper_certificate": False,
    }
    original = duplicate_original_of(db, form)
    if original is not None:
        payload["duplicate_of_form_id"] = original.id
        payload["duplicate_of_full_number"] = original.full_number
        payload["duplicate_of_issued_at"] = original.issued_at
    if form.blank_type == BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE and form.series in PAPER_CERTIFICATE_SERIES:
        batch = db.get(BlankBatch, form.batch_id) if form.batch_id else None
        payload["is_paper_certificate"] = batch is not None and is_paper_certificate_series(
            form.series, batch.comment
        )
    if form.client_id:
        client = db.get(Client, form.client_id)
        if client is not None:
            payload["client_full_name"] = " ".join(
                part for part in [client.last_name, client.first_name, client.middle_name] if part
            ).strip()
    if form.generated_document_id:
        document = db.get(GeneratedDocument, form.generated_document_id)
        if document is not None:
            payload["document_label"] = document.file_name
    if form.issued_by_user_id:
        user = db.get(User, form.issued_by_user_id)
        if user is not None:
            payload["issued_by_name"] = user.full_name
    return payload


