"""Своя копия договора центра со словами пола текстом получает атрибуты шаблона.

Заказчик правил договор и загрузил его до появления атрибутов [CitizenCalc] и
других. Такую копию набор не заменяет, поэтому при старте слова в ней
переписываются на атрибуты, а прежний файл остаётся рядом.
"""

from __future__ import annotations

import os
from pathlib import Path
import re
import sys
import tempfile
import unittest
import zipfile


os.environ.setdefault("ALLOW_SQLITE", "true")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.config import settings  # noqa: E402
from app.services import document_generator  # noqa: E402


REPOSITORY_ROOT = Path(__file__).resolve().parents[2]
CONTRACT_TEMPLATE_PATH = REPOSITORY_ROOT / "assets" / "templates" / "Templates" / "Договор_шаблон_2.docx"
# Как было в шаблоне до атрибутов; «Зарегистрирован(а)» Word режет на куски.
OLD_WORDS = {
    "[ClientNamedForm]": "именуем",
    "[CitizenCalc]": "гражданка",
    "[NotifiedCalc]": "уведомлен(а)",
    "[AcquaintedCalc]": "ознакомлена",
    "[RegisteredCalcCap]": "З</w:t></w:r><w:r><w:t>арегистрирован</w:t></w:r><w:r><w:t>(а)",
}
ATTRIBUTES = ("[ClientNamedForm]", "[CitizenCalc]", "[NotifiedCalc]", "[AcquaintedCalc]", "[RegisteredCalcCap]")


def document_text(path: Path) -> str:
    xml_text = zipfile.ZipFile(path).read("word/document.xml").decode("utf-8")
    return re.sub(r"<[^>]+>", "", xml_text)


def write_old_copy(target: Path) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(CONTRACT_TEMPLATE_PATH) as source, zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as copy:
        for item in source.infolist():
            data = source.read(item.filename)
            if item.filename == "word/document.xml":
                xml_text = data.decode("utf-8")
                for attribute, word in OLD_WORDS.items():
                    xml_text = xml_text.replace(attribute, word)
                data = xml_text.encode("utf-8")
            copy.writestr(item, data)


class ContractCopyAttributesTests(unittest.TestCase):
    def setUp(self):
        self.overrides_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.overrides_dir.cleanup)
        original = settings.document_template_overrides_dir
        settings.document_template_overrides_dir = self.overrides_dir.name
        self.addCleanup(setattr, settings, "document_template_overrides_dir", original)
        self.center_dir = Path(self.overrides_dir.name) / "center-1"
        self.copy_path = self.center_dir / "Договор_шаблон_2.docx"
        write_old_copy(self.copy_path)

    def test_old_copy_gets_attributes_and_keeps_backup(self):
        old_text = document_text(self.copy_path)
        for attribute in ATTRIBUTES:
            self.assertNotIn(attribute, old_text)

        converted = document_generator.convert_center_contract_copies_to_attributes()

        self.assertEqual(converted, ["center-1/Договор_шаблон_2.docx"])
        text = document_text(self.copy_path)
        for attribute in ATTRIBUTES:
            self.assertIn(attribute, text)
        self.assertIn("Я, [CitizenCalc] [ClientCalc], настоящим [NotifiedCalc]", text)
        self.assertIn("[RegisteredCalcCap] по адресу", text)
        self.assertNotIn("гражданка", text)
        # Чужие слова не трогаем: «Потребитель ознакомлен», «уведомлением».
        self.assertIn("Потребитель ознакомлен с перечнем", text)
        self.assertIn("уведомлением", text)
        backups = list(self.center_dir.glob("Договор_шаблон_2.docx.before-attributes-*"))
        self.assertEqual(len(backups), 1)
        self.assertEqual(document_text(backups[0]), old_text)

    def test_second_start_changes_nothing(self):
        document_generator.convert_center_contract_copies_to_attributes()
        data = self.copy_path.read_bytes()

        self.assertEqual(document_generator.convert_center_contract_copies_to_attributes(), [])
        self.assertEqual(self.copy_path.read_bytes(), data)
        self.assertEqual(len(list(self.center_dir.glob("*.before-attributes-*"))), 1)

    def test_converted_copy_prints_words_for_client_sex(self):
        document_generator.convert_center_contract_copies_to_attributes()
        cases = {
            "жен": ("гражданка", "уведомлена", "Зарегистрирована", "именуемая"),
            "муж": ("гражданин", "уведомлен,", "Зарегистрирован ", "именуемый"),
        }
        for sex, words in cases.items():
            with self.subTest(sex=sex), tempfile.TemporaryDirectory() as output_dir:
                context = {
                    "Sex": sex,
                    "ClientCalc": "Иванова Анна",
                    "ClientNamedForm": {"муж": "именуемый", "жен": "именуемая"}[sex],
                    "CitizenCalc": {"муж": "гражданин", "жен": "гражданка"}[sex],
                    "NotifiedCalc": {"муж": "уведомлен", "жен": "уведомлена"}[sex],
                    "AcquaintedCalc": {"муж": "ознакомлен", "жен": "ознакомлена"}[sex],
                    "RegisteredCalc": {"муж": "зарегистрирован", "жен": "зарегистрирована"}[sex],
                }
                context["RegisteredCalcCap"] = context["RegisteredCalc"].capitalize()
                output = Path(output_dir) / "out.docx"
                document_generator._generate_docx(self.copy_path, output, context, cleanup_xml=True)
                text = document_text(output)
                for attribute in ATTRIBUTES:
                    self.assertNotIn(attribute, text)
                for word in words:
                    self.assertIn(word, text)

    def test_other_templates_untouched(self):
        other = self.center_dir / "ЛМК_справка_шаблон.docx"
        write_old_copy(other)
        data = other.read_bytes()

        document_generator.convert_center_contract_copies_to_attributes()

        self.assertEqual(other.read_bytes(), data)


if __name__ == "__main__":
    unittest.main()
