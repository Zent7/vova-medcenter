from datetime import date, datetime

from pydantic import BaseModel, Field, model_validator


class BlankTypeRead(BaseModel):
    id: int
    code: str
    name: str
    is_active: bool

    model_config = {"from_attributes": True}


class BlankSeriesRead(BaseModel):
    series: str | None = None
    free_count: int
    next_form_id: int | None = None
    next_full_number: str | None = None


class BlankBatchBase(BaseModel):
    center_id: int | None = None
    blank_type: str
    series: str | None = None
    number_from: int = Field(ge=0)
    number_to: int = Field(ge=0)
    number_width: int = Field(default=6, ge=1, le=20)
    received_at: date | None = None
    comment: str | None = None


class BlankBatchCreate(BlankBatchBase):
    pass


class BlankBatchPartRange(BaseModel):
    number_from: int = Field(ge=0, strict=True)
    number_to: int = Field(ge=0, strict=True)
    # Необязательное название пачки («Иванова», «Кабинет 2»).
    name: str | None = None


class BlankBatchPartSplitRequest(BaseModel):
    # pack_size оставлен для совместимости с ранее открытыми окнами печати.
    pack_size: int | None = Field(default=None, ge=1)
    # Пачки не обязаны покрывать всю партию: номера между ними остаются без пачки.
    parts: list[BlankBatchPartRange] | None = Field(default=None, min_length=1, max_length=1000)

    @model_validator(mode="after")
    def validate_split_mode(self) -> "BlankBatchPartSplitRequest":
        if (self.pack_size is None) == (self.parts is None):
            raise ValueError("Укажите диапазоны пачек или размер пачки")
        return self


class BlankBatchPartNameUpdate(BaseModel):
    # Пустая строка или null убирает название: пачку снова зовут «Пачка N».
    name: str | None


class BlankBatchPartRead(BaseModel):
    id: int
    part_no: int
    name: str | None = None
    number_from: int
    number_to: int
    free_count: int = 0
    issued_count: int = 0

    model_config = {"from_attributes": True}


class BlankBatchPartDeleteResult(BlankBatchPartRead):
    """Удалённая пачка: сколько её свободных номеров вернулось в «Без пачки»."""

    batch_id: int


class BlankUnassignedRangeRead(BaseModel):
    """Подряд идущие свободные номера партии, не вошедшие ни в одну пачку."""

    number_from: int
    number_to: int
    free_count: int


class BlankBatchRead(BlankBatchBase):
    id: int
    quantity: int
    created_by_user_id: int | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None

    # Дополнительная статистика по партии для UI.
    free_count: int = 0
    issued_count: int = 0
    spoiled_count: int = 0
    cancelled_count: int = 0

    # Пачки партии; пустой список, если партию не разбивали.
    parts: list[BlankBatchPartRead] = []
    # Номер, который получит следующая пачка партии. Номера удалённых пачек
    # новым не достаются, поэтому он может быть больше последней пачки в parts.
    next_part_no: int = 1

    # Свободные номера без пачки: у разбитой партии — не вошедшие в пачки,
    # у неразбитой — все свободные. Из них можно сделать новые пачки.
    unassigned_ranges: list[BlankUnassignedRangeRead] = []
    unassigned_free_count: int = 0

    # Партия автономеров справок на бумаге (ГТО, 095у и др.), а не бланков ВУ.
    is_paper_certificate: bool = False

    model_config = {"from_attributes": True}


class BlankFormRead(BaseModel):
    id: int
    batch_id: int
    batch_part_id: int | None = None
    center_id: int | None = None
    blank_type: str
    series: str | None = None
    number_value: int
    full_number: str
    status: str
    client_id: int | None = None
    encounter_id: int | None = None
    client_document_id: int | None = None
    generated_document_id: int | None = None
    issued_at: datetime | None = None
    issued_by_user_id: int | None = None
    spoiled_at: datetime | None = None
    spoiled_by_user_id: int | None = None
    spoiled_reason: str | None = None
    cancelled_at: datetime | None = None
    cancelled_by_user_id: int | None = None
    cancelled_reason: str | None = None

    # Подтянутые из связанных таблиц значения для удобства фронтенда.
    client_full_name: str | None = None
    document_label: str | None = None
    issued_by_name: str | None = None

    # Бланк выдан дубликатом: первоначальный бланк обращения, его номер и дата выдачи.
    duplicate_of_form_id: int | None = None
    duplicate_of_full_number: str | None = None
    duplicate_of_issued_at: datetime | None = None

    # Автономер справки на бумаге (ГТО, 095у и др.): в разделе «Бланки» его
    # показывают отдельно от бланков ВУ, хотя blank_type у него «Водительская».
    is_paper_certificate: bool = False

    model_config = {"from_attributes": True}


class BlankFormsPageRead(BaseModel):
    items: list[BlankFormRead]
    total: int
    limit: int
    offset: int


class BlankFormSpoilRequest(BaseModel):
    reason: str | None = None


class BlankClearRequest(BaseModel):
    center_id: int


class BlankClearRangeRequest(BaseModel):
    """Один номер или диапазон номеров одного типа бланка медцентра.

    Отдельный запрос, а не поля в BlankClearRequest: сервер старой версии
    пропустил бы незнакомые поля и очистил весь медцентр. Пустая серия — любая
    серия, пустой number_to — один номер number_from. only_free — как «Очистить
    свободные»: удаляются только свободные номера.
    """

    center_id: int
    blank_type: str
    series: str | None = None
    number_from: str | int
    number_to: str | int | None = None
    only_free: bool


class BlankClearPreviewRequest(BaseModel):
    """Без типа бланка и номеров — все номера медцентра, как у полной очистки."""

    center_id: int
    blank_type: str | None = None
    series: str | None = None
    number_from: str | int | None = None
    number_to: str | int | None = None

    def selects_numbers(self) -> bool:
        """Выбран один номер или диапазон, а не весь медцентр."""

        return any(
            str(value).strip()
            for value in (self.blank_type, self.series, self.number_from, self.number_to)
            if value is not None
        )


class BlankClearResult(BaseModel):
    center_id: int
    batches_deleted: int
    forms_deleted: int
    documents_detached: int
    # «Очистить свободные» для номера или диапазона: сколько выданных,
    # испорченных и аннулированных номеров в нём осталось.
    forms_kept: int = 0


class BlankClearPreview(BaseModel):
    """Что попадёт под очистку: номера по статусам. Ничего не удаляет."""

    center_id: int
    total: int
    free: int
    issued: int
    spoiled: int
    cancelled: int
    first_number: str | None = None
    last_number: str | None = None
    series: list[str | None] = Field(default_factory=list)


class BlankStatsItem(BaseModel):
    blank_type: str
    blank_type_name: str
    total: int
    free: int
    issued: int
    spoiled: int
    cancelled: int


class BlankStatsResponse(BaseModel):
    items: list[BlankStatsItem]
