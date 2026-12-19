"""Справка 342н печатает то, что председатель вписал в свою карточку."""
from __future__ import annotations

from datetime import date
from pathlib import Path
from types import SimpleNamespace
import sys
import tempfile
import unittest

import xlrd

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import app.models  # noqa: F401,E402
from app.models.doctor_exam import DoctorExam  # noqa: E402
from app.services.document_generator import _generate_runtime_xls  # noqa: E402
from app.services.new_xls_templates import strip_new_xls_placeholder_padding  # noqa: E402

TEMPLATE = Path(__file__).resolve().parents[2] / "assets" / "templates" / "Templates" / "Справка_342н_псих_освид.xls"


class Psych342CertificateTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = SimpleNamespace(birth_date=date(1988, 5, 15), admission_category="", indications="", legacy_payload_json={})
        self.encounter = SimpleNamespace(encounter_date=date(2026, 12, 19))
        self.context = {
            "ClientCalc": "Иванов Иван Иванович",
            "SexCalc": "муж",
            "SexFull": "мужской",
            "AddressCalc": "г. Санкт-Петербург, Невский пр., д. 1",
            "CompanyName": "ООО Клиент",
            "Post": "Слесарь",
            "Harmfulness": "П. 4 приказа 342н",
            "Services": "псих освид",
        }

    def generate(self, chairman_fields=None):
        exams = []
        if chairman_fields is not None:
            exams.append(DoctorExam(
                doctor_role_id="chairman", fields_json=chairman_fields, doctor_name="", is_completed=True,
            ))
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "out.xls"
            _generate_runtime_xls(TEMPLATE, output, self.context, self.client, self.encounter, {"exams": exams})
            sheet = xlrd.open_workbook(str(output)).sheet_by_name("Проф2")
            return lambda row, col: strip_new_xls_placeholder_padding(sheet.cell_value(row, col))

    def test_without_card_prints_client_data(self):
        cell = self.generate()
        self.assertEqual(cell(8, 6), "Иванов Иван Иванович")
        self.assertEqual(cell(10, 1), "15.05.1988 года рождения, мужского пола, зарегистрированному по адресу:")
        self.assertEqual(cell(14, 10), "ООО Клиент")
        self.assertEqual(cell(28, 1), "Слесарь")
        self.assertEqual(cell(30, 1), "П. 4 приказа 342н")
        self.assertEqual(cell(35, 29), "не имеет.")

    def test_card_values_are_printed(self):
        cell = self.generate({
            "psych342PatientName": "Петров Пётр Петрович",
            "psych342BirthDate": "01.02.1990",
            "psych342Sex": "Женский",
            "psych342Organization": "ООО «Предприятие»",
            "psych342Department": "Транспортный отдел",
            "psych342Position": "Водитель",
            "psych342Okved": "49.41",
            "psych342EmployerPhone": "+7 812 000-00-00",
            "psych342EmployerEmail": "hr@example.ru",
            "psych342WorkFactors": "не имеет",
            "psych342Decision": "Пригоден",
        })
        self.assertEqual(cell(8, 6), "Петров Пётр Петрович")
        self.assertEqual(cell(10, 1), "01.02.1990 года рождения, женского пола, зарегистрированному по адресу:")
        self.assertEqual(cell(14, 10), "ООО «Предприятие»")
        self.assertEqual(cell(16, 6), "Транспортный отдел")
        self.assertEqual(cell(16, 27), "+7 812 000-00-00")
        self.assertEqual(cell(16, 31), "hr@example.ru")
        self.assertEqual(cell(20, 1), "49.41")
        self.assertEqual(cell(28, 1), "Водитель")
        self.assertEqual(cell(30, 1), "не имеет")
        self.assertEqual(cell(35, 29), "не имеет.")

    def test_unfit_decision_prints_has_contraindications(self):
        cell = self.generate({"psych342Decision": "Непригоден", "psych342WorkFactors": ""})
        self.assertEqual(cell(35, 29), "имеет.")
        self.assertEqual(cell(30, 1), "")
        self.assertEqual(cell(16, 6), "-")


if __name__ == "__main__":
    unittest.main()
