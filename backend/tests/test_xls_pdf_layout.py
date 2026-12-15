"""Копия бланка Excel для PDF печатается, как из Excel: масштаб «вписать», пустые формулы, поля."""

import os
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


def _margins(path: Path) -> dict[str, float]:
    stream, _ = _new_xls_workbook_stream(path.read_bytes())
    return xls_pdf_layout._read_sheet_page_setup(stream, _xls_sheet_offsets(stream)[0])[1]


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

    def test_zero_left_and_top_margins_rise_to_printer_edge(self):
        # Excel печатает бланк ВУ от кромки принтера, а не от края листа: без этого PDF
        # из браузера ложился на 4–5 мм левее граф бланка (декабрь 2026).
        minimum = 4.2 / 25.4
        for name in ("водительская обратн ст.xls", "водительская лицевая.xls", "ГИМС (судна).xls"):
            with self.subTest(name=name):
                path = self.copy(name)
                before = _margins(path)
                self.assertLess(before["left"], minimum)
                size = path.stat().st_size
                raised = xls_pdf_layout.raise_margins_to_printer(path, minimum)
                self.assertEqual({side for _sheet, side, _value in raised}, {"left", "top"})
                after = _margins(path)
                self.assertAlmostEqual(after["left"], minimum)
                self.assertAlmostEqual(after["top"], minimum)
                # Правое и нижнее не трогаются: поднятое правое уносило столбец лицевой ВУ на второй лист.
                self.assertEqual((after["right"], after["bottom"]), (before["right"], before["bottom"]))
                self.assertEqual(path.stat().st_size, size)

    def test_wide_margins_are_left_alone(self):
        path = self.copy("СКК 72 новый формат.xls")
        original = path.read_bytes()
        self.assertEqual(xls_pdf_layout.raise_margins_to_printer(path, 4.2 / 25.4), [])
        self.assertEqual(path.read_bytes(), original)

    def test_printer_margin_comes_from_environment(self):
        old = os.environ.get("XLS_PDF_PRINTER_MARGIN_MM")
        self.addCleanup(lambda: os.environ.pop("XLS_PDF_PRINTER_MARGIN_MM", None) if old is None
                        else os.environ.__setitem__("XLS_PDF_PRINTER_MARGIN_MM", old))
        os.environ.pop("XLS_PDF_PRINTER_MARGIN_MM", None)
        self.assertAlmostEqual(xls_pdf_layout.printer_margin_inches() * 25.4, 4.5)
        os.environ["XLS_PDF_PRINTER_MARGIN_MM"] = "5,5"
        self.assertAlmostEqual(xls_pdf_layout.printer_margin_inches() * 25.4, 5.5)
        # 0 выключает подъем полей.
        os.environ["XLS_PDF_PRINTER_MARGIN_MM"] = "0"
        path = self.copy("водительская обратн ст.xls")
        xls_pdf_layout.prepare_xls_copy_for_pdf(path)
        self.assertEqual(_margins(path)["left"], 0.0)

    def test_rows_and_columns_follow_excel_print_grid(self):
        # Excel клиники кладет строку на бумагу целыми пикселями по 0,7235 пт, а столбец — целыми
        # пикселями знака в 7 пикселей. LibreOffice печатал по файлу: PDF ВУ выходил на 3,5 % выше,
        # к низу бланка поля уезжали на 5 мм, к правому краю лицевой — на 2 мм (декабрь 2026).
        import xlrd

        for name in ("водительская обратн ст.xls", "водительская лицевая.xls", "ГИМС (судна).xls"):
            with self.subTest(name=name):
                path = self.copy(name)
                before = xlrd.open_workbook(str(path), formatting_info=True).sheet_by_index(0)
                size = path.stat().st_size
                self.assertGreater(xls_pdf_layout.snap_grid_to_excel_print(path), 0)
                self.assertEqual(path.stat().st_size, size)
                after = xlrd.open_workbook(str(path), formatting_info=True).sheet_by_index(0)
                self.assertEqual(sorted(after.rowinfo_map), sorted(before.rowinfo_map))
                for row, info in before.rowinfo_map.items():
                    pixels = int(info.height / 15 + 0.5)
                    self.assertEqual(after.rowinfo_map[row].height, int(pixels * 0.7235 * 20 + 0.5))
                    # LibreOffice не подбирает высоту по шрифту: Excel ее из файла не пересчитывает.
                    self.assertTrue(after.rowinfo_map[row].height_mismatch)
                    self.assertEqual(after.rowinfo_map[row].hidden, info.hidden)
                for column, info in before.colinfo_map.items():
                    width = after.colinfo_map[column].width
                    pixels = int(info.width * 7 / 256 + 0.5)
                    self.assertAlmostEqual(width * 7 / 256, pixels, delta=7 / 512)
                    self.assertEqual(after.colinfo_map[column].hidden, info.hidden)

    def test_row_scale_comes_from_environment(self):
        old = os.environ.get("XLS_PDF_EXCEL_ROW_PT_PER_PX")
        self.addCleanup(lambda: os.environ.pop("XLS_PDF_EXCEL_ROW_PT_PER_PX", None) if old is None
                        else os.environ.__setitem__("XLS_PDF_EXCEL_ROW_PT_PER_PX", old))
        os.environ.pop("XLS_PDF_EXCEL_ROW_PT_PER_PX", None)
        self.assertAlmostEqual(xls_pdf_layout.excel_row_point_per_pixel(), 0.7235)
        os.environ["XLS_PDF_EXCEL_ROW_PT_PER_PX"] = "0,75"
        self.assertAlmostEqual(xls_pdf_layout.excel_row_point_per_pixel(), 0.75)
        # Нелепое значение не ломает печать: берется мера Excel клиники.
        os.environ["XLS_PDF_EXCEL_ROW_PT_PER_PX"] = "3"
        self.assertAlmostEqual(xls_pdf_layout.excel_row_point_per_pixel(), 0.7235)

    def test_fit_scale_is_counted_from_template_margins(self):
        # ГИМС выверен на 87 %: подъем полей сдвигает бланк, но не уменьшает его.
        path = self.copy("ГИМС (судна).xls")
        xls_pdf_layout.prepare_xls_copy_for_pdf(path)
        self.assertEqual(_page_setup(path)[0].scale, 87)
        self.assertAlmostEqual(_margins(path)["left"], xls_pdf_layout.printer_margin_inches())


if __name__ == "__main__":
    unittest.main()
