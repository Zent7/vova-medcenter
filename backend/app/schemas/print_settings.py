from pydantic import BaseModel


class PrintSettingsRead(BaseModel):
    # Справка ГИМС печатается из браузера через PDF.
    pdf_gims: bool
    # Водительская справка (обе стороны) печатается из браузера через PDF.
    pdf_driver: bool


class PrintSettingsUpdate(PrintSettingsRead):
    pass
