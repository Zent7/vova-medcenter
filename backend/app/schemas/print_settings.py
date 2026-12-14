from pydantic import BaseModel


class PrintSettingsRead(BaseModel):
    # Справка ГИМС печатается из браузера через PDF.
    pdf_gims: bool
    # Водительская справка (обе стороны) печатается из браузера через PDF.
    pdf_driver: bool
    # Остальные документы Word и Excel открываются PDF-ом поверх программы, как договор.
    pdf_other: bool


class PrintSettingsUpdate(BaseModel):
    pdf_gims: bool
    pdf_driver: bool
    # Нет в запросе (вкладка старой версии программы) — значение не меняется.
    pdf_other: bool | None = None
