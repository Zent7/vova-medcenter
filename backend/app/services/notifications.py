"""Уведомления админам через ntfy (https://ntfy.sh или свой сервер ntfy).

Куда слать, задает админ в программе (таблица notification_settings, раздел «Сотрудники»).
Пока там не задан топик, действуют переменные окружения NTFY_URL, NTFY_TOPIC и NTFY_TOKEN;
если топика нет и там, уведомления выключены. Сообщение публикуется JSON-запросом к серверу,
админы подписаны на топик в приложении ntfy. Ошибка ntfy пишется в лог и не ломает сохранение
изменения: изменение к этому моменту уже записано.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
import json
import logging
import urllib.request
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import BackgroundTasks
from sqlalchemy.orm import Session

from app.core.config import settings
from app.models.notification_settings import NotificationSettings

logger = logging.getLogger(__name__)

NTFY_TIMEOUT_SECONDS = 10
DEFAULT_NTFY_URL = "https://ntfy.sh"
SETTINGS_ROW_ID = 1


@dataclass(frozen=True)
class NtfyConfig:
    url: str
    topic: str
    token: str | None = None
    source: str = "program"  # program — задано админом в программе, server — переменные окружения


def _clean(value: str | None) -> str:
    return (value or "").strip()


def stored_settings(db: Session) -> NotificationSettings | None:
    return db.get(NotificationSettings, SETTINGS_ROW_ID)


def resolve_ntfy_config(db: Session) -> NtfyConfig | None:
    """Настройки из программы, иначе из окружения. None — уведомления выключены."""
    row = stored_settings(db)
    if row is not None and _clean(row.ntfy_topic):
        return NtfyConfig(
            url=_clean(row.ntfy_url) or DEFAULT_NTFY_URL,
            topic=_clean(row.ntfy_topic),
            token=_clean(row.ntfy_token) or None,
            source="program",
        )
    if _clean(settings.ntfy_topic):
        return NtfyConfig(
            url=_clean(settings.ntfy_url) or DEFAULT_NTFY_URL,
            topic=_clean(settings.ntfy_topic),
            token=_clean(settings.ntfy_token) or None,
            source="server",
        )
    return None


def send_ntfy(config: NtfyConfig, title: str, message: str, *, tags: list[str] | None = None) -> None:
    """Публикует сообщение в топик ntfy. Ошибку сети или ответа сервера выпускает наружу."""
    payload: dict[str, object] = {"topic": config.topic, "title": title, "message": message}
    if tags:
        payload["tags"] = tags
    headers = {"Content-Type": "application/json"}
    if config.token:
        headers["Authorization"] = f"Bearer {config.token}"

    # Публикация JSON-ом в корень сервера: заголовок и текст идут в UTF-8 без кодирования заголовков.
    request = urllib.request.Request(
        config.url.rstrip("/") + "/",
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=NTFY_TIMEOUT_SECONDS) as response:
        response.read()


def _local_label(moment: datetime) -> str:
    try:
        zone = ZoneInfo(settings.xml_exports_timezone)
    except ZoneInfoNotFoundError:
        zone = ZoneInfo("Europe/Moscow")
    return moment.astimezone(zone).strftime("%d.%m.%Y %H:%M")


def _deliver(config: NtfyConfig, title: str, message: str, tags: list[str] | None = None) -> None:
    try:
        send_ntfy(config, title, message, tags=tags)
    except Exception:
        # Изменение уже сохранено; ошибка ntfy не должна ронять запрос.
        logger.exception("Не удалось отправить уведомление в ntfy: %s", title)


def notify_change(
    background_tasks: BackgroundTasks,
    db: Session,
    *,
    title: str,
    actor: str,
    lines: list[str],
) -> None:
    """Ставит уведомление админам в фоновую отправку в ntfy. Без настроек ntfy ничего не делает."""
    config = resolve_ntfy_config(db)
    if config is None:
        return
    body = "\n".join([f"Кто изменил: {actor}", f"Когда: {_local_label(datetime.now(timezone.utc))}", *lines])
    background_tasks.add_task(_deliver, config, f"Медцентр: {title}", body, ["pencil2"])


def send_deletion_notification(db: Session, subject: str, body: str) -> None:
    """Уведомление об удалении в ntfy. Ошибки не выпускает: удаление уже записано в журнал."""
    config = resolve_ntfy_config(db)
    if config is not None:
        _deliver(config, f"Медцентр: {subject}", body, ["wastebasket"])


def send_test_notification(db: Session, actor: str) -> NtfyConfig | None:
    """Тестовое уведомление по текущим настройкам. Ошибку ntfy выпускает: ее показывают админу."""
    config = resolve_ntfy_config(db)
    if config is None:
        return None
    send_ntfy(
        config,
        "Медцентр: проверка уведомлений",
        f"Уведомления работают. Проверку отправил: {actor}, {_local_label(datetime.now(timezone.utc))}",
        tags=["white_check_mark"],
    )
    return config


def build_deletion_body(
    *,
    entity_label: str,
    entity_id: int,
    deleted_by: str | None,
    deleted_at: str,
    details: dict[str, str | int | None],
) -> str:
    lines = [
        f"Удалена сущность: {entity_label}",
        f"ID: {entity_id}",
        f"Удалил: {deleted_by or 'неизвестный пользователь'}",
        f"Удалено: {deleted_at}",
    ]
    for key, value in details.items():
        lines.append(f"{key}: {value if value is not None else '-'}")
    return "\n".join(lines)
