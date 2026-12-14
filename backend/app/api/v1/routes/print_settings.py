from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.api.v1.routes.auth import get_current_user, require_admin
from app.db.session import get_db
from app.models.user import User
from app.schemas.print_settings import PrintSettingsRead, PrintSettingsUpdate
from app.services import print_settings
from app.services.audit import write_audit_log

# Печать документов через PDF. Читает любой сотрудник (программа решает, как открыть справку),
# меняет только админ.
router = APIRouter()


@router.get("", response_model=PrintSettingsRead)
def read_print_settings(_: User = Depends(get_current_user), db: Session = Depends(get_db)) -> PrintSettingsRead:
    return PrintSettingsRead(**print_settings.resolve_print_settings(db))


@router.put("", response_model=PrintSettingsRead)
def update_print_settings(
    payload: PrintSettingsUpdate,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> PrintSettingsRead:
    row = print_settings.update_print_settings(
        db, pdf_gims=payload.pdf_gims, pdf_driver=payload.pdf_driver, pdf_other=payload.pdf_other
    )
    write_audit_log(
        db,
        entity_type="print_settings",
        entity_id=row.id,
        action="update",
        user_id=admin.id,
        payload_json={"pdf_gims": row.pdf_gims, "pdf_driver": row.pdf_driver, "pdf_other": row.pdf_other},
    )
    db.commit()
    return PrintSettingsRead(**print_settings.resolve_print_settings(db))
