from sqlalchemy import text

from fastapi import APIRouter

from app.core.config import settings
from app.db.session import engine
from app.services import pdf_conversion

router = APIRouter()


@router.get("/health")
def healthcheck() -> dict[str, str | bool | int | None]:
    with engine.connect() as connection:
        connection.execute(text("SELECT 1"))

    return {
        "status": "ok",
        "database_ok": True,
        "database_dialect": engine.dialect.name,
        "database_url": engine.url.render_as_string(hide_password=True),
        "build_revision": settings.build_revision,
        "pdf_conversion": pdf_conversion.pdf_self_check_status,
        "pdf_conversion_excel": pdf_conversion.pdf_excel_self_check_status,
        "pdf_engine": pdf_conversion.pdf_engine_status(),
        "pdf_warm_conversion_ms": pdf_conversion.pdf_warm_conversion_ms,
    }
