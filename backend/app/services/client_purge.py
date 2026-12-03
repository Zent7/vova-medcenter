"""Полное удаление всех клиентов со всеми их данными.

Медцентр начинает работу с чистой базой клиентов: удаляются все клиенты всех
медцентров (и удалённые в корзину тоже) вместе с визитами, услугами визитов,
осмотрами врачей, оплатами, медкартами, сформированными документами и их
файлами, документами клиентов, записями журналов, согласиями, отзывами и
заданиями печати. Нумерация пациентов после этого снова начинается с единицы:
get_next_patient_number ищет первый свободный номер.

Номерные бланки остаются: выданный бланк израсходован, поэтому у него только
снимаются ссылки на клиента, визит и документы, а номер и статус сохраняются.
Журнал аудита, сотрудники, медцентры, услуги, шаблоны и партии бланков не
затрагиваются.
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Iterable

from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.orm import Session

from app.core.config import settings
from app.models.blank_form import BlankForm
from app.models.client import Client, client_centers
from app.models.client_document import ClientDocument
from app.models.doctor_exam import DoctorExam
from app.models.document_journal import DocumentJournalEntry
from app.models.encounter import Encounter
from app.models.encounter_service import EncounterService
from app.models.generated_document import GeneratedDocument
from app.models.medical_record import MedicalRecord, MedicalRecordEntry
from app.models.patient_consent import PatientConsent
from app.models.payment import Payment
from app.models.print_queue import PrintJob
from app.models.recall import Recall
from app.services.audit import write_audit_log


logger = logging.getLogger(__name__)

# Таблицы в порядке удаления: строка удаляется раньше строк, на которые она
# ссылается. Все они, кроме журнала документов, целиком принадлежат клиентам
# (внешний ключ на клиента, визит или документ обязателен), поэтому очищаются
# полностью. test_client_purge.py сверяет список со схемой: новая таблица со
# ссылкой на клиента должна попасть сюда.
PURGED_TABLES = (
    PrintJob.__table__,
    DocumentJournalEntry.__table__,
    MedicalRecordEntry.__table__,
    MedicalRecord.__table__,
    DoctorExam.__table__,
    PatientConsent.__table__,
    Recall.__table__,
    GeneratedDocument.__table__,
    ClientDocument.__table__,
    Payment.__table__,
    EncounterService.__table__,
    Encounter.__table__,
    client_centers,
    Client.__table__,
)
# У этих таблиц ссылки на клиента и его данные снимаются, строки остаются.
DETACHED_TABLES = (BlankForm.__table__,)


def count_client_data(db: Session) -> dict[str, int]:
    """Сколько клиентов, визитов и документов удалит purge_all_clients."""

    def count(model) -> int:
        return int(db.execute(select(func.count()).select_from(model)).scalar_one())

    return {
        "clients": count(Client),
        "encounters": count(Encounter),
        "documents": count(GeneratedDocument),
    }


def purge_all_clients(db: Session, *, user_id: int | None) -> tuple[dict[str, int], list[str]]:
    """Удаляет всех клиентов со всеми данными; коммит делает вызывающий.

    Возвращает счётчики и пути файлов документов: удалять их с диска нужно
    после коммита (delete_document_files), чтобы откат не оставил записи без файлов.
    """

    counts = count_client_data(db)
    file_paths = [path for path in db.execute(select(GeneratedDocument.file_path)).scalars() if path]
    file_paths += [
        path
        for path in db.execute(select(PatientConsent.file_path).where(PatientConsent.file_path.is_not(None))).scalars()
        if path
    ]

    blanks_detached = db.execute(
        update(BlankForm)
        .where(
            or_(
                BlankForm.client_id.is_not(None),
                BlankForm.encounter_id.is_not(None),
                BlankForm.client_document_id.is_not(None),
                BlankForm.generated_document_id.is_not(None),
            )
        )
        .values(client_id=None, encounter_id=None, client_document_id=None, generated_document_id=None)
        .execution_options(synchronize_session=False)
    ).rowcount

    for table in PURGED_TABLES:
        statement = delete(table)
        if table is DocumentJournalEntry.__table__:
            # Записи журнала без клиента, визита и документа к клиентам не относятся.
            statement = statement.where(
                or_(
                    table.c.client_id.is_not(None),
                    table.c.encounter_id.is_not(None),
                    table.c.generated_document_id.is_not(None),
                )
            )
        db.execute(statement.execution_options(synchronize_session=False))
    db.flush()

    result = {
        "clients_deleted": counts["clients"],
        "encounters_deleted": counts["encounters"],
        "documents_deleted": counts["documents"],
        "blanks_detached": int(blanks_detached or 0),
    }
    write_audit_log(
        db,
        entity_type="client",
        entity_id=0,
        action="purge_all",
        user_id=user_id or 1,
        payload_json=result,
    )
    return result, file_paths


def delete_document_files(paths: Iterable[str]) -> int:
    """Удаляет файлы документов удалённых клиентов, но только внутри папки документов."""

    root = Path(settings.generated_documents_dir).resolve()
    deleted = 0
    for raw_path in paths:
        try:
            path = Path(raw_path).resolve()
            if not path.is_relative_to(root) or not path.is_file():
                continue
            path.unlink()
            deleted += 1
        except OSError:
            logger.warning("Не удалось удалить файл документа %s", raw_path, exc_info=True)
    return deleted
