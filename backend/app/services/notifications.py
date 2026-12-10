"""Уведомления админам через ntfy (https://ntfy.sh или свой сервер ntfy).

Сообщение публикуется в топик из настроек (NTFY_TOPIC) JSON-запросом к серверу NTFY_URL; админы
подписаны на этот топик в приложении ntfy. Без топика ничего не уходит. Ошибка ntfy пишется в лог
и не ломает сохранение изменения: изменение к этому моменту уже записано.
"""

from __future__ import annotations

from datetime import datetime, timezone
import json
import logging
import urllib.request
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import BackgroundTasks
from sqlalchemy.orm import Session

from app.core.config import settings

logger = logging.getLogger(__name__)

NTFY_TIMEOUT_SECONDS = 10


def ntfy_enabled() -> bool:
    return bool((settings.ntfy_topic or "").strip())


def send_ntfy(title: str, message: str, *, tags: list[str] | None = None) -> bool:
    """Публикует сообщение в топик ntfy. Возвращает False, если ntfy не настроен."""
    if not ntfy_enabled():
        return False

    payload: dict[str, object] = {"topic": settings.ntfy_topic.strip(), "title": title, "message": message}
    if tags:
        payload["tags"] = tags
    headers = {"Content-Type": "application/json"}
    token = (settings.ntfy_token or "").strip()
    if token:
        headers["Authorization"] = f"Bearer {token}"

    # Публикация JSON-ом в корень сервера: заголовок и текст идут в UTF-8 без кодирования заголовков.
    request = urllib.request.Request(
        settings.ntfy_url.rstrip("/") + "/",
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=NTFY_TIMEOUT_SECONDS) as response:
        response.read()
    return True


def _local_label(moment: datetime) -> str:
    try:
        zone = ZoneInfo(settings.xml_exports_timezone)
    except ZoneInfoNotFoundError:
        zone = ZoneInfo("Europe/Moscow")
    return moment.astimezone(zone).strftime("%d.%m.%Y %H:%M")


def _deliver(title: str, message: str, tags: list[str] | None = None) -> None:
    try:
        if not send_ntfy(title, message, tags=tags):
            logger.warning("Уведомление не отправлено: ntfy не настроен (%s)", title)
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
    """Ставит уведомление админам в фоновую отправку в ntfy. Без топика ntfy ничего не делает."""
    if not ntfy_enabled():
        return
    body = "\n".join([f"Кто изменил: {actor}", f"Когда: {_local_label(datetime.now(timezone.utc))}", *lines])
    background_tasks.add_task(_deliver, f"Медцентр: {title}", body, ["pencil2"])


def send_deletion_notification(subject: str, body: str) -> None:
    """Уведомление об удалении в ntfy. Ошибки не выпускает: удаление уже записано в журнал."""
    if ntfy_enabled():
        _deliver(f"Медцентр: {subject}", body, ["wastebasket"])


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
