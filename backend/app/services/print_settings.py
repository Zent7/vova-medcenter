"""Какие справки печатаются через PDF: ГИМС и водительская на пробу, админ включает и выключает сами.

Выключенная справка печатается, как до пробы: печатным агентом или в Excel. Это откат без
выкладки новой версии программы.
"""

from sqlalchemy.orm import Session

from app.models.print_settings import PrintSettings

SETTINGS_ROW_ID = 1
# Пока админ ничего не сохранял: ГИМС через PDF (проба), водительская — как раньше.
DEFAULT_PDF_GIMS = True
DEFAULT_PDF_DRIVER = False


def stored_settings(db: Session) -> PrintSettings | None:
    return db.get(PrintSettings, SETTINGS_ROW_ID)


def resolve_print_settings(db: Session) -> dict[str, bool]:
    row = stored_settings(db)
    if row is None:
        return {"pdf_gims": DEFAULT_PDF_GIMS, "pdf_driver": DEFAULT_PDF_DRIVER}
    return {"pdf_gims": bool(row.pdf_gims), "pdf_driver": bool(row.pdf_driver)}


def update_print_settings(db: Session, *, pdf_gims: bool, pdf_driver: bool) -> PrintSettings:
    row = stored_settings(db)
    if row is None:
        row = PrintSettings(id=SETTINGS_ROW_ID)
        db.add(row)
    row.pdf_gims = pdf_gims
    row.pdf_driver = pdf_driver
    db.flush()
    return row
