"""Карточка председателя профосмотра печатает исследования в выписку.

Председатель вносит в свою карточку даты и результаты 23 исследований,
рост, вес, ЧСС, АД, цех/участок, группу здоровья и код МКБ. Всё это выходит
в «Выписке из амб. карты (профа)», а цех и группа здоровья — ещё и в
заключении 29Н. Строка, которую председатель не сохранял, печатает
заготовку бланка («УВ - Белок - Лейкоциты -»).
"""

from datetime import date
from pathlib import Path
from types import SimpleNamespace
import json
import re
import sys
import tempfile
import unittest

import xlrd

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.services.document_generator import (  # noqa: E402
    PROF_EXTRACT_ANTHROPOMETRY_FIELDS,
    PROF_EXTRACT_LAB_ROWS,
    _generate_runtime_xls,
)
from app.services.new_xls_templates import (  # noqa: E402
    LEGACY_XLS_TEMPLATE_BY_FILE,
    PZ2_LAB_ROW_COUNT,
    legacy_xls_marker_locations,
    strip_new_xls_placeholder_padding,
)

REPOSITORY = Path(__file__).resolve().parents[2]
EXTRACT_NAME = "Выписка из Амб карты (профа).xls"
BUNDLED_EXTRACT = REPOSITORY / "assets" / "templates" / "Templates" / EXTRACT_NAME
CENTER_C_EXTRACT = REPOSITORY / "assets" / "templates" / "Centers" / "center-c" / EXTRACT_NAME
CONCLUSION_29N = REPOSITORY / "assets" / "templates" / "Templates" / "ПРОФОСМОТР 29Н.xls"
MODAL_SOURCE = REPOSITORY / "frontend" / "public" / "demo" / "doctor-exam-modal.js"

FIRST_LAB_ROW = 58
DATE_COL, RESULT_COL = 13, 22


def chairman(fields: dict) -> SimpleNamespace:
    return SimpleNamespace(
        doctor_role_id="chairman",
        doctor_name="Сибирцев Вячеслав Александрович",
        result_text="",
        diagnosis="",
        fields_json=fields,
        is_completed=True,
        completed_at=None,
    )


def therapist(fields: dict) -> SimpleNamespace:
    return SimpleNamespace(
        doctor_role_id="therapist",
        doctor_name="Казаков И.В.",
        result_text="",
        diagnosis="",
        fields_json=fields,
        is_completed=True,
        completed_at=None,
    )


def client() -> SimpleNamespace:
    return SimpleNamespace(
        birth_date=date(1990, 1, 2),
        document_type="Паспорт РФ",
        admission_category="",
        legacy_payload_json={},
        doctor_therapist="",
    )


CONTEXT = {
    "LastNameCalc": "Проверкин",
    "FirstNameCalc": "Иван",
    "PatronymicCalc": "Сергеевич",
    "ClientCalc": "Проверкин Иван Сергеевич",
    "CompanyName": "ООО Тест",
    "Post": "Строитель",
    "Services": "периодический осмотр",
}


def print_template(template: Path, exams: list, print_variant: str | None = "ambulatory_extract", sheet="ПЗ2"):
    with tempfile.TemporaryDirectory() as temporary_dir:
        output_path = Path(temporary_dir) / template.name
        _generate_runtime_xls(
            template,
            output_path,
            dict(CONTEXT),
            client(),
            SimpleNamespace(encounter_date=date(2026, 12, 7)),
            {"exams": exams},
            print_variant=print_variant,
        )
        printed = xlrd.open_workbook(str(output_path)).sheet_by_name(sheet)

        def value(row, col):
            return strip_new_xls_placeholder_padding(str(printed.cell_value(row, col))).strip()

        return value


class ExtractTemplateMarkerTests(unittest.TestCase):
    def test_bundled_and_center_copies_carry_every_extract_marker(self):
        spec = LEGACY_XLS_TEMPLATE_BY_FILE[EXTRACT_NAME.casefold()]
        for path in (BUNDLED_EXTRACT, CENTER_C_EXTRACT):
            with self.subTest(path=path.parent.name):
                book = xlrd.open_workbook(str(path), formatting_info=True)
                locations = legacy_xls_marker_locations(book, spec)
                for index in range(1, PZ2_LAB_ROW_COUNT + 1):
                    row = FIRST_LAB_ROW + index - 1
                    self.assertEqual(locations[f"lab_{index}_date"], ("ПЗ2", row, DATE_COL))
                    self.assertEqual(locations[f"lab_{index}_result"], ("ПЗ2", row, RESULT_COL))
                self.assertEqual(locations["mkb_code"], ("ПЗ2", 82, 1))

    def test_lab_rows_follow_the_blank(self):
        self.assertEqual(len(PROF_EXTRACT_LAB_ROWS), PZ2_LAB_ROW_COUNT)
        sheet = xlrd.open_workbook(str(BUNDLED_EXTRACT)).sheet_by_name("ПЗ2")
        titles = [str(sheet.cell_value(FIRST_LAB_ROW + index, 3)) for index in range(PZ2_LAB_ROW_COUNT)]
        self.assertTrue(titles[0].startswith("ОАК"))
        self.assertEqual(titles[2], "ЭКГ")
        self.assertTrue(titles[15].startswith("ФЛГ"))
        self.assertEqual(titles[22], "Прочие")


class ExtractChairmanFieldTests(unittest.TestCase):
    def test_unsaved_card_prints_the_blank_hints(self):
        for template in (BUNDLED_EXTRACT, CENTER_C_EXTRACT):
            with self.subTest(template=template.parent.name):
                value = print_template(template, [])
                for index, (_, hint) in enumerate(PROF_EXTRACT_LAB_ROWS):
                    self.assertEqual(value(FIRST_LAB_ROW + index, RESULT_COL), hint)
                    self.assertEqual(value(FIRST_LAB_ROW + index, DATE_COL), "")
                self.assertEqual([value(81, col) for col in (10, 16, 22, 28, 34)],
                                 ["I группа", "II группа", "III группа", "IV группа", "V группа"])
                self.assertEqual(value(82, 1), "Код по МКБ - Х")
                self.assertEqual(value(57, 54), "")

    def test_chairman_card_values_reach_the_extract(self):
        fields = {
            "labOamDate": "01.12.2026",
            "labOamResult": "УВ - 1015  Белок - нет  Лейкоциты - 2",
            "labBxSugarResult": "",
            "ekg": "ЭКГ от 02.12.2026",
            "ekgConclusion": "Ритм синусовый, ЧСС 72",
            "fluorography": "ФЛГ от 03.11.2026 норма",
            "labOtherResult": "Анализ на ковид отрицательный",
            "profHeight": "176",
            "profWeight": "81",
            "profBloodPressure": "125/80",
            "healthGroup": "II группа",
            "mkb10": "Z00.0",
            "workshop": "Цех № 3, участок сборки",
        }
        exams = [chairman(fields), therapist({"pulse": "68 уд/мин, ритмичный", "height": "180"})]
        for template in (BUNDLED_EXTRACT, CENTER_C_EXTRACT):
            with self.subTest(template=template.parent.name):
                value = print_template(template, exams)
                self.assertEqual(value(59, DATE_COL), "01.12.2026")
                self.assertEqual(value(59, RESULT_COL), "УВ - 1015  Белок - нет  Лейкоциты - 2")
                # Сохранённая пустой строка печатается пустой, а не заготовкой.
                self.assertEqual(value(61, RESULT_COL), "")
                # ЭКГ и ФЛГ без своих строк берут поля карточки и дату из них.
                self.assertEqual((value(60, DATE_COL), value(60, RESULT_COL)), ("02.12.2026", "Ритм синусовый, ЧСС 72"))
                self.assertEqual((value(73, DATE_COL), value(73, RESULT_COL)), ("03.11.2026", "ФЛГ от 03.11.2026 норма"))
                self.assertEqual(value(80, RESULT_COL), "Анализ на ковид отрицательный")
                # Показатели: председатель, а пустое — у терапевта; год — год осмотра.
                self.assertEqual([value(57 + offset, 54) for offset in range(5)], ["2026", "176", "81", "68", "125/80"])
                self.assertEqual(value(81, 16), "✓ II группа")
                self.assertEqual(value(81, 10), "I группа")
                self.assertEqual(value(82, 1), "Код по МКБ - Х Z00.0")
                self.assertEqual(value(41, 17), "Цех № 3, участок сборки")

    def test_conclusion_29n_takes_workshop_and_health_group_from_the_card(self):
        exams = [chairman({"workshop": "Участок 5", "healthGroup": "III группа"})]
        value = print_template(CONCLUSION_29N, exams, print_variant=None, sheet="ПРОФОСМОТР")
        self.assertEqual(value(26, 6), "Участок 5")
        self.assertEqual(value(34, 14), "III")


class ChairmanCardMatchesTheBlankTests(unittest.TestCase):
    """Карточка показывает те же строки и заготовки, что печатает выписка."""

    def test_card_lab_rows_match_the_print(self):
        source = MODAL_SOURCE.read_text(encoding="utf-8")
        match = re.search(r"const PROF_LAB_ROWS = (\[.*?\]);", source, re.S)
        self.assertIsNotNone(match, "нет PROF_LAB_ROWS в doctor-exam-modal.js")
        rows = json.loads(match.group(1))
        self.assertEqual([(row["key"], row["hint"]) for row in rows], list(PROF_EXTRACT_LAB_ROWS))
        for field_key in PROF_EXTRACT_ANTHROPOMETRY_FIELDS.values():
            self.assertIn(f'"{field_key}"', source)


if __name__ == "__main__":
    unittest.main()
