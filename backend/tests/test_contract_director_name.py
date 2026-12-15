"""Договор печатает ФИО генерального директора и не режет слова с «подпись».

До декабря 2026 печать договора вырезала «Баронина Виктора Евгеньевича» из преамбулы
и «Баронин Виктор Евгеньевич» под подписью директора, а «подтверждаю это своей
подписью» выходило как «своей ю».
"""

from pathlib import Path
import shutil
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.services.document_generator import _cleanup_contract_xml, _generate_docx  # noqa: E402

CONTRACT = Path(__file__).resolve().parents[2] / "assets" / "templates" / "Templates" / "Договор_шаблон_2.docx"


def _text(path: Path) -> str:
    import re

    xml = zipfile.ZipFile(path).read("word/document.xml").decode("utf-8")
    return re.sub(r"<[^>]+>", "", xml.replace("</w:p>", "\n"))


class ContractDirectorNameTests(unittest.TestCase):
    def test_cleanup_keeps_director_and_words_and_drops_standalone_caption(self):
        xml = (
            "<w:t>в лице Баронина Виктора Евгеньевича, действующего</w:t>"
            "<w:t>Баронин Виктор Евгеньевич</w:t>"
            "<w:t>подтверждаю это своей подписью</w:t>"
            "<w:t>своей подпис</w:t><w:t>ью</w:t>"
            "<w:t>Подпись</w:t><w:t> Подпись </w:t>"
            "<w:p><w:r><w:t>Подпись</w:t></w:r></w:p><w:p><w:r><w:t>Информационное</w:t></w:r></w:p>"
            "<w:t>В момент подписания</w:t>"
        )
        cleaned = _cleanup_contract_xml(xml)
        self.assertIn("в лице Баронина Виктора Евгеньевича, действующего", cleaned)
        self.assertIn("<w:t>Баронин Виктор Евгеньевич</w:t>", cleaned)
        self.assertIn("своей подписью", cleaned)
        self.assertIn("своей подпис</w:t><w:t>ью", cleaned)
        self.assertIn("В момент подписания", cleaned)
        self.assertIn("<w:t></w:t><w:t>  </w:t>", cleaned)
        self.assertIn("<w:p><w:r><w:t></w:t></w:r></w:p><w:p><w:r><w:t>Информационное", cleaned)

    def test_printed_contract_keeps_director_name(self):
        folder = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, folder, ignore_errors=True)
        output = folder / "contract.docx"
        _generate_docx(CONTRACT, output, {"ClientCalc": "Воробьева Татьяна Владимировна"}, cleanup_xml=True)
        text = _text(output)
        self.assertIn("в лице Баронина Виктора Евгеньевича", text)
        self.assertIn("Баронин Виктор Евгеньевич", text)
        self.assertIn("подтверждаю это своей подписью", text)
        self.assertNotIn("своей ю", text)
        self.assertNotIn("\nПодпись\n", text)


if __name__ == "__main__":
    unittest.main()
