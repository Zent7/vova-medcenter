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


class BlankClearResult(BaseModel):
    center_id: int
    batches_deleted: int
    forms_deleted: int
    documents_detached: int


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
