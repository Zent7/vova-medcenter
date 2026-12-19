"""Справка 342н: «Протокол ВК №» получает порядковый номер, а не постоянный.

До декабря 2026 в бланке стоял текст «Проф2 4993», и номер протокола на каждой
справке был один и тот же. Теперь клетка — поле «Номер протокола»: у каждого
медцентра свой ряд номеров, повторная печать того же обращения даёт тот же
номер. Копии бланка, которые медцентры правили сами, при старте и при загрузке
получают метку поля на место старого текста, а не откладываются целиком.
"""

from __future__ import annotations

from datetime import date
import os
from pathlib import Path
import sys
import tempfile
import unittest

import xlrd
from sqlalchemy import create_engine
from sqlalchemy.orm import Session


os.environ.setdefault("ALLOW_SQLITE", "true")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import app.models  # noqa: E402,F401
from app.core.config import settings  # noqa: E402
from app.db.base import Base  # noqa: E402
from app.models.center import Center  # noqa: E402
from app.models.client import Client  # noqa: E402
from app.models.document_template import DocumentTemplate  # noqa: E402
from app.models.encounter import Encounter  # noqa: E402
from app.services.document_generator import generate_document  # noqa: E402
from app.services.new_xls_templates import (  # noqa: E402
    LEGACY_XLS_TEMPLATE_BY_FILE,
    PROF2_PROTOCOL_NUMBER_CELL,
    PROF2_SHEET_NAME,
    strip_new_xls_placeholder_padding,
)
from app.services.template_catalog import (  # noqa: E402
    PROF2_TEMPLATE_FILE_NAME,
    add_protocol_number_to_prof2_copies,
    prof2_copy_with_protocol_marker,
    retire_outdated_template_overrides,
    xls_override_misses_current_fields,
)
from app.services.xls_marker_writer import add_markers_to_xls  # noqa: E402


ASSETS_DIR = Path(__file__).resolve().parents[2] / "assets" / "templates"
BUNDLED_PATH = ASSETS_DIR / "Templates" / PROF2_TEMPLATE_FILE_NAME
TEMPLATE_PATHS = (BUNDLED_PATH, *sorted((ASSETS_DIR / "Centers").glob(f"*/{PROF2_TEMPLATE_FILE_NAME}")))
SPEC = LEGACY_XLS_TEMPLATE_BY_FILE[PROF2_TEMPLATE_FILE_NAME.casefold()]


def cell_text(path: Path, cell: tuple[int, int]) -> str:
    sheet = xlrd.open_workbook(str(path)).sheet_by_name(PROF2_SHEET_NAME)
    return strip_new_xls_placeholder_padding(sheet.cell_value(*cell))


# Бланк, каким он был до поля «Номер протокола»: на клетке текст «Проф2 4993».
OLD_TEMPLATE_PATH = Path(__file__).resolve().parent / "fixtures" / "legacy-342n-with-fixed-protocol-number.xls"


def old_style_copy(cell: tuple[int, int] = PROF2_PROTOCOL_NUMBER_CELL) -> bytes:
    """Копия центра, скачанная до поля; ``cell`` — куда центр переложил номер."""
    file_bytes = OLD_TEMPLATE_PATH.read_bytes()
    if cell == PROF2_PROTOCOL_NUMBER_CELL:
        return file_bytes
    file_bytes = add_markers_to_xls(file_bytes, PROF2_SHEET_NAME, {PROF2_PROTOCOL_NUMBER_CELL: ""})
    return add_markers_to_xls(file_bytes, PROF2_SHEET_NAME, {cell: "Проф2 4993"})


class Prof2TemplatesCarryTheProtocolFieldTests(unittest.TestCase):
    def test_every_bundled_copy_has_the_field_instead_of_the_fixed_number(self):
        self.assertGreaterEqual(len(TEMPLATE_PATHS), 3)
        for path in TEMPLATE_PATHS:
            with self.subTest(path=str(path.relative_to(ASSETS_DIR))):
                self.assertEqual(cell_text(path, PROF2_PROTOCOL_NUMBER_CELL), "[Номер протокола]")
                self.assertFalse(xls_override_misses_current_fields(PROF2_TEMPLATE_FILE_NAME, path))
                self.assertIsNone(prof2_copy_with_protocol_marker(path.read_bytes()))


class Prof2ProtocolNumberPrintTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = create_engine("sqlite+pysqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary_directory.cleanup)
        root = Path(self.temporary_directory.name)
        for name, value in (
            ("document_template_overrides_dir", root / "template-overrides"),
            ("generated_documents_dir", root / "generated"),
        ):
            self.addCleanup(setattr, settings, name, getattr(settings, name))
            setattr(settings, name, str(value))
        with Session(self.engine) as db:
            template = DocumentTemplate(
                code="prof2-342n",
                name=PROF2_TEMPLATE_FILE_NAME,
                file_name=PROF2_TEMPLATE_FILE_NAME,
                file_path=str(BUNDLED_PATH),
                template_type="xls",
                output_format="xls",
                is_active=True,
            )
            first, second = Center(code="a", name="Центр А"), Center(code="b", name="Центр Б")
            db.add_all([template, first, second])
            db.commit()
            self.template_id, self.first_center, self.second_center = template.id, first.id, second.id
        self.patient_number = 0

    def tearDown(self) -> None:
        self.engine.dispose()

    def new_encounter(self, center_id: int) -> int:
        self.patient_number += 1
        with Session(self.engine) as db:
            client = Client(
                patient_number=self.patient_number,
                last_name="Проверкин",
                first_name="Алексей",
                birth_date=date(1988, 4, 12),
                sex="M",
            )
            db.add(client)
            db.flush()
            encounter = Encounter(
                center_id=center_id,
                client_id=client.id,
                encounter_date=date(2026, 12, 19),
                payment_type="cash",
            )
            db.add(encounter)
            db.commit()
            return encounter.id

    def print_protocol_number(self, encounter_id: int, cell: tuple[int, int] = PROF2_PROTOCOL_NUMBER_CELL) -> str:
        with Session(self.engine) as db:
            encounter = db.get(Encounter, encounter_id)
            result = generate_document(
                db,
                template_id=self.template_id,
                template_code=None,
                client_id=encounter.client_id,
                encounter_id=encounter_id,
            )
            db.commit()
        return cell_text(Path(result.output_file_path), cell)

    def test_each_certificate_gets_the_next_number_of_its_center(self):
        first = self.new_encounter(self.first_center)
        second = self.new_encounter(self.first_center)
        other_center = self.new_encounter(self.second_center)

        self.assertEqual(self.print_protocol_number(first), "1")
        self.assertEqual(self.print_protocol_number(second), "2")
        self.assertEqual(self.print_protocol_number(other_center), "1")
        # Повторная печать того же обращения номер не меняет.
        self.assertEqual(self.print_protocol_number(first), "1")
        self.assertEqual(self.print_protocol_number(self.new_encounter(self.first_center)), "3")

    def test_a_center_copy_with_the_old_fixed_number_is_upgraded_at_startup(self):
        copy_path = Path(settings.document_template_overrides_dir) / f"center-{self.first_center}" / PROF2_TEMPLATE_FILE_NAME
        copy_path.parent.mkdir(parents=True)
        old_bytes = old_style_copy(cell=(5, 1))
        copy_path.write_bytes(old_bytes)
        self.assertTrue(xls_override_misses_current_fields(PROF2_TEMPLATE_FILE_NAME, copy_path))

        add_protocol_number_to_prof2_copies()
        retire_outdated_template_overrides()

        self.assertTrue(copy_path.is_file(), "копия центра не должна откладываться")
        self.assertEqual(cell_text(copy_path, (5, 1)), "[Номер протокола]")
        backups = list(copy_path.parent.glob(f"{PROF2_TEMPLATE_FILE_NAME}.before-protocol-number-*"))
        self.assertEqual([path.read_bytes() for path in backups], [old_bytes])

        self.assertEqual(self.print_protocol_number(self.new_encounter(self.first_center), (5, 1)), "1")
        # Второй запуск ничего не меняет.
        add_protocol_number_to_prof2_copies()
        self.assertEqual(len(list(copy_path.parent.glob("*.before-protocol-number-*"))), 1)

    def test_the_upgrade_keeps_the_page_setup_and_other_cells(self):
        old_bytes = old_style_copy()
        upgraded = prof2_copy_with_protocol_marker(old_bytes)
        self.assertIsNotNone(upgraded)
        old_book = xlrd.open_workbook(file_contents=old_bytes)
        new_book = xlrd.open_workbook(file_contents=upgraded)
        old_sheet, new_sheet = old_book.sheet_by_name(PROF2_SHEET_NAME), new_book.sheet_by_name(PROF2_SHEET_NAME)
        self.assertEqual((old_sheet.nrows, old_sheet.ncols), (new_sheet.nrows, new_sheet.ncols))
        for row in range(old_sheet.nrows):
            for col in range(old_sheet.ncols):
                if (row, col) != PROF2_PROTOCOL_NUMBER_CELL:
                    self.assertEqual(old_sheet.cell_value(row, col), new_sheet.cell_value(row, col))


if __name__ == "__main__":
    unittest.main()
