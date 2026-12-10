import re
from typing import Literal

from pydantic import BaseModel, field_validator
from pydantic_core import PydanticCustomError

# Имя топика ntfy: латиница, цифры, «-» и «_», до 64 символов (так его принимает сервер ntfy).
TOPIC_PATTERN = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


class NotificationSettingsRead(BaseModel):
    # Что задано в программе. Токен не отдается: видно только, задан ли он.
    ntfy_url: str
    ntfy_topic: str | None
    has_token: bool
    # Откуда сейчас берутся настройки: program — из программы, server — из окружения сервера, off — выключено.
    source: Literal["program", "server", "off"]
    # Топик, в который уведомления уходят сейчас (из программы или с сервера); None — выключены.
    active_topic: str | None
    active_url: str | None


# PydanticCustomError, а не ValueError: у ValueError Pydantic добавляет префикс «Value error, » в текст.
class NotificationSettingsUpdate(BaseModel):
    ntfy_url: str | None = None
    # Пустой топик убирает настройку из программы: тогда действуют NTFY_* с сервера, если они есть.
    ntfy_topic: str | None = None
    # Новый токен. Пустое поле оставляет прежний; clear_token=true убирает его.
    ntfy_token: str | None = None
    clear_token: bool = False

    @field_validator("ntfy_url", mode="before")
    @classmethod
    def normalize_url(cls, value: str | None) -> str:
        normalized = str(value or "").strip().rstrip("/")
        if not normalized:
            return "https://ntfy.sh"
        if not re.match(r"^https?://[^\s/]+(/[^\s]*)?$", normalized) or len(normalized) > 255:
            raise PydanticCustomError("ntfy_url_format", "Адрес сервера ntfy: https://ntfy.sh или адрес своего сервера")
        return normalized

    @field_validator("ntfy_topic", mode="before")
    @classmethod
    def normalize_topic(cls, value: str | None) -> str | None:
        normalized = str(value or "").strip()
        if not normalized:
            return None
        if not TOPIC_PATTERN.match(normalized):
            raise PydanticCustomError("ntfy_topic_format", "Топик: латиница, цифры, «-» и «_», не больше 64 символов")
        return normalized

    @field_validator("ntfy_token", mode="before")
    @classmethod
    def normalize_token(cls, value: str | None) -> str | None:
        normalized = str(value or "").strip()
        if not normalized:
            return None
        if len(normalized) > 255 or any(ch.isspace() for ch in normalized):
            raise PydanticCustomError("ntfy_token_format", "Токен ntfy: одна строка без пробелов, обычно tk_...")
        return normalized


class NotificationTestResult(BaseModel):
    topic: str
    url: str
