from datetime import date, datetime, timezone
from pathlib import Path
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

from fastapi import HTTPException
from sqlalchemy import create_engine, event, func, select
from sqlalchemy.orm import sessionmaker


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import app.models  # noqa: E402,F401
from app.api.v1.routes.clients import get_next_patient_number, require_client_purge_access  # noqa: E402
from app.core.config import settings  # noqa: E402
from app.db.base import Base  # noqa: E402
from app.models.audit_log import AuditLog  # noqa: E402
from app.models.blank_form import (  # noqa: E402
    BLANK_STATUS_FREE,
    BLANK_STATUS_ISSUED,
    BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE,
    BlankBatch,
    BlankForm,
    BlankType,
)
from app.models.center import Center  # noqa: E402
from app.models.client import Client, client_centers  # noqa: E402
from app.models.client_document import ClientDocument  # noqa: E402
from app.models.doctor_exam import DoctorExam  # noqa: E402
from app.models.document_journal import DocumentJournalEntry  # noqa: E402
from app.models.document_template import DocumentTemplate  # noqa: E402
from app.models.encounter import Encounter  # noqa: E402
from app.models.encounter_service import EncounterService  # noqa: E402
from app.models.generated_document import GeneratedDocument  # noqa: E402
from app.models.medical_record import MedicalRecord, MedicalRecordEntry  # noqa: E402
from app.models.patient_consent import PatientConsent  # noqa: E402
from app.models.payment import Payment  # noqa: E402
from app.models.print_queue import PrintAgent, PrintJob  # noqa: E402
from app.models.recall import Recall  # noqa: E402
from app.models.service import Service  # noqa: E402
from app.models.user import Role, User  # noqa: E402
from app.services.blank_forms import create_batch  # noqa: E402
from app.services.client_purge import (  # noqa: E402
    DETACHED_TABLES,
    PURGED_TABLES,
    count_client_data,
    delete_document_files,
    purge_all_clients,
)


class ClientPurgeTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")

        # Как PostgreSQL, проверяем внешние ключи: иначе тест не заметил бы
        # строку, оставшуюся со ссылкой на удалённого клиента.
        @event.listens_for(self.engine, "connect")
        def _enable_foreign_keys(dbapi_connection, _record):
            dbapi_connection.execute("PRAGMA foreign_keys=ON")

        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine)
        self.files = tempfile.TemporaryDirectory()
        self.addCleanup(self.files.cleanup)
        self.generated_dir = Path(self.files.name) / "generated"
        (self.generated_dir / "contracts").mkdir(parents=True)
        self.outside_file = Path(self.files.name) / "outside.docx"
        self.outside_file.write_text("не трогать")
        patcher = mock.patch.object(settings, "generated_documents_dir", str(self.generated_dir))
        patcher.start()
        self.addCleanup(patcher.stop)

    def tearDown(self):
        self.engine.dispose()

    def _seed(self, db):
        db.add(BlankType(code=BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE, name="Водительская", is_active=True))
        role = Role(code="chairman", name="Председатель")
        db.add(role)
        db.flush()
        db.add(User(id=1, role_id=role.id, login="chairman", password_hash="-", full_name="Председатель"))
        center = Center(code="first", name="Медцентр 1")
        template = DocumentTemplate(code="purge_test", name="Справка", file_name="template.docx")
        service = Service(code="ВУ", name="Водительская справка")
        db.add_all([center, template, service])
        db.flush()

        client = Client(patient_number=1, last_name="Иванов", first_name="Иван", birth_date=date(1980, 1, 1))
        in_trash = Client(
            patient_number=2,
            last_name="Петров",
            first_name="Пётр",
            birth_date=date(1975, 5, 5),
            deleted_at=datetime.now(timezone.utc),
        )
        db.add_all([client, in_trash])
        db.flush()
        db.execute(client_centers.insert().values(client_id=client.id, center_id=center.id))

        encounter = Encounter(center_id=center.id, client_id=client.id, encounter_date=date(2026, 9, 1), payment_type="cash")
        db.add(encounter)
        db.flush()
        exam = DoctorExam(client_id=client.id, encounter_id=encounter.id, doctor_role_id="therapist")
        record = MedicalRecord(client_id=client.id)
        db.add_all([
            exam,
            record,
            EncounterService(encounter_id=encounter.id, service_id=service.id),
            Payment(encounter_id=encounter.id, payment_date=date(2026, 9, 1), payment_type="cash", amount=1500),
            PatientConsent(client_id=client.id, encounter_id=encounter.id, consent_type="general", title="Согласие"),
            Recall(client_id=client.id, encounter_id=encounter.id, planned_date=date(2027, 9, 1)),
        ])
        db.flush()
        db.add(MedicalRecordEntry(medical_record_id=record.id, encounter_id=encounter.id, doctor_exam_id=exam.id))

        inside_file = self.generated_dir / "contracts" / "Иванов договор.docx"
        inside_file.write_text("договор")
        document = GeneratedDocument(
            encounter_id=encounter.id,
            client_id=client.id,
            template_id=template.id,
            file_name=inside_file.name,
            file_path=str(inside_file),
        )
        # Путь вне папки документов удалять нельзя, даже если на него ссылается документ.
        foreign = GeneratedDocument(
            client_id=client.id,
            template_id=template.id,
            file_name=self.outside_file.name,
            file_path=str(self.outside_file),
        )
        client_document = ClientDocument(client_id=client.id, document_type="driver_certificate")
        db.add_all([document, foreign, client_document])
        db.flush()

        agent = PrintAgent(name="Регистратура", center_id=center.id, token_hash="0" * 64, created_at=datetime.now(timezone.utc))
        db.add(agent)
        db.flush()
        db.add_all([
            PrintJob(
                generated_document_id=document.id,
                file_name=document.file_name,
                center_id=center.id,
                status="done",
                agent_id=agent.id,
                created_at=datetime.now(timezone.utc),
            ),
            DocumentJournalEntry(
                journal_code="driver",
                journal_name="Журнал водительских справок",
                generated_document_id=document.id,
                client_id=client.id,
                encounter_id=encounter.id,
                number="40000001",
            ),
            # Запись журнала без клиента, визита и документа к клиентам не относится.
            DocumentJournalEntry(journal_code="driver", journal_name="Журнал водительских справок", number="испорчен"),
        ])

        batch = create_batch(
            db,
            blank_type=BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE,
            series="40",
            number_from_input="1",
            number_to_input="2",
            received_at=None,
            comment=None,
            center_id=center.id,
            user_id=None,
        )
        issued = db.execute(select(BlankForm).where(BlankForm.batch_id == batch.id, BlankForm.number_value == 1)).scalar_one()
        issued.status = BLANK_STATUS_ISSUED
        issued.client_id = client.id
        issued.encounter_id = encounter.id
        issued.generated_document_id = document.id
        issued.client_document_id = client_document.id
        document.blank_form_id = issued.id
        client_document.blank_form_id = issued.id
        db.commit()
        return inside_file

    def _count(self, db, table):
        return db.execute(select(func.count()).select_from(table)).scalar_one()

    def test_purge_removes_every_client_and_everything_that_belongs_to_them(self):
        with self.Session() as db:
            inside_file = self._seed(db)
            self.assertEqual(count_client_data(db), {"clients": 2, "encounters": 1, "documents": 2})

            result, file_paths = purge_all_clients(db, user_id=1)
            db.commit()
            files_deleted = delete_document_files(file_paths)

            self.assertEqual(
                result,
                {"clients_deleted": 2, "encounters_deleted": 1, "documents_deleted": 2, "blanks_detached": 1},
            )
            for table in PURGED_TABLES:
                expected = 1 if table.name == "document_journal_entries" else 0
                self.assertEqual(self._count(db, table), expected, table.name)
            self.assertIsNone(
                db.execute(select(DocumentJournalEntry.client_id)).scalar_one(),
                "осталась только запись журнала без клиента",
            )

            # Файл документа удалён, файл вне папки документов не тронут.
            self.assertEqual(files_deleted, 1)
            self.assertFalse(inside_file.exists())
            self.assertTrue(self.outside_file.exists())

            # Выданный бланк остался израсходованным, но без клиента; свободный не тронут.
            forms = {form.number_value: form for form in db.execute(select(BlankForm)).scalars()}
            self.assertEqual(forms[1].status, BLANK_STATUS_ISSUED)
            self.assertEqual(
                (forms[1].client_id, forms[1].encounter_id, forms[1].generated_document_id, forms[1].client_document_id),
                (None, None, None, None),
            )
            self.assertEqual(forms[2].status, BLANK_STATUS_FREE)
            self.assertEqual(self._count(db, BlankBatch), 1)

            # Справочники и сотрудники остаются.
            for model in (User, Role, Center, Service, DocumentTemplate, PrintAgent):
                self.assertEqual(self._count(db, model), 1, model.__name__)

            audit = db.execute(select(AuditLog).where(AuditLog.action == "purge_all")).scalar_one()
            self.assertEqual(audit.entity_type, "client")
            self.assertEqual(audit.payload_json["clients_deleted"], 2)

            # Нумерация пациентов начинается заново.
            self.assertEqual(get_next_patient_number(db), 1)

    def test_purge_on_an_empty_base_does_nothing(self):
        with self.Session() as db:
            role = Role(code="chairman", name="Председатель")
            db.add(role)
            db.flush()
            db.add(User(id=1, role_id=role.id, login="chairman", password_hash="-", full_name="Председатель"))
            db.commit()

            result, file_paths = purge_all_clients(db, user_id=1)
            db.commit()
            self.assertEqual(
                result,
                {"clients_deleted": 0, "encounters_deleted": 0, "documents_deleted": 0, "blanks_detached": 0},
            )
            self.assertEqual(file_paths, [])

    def test_every_table_that_references_clients_is_handled(self):
        # Новая таблица со ссылкой на клиента (прямой или через визит, документ и т.п.)
        # должна попасть в PURGED_TABLES или DETACHED_TABLES, иначе удаление упадёт
        # на внешнем ключе или оставит данные клиента.
        dependents = {"clients"}
        changed = True
        while changed:
            changed = False
            for name, table in Base.metadata.tables.items():
                if name not in dependents and any(fk.column.table.name in dependents for fk in table.foreign_keys):
                    dependents.add(name)
                    changed = True

        handled = {table.name for table in PURGED_TABLES} | {table.name for table in DETACHED_TABLES}
        self.assertEqual(dependents, handled)

    def test_only_chairman_may_purge_clients(self):
        chairman = SimpleNamespace(role=SimpleNamespace(code="chairman"))
        self.assertIs(require_client_purge_access(current_user=chairman), chairman)

        for role in (SimpleNamespace(code="admin"), SimpleNamespace(code="operator"), SimpleNamespace(code="doctor"), None):
            with self.assertRaises(HTTPException) as error:
                require_client_purge_access(current_user=SimpleNamespace(role=role))
            self.assertEqual(error.exception.status_code, 403)


if __name__ == "__main__":
    unittest.main()
