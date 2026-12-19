from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
import xml.etree.ElementTree as ET
import zipfile


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.models.blank_form import BlankForm  # noqa: E402
from app.models.doctor_exam import DoctorExam  # noqa: E402
from app.services.document_generator import (  # noqa: E402
    _chairman_082_context_overrides,
    _generate_docx,
)


W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
TEMPLATE_PATH = (
    Path(__file__).resolve().parents[2]
    / "assets"
    / "templates"
    / "Templates"
    / "082у_шаблон.docx"
)


def docx_text(path: Path) -> str:
    with zipfile.ZipFile(path) as archive:
        root = ET.fromstring(archive.read("word/document.xml"))
    return "".join(node.text or "" for node in root.iter(f"{{{W_NS}}}t"))


class ChairmanCertificate082Tests(unittest.TestCase):
    def setUp(self):
        self.template = SimpleNamespace(
            file_name=TEMPLATE_PATH.name,
            file_path=str(TEMPLATE_PATH),
        )
        self.exam = DoctorExam(
            doctor_role_id="chairman",
            fields_json={"country": "Сербия"},
        )
        self.blank = BlankForm(
            batch_id=1,
            blank_type="driver_medical_certificate",
            center_id=1,
            series="082у",
            number_value=17,
            full_number="082у0000017",
            status="free",
        )

    def test_country_and_shared_sequence_number_are_added_to_context(self):
        overrides = _chairman_082_context_overrides(
            self.template,
            [self.exam],
            self.blank,
        )

        self.assertEqual(overrides["Country"], "Сербия")
        self.assertEqual(overrides["ReferenceNumber"], "0000017")
        self.assertEqual(overrides["SeriesNumberCalc"], "0000017")

    def test_unrelated_template_is_not_changed(self):
        template = SimpleNamespace(file_name="Договор_шаблон.docx", file_path=None)

        self.assertEqual(
            _chairman_082_context_overrides(template, [self.exam], self.blank),
            {},
        )

    def test_generated_082_uses_entered_country_and_sequence_number(self):
        context = {
            "ReferenceNumber": "0000017",
            "SeriesNumberCalc": "0000017",
            "ClientCalc": "Иванов Иван Иванович",
            "BirthDateCalc": "24.07.1986",
            "VisitDate": "11.08.2026",
            "Country": "Сербия",
            "Doctor": "Петров П.П.",
        }
        with tempfile.TemporaryDirectory() as temporary_directory:
            output_path = Path(temporary_directory) / TEMPLATE_PATH.name

            _generate_docx(TEMPLATE_PATH, output_path, context)

            text = docx_text(output_path)

        self.assertIn("МЕДИЦИНСКАЯ СПРАВКА № 0000017", text)
        self.assertIn("Страна: Сербия", text)
        self.assertEqual(text.count("Петров П.П."), 2)
        self.assertNotIn("Болгария", text)
        self.assertNotIn("Сибирцев В.А.", text)


CLIENT_TEMPLATE_PATH = Path(__file__).resolve().parent / "fixtures" / "082у_шаблон_заказчика.docx"


def generate_082(template_path: Path, context: dict[str, str]) -> str:
    with tempfile.TemporaryDirectory() as temporary_directory:
        # Правки 082 узнают бланк по имени файла, как своя копия центра.
        output_path = Path(temporary_directory) / "out.docx"
        source = Path(temporary_directory) / "082у_шаблон.docx"
        source.write_bytes(template_path.read_bytes())
        _generate_docx(source, output_path, context)
        with zipfile.ZipFile(output_path) as archive:
            ET.fromstring(archive.read("word/document.xml"))  # документ не сломан
        return docx_text(output_path)


class ChairmanCertificate082CardFieldsTests(unittest.TestCase):
    def overrides(self, fields, chairman_doctor="Сибирцев Вячеслав Александрович", therapist_doctor=None):
        exams = [DoctorExam(doctor_role_id="chairman", fields_json=fields, doctor_name=chairman_doctor)]
        if therapist_doctor:
            exams.append(DoctorExam(doctor_role_id="therapist", fields_json={}, doctor_name=therapist_doctor))
        template = SimpleNamespace(file_name=TEMPLATE_PATH.name, file_path=str(TEMPLATE_PATH))
        return _chairman_082_context_overrides(template, exams, None, {"Doctor": "Врач"})

    def context(self, **overrides):
        context = {
            "ReferenceNumber": "0000017",
            "ClientCalc": "Иванов Иван Иванович",
            "BirthDateCalc": "24.07.1986",
            "VisitDate": "11.08.2026",
            "Doctor": "Врач",
        }
        context.update(overrides)
        return context

    def test_new_card_prints_default_findings_and_one_year(self):
        overrides = self.overrides({"country": "Турция"})

        self.assertEqual(overrides["Certificate082Term"], "1 год")
        self.assertIn("клинически здоров", overrides["Certificate082Findings"])
        self.assertEqual(overrides["Certificate082ChairmanDoctor"], "Сибирцев В.А.")
        self.assertEqual(overrides["Certificate082TherapistDoctor"], "Сибирцев В.А.")

    def test_client_template_takes_card_fields_and_doctor_initials(self):
        for template_path in (CLIENT_TEMPLATE_PATH, TEMPLATE_PATH):
            with self.subTest(template=template_path.name):
                overrides = self.overrides(
                    {
                        "country": "Турция",
                        "certificate082Term": "6 месяцев",
                        "certificate082Findings": "практически здоров",
                    },
                    chairman_doctor="Петрова Анна Сергеевна",
                    therapist_doctor="Смирнов Олег Игоревич",
                )
                text = generate_082(template_path, self.context(**overrides))

                self.assertIn("При осмотре установлено: практически здоров", text)
                self.assertNotIn("клинически здоров", text)
                self.assertIn("Страна: Турция", text)
                self.assertIn("Сроком – на 6 месяцев.", text)
                self.assertNotIn("Болгария", text)
                self.assertNotIn("1 год", text)
                self.assertNotIn("Сибирцев", text)
                self.assertIn("Председатель комиссии", text)
                chairman_at = text.index("Петрова А.С.")
                therapist_at = text.index("Смирнов О.И.")
                self.assertLess(chairman_at, therapist_at)
                self.assertNotIn("Анна Сергеевна", text)
                self.assertNotIn("..", text)
                self.assertIn("МЕДИЦИНСКАЯ СПРАВКА № 0000017", text)
                self.assertIn("Иванов Иван Иванович", text)

    def test_untouched_card_prints_template_text_with_chosen_country(self):
        overrides = self.overrides({"country": "Сербия"})
        text = generate_082(CLIENT_TEMPLATE_PATH, self.context(**overrides))

        self.assertIn(
            "При осмотре установлено: клинически здоров, инфекционными заболеваниями не болеет. "
            "Не страдает заболеваниями, способными нанести вред здоровью людей, оговоренными "
            "в Международном Положении о медико-санитарных правилах от 2005г.",
            text,
        )
        self.assertIn("Страна: Сербия", text)
        self.assertIn("Сроком – на 1 год.", text)
        self.assertEqual(text.count("Сибирцев В.А."), 2)


if __name__ == "__main__":
    unittest.main()
