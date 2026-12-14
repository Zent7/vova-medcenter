"""Какие документы печатаются через PDF: ГИМС и водительская на пробу, остальные документы Word и Excel
тоже; админ включает и выключает их сам.

Выключенная справка печатается, как до пробы: печатным агентом или в Excel. Это откат без
выкладки новой версии программы.
"""

from sqlalchemy.orm import Session

from app.models.print_settings import PrintSettings

SETTINGS_ROW_ID = 1
# Пока админ ничего не сохранял: ГИМС через PDF (проба), водительская — как раньше.
DEFAULT_PDF_GIMS = True
DEFAULT_PDF_DRIVER = False
# Остальные документы Word и Excel (справки, выписки, анкеты) с декабря 2026 открываются PDF-ом
# поверх программы, как договор, а не в Word или Excel в новой вкладке.
DEFAULT_PDF_OTHER = True


def stored_settings(db: Session) -> PrintSettings | None:
    return db.get(PrintSettings, SETTINGS_ROW_ID)


def resolve_print_settings(db: Session) -> dict[str, bool]:
    row = stored_settings(db)
    if row is None:
        return {"pdf_gims": DEFAULT_PDF_GIMS, "pdf_driver": DEFAULT_PDF_DRIVER, "pdf_other": DEFAULT_PDF_OTHER}
    return {
        "pdf_gims": bool(row.pdf_gims),
        "pdf_driver": bool(row.pdf_driver),
        "pdf_other": DEFAULT_PDF_OTHER if row.pdf_other is None else bool(row.pdf_other),
    }


def update_print_settings(
    db: Session, *, pdf_gims: bool, pdf_driver: bool, pdf_other: bool | None = None
) -> PrintSettings:
    row = stored_settings(db)
    if row is None:
        row = PrintSettings(id=SETTINGS_ROW_ID)
        db.add(row)
    row.pdf_gims = pdf_gims
    row.pdf_driver = pdf_driver
    # Старая вкладка программы присылает только две справки: остальные документы не трогаем.
    if pdf_other is not None:
        row.pdf_other = pdf_other
    elif row.pdf_other is None:
        row.pdf_other = DEFAULT_PDF_OTHER
    db.flush()
    return row
