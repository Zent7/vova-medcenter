"""Справка СЭМД-196: всё, что заполняет председатель, печатается из атрибутов.

Раньше в бланках стояли текстом перенесённые заболевания, заключения врачей
с фамилиями, исследования и «Годна к поступлению». Теперь у каждого поля
карточки председателя свой атрибут [Semd196…]: значение по умолчанию — текст
бланка, ФИО врачей печатаются фамилией с инициалами, строка гинеколога есть
только в женском бланке, «годен/годна» и «здоров/здорова» — по полу.
"""

from datetime import date
from pathlib import Path
import re
import sys
import tempfile
import unittest
from unittest.mock import patch
import xml.etree.ElementTree as ET
import zipfile

from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import app.models  # noqa: F401,E402
from app.db.base import Base  # noqa: E402
from app.models.center import Center  # noqa: E402
from app.models.client import Client  # noqa: E402
from app.models.doctor_exam import DoctorExam  # noqa: E402
from app.models.document_template import DocumentTemplate  # noqa: E402
from app.models.encounter import Encounter  # noqa: E402
from app.services import document_generator as generator  # noqa: E402
from app.services.template_catalog import sync_document_template_catalog  # noqa: E402

TEMPLATES_DIR = Path(__file__).resolve().parents[2] / "assets" / "templates" / "Templates"
FEMALE_FILE = "СЭМД-196.жен_шаблон.docx"
MALE_FILE = "СЭМД-196.муж_шаблон.docx"
FRONTEND_CARD = Path(__file__).resolve().parents[2] / "frontend" / "public" / "demo" / "doctor-exam-modal.js"
W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


def paragraphs(path) -> list[str]:
    with zipfile.ZipFile(path) as archive:
        root = ET.fromstring(archive.read("word/document.xml"))
    result = []
    for paragraph in root.iter(f"{W}p"):
        parts = []
        for node in paragraph.iter():
            if node.tag == f"{W}t":
                parts.append(node.text or "")
            elif node.tag == f"{W}tab":
                parts.append(" ")
        result.append(" ".join("".join(parts).split()))
    return result


def template_tokens(file_name: str) -> set[str]:
    with zipfile.ZipFile(TEMPLATES_DIR / file_name) as archive:
        xml = archive.read("word/document.xml").decode("utf-8")
    return set(re.findall(r"\[(Semd196\w+)\]", re.sub(r"<[^>]+>", "", xml)))


def line(lines: list[str], start: str) -> str:
    return next(item for item in lines if item.startswith(start))


class Semd196TemplateTests(unittest.TestCase):
    def test_every_card_field_has_its_own_attribute_in_both_templates(self):
        female, male = template_tokens(FEMALE_FILE), template_tokens(MALE_FILE)
        self.assertEqual(female - male, {"Semd196GynecologistConclusion", "Semd196GynecologistDoctor"})
        card_source = FRONTEND_CARD.read_text(encoding="utf-8")
        doctor_keys = {key for _, key, _ in generator.SEMD196_DOCTORS}
        for token in female:
            doctor = re.fullmatch(r"Semd196(\w+?)(Conclusion|Doctor)", token)
            if doctor and doctor.group(1) in doctor_keys:
                # Строки врачей карточка собирает по списку SEMD196_DOCTORS.
                self.assertIn(f'key: "{doctor.group(1)}"', card_source, token)
                self.assertIn(f"semd196${{doctor.key}}{doctor.group(2)}", card_source, token)
            else:
                self.assertIn(f'"s{token[1:]}"', card_source, token)
        expected_fields = set(generator.semd196_default_fields(True)) | set(generator.SEMD196_BLANK_FIELDS)
        self.assertTrue({"S" + key[1:] for key in expected_fields} <= female)

    def test_doctor_names_are_no_longer_written_in_the_templates(self):
        for file_name in (FEMALE_FILE, MALE_FILE):
            with zipfile.ZipFile(TEMPLATES_DIR / file_name) as archive:
                text = re.sub(r"<[^>]+>", "", archive.read("word/document.xml").decode("utf-8"))
            for name in ("Плотников", "Пирожков", "Изория", "Губская", "Напасов", "ОРВИ"):
                self.assertNotIn(name, text)


class Semd196PrintTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.db = Session(self.engine)
        self.output = tempfile.TemporaryDirectory()
        sync_document_template_catalog(self.db)
        self.db.add(Center(id=1, code="test", name="Тест"))
        self.db.commit()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()
        self.output.cleanup()

    def add_visit(self, sex: str, chairman_fields: dict | None = None) -> None:
        self.db.add_all([
            Client(id=1, patient_number=1, last_name="Иванова", first_name="Анна", middle_name="Петровна",
                   birth_date=date(2005, 3, 4), sex=sex),
            Encounter(id=1, client_id=1, center_id=1, encounter_date=date(2026, 12, 19), total_amount=0, payment_type="cash"),
            DoctorExam(client_id=1, encounter_id=1, doctor_role_id="therapist",
                       doctor_name="Сибирцев Вячеслав Александрович", fields_json={}),
            DoctorExam(client_id=1, encounter_id=1, doctor_role_id="neurologist",
                       doctor_name="Плотников Андрей Андреевич", fields_json={}),
        ])
        if chairman_fields is not None:
            self.db.add(DoctorExam(client_id=1, encounter_id=1, doctor_role_id="chairman",
                                   doctor_name="Председателев Пётр Петрович", fields_json=chairman_fields))
        self.db.commit()

    def generate(self, file_name: str) -> list[str]:
        template = self.db.scalar(select(DocumentTemplate).where(DocumentTemplate.file_name == file_name))
        with patch.object(generator.settings, "generated_documents_dir", self.output.name):
            result = generator.generate_document(self.db, template_id=template.id, template_code=None,
                                                 client_id=1, encounter_id=1)
        return paragraphs(result.output_file_path)

    def test_without_a_card_the_template_text_and_exam_doctors_with_initials_are_printed(self):
        self.add_visit("F")
        lines = self.generate(FEMALE_FILE)
        text = "\n".join(lines)
        self.assertNotIn("[Semd196", text)
        self.assertEqual(line(lines, "Перенесенные"), "Перенесенные заболевания: ОРВИ")
        self.assertEqual(line(lines, "Врач-терапевт"), "Врач-терапевт Дз: Пр здорова Сибирцев В.А.")
        self.assertEqual(line(lines, "Врач-невролог"),
                         "Врач-невролог Дз: очаговой неврологической симптоматики не выявлено Плотников А.А.")
        self.assertEqual(line(lines, "Врач-гинеколог"), "Врач-гинеколог Дз: практически здорова")
        self.assertIn("Годна к поступлению", text)
        self.assertIn("от 19.12.2026 г.", line(lines, "ЭКГ:"))
        self.assertIn("Группа здоровья 1 (основная)", text)
        self.assertNotIn("Вячеслав", text)

    def test_card_fields_replace_every_line_and_male_endings(self):
        self.add_visit("M", {
            "semd196PastDiseases": "ветряная оспа",
            "semd196Vaccinations": "АДСМ 2020",
            "semd196TherapistConclusion": "Практически здоров",
            "semd196TherapistDoctor": "Другой Дмитрий Денисович",
            "semd196SurgeonDoctor": "Напасов С.",
            "semd196FluorographyDate": "01.12.2026",
            "semd196FluorographyResult": "без патологии",
            "semd196EkgHeartRate": "72",
            "semd196OakDate": "10.12.2026",
            "semd196OakHemoglobin": "140",
            "semd196OamProtein": "отр.",
            "semd196BiochemistryCholesterol": "4,5",
            "semd196Suitability": "Годен к обучению",
            "semd196HealthGroup": "2",
        })
        lines = self.generate(MALE_FILE)
        text = "\n".join(lines)
        self.assertNotIn("[Semd196", text)
        self.assertNotIn("гинеколог", text.casefold())
        self.assertEqual(line(lines, "Перенесенные"), "Перенесенные заболевания: ветряная оспа")
        self.assertEqual(line(lines, "Профилактические"), "Профилактические прививки: АДСМ 2020")
        self.assertEqual(line(lines, "Врач-терапевт"), "Врач-терапевт Дз: Практически здоров Другой Д.Д.")
        self.assertTrue(line(lines, "Врач-хирург").endswith("Напасов С."))
        self.assertTrue(line(lines, "ФЛГ").startswith("ФЛГ от: 01.12.2026 без патологии"))
        self.assertIn("ЧСС 72 уд/мин", line(lines, "ЭКГ:"))
        self.assertIn("Hb- 140", line(lines, "ОАК от: 10.12.2026"))
        self.assertIn("Белок- отр.", line(lines, "ОАМ"))
        self.assertIn("Холестерин- 4,5", line(lines, "Б/Х"))
        self.assertIn("Годен к обучению", text)
        self.assertIn("Группа здоровья 2", text)
        # «Ф.И.О. врача выдавшего» тоже с инициалами.
        self.assertIn("Председателев П.П.", line(lines, "Ф.И.О. врача выдавшего"))


if __name__ == "__main__":
    unittest.main()
