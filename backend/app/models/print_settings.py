from sqlalchemy import Boolean
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.models.mixins import TimestampMixin


class PrintSettings(TimestampMixin, Base):
    """Какие справки печатаются из браузера через PDF, а не открываются в Excel. Одна строка (id = 1).

    Договор печатается через PDF всегда. Справки ГИМС и водительская — на пробу, с декабря 2026:
    админ включает и выключает их сам, и выключенная справка печатается, как раньше. Остальные документы
    Word и Excel (pdf_other) — тоже через PDF, переключатель для отката. Пока строки нет,
    действуют значения по умолчанию из app/services/print_settings.py.
    """

    __tablename__ = "print_settings"

    id: Mapped[int] = mapped_column(primary_key=True)
    pdf_gims: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")
    pdf_driver: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    pdf_other: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")
