from datetime import date, datetime

from sqlalchemy import (
    Boolean,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.models.mixins import TimestampMixin


# Допустимые статусы конкретного бланка.
BLANK_STATUS_FREE = "free"
BLANK_STATUS_ISSUED = "issued"
BLANK_STATUS_SPOILED = "spoiled"
BLANK_STATUS_CANCELLED = "cancelled"
BLANK_STATUSES = (BLANK_STATUS_FREE, BLANK_STATUS_ISSUED, BLANK_STATUS_SPOILED, BLANK_STATUS_CANCELLED)

# Длина названия пачки: ФИО оператора или место хранения пачки.
BLANK_BATCH_PART_NAME_MAX_LENGTH = 120

# Стартовый набор типов номерных бланков.
BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE = "driver_medical_certificate"
BLANK_TYPE_GIMS_MEDICAL_CERTIFICATE = "gims_medical_certificate"
BLANK_TYPE_TRACTOR_MEDICAL_CERTIFICATE = "tractor_medical_certificate"
BLANK_TYPE_GUARD_MEDICAL_CERTIFICATE = "guard_medical_certificate"
BLANK_TYPE_LMK_MEDICAL_CERTIFICATE = "lmk_medical_certificate"
NUMBERED_BLANK_TYPES = (
    (
        BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE,
        "Водительская",
    ),
    (
        BLANK_TYPE_GIMS_MEDICAL_CERTIFICATE,
        "ГИМС",
    ),
    (
        BLANK_TYPE_TRACTOR_MEDICAL_CERTIFICATE,
        "Тракторная",
    ),
    (
        BLANK_TYPE_GUARD_MEDICAL_CERTIFICATE,
        "Охранная",
    ),
    (
        BLANK_TYPE_LMK_MEDICAL_CERTIFICATE,
        "ЛМК",
    ),
)


class BlankType(TimestampMixin, Base):
    """Справочник типов номерных бланков."""

    __tablename__ = "blank_types"

    id: Mapped[int] = mapped_column(primary_key=True)
    code: Mapped[str] = mapped_column(String(80), unique=True, index=True)
    name: Mapped[str] = mapped_column(String(255))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)


class BlankBatch(TimestampMixin, Base):
    """Партия номерных бланков, поступившая в центр."""

    __tablename__ = "blank_batches"

    id: Mapped[int] = mapped_column(primary_key=True)
    center_id: Mapped[int | None] = mapped_column(ForeignKey("centers.id"), nullable=True, index=True)
    blank_type: Mapped[str] = mapped_column(String(80), index=True)
    series: Mapped[str | None] = mapped_column(String(40), nullable=True, index=True)
    number_from: Mapped[int] = mapped_column(Integer)
    number_to: Mapped[int] = mapped_column(Integer)
    number_width: Mapped[int] = mapped_column(Integer, default=6)
    quantity: Mapped[int] = mapped_column(Integer)
    received_at: Mapped[date | None] = mapped_column(Date, nullable=True)
    comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by_user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class BlankForm(TimestampMixin, Base):
    """Конкретный номерной бланк."""

    __tablename__ = "blank_forms"

    id: Mapped[int] = mapped_column(primary_key=True)
    batch_id: Mapped[int] = mapped_column(ForeignKey("blank_batches.id"), index=True)
    center_id: Mapped[int | None] = mapped_column(ForeignKey("centers.id"), nullable=True, index=True)
    blank_type: Mapped[str] = mapped_column(String(80), index=True)
    series: Mapped[str | None] = mapped_column(String(40), nullable=True, index=True)
    number_value: Mapped[int] = mapped_column(Integer, index=True)
    full_number: Mapped[str] = mapped_column(String(80), index=True)
    status: Mapped[str] = mapped_column(String(20), default=BLANK_STATUS_FREE, index=True)

    client_id: Mapped[int | None] = mapped_column(ForeignKey("clients.id"), nullable=True, index=True)
    encounter_id: Mapped[int | None] = mapped_column(ForeignKey("encounters.id"), nullable=True, index=True)
    client_document_id: Mapped[int | None] = mapped_column(
        ForeignKey("client_documents.id"), nullable=True, index=True
    )
    generated_document_id: Mapped[int | None] = mapped_column(
        ForeignKey("generated_documents.id"), nullable=True, index=True
    )

    issued_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    issued_by_user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    spoiled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    spoiled_by_user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    spoiled_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    cancelled_by_user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    cancelled_reason: Mapped[str | None] = mapped_column(Text, nullable=True)

    # Пачка партии, которую оператор взял себе; NULL — номер не входит ни в одну пачку.
    # Номер удалённой пачки сохраняет ссылку на неё, но считается номером «Без пачки».
    batch_part_id: Mapped[int | None] = mapped_column(
        ForeignKey("blank_batch_parts.id"), nullable=True, index=True
    )

    # Бланк выдан дубликатом утраченной справки: ссылка на первоначальный бланк того же
    # обращения. Дубликат печатают на новом номере, первоначальный бланк остаётся выданным;
    # его серию и номер МИАЦ получает в duplicateId. NULL — обычная выдача. Очистка бланков
    # удаляет номера одним запросом, поэтому удалённый первоначальный бланк обнуляет ссылку.
    duplicate_of_form_id: Mapped[int | None] = mapped_column(
        ForeignKey("blank_forms.id", ondelete="SET NULL"), nullable=True, index=True
    )

    __table_args__ = (
        UniqueConstraint(
            "center_id", "blank_type", "full_number", name="uq_blank_forms_center_type_number"
        ),
        Index("ix_blank_forms_pick", "blank_type", "center_id", "status", "number_value"),
    )


class BlankBatchPart(TimestampMixin, Base):
    """Пачка внутри партии: непрерывный диапазон номеров, который берёт один оператор."""

    __tablename__ = "blank_batch_parts"

    id: Mapped[int] = mapped_column(primary_key=True)
    batch_id: Mapped[int] = mapped_column(ForeignKey("blank_batches.id"), index=True)
    part_no: Mapped[int] = mapped_column(Integer)
    number_from: Mapped[int] = mapped_column(Integer)
    number_to: Mapped[int] = mapped_column(Integer)
    # Название, присвоенное пачке: чья она или где лежит («Иванова», «Кабинет 2»).
    # По нему оператор находит свою пачку при печати. NULL — названия нет, пачка «Пачка N».
    name: Mapped[str | None] = mapped_column(String(BLANK_BATCH_PART_NAME_MAX_LENGTH), nullable=True)
    # Пачку удалили: её номера стали номерами «Без пачки». Номера по-прежнему ссылаются на
    # удалённую пачку, чтобы автоподбор шёл по её собственному порядку (см. _skip_used_numbers),
    # а номер удалённой пачки не достаётся новой: пачки партии нумеруются дальше.
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    __table_args__ = (UniqueConstraint("batch_id", "part_no", name="uq_blank_batch_parts_batch_no"),)
