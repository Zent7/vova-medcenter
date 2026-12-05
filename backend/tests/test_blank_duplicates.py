"""Дубликат утраченной справки ВУ печатается на новом бланке со ссылкой на первоначальный.

Клиент потерял справку. В обращении, где её выдали, оператор берёт новый свободный номер и
нажимает «Печать дубликата». Новый бланк выдаётся тому же обращению и ссылается на
первоначальный (на первый в цепочке, если дубликат выдают повторно), а первоначальный бланк
остаётся выданным. Ссылку показывает история бланков, а XML МИАЦ дубликата получает
isDuplicated=true и в duplicateId серию и номер первоначального бланка.
"""

from datetime import date, datetime, timezone
import os
from pathlib import Path
import sys
import tempfile
import unittest
from types import SimpleNamespace
import xml.etree.ElementTree as ET

from fastapi import HTTPException
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker


os.environ.setdefault("ALLOW_SQLITE", "true")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import app.models  # noqa: E402,F401
from app.api.v1.routes import blanks as blanks_routes  # noqa: E402
from app.core.config import settings  # noqa: E402
from app.db.base import Base  # noqa: E402
from app.models.audit_log import AuditLog  # noqa: E402
from app.models.blank_form import (  # noqa: E402
    BLANK_STATUS_FREE,
    BLANK_STATUS_ISSUED,
    BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE,
    BlankBatch,
    BlankForm,
)
from app.models.center import Center  # noqa: E402
from app.models.client import Client  # noqa: E402
from app.models.doctor_exam import DoctorExam  # noqa: E402
from app.models.document_template import DocumentTemplate  # noqa: E402
from app.models.encounter import Encounter  # noqa: E402
from app.services.blank_forms import (  # noqa: E402
    BlankDuplicateError,
    BlankServiceError,
    duplicate_original_of,
    enrich_form_for_read,
    find_duplicate_original,
    issue_specific_blank,
    release_form,
)
from app.services.document_generator import (  # noqa: E402
    MIAC_DRIVER_TEMPLATE,
    MIAC_NS,
    SOAP_NS,
    _build_miac_driver_xml,
    generate_document,
    generate_miac_xml_for_blank,
)


DRIVER = BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE
SERIES = "404263"
TEMPLATES_DIR = Path(__file__).resolve().parents[2] / "assets" / "templates" / "Templates"
NS = {"soapenv": SOAP_NS, "mb": MIAC_NS}


class BlankDuplicateTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine)
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary_directory.cleanup)
        root = Path(self.temporary_directory.name)
        for name, value in (
            ("generated_documents_dir", root / "generated"),
            ("document_template_overrides_dir", root / "template-overrides"),
        ):
            self.addCleanup(setattr, settings, name, getattr(settings, name))
            setattr(settings, name, str(value))

    def tearDown(self):
        Base.metadata.drop_all(self.engine)
        self.engine.dispose()

    def seed(self, db, *, numbers=(5682, 5683, 5684, 5685)):
        center = Center(code="center-a", name="Мед-Авто")
        client = Client(
            patient_number=1,
            last_name="Федоров",
            first_name="Дмитрий",
            middle_name="Алексеевич",
            birth_date=date(1985, 3, 14),
            sex="M",
            admission_category="B",
            address_text="г. Тверь, ул. Советская, д. 1",
        )
        db.add_all([center, client])
        db.flush()
        encounter = Encounter(
            center_id=center.id,
            client_id=client.id,
            encounter_date=date(2026, 12, 1),
            payment_type="cash",
        )
        batch = BlankBatch(
            center_id=center.id,
            blank_type=DRIVER,
            series=SERIES,
            number_from=min(numbers),
            number_to=max(numbers),
            number_width=6,
            quantity=len(numbers),
        )
        db.add_all([encounter, batch])
        db.flush()
        forms = {}
        for number in numbers:
            form = BlankForm(
                batch_id=batch.id,
                center_id=center.id,
                blank_type=DRIVER,
                series=SERIES,
                number_value=number,
                full_number=f"{SERIES}{number:06d}",
                status=BLANK_STATUS_FREE,
            )
            db.add(form)
            forms[number] = form
        db.add(
            DoctorExam(
                client_id=client.id,
                encounter_id=encounter.id,
                doctor_role_id="chairman",
                doctor_name="Петров Пётр Петрович",
                fields_json={"conclusion": "Годен", "categoryB": True},
                result_text="Годен",
                is_completed=True,
                completed_at=datetime(2026, 12, 1, 9, tzinfo=timezone.utc),
            )
        )
        db.flush()
        return SimpleNamespace(center=center, client=client, encounter=encounter, forms=forms)

    def issue(self, db, seed, number, *, duplicate_of=None, encounter=None):
        encounter = encounter or seed.encounter
        return issue_specific_blank(
            db,
            form_id=seed.forms[number].id,
            blank_type=DRIVER,
            client_id=encounter.client_id,
            center_id=encounter.center_id,
            encounter_id=encounter.id,
            user_id=None,
            allow_reuse=True,
            duplicate_of_form_id=duplicate_of.id if duplicate_of is not None else None,
        )

    def test_duplicate_takes_a_new_blank_and_keeps_the_original_issued(self):
        with self.Session() as db:
            seed = self.seed(db)
            original = self.issue(db, seed, 5682)

            duplicate = self.issue(db, seed, 5683, duplicate_of=original)

            self.assertEqual(duplicate.status, BLANK_STATUS_ISSUED)
            self.assertEqual(duplicate.encounter_id, seed.encounter.id)
            self.assertEqual(duplicate.duplicate_of_form_id, original.id)
            self.assertEqual(original.status, BLANK_STATUS_ISSUED)
            self.assertIsNone(original.duplicate_of_form_id)
            issue_log = db.execute(
                select(AuditLog).where(AuditLog.entity_id == duplicate.id, AuditLog.action == "issue")
            ).scalar_one()
            self.assertEqual(issue_log.payload_json["duplicate_of_form_id"], original.id)
            self.assertEqual(issue_log.payload_json["duplicate_of_full_number"], "404263005682")

            # Оборот печатается на том же номере: дубликат берёт уже выданный ему бланк.
            self.assertIs(self.issue(db, seed, 5683, duplicate_of=original), duplicate)
            self.assertIs(self.issue(db, seed, 5683), duplicate)
            self.assertEqual(duplicate.duplicate_of_form_id, original.id)

    def test_history_shows_the_number_and_date_of_the_original(self):
        with self.Session() as db:
            seed = self.seed(db)
            original = self.issue(db, seed, 5682)
            original.issued_at = datetime(2026, 12, 1, 10, 30)
            duplicate = self.issue(db, seed, 5683, duplicate_of=original)

            read = enrich_form_for_read(db, duplicate)
            self.assertEqual(read["duplicate_of_form_id"], original.id)
            self.assertEqual(read["duplicate_of_full_number"], "404263005682")
            self.assertEqual(read["duplicate_of_issued_at"], datetime(2026, 12, 1, 10, 30))
            plain = enrich_form_for_read(db, original)
            self.assertIsNone(plain["duplicate_of_form_id"])
            self.assertIsNone(plain["duplicate_of_full_number"])

    def test_repeated_duplicate_points_to_the_first_blank(self):
        with self.Session() as db:
            seed = self.seed(db)
            original = self.issue(db, seed, 5682)
            self.assertEqual(find_duplicate_original(
                db, blank_type=DRIVER, client_id=seed.client.id, encounter_id=seed.encounter.id,
            ).id, original.id)
            first = self.issue(db, seed, 5683, duplicate_of=original)

            # Последний выданный бланк — дубликат, но первоначальным остаётся первый.
            found = find_duplicate_original(
                db, blank_type=DRIVER, client_id=seed.client.id, encounter_id=seed.encounter.id,
            )
            self.assertEqual(found.id, original.id)
            # Окно, открытое до первого дубликата, могло назвать первоначальным и его.
            second = self.issue(db, seed, 5684, duplicate_of=first)
            self.assertEqual(second.duplicate_of_form_id, original.id)

    def test_encounter_without_issued_blank_has_no_original(self):
        with self.Session() as db:
            seed = self.seed(db)
            self.assertIsNone(find_duplicate_original(
                db, blank_type=DRIVER, client_id=seed.client.id, encounter_id=seed.encounter.id,
            ))

    def test_duplicate_needs_a_new_free_blank(self):
        with self.Session() as db:
            seed = self.seed(db)
            original = self.issue(db, seed, 5682)
            # Тот же номер, что у первоначального бланка.
            with self.assertRaises(BlankDuplicateError):
                self.issue(db, seed, 5682, duplicate_of=original)
            # Номер, уже выданный этому обращению обычной справкой, задним числом дубликатом не станет.
            regular = self.issue(db, seed, 5683)
            with self.assertRaises(BlankDuplicateError):
                self.issue(db, seed, 5683, duplicate_of=original)
            self.assertIsNone(regular.duplicate_of_form_id)
            # Номер другого обращения занят.
            other = Encounter(
                center_id=seed.center.id,
                client_id=seed.client.id,
                encounter_date=date(2026, 12, 3),
                payment_type="cash",
            )
            db.add(other)
            db.flush()
            self.issue(db, seed, 5684, encounter=other)
            with self.assertRaises(BlankServiceError):
                self.issue(db, seed, 5684, duplicate_of=original)

    def test_original_must_be_issued_to_this_encounter(self):
        with self.Session() as db:
            seed = self.seed(db)
            other = Encounter(
                center_id=seed.center.id,
                client_id=seed.client.id,
                encounter_date=date(2026, 12, 3),
                payment_type="cash",
            )
            db.add(other)
            db.flush()
            foreign_original = self.issue(db, seed, 5682, encounter=other)
            with self.assertRaises(BlankDuplicateError):
                self.issue(db, seed, 5683, duplicate_of=foreign_original)
            self.assertEqual(seed.forms[5683].status, BLANK_STATUS_FREE)

            released = self.issue(db, seed, 5684)
            release_form(db, form_id=released.id, user_id=None)
            with self.assertRaises(BlankDuplicateError):
                self.issue(db, seed, 5685, duplicate_of=released)
            self.assertEqual(seed.forms[5685].status, BLANK_STATUS_FREE)

    def test_release_clears_the_link_of_a_freed_number(self):
        with self.Session() as db:
            seed = self.seed(db)
            original = self.issue(db, seed, 5682)
            duplicate = self.issue(db, seed, 5683, duplicate_of=original)

            release_form(db, form_id=duplicate.id, user_id=None)

            self.assertEqual(duplicate.status, BLANK_STATUS_FREE)
            self.assertIsNone(duplicate.duplicate_of_form_id)
            release_log = db.execute(
                select(AuditLog).where(AuditLog.entity_id == duplicate.id, AuditLog.action == "release")
            ).scalar_one()
            self.assertEqual(release_log.payload_json["duplicate_of_form_id"], original.id)

    def test_freed_original_no_longer_marks_the_duplicate(self):
        # Освобождённый первоначальный номер выдадут другому пациенту: его номер нельзя
        # называть первоначальным ни в истории, ни в XML.
        with self.Session() as db:
            seed = self.seed(db)
            original = self.issue(db, seed, 5682)
            duplicate = self.issue(db, seed, 5683, duplicate_of=original)
            self.assertEqual(duplicate_original_of(db, duplicate).id, original.id)

            release_form(db, form_id=original.id, user_id=None)

            self.assertIsNone(duplicate_original_of(db, duplicate))
            self.assertIsNone(enrich_form_for_read(db, duplicate)["duplicate_of_full_number"])

    def test_clearing_the_original_sets_the_link_to_null(self):
        # Очистка удаляет номера одним запросом: внешний ключ сам обнуляет ссылку дубликата.
        foreign_key = next(iter(BlankForm.__table__.c.duplicate_of_form_id.foreign_keys))
        self.assertEqual(foreign_key.column.table.name, "blank_forms")
        self.assertEqual(foreign_key.ondelete, "SET NULL")

    def test_driver_xml_marks_a_duplicate_with_the_original_number(self):
        exams = [
            SimpleNamespace(
                doctor_role_id="chairman",
                fields_json={"conclusion": "Годен", "categoryB": True},
                is_completed=True,
                doctor_name="Петров Пётр Петрович",
                diagnosis="",
                result_text="Годен",
                comment="",
                completed_at=datetime(2026, 12, 1, 9, tzinfo=timezone.utc),
                deleted_at=None,
            )
        ]
        client = SimpleNamespace(
            last_name="Федоров",
            first_name="Дмитрий",
            middle_name="Алексеевич",
            birth_date=date(1985, 3, 14),
            address_text="г. Тверь",
            registration_text="",
            snils="",
            admission_category="B",
            indications="",
        )
        blank = SimpleNamespace(full_number="404263005683")

        plain = _build_miac_driver_xml(client, blank, exams).getroot()
        duplicate = _build_miac_driver_xml(
            client, blank, exams, duplicate_of=SimpleNamespace(full_number="404263005682")
        ).getroot()

        info = "soapenv:Body/mb:fillGibddBlankV4Request/mb:blankInfo"
        self.assertEqual(plain.findtext(f"{info}/mb:duplicate/mb:isDuplicated", namespaces=NS), "false")
        self.assertEqual(plain.findtext(f"{info}/mb:duplicate/mb:duplicateId", namespaces=NS), "")
        self.assertEqual(duplicate.findtext(f"{info}/mb:id", namespaces=NS), "404263005683")
        self.assertEqual(duplicate.findtext(f"{info}/mb:duplicate/mb:isDuplicated", namespaces=NS), "true")
        self.assertEqual(duplicate.findtext(f"{info}/mb:duplicate/mb:duplicateId", namespaces=NS), "404263005682")

    def test_day_export_sends_the_duplicate_with_its_original(self):
        with self.Session() as db:
            seed = self.seed(db)
            template = DocumentTemplate(
                code="miac-driver",
                name="Водительская XML",
                file_name=MIAC_DRIVER_TEMPLATE,
                file_path=str(TEMPLATES_DIR / MIAC_DRIVER_TEMPLATE),
                template_type="xml",
                output_format="xml",
                is_active=True,
            )
            db.add(template)
            original = self.issue(db, seed, 5682)
            duplicate = self.issue(db, seed, 5683, duplicate_of=original)
            db.flush()
            output_dir = Path(settings.generated_documents_dir) / "xml"

            files = {
                form.full_number: generate_miac_xml_for_blank(
                    db, template=template, blank_form=form, output_dir=output_dir
                ).file_path
                for form in (original, duplicate)
            }

            info = "soapenv:Body/mb:fillGibddBlankV4Request/mb:blankInfo"
            original_xml = ET.parse(files["404263005682"]).getroot()
            duplicate_xml = ET.parse(files["404263005683"]).getroot()
            self.assertEqual(original_xml.findtext(f"{info}/mb:duplicate/mb:isDuplicated", namespaces=NS), "false")
            self.assertEqual(duplicate_xml.findtext(f"{info}/mb:id", namespaces=NS), "404263005683")
            self.assertEqual(duplicate_xml.findtext(f"{info}/mb:duplicate/mb:isDuplicated", namespaces=NS), "true")
            self.assertEqual(
                duplicate_xml.findtext(f"{info}/mb:duplicate/mb:duplicateId", namespaces=NS), "404263005682"
            )

    def driver_side_template(self, db, file_name, code):
        template = DocumentTemplate(
            code=code,
            name=file_name,
            file_name=file_name,
            file_path=str(TEMPLATES_DIR / file_name),
            template_type="xls",
            output_format="xls",
            is_active=True,
        )
        db.add(template)
        db.flush()
        return template

    def test_print_puts_both_sides_of_the_duplicate_on_the_new_blank(self):
        with self.Session() as db:
            seed = self.seed(db)
            front = self.driver_side_template(db, "водительская лицевая.xls", "driver-front")
            back = self.driver_side_template(db, "водительская обратн ст.xls", "driver-back")
            original = self.issue(db, seed, 5682)
            new_blank = seed.forms[5683]

            printed_front = generate_document(
                db,
                template_id=front.id,
                template_code=None,
                client_id=seed.client.id,
                encounter_id=seed.encounter.id,
                blank_form_id=new_blank.id,
                print_variant="driver_front",
                duplicate_of_blank_form_id=original.id,
            )
            printed_back = generate_document(
                db,
                template_id=back.id,
                template_code=None,
                client_id=seed.client.id,
                encounter_id=seed.encounter.id,
                blank_form_id=new_blank.id,
                print_variant="driver_back",
            )

            self.assertEqual(printed_front.blank_form_id, new_blank.id)
            self.assertEqual(printed_back.blank_form_id, new_blank.id)
            self.assertEqual(new_blank.status, BLANK_STATUS_ISSUED)
            self.assertEqual(new_blank.duplicate_of_form_id, original.id)
            self.assertEqual(original.status, BLANK_STATUS_ISSUED)

    def test_duplicate_is_printed_only_on_a_chosen_blank_side(self):
        with self.Session() as db:
            seed = self.seed(db)
            original = self.issue(db, seed, 5682)
            front = self.driver_side_template(db, "водительская лицевая.xls", "driver-front")
            with self.assertRaises(ValueError):
                generate_document(
                    db,
                    template_id=front.id,
                    template_code=None,
                    client_id=seed.client.id,
                    encounter_id=seed.encounter.id,
                    print_variant="driver_front",
                    duplicate_of_blank_form_id=original.id,
                )

    def test_route_returns_the_original_of_the_encounter(self):
        with self.Session() as db:
            seed = self.seed(db)
            employee = SimpleNamespace(sees_all_centers=False, work_centers=[SimpleNamespace(id=seed.center.id)])
            stranger = SimpleNamespace(sees_all_centers=False, work_centers=[SimpleNamespace(id=seed.center.id + 1)])

            with self.assertRaises(HTTPException) as missing:
                blanks_routes.get_duplicate_original_form(
                    blank_type=DRIVER, encounter_id=seed.encounter.id, center_id=None, db=db, current_user=employee,
                )
            self.assertEqual(missing.exception.status_code, 404)

            original = self.issue(db, seed, 5682)
            self.issue(db, seed, 5683, duplicate_of=original)
            read = blanks_routes.get_duplicate_original_form(
                blank_type=DRIVER, encounter_id=seed.encounter.id, center_id=None, db=db, current_user=employee,
            )
            self.assertEqual(read.id, original.id)
            self.assertEqual(read.full_number, "404263005682")

            with self.assertRaises(HTTPException) as foreign:
                blanks_routes.get_duplicate_original_form(
                    blank_type=DRIVER, encounter_id=seed.encounter.id, center_id=None, db=db, current_user=stranger,
                )
            self.assertEqual(foreign.exception.status_code, 403)

            # Окно печати другого медцентра первоначальный бланк этого обращения не получит.
            admin = SimpleNamespace(sees_all_centers=True, work_centers=[])
            with self.assertRaises(HTTPException) as other_center:
                blanks_routes.get_duplicate_original_form(
                    blank_type=DRIVER, encounter_id=seed.encounter.id, center_id=seed.center.id + 1,
                    db=db, current_user=admin,
                )
            self.assertEqual(other_center.exception.status_code, 404)
            same_center = blanks_routes.get_duplicate_original_form(
                blank_type=DRIVER, encounter_id=seed.encounter.id, center_id=seed.center.id,
                db=db, current_user=employee,
            )
            self.assertEqual(same_center.id, original.id)


if __name__ == "__main__":
    unittest.main()
