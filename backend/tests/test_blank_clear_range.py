"""Очистка одного номера или диапазона номеров бланков (окно «Очистить свободные» / «Очистить бланки»)."""

from datetime import date, datetime
from pathlib import Path
import sys
import unittest
from types import SimpleNamespace

from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import create_engine, event, select
from sqlalchemy.orm import sessionmaker


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import app.models  # noqa: E402,F401
from app.api.v1.routes.blanks import (  # noqa: E402
    clear_blanks_endpoint,
    clear_preview_endpoint,
    clear_range_endpoint,
)
from app.db.base import Base  # noqa: E402
from app.models.audit_log import AuditLog  # noqa: E402
from app.models.blank_form import (  # noqa: E402
    BLANK_STATUS_FREE,
    BLANK_STATUS_ISSUED,
    BLANK_STATUS_SPOILED,
    BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE,
    BLANK_TYPE_LMK_MEDICAL_CERTIFICATE,
    BlankBatch,
    BlankBatchPart,
    BlankForm,
    BlankType,
)
from app.models.center import Center  # noqa: E402
from app.models.client import Client  # noqa: E402
from app.models.client_document import ClientDocument  # noqa: E402
from app.models.document_template import DocumentTemplate  # noqa: E402
from app.models.encounter import Encounter  # noqa: E402
from app.models.generated_document import GeneratedDocument  # noqa: E402
from app.models.user import Role, User  # noqa: E402
from app.schemas.blank_form import (  # noqa: E402
    BlankClearPreviewRequest,
    BlankClearRangeRequest,
    BlankClearRequest,
)
from app.services.blank_forms import (  # noqa: E402
    BLANK_VIEW_PAPER_CERTIFICATES,
    BlankRangeInvalidError,
    clear_center_blank_range,
    create_auto_number_form,
    create_batch,
    list_batch_parts_with_counts,
    list_batches,
    preview_center_blanks_clear,
    resolve_clear_range,
    split_batch_into_parts,
)


DRIVER = BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE
ADMIN = SimpleNamespace(id=1)


class BlankClearRangeTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")

        # Как PostgreSQL, проверяем внешние ключи: номер нельзя удалить из-под документа.
        @event.listens_for(self.engine, "connect")
        def _enable_foreign_keys(dbapi_connection, _record):
            dbapi_connection.execute("PRAGMA foreign_keys=ON")

        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine)

    def tearDown(self):
        self.engine.dispose()

    def _batch(self, db, center, series, number_from, number_to, blank_type=DRIVER):
        return create_batch(
            db,
            blank_type=blank_type,
            series=series,
            number_from_input=number_from,
            number_to_input=number_to,
            received_at=None,
            comment=None,
            center_id=center.id,
            user_id=None,
        )

    def _seed(self, db):
        """Медцентр 1: серия 40 000001–000010 в пачках 1–5 и 6–10, номер 3 выдан по документу;
        серия АА 000001–000005; автономера 086У 1 и 2. Медцентр 2: серия 40 000001–000010."""

        db.add_all(
            [
                BlankType(code=DRIVER, name="Водительская", is_active=True),
                BlankType(code=BLANK_TYPE_LMK_MEDICAL_CERTIFICATE, name="ЛМК", is_active=True),
            ]
        )
        role = Role(code="admin", name="Админ")
        db.add(role)
        db.flush()
        db.add(User(id=1, role_id=role.id, login="admin", password_hash="-", full_name="Админ"))
        first = Center(code="first", name="Медцентр 1")
        second = Center(code="second", name="Медцентр 2")
        client = Client(patient_number=1, last_name="Иванов", first_name="Иван", birth_date=date(1980, 1, 1))
        template = DocumentTemplate(
            code="clear_range_test",
            name="Водительская справка",
            template_type="docx",
            file_name="template.docx",
            file_path="template.docx",
            output_format="docx",
            is_active=True,
        )
        db.add_all([first, second, client, template])
        db.flush()

        batch = self._batch(db, first, "40", "000001", "000010")
        split_batch_into_parts(db, batch_id=batch.id, pack_size=5, user_id=None)
        self._batch(db, first, "АА", "000001", "000005")
        self._batch(db, second, "40", "000001", "000010")
        for _ in range(2):
            create_auto_number_form(db, blank_type=DRIVER, center_id=first.id, series="086У")

        encounter = Encounter(
            center_id=first.id, client_id=client.id, encounter_date=date(2026, 12, 1), payment_type="cash"
        )
        db.add(encounter)
        db.flush()
        issued = db.execute(
            select(BlankForm).where(BlankForm.batch_id == batch.id, BlankForm.number_value == 3)
        ).scalar_one()
        generated = GeneratedDocument(
            encounter_id=encounter.id,
            client_id=client.id,
            template_id=template.id,
            document_number=issued.full_number,
            series=issued.series,
            blank_form_id=issued.id,
            blank_number_snapshot=issued.full_number,
            file_name="generated.docx",
            file_path="generated.docx",
        )
        client_document = ClientDocument(
            client_id=client.id,
            document_type="driver_certificate",
            blank_form_id=issued.id,
            blank_number_snapshot=issued.full_number,
        )
        db.add_all([generated, client_document])
        db.flush()
        issued.status = BLANK_STATUS_ISSUED
        issued.client_id = client.id
        issued.encounter_id = encounter.id
        issued.generated_document_id = generated.id
        issued.issued_at = datetime.utcnow()
        db.commit()
        return SimpleNamespace(
            first=first,
            second=second,
            batch=batch,
            generated=generated,
            client_document=client_document,
            issued_number=issued.full_number,
        )

    def _range(self, db, center, number_from, number_to=None, series=None, blank_type=DRIVER):
        return resolve_clear_range(
            db,
            center_id=center.id,
            blank_type=blank_type,
            series=series,
            number_from=number_from,
            number_to=number_to,
        )

    def _numbers(self, db, center, series=None):
        query = select(BlankForm.full_number).where(BlankForm.center_id == center.id)
        if series is not None:
            query = query.where(BlankForm.series == series)
        return sorted(db.execute(query).scalars())

    def test_clear_free_range_keeps_the_issued_number_and_other_numbers(self):
        with self.Session() as db:
            seed = self._seed(db)

            result = clear_center_blank_range(
                db,
                center_id=seed.first.id,
                clear_range=self._range(db, seed.first, "000002", "000005", series="40"),
                only_free=True,
                user_id=None,
            )
            db.commit()

            self.assertEqual(
                result, {"batches_deleted": 0, "forms_deleted": 3, "documents_detached": 0, "forms_kept": 1}
            )
            self.assertEqual(
                self._numbers(db, seed.first, "40"),
                ["40000001", "40000003", "40000006", "40000007", "40000008", "40000009", "40000010"],
            )
            # Номер 3 остался выданным и связанным с документами.
            db.refresh(seed.generated)
            self.assertIsNotNone(seed.generated.blank_form_id)
            # Серия АА, автономера и второй медцентр не затронуты.
            self.assertEqual(len(self._numbers(db, seed.first, "АА")), 5)
            self.assertEqual(len(self._numbers(db, seed.first, "086У")), 2)
            self.assertEqual(len(self._numbers(db, seed.second)), 10)

            audit = db.execute(select(AuditLog).where(AuditLog.action == "clear_free_blanks")).scalar_one()
            self.assertEqual(audit.center_id, seed.first.id)
            self.assertEqual(
                audit.payload_json["range"],
                {"blank_type": DRIVER, "series": "40", "number_from": 2, "number_to": 5},
            )
            self.assertEqual(audit.payload_json["forms_by_status"], {BLANK_STATUS_FREE: 3, BLANK_STATUS_ISSUED: 1})

    def test_clear_one_issued_number_with_its_history(self):
        with self.Session() as db:
            seed = self._seed(db)

            result = clear_center_blank_range(
                db,
                center_id=seed.first.id,
                clear_range=self._range(db, seed.first, "3", series="40"),
                only_free=False,
                user_id=None,
            )
            db.commit()

            self.assertEqual(
                result, {"batches_deleted": 0, "forms_deleted": 1, "documents_detached": 2, "forms_kept": 0}
            )
            self.assertNotIn(seed.issued_number, self._numbers(db, seed.first))
            self.assertEqual(len(self._numbers(db, seed.first, "40")), 9)

            # Документ остаётся, напечатанный номер сохраняется в снимке.
            db.refresh(seed.generated)
            db.refresh(seed.client_document)
            self.assertIsNone(seed.generated.blank_form_id)
            self.assertEqual(seed.generated.blank_number_snapshot, seed.issued_number)
            self.assertIsNone(seed.client_document.blank_form_id)
            self.assertEqual(seed.client_document.blank_number_snapshot, seed.issued_number)

    def test_free_mode_does_not_delete_an_issued_number(self):
        with self.Session() as db:
            seed = self._seed(db)

            result = clear_center_blank_range(
                db,
                center_id=seed.first.id,
                clear_range=self._range(db, seed.first, "3", series="40"),
                only_free=True,
                user_id=None,
            )
            db.commit()

            self.assertEqual(
                result, {"batches_deleted": 0, "forms_deleted": 0, "documents_detached": 0, "forms_kept": 1}
            )
            self.assertIn(seed.issued_number, self._numbers(db, seed.first))

    def test_emptied_pack_and_batch_are_removed_other_packs_stay(self):
        with self.Session() as db:
            seed = self._seed(db)

            first_result = clear_center_blank_range(
                db,
                center_id=seed.first.id,
                clear_range=self._range(db, seed.first, "6", "10", series="40"),
                only_free=False,
                user_id=None,
            )
            db.commit()
            self.assertEqual(first_result["batches_deleted"], 0)
            parts = list_batch_parts_with_counts(db, [seed.batch.id])[seed.batch.id]
            self.assertEqual([(part["part_no"], part["free_count"], part["issued_count"]) for part in parts], [(1, 4, 1)])

            second_result = clear_center_blank_range(
                db,
                center_id=seed.first.id,
                clear_range=self._range(db, seed.first, "1", "5", series="40"),
                only_free=False,
                user_id=None,
            )
            db.commit()
            self.assertEqual(second_result["batches_deleted"], 1)
            self.assertEqual(second_result["forms_deleted"], 5)
            self.assertIsNotNone(db.get(BlankBatch, seed.batch.id).deleted_at)
            self.assertEqual(
                db.execute(select(BlankBatchPart).where(BlankBatchPart.batch_id == seed.batch.id)).scalars().all(), []
            )
            # Другие партии медцентра остались.
            self.assertEqual(
                sorted(batch.series for batch, _counts in list_batches(db, center_id=seed.first.id)),
                ["086У", "АА"],
            )

    def test_blank_series_means_any_series_of_the_type(self):
        with self.Session() as db:
            seed = self._seed(db)

            result = clear_center_blank_range(
                db,
                center_id=seed.first.id,
                clear_range=self._range(db, seed.first, "1", "2"),
                only_free=True,
                user_id=None,
            )
            db.commit()

            # Номера 1–2 серий 40 и АА; автономера 086У 1 и 2 — справки на бумаге, их не трогаем.
            self.assertEqual(result["forms_deleted"], 4)
            self.assertNotIn("40000001", self._numbers(db, seed.first))
            self.assertNotIn("АА000002", self._numbers(db, seed.first))
            self.assertEqual(len(self._numbers(db, seed.first, "086У")), 2)

    def test_paper_certificates_are_cleared_by_their_own_type_and_series_ignores_case(self):
        with self.Session() as db:
            seed = self._seed(db)

            clear_range = self._range(db, seed.first, "2", series="086у", blank_type=BLANK_VIEW_PAPER_CERTIFICATES)
            self.assertEqual(clear_range.series_spellings, ("086У",))
            result = clear_center_blank_range(
                db, center_id=seed.first.id, clear_range=clear_range, only_free=True, user_id=None
            )
            db.commit()

            self.assertEqual(result["forms_deleted"], 1)
            self.assertEqual(self._numbers(db, seed.first, "086У"), ["086У0000001"])
            self.assertEqual(len(self._numbers(db, seed.first, "40")), 10)
            self.assertEqual(len(self._numbers(db, seed.first, "АА")), 5)

    def test_unknown_series_matches_nothing(self):
        with self.Session() as db:
            seed = self._seed(db)

            clear_range = self._range(db, seed.first, "1", "10", series="ББ")
            self.assertEqual(clear_range.series_spellings, ())
            result = clear_center_blank_range(
                db, center_id=seed.first.id, clear_range=clear_range, only_free=False, user_id=None
            )
            db.commit()

            self.assertEqual(result["forms_deleted"], 0)
            self.assertEqual(len(self._numbers(db, seed.first)), 17)

    def test_cleared_numbers_can_be_entered_again(self):
        with self.Session() as db:
            seed = self._seed(db)
            clear_center_blank_range(
                db,
                center_id=seed.first.id,
                clear_range=self._range(db, seed.first, "000006", "000010", series="40"),
                only_free=True,
                user_id=None,
            )
            db.commit()

            batch = self._batch(db, seed.first, "40", "000006", "000010")
            db.commit()
            self.assertEqual(batch.quantity, 5)

    def test_preview_counts_numbers_by_status(self):
        with self.Session() as db:
            seed = self._seed(db)
            spoiled = db.execute(
                select(BlankForm).where(BlankForm.batch_id == seed.batch.id, BlankForm.number_value == 4)
            ).scalar_one()
            spoiled.status = BLANK_STATUS_SPOILED
            db.commit()

            preview = preview_center_blanks_clear(
                db, center_id=seed.first.id, clear_range=self._range(db, seed.first, "2", "5", series="40")
            )
            self.assertEqual(
                preview,
                {
                    "total": 4,
                    "free": 2,
                    "issued": 1,
                    "spoiled": 1,
                    "cancelled": 0,
                    "first_number": "40000002",
                    "last_number": "40000005",
                    "series": ["40"],
                },
            )

            any_series = preview_center_blanks_clear(
                db, center_id=seed.first.id, clear_range=self._range(db, seed.first, "1")
            )
            self.assertEqual(any_series["total"], 2)
            self.assertEqual(any_series["series"], ["40", "АА"])

            whole_center = preview_center_blanks_clear(db, center_id=seed.first.id)
            self.assertEqual(whole_center["total"], 17)
            self.assertEqual(whole_center["issued"], 1)
            self.assertEqual(whole_center["spoiled"], 1)
            self.assertIsNone(whole_center["first_number"])

            # Предпросмотр ничего не удаляет.
            self.assertEqual(len(self._numbers(db, seed.first)), 17)

    def test_invalid_choices_are_rejected(self):
        with self.Session() as db:
            seed = self._seed(db)
            for kwargs, message in [
                ({"blank_type": "", "number_from": "1"}, "Выберите тип бланка"),
                ({"blank_type": "unknown", "number_from": "1"}, "Неизвестный тип бланка"),
                ({"blank_type": DRIVER, "number_from": ""}, "Не указан номер"),
                ({"blank_type": DRIVER, "number_from": "abc"}, "только цифрами"),
                # Серия в поле номера не отбрасывается: иначе удалился бы номер 5 любой серии.
                ({"blank_type": DRIVER, "number_from": "АА000005"}, "только цифрами, без серии"),
                ({"blank_type": DRIVER, "number_from": "1", "number_to": "5-10"}, "только цифрами"),
                ({"blank_type": DRIVER, "number_from": "-5"}, "только цифрами"),
                ({"blank_type": DRIVER, "number_from": -5}, "отрицательным"),
                ({"blank_type": DRIVER, "number_from": "10", "number_to": "5"}, "меньше первого"),
                ({"blank_type": DRIVER, "number_from": "99999999999"}, "Слишком большой номер"),
            ]:
                with self.subTest(kwargs=kwargs):
                    with self.assertRaisesRegex(BlankRangeInvalidError, message):
                        resolve_clear_range(
                            db,
                            center_id=seed.first.id,
                            blank_type=kwargs.get("blank_type"),
                            series=None,
                            number_from=kwargs.get("number_from"),
                            number_to=kwargs.get("number_to"),
                        )

            # Пустой «по» — один номер; «ЛМК» в поле серии — это тип бланка, а не серия.
            single = self._range(db, seed.first, "000007", "")
            self.assertEqual((single.number_from, single.number_to), (7, 7))
            lmk = self._range(db, seed.first, "1", series="ЛМК", blank_type=BLANK_TYPE_LMK_MEDICAL_CERTIFICATE)
            self.assertIsNone(lmk.series_spellings)

    def test_endpoints_clear_a_range_and_keep_the_whole_center_mode(self):
        with self.Session() as db:
            seed = self._seed(db)

            preview = clear_preview_endpoint(
                BlankClearPreviewRequest(
                    center_id=seed.first.id, blank_type=DRIVER, series="40", number_from="1", number_to="10"
                ),
                _current_user=ADMIN,
                db=db,
            )
            self.assertEqual((preview.total, preview.free, preview.issued), (10, 9, 1))
            whole_center = clear_preview_endpoint(
                BlankClearPreviewRequest(center_id=seed.first.id), _current_user=ADMIN, db=db
            )
            self.assertEqual(whole_center.total, 17)

            result = clear_range_endpoint(
                BlankClearRangeRequest(
                    center_id=seed.first.id, blank_type=DRIVER, series="40", number_from=1, number_to=10, only_free=True
                ),
                current_user=ADMIN,
                db=db,
            )
            self.assertEqual((result.forms_deleted, result.forms_kept), (9, 1))

            result = clear_range_endpoint(
                BlankClearRangeRequest(
                    center_id=seed.first.id, blank_type=DRIVER, series="АА", number_from="000005", only_free=False
                ),
                current_user=ADMIN,
                db=db,
            )
            self.assertEqual(result.forms_deleted, 1)
            self.assertNotIn("АА000005", self._numbers(db, seed.first))

            # Без типа бланка или номера ничего не удаляется: ошибка, а не очистка всего медцентра.
            for kwargs in ({"blank_type": DRIVER, "number_from": " "}, {"blank_type": " ", "number_from": "1"}):
                with self.subTest(kwargs=kwargs):
                    with self.assertRaises(HTTPException) as error:
                        clear_range_endpoint(
                            BlankClearRangeRequest(center_id=seed.first.id, only_free=False, **kwargs),
                            current_user=ADMIN,
                            db=db,
                        )
                    self.assertEqual(error.exception.status_code, 400)
            for missing in ("blank_type", "number_from", "only_free"):
                fields = {"center_id": seed.first.id, "blank_type": DRIVER, "number_from": "1", "only_free": True}
                fields.pop(missing)
                with self.subTest(missing=missing), self.assertRaises(ValidationError):
                    BlankClearRangeRequest(**fields)
            with self.assertRaises(HTTPException) as error:
                clear_range_endpoint(
                    BlankClearRangeRequest(center_id=999, blank_type=DRIVER, number_from="1", only_free=True),
                    current_user=ADMIN,
                    db=db,
                )
            self.assertEqual(error.exception.status_code, 404)
            db.rollback()
            # Осталось 7: выданный 40000003, АА000001–АА000004 и два автономера 086У.
            self.assertEqual(len(self._numbers(db, seed.first)), 7)

            # Полная очистка по-прежнему чистит весь медцентр.
            result = clear_blanks_endpoint(BlankClearRequest(center_id=seed.first.id), current_user=ADMIN, db=db)
            self.assertEqual(result.forms_deleted, 7)
            self.assertEqual(self._numbers(db, seed.first), [])
            self.assertEqual(len(self._numbers(db, seed.second)), 10)


if __name__ == "__main__":
    unittest.main()
