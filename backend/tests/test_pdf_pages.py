"""PDF для печати из браузера: без пустого листа в конце, договор — в печатаемой области принтера."""

import io
import os
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest import mock
import zipfile

from pypdf import PdfReader, PdfWriter

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.services import pdf_conversion, pdf_pages  # noqa: E402

TEMPLATES = Path(__file__).resolve().parents[2] / "assets" / "templates"
# Договор Мед-Авто: таблица реквизитов во всю высоту второго листа.
CONTRACT = TEMPLATES / "Templates" / "Договор_шаблон_2.docx"
A4_LANDSCAPE = (841.89, 595.28)


def _pdf(pages: list[bytes | None]) -> bytes:
    """PDF из листов A4 альбомных: None — пустой лист, иначе поток содержимого."""
    from pypdf.generic import DecodedStreamObject, NameObject

    writer = PdfWriter()
    for stream in pages:
        page = writer.add_blank_page(*A4_LANDSCAPE)
        if stream is not None:
            contents = DecodedStreamObject()
            contents.set_data(stream)
            page[NameObject("/Contents")] = writer._add_object(contents)
    output = io.BytesIO()
    writer.write(output)
    return output.getvalue()


TEXT = b"BT /F1 9 Tf 12 580 Td (x) Tj ET"
# Так LibreOffice записывает пустой лист: только область отсечения, ничего не рисуется.
LIBREOFFICE_BLANK = b"0.1 w\n/Artifact BMC\nq 0 0.028 841.861 595.275 re\nW* n\nEMC\nQ "


class TrailingBlankPagesTests(unittest.TestCase):
    def test_blank_pages_at_the_end_are_dropped(self):
        content = pdf_pages.finish_pdf(_pdf([TEXT, TEXT, LIBREOFFICE_BLANK, None]))
        self.assertEqual(len(PdfReader(io.BytesIO(content)).pages), 2)

    def test_page_with_only_table_frame_lines_at_the_end_is_dropped(self):
        # Хвост рамки договора: две линии и ни слова.
        frame = b"q 0.5 w 11.35 583.45 m 834.05 583.45 l S Q q 0.5 w 11.6 583.7 m 11.6 574.1 l S Q"
        content = pdf_pages.finish_pdf(_pdf([TEXT, TEXT, frame]))
        self.assertEqual(len(PdfReader(io.BytesIO(content)).pages), 2)

    def test_blank_page_in_the_middle_and_single_blank_page_stay(self):
        source = _pdf([TEXT, LIBREOFFICE_BLANK, TEXT])
        self.assertEqual(pdf_pages.finish_pdf(source), source)
        lone = _pdf([LIBREOFFICE_BLANK])
        self.assertEqual(len(PdfReader(io.BytesIO(pdf_pages.finish_pdf(lone))).pages), 1)

    def test_broken_pdf_is_returned_as_is(self):
        self.assertEqual(pdf_pages.finish_pdf(b"%PDF-worker"), b"%PDF-worker")


class FitToPrinterTests(unittest.TestCase):
    def test_contract_margin_is_read_from_docx(self):
        self.assertAlmostEqual(pdf_pages.docx_smallest_margin_points(CONTRACT), 232 / 20)
        broken = Path(tempfile.mkdtemp()) / "x.docx"
        self.addCleanup(shutil.rmtree, broken.parent, ignore_errors=True)
        with zipfile.ZipFile(broken, "w") as archive:
            archive.writestr("word/document.xml", "<w:document/>")
        self.assertIsNone(pdf_pages.docx_smallest_margin_points(broken))

    def test_safe_margin_comes_from_environment(self):
        with mock.patch.dict(os.environ, {"PDF_CONTRACT_SAFE_MARGIN_MM": ""}):
            self.assertAlmostEqual(pdf_pages.contract_safe_margin_points(), 6 * 72 / 25.4)
        with mock.patch.dict(os.environ, {"PDF_CONTRACT_SAFE_MARGIN_MM": "7,5"}):
            self.assertAlmostEqual(pdf_pages.contract_safe_margin_points(), 7.5 * 72 / 25.4)

    def test_page_shrinks_to_centre_so_margin_reaches_safe_area(self):
        content = pdf_pages.finish_pdf(_pdf([TEXT]), fit_margin_from=11.6, fit_margin_to=17.0)
        page = PdfReader(io.BytesIO(content)).pages[0]
        self.assertEqual([round(float(v), 2) for v in page.mediabox], [0, 0, *A4_LANDSCAPE], "лист остается A4")
        width, height = A4_LANDSCAPE
        scale = min((width - 34) / (width - 23.2), (height - 34) / (height - 23.2))
        data = page.get_contents().get_data()
        self.assertIn(f"{scale:.5f}".rstrip("0").encode()[:6], data)

    def test_wide_margins_are_not_touched(self):
        source = _pdf([TEXT])
        self.assertEqual(pdf_pages.finish_pdf(source, fit_margin_from=20.0, fit_margin_to=17.0), source)


@unittest.skipUnless(pdf_conversion._soffice_binary(), "LibreOffice не установлен")
class ContractPdfTests(unittest.TestCase):
    def words(self, content: bytes, page: int) -> str:
        return PdfReader(io.BytesIO(content)).pages[page].extract_text()

    def test_filled_contract_with_long_client_name_stays_on_two_sheets(self):
        from app.services.document_generator import _generate_docx

        folder = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, folder, ignore_errors=True)
        filled = folder / "contract.docx"
        _generate_docx(CONTRACT, filled, {"ClientCalc": "Воробьева Татьяна Владимировна"}, cleanup_xml=True)
        content = pdf_conversion.convert_office_file_to_pdf_bytes(filled, fit_to_printer=True)
        reader = PdfReader(io.BytesIO(content))
        self.assertEqual(len(reader.pages), 2)
        self.assertIn("Баронин Виктор Евгеньевич", reader.pages[1].extract_text())

    def test_contract_prints_on_two_sheets_inside_printer_area(self):
        plain = pdf_conversion.convert_office_file_to_pdf_bytes(CONTRACT)
        fitted = pdf_conversion.convert_office_file_to_pdf_bytes(CONTRACT, fit_to_printer=True)
        for content in (plain, fitted):
            reader = PdfReader(io.BytesIO(content))
            self.assertEqual(len(reader.pages), 2, "без пустого третьего листа")
            self.assertIn("Договор на оказание", reader.pages[0].extract_text())
            self.assertIn("Согласие", reader.pages[1].extract_text())
        self.assertNotEqual(plain, fitted)


if __name__ == "__main__":
    unittest.main()
