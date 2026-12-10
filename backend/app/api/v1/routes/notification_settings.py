import urllib.error

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.api.v1.routes.auth import require_admin
from app.db.session import get_db
from app.models.notification_settings import NotificationSettings
from app.models.user import User
from app.schemas.notification_settings import (
    NotificationSettingsRead,
    NotificationSettingsUpdate,
    NotificationTestResult,
)
from app.services import notifications
from app.services.audit import write_audit_log

# Куда слать уведомления админам (ntfy). Читать, менять и проверять может только админ.
router = APIRouter()


def _read(db: Session) -> NotificationSettingsRead:
    row = notifications.stored_settings(db)
    active = notifications.resolve_ntfy_config(db)
    return NotificationSettingsRead(
        ntfy_url=(row.ntfy_url if row is not None and row.ntfy_url else notifications.DEFAULT_NTFY_URL),
        ntfy_topic=row.ntfy_topic if row is not None else None,
        has_token=bool(row is not None and row.ntfy_token),
        source=active.source if active is not None else "off",
        active_topic=active.topic if active is not None else None,
        active_url=active.url if active is not None else None,
    )


@router.get("", response_model=NotificationSettingsRead)
def read_notification_settings(_: User = Depends(require_admin), db: Session = Depends(get_db)) -> NotificationSettingsRead:
    return _read(db)


@router.put("", response_model=NotificationSettingsRead)
def update_notification_settings(
    payload: NotificationSettingsUpdate,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> NotificationSettingsRead:
    row = notifications.stored_settings(db)
    if row is None:
        row = NotificationSettings(id=notifications.SETTINGS_ROW_ID)
        db.add(row)
    row.ntfy_url = payload.ntfy_url or notifications.DEFAULT_NTFY_URL
    row.ntfy_topic = payload.ntfy_topic
    if payload.clear_token:
        row.ntfy_token = None
    elif payload.ntfy_token:
        row.ntfy_token = payload.ntfy_token
    db.flush()
    # В журнал не пишем ни топик, ни токен: по топику на ntfy.sh можно читать уведомления.
    write_audit_log(
        db,
        entity_type="notification_settings",
        entity_id=row.id,
        action="update",
        user_id=admin.id,
        payload_json={"ntfy_url": row.ntfy_url, "topic_set": bool(row.ntfy_topic), "token_set": bool(row.ntfy_token)},
    )
    db.commit()
    return _read(db)


@router.post("/test", response_model=NotificationTestResult)
def send_test_notification(admin: User = Depends(require_admin), db: Session = Depends(get_db)) -> NotificationTestResult:
    try:
        config = notifications.send_test_notification(db, admin.full_name or admin.login)
    except urllib.error.HTTPError as error:
        hint = " Проверьте токен." if error.code in (401, 403) else ""
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Сервер ntfy отклонил уведомление (код {error.code}).{hint}",
        ) from error
    except Exception as error:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Не удалось связаться с сервером ntfy: {getattr(error, 'reason', error)}",
        ) from error
    if config is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Сначала укажите топик ntfy и сохраните")
    return NotificationTestResult(topic=config.topic, url=config.url)
