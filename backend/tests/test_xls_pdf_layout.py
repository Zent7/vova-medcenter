"""Копия бланка Excel для PDF печатается, как из Excel: масштаб «вписать» и пустые формулы."""

from pathlib import Path
import shutil
import struct
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.services import xls_pdf_layout  # noqa: E402
from app.services.document_generator import (  # noqa: E402
    _new_xls_workbook_stream,
    _use_customer_xls_fonts,
    _xls_sheet_offsets,
)

TEMPLATES = Path(__file__).resolve().parents[2] / "assets" / "templates"
CENTER_B = TEMPLATES / "Centers" / "center-b"


def _page_setup(path: Path):
    stream, _ = _new_xls_workbook_stream(path.read_bytes())
    return [xls_pdf_layout._read_sheet_page_setup(stream, offset)[0] for offset in _xls_sheet_offsets(stream)]


class XlsPdfLayoutTests(unittest.TestCase):
    def copy(self, name: str, folder_path: Path = CENTER_B) -> Path:
        folder = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, folder, ignore_errors=True)
        target = folder / "document.xls"
        shutil.copyfile(folder_path / name, target)
        # Так бланк выходит из генератора: шрифт книги Arial Cyr 10.
        _use_customer_xls_fonts(target)
        return target

    def test_gims_fit_to_page_becomes_excel_scale_of_whole_print_area(self):
        path = self.copy("ГИМС (судна).xls")
        before = _page_setup(path)[0]
        self.assertTrue(before.wsbool_value & xls_pdf_layout._WSBOOL_FIT_TO_PAGE)
        self.assertEqual(xls_pdf_layout.freeze_excel_fit_to_page(path), [("Суда", 87)])
        after = _page_setup(path)[0]
        self.assertFalse(after.wsbool_value & xls_pdf_layout._WSBOOL_FIT_TO_PAGE)
        self.assertEqual(after.scale, 87)
        # Остальное в настройке страницы прежнее.
        self.assertEqual((after.paper_size, after.options, after.fit_width, after.fit_height),
                         (before.paper_size, before.options, before.fit_width, before.fit_height))

    def test_driver_blank_with_fixed_scale_is_left_alone(self):
        path = self.copy("водительская лицевая.xls")
        original = path.read_bytes()
        self.assertEqual(xls_pdf_layout.freeze_excel_fit_to_page(path), [])
        self.assertEqual(path.read_bytes(), original)

    def test_empty_result_formula_becomes_spaces_of_same_length(self):
        # Общая лицевая ВУ (в копиях центров ее уже нет) и ГИМС: формула в первой строке
        # ссылается на пустую клетку, LibreOffice печатал на ее месте «0».
        for name, folder_path in (("ГИМС (судна).xls", CENTER_B), ("водительская лицевая.xls", TEMPLATES / "Templates")):
            with self.subTest(name=name):
                path = self.copy(name, folder_path)
                size = path.stat().st_size
                stream, _ = _new_xls_workbook_stream(path.read_bytes())
                offsets = [
                    found
                    for sheet in _xls_sheet_offsets(stream)
                    for found in xls_pdf_layout._empty_result_formula_offsets(stream, sheet)
                ]
                self.assertEqual(len(offsets), 1)
                self.assertEqual(xls_pdf_layout.keep_empty_formula_results(path), 1)
                self.assertEqual(path.stat().st_size, size)
                stream, _ = _new_xls_workbook_stream(path.read_bytes())
                rgce_offset, length = offsets[0]
                token = stream[rgce_offset : rgce_offset + length]
                self.assertEqual(token[:3], bytes([0x17, length - 3, 0]))
                self.assertEqual(token[3:], b" " * (length - 3))
                self.assertEqual(struct.unpack_from("<H", stream, rgce_offset - 2)[0], length)

    def test_prepared_copy_still_opens(self):
        import xlrd

        path = self.copy("ГИМС (судна).xls")
        xls_pdf_layout.prepare_xls_copy_for_pdf(path)
        book = xlrd.open_workbook(str(path), formatting_info=True)
        self.assertIn("Суда", book.sheet_names())


if __name__ == "__main__":
    unittest.main()
