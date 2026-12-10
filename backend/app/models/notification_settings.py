from sqlalchemy import String
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.models.mixins import TimestampMixin


class NotificationSettings(TimestampMixin, Base):
    """Куда слать уведомления админам: сервер и топик ntfy. Одна строка (id = 1), ее задает админ.

    Пустой топик значит «настройки не заданы в программе»: тогда действуют NTFY_* из окружения.
    Токен нужен только для закрытого топика и наружу через API не отдается.
    """

    __tablename__ = "notification_settings"

    id: Mapped[int] = mapped_column(primary_key=True)
    ntfy_url: Mapped[str] = mapped_column(String(255), default="https://ntfy.sh", server_default="https://ntfy.sh")
    ntfy_topic: Mapped[str | None] = mapped_column(String(64), nullable=True)
    ntfy_token: Mapped[str | None] = mapped_column(String(255), nullable=True)
