"""Копия бланка Excel для PDF: на бумаге так же, как из Excel.

1. Масштаб «вписать в страницу» такой же, как у Excel.

Справки ГИМС печатаются с «Разместить не более чем на 1 стр.». Excel вписывает в лист всю
область печати, вместе с пустыми строками внизу. LibreOffice эти пустые строки отбрасывает
и выбирает масштаб крупнее: у ГИМС 91 % вместо 87 %, и поля на бланке уезжают на сантиметр.
Поэтому перед сборкой PDF во временной копии «вписать» заменяется масштабом, который
выбрал бы Excel, — так же, как Excel делает это сам (целый процент, не больше 100).

2. Формулы, у которых Excel сохранил пустой результат, остаются пустыми. В бланках ГИМС
и водительской лицевой есть формула в первой строке, ссылающаяся на пустую клетку: Excel
показывает ее сохраненный пустой результат, а LibreOffice пересчитывает и печатает «0»
посреди верхнего края бланка. Формула в копии заменяется строкой из пробелов той же длины.

3. Поля не меньше тех, что может напечатать принтер. У бланков ВУ, трактора и ГИМС левое и
нижнее поле 0, верхнее 1 мм. Excel не печатает в непечатаемой кромке принтера: такое поле он
доводит до кромки (около 4 мм), и весь бланк ложится правее и ниже. PDF же печатается из браузера
в масштабе 100 % от края листа, и в декабре 2026 оборот ВУ из PDF вышел на 4–5 мм левее граф
бланка: «Не установлено» легло на линию рамки, прочерки категорий — левее клеток. Поэтому в
копии поля, которые меньше кромки, поднимаются до нее (`XLS_PDF_PRINTER_MARGIN_MM`, по
умолчанию 4,2 мм — кромка лазерных принтеров HP и большинства других). Поднимаются только
левое и верхнее поле: они и решают, где ляжет бланк. Масштаб «вписать» считается раньше, от
полей бланка (ГИМС остается 87 %): подъем поля только сдвигает бланк, а не уменьшает его.

Записи меняются только на месте и без смены длины: SETUP (масштаб), WSBOOL (флаг «вписать»),
LEFTMARGIN и TOPMARGIN, формула в FORMULA. Файл не пересохраняется, остальные настройки страницы не трогаются.
Правится только копия для PDF: сформированный файл и печать через Excel остаются прежними.
"""

from __future__ import annotations

import logging
import math
import os
import struct
from dataclasses import dataclass
from pathlib import Path

import xlrd

from app.services.document_generator import (
    _new_xls_workbook_stream,
    _write_new_xls_stream_bytes,
    _xls_sheet_offsets,
)

logger = logging.getLogger(__name__)

_RECORD_EOF = 0x000A
_RECORD_FORMULA = 0x0006
_FORMULA_RESULT_EMPTY_STRING = 0x0003
_FORMULA_SHARED = 0x0008
_PTG_STR = 0x17
_RECORD_WSBOOL = 0x0081
_RECORD_SETUP = 0x00A1
_MARGIN_RECORDS = {0x0026: "left", 0x0027: "right", 0x0028: "top", 0x0029: "bottom"}
_WSBOOL_FIT_TO_PAGE = 0x0100
_SETUP_PORTRAIT = 0x0002
_SETUP_NOT_INITIALIZED = 0x0004


def printer_margin_inches() -> float:
    """Непечатаемая кромка принтера, до которой Excel доводит меньшие поля (дюймы)."""
    raw = os.environ.get("XLS_PDF_PRINTER_MARGIN_MM", "").strip().replace(",", ".")
    try:
        millimetres = float(raw) if raw else 4.2
    except ValueError:
        millimetres = 4.2
    return max(0.0, min(millimetres, 20.0)) / 25.4


# Где ляжет бланк, решают левое и верхнее поля: их и доводим до кромки. Правое и нижнее только
# ограничивают страницу; у лицевой ВУ поднятое правое поле уносило последний столбец бланка
# на второй лист, а Excel его печатает на первом. Их не трогаем.
_POSITION_MARGINS = ("left", "top")

# Поля по умолчанию BIFF8, если в листе нет своих записей полей (дюймы).
_DEFAULT_MARGINS = {"left": 0.75, "right": 0.75, "top": 1.0, "bottom": 1.0}
# Размеры бумаги в пунктах (книжная ориентация) по коду SETUP.iPaperSize.
_PAPER_SIZES_PT = {
    1: (612.0, 792.0),  # Letter
    9: (595.28, 841.89),  # A4
    11: (419.53, 595.28),  # A5
}
# Ширина колонки на 1/256 «символа» в пунктах так, как ее кладет на бумагу LibreOffice
# при шрифте книги Arial 10 (Arial Cyr 10 бланков). Нужна, только если лист упирается в ширину.
_LIBREOFFICE_CHAR_WIDTH_PT = 5.59
_DEFAULT_ROW_HEIGHT_PT = 12.75


@dataclass
class _SheetPageSetup:
    wsbool_offset: int | None = None
    wsbool_value: int = 0
    setup_offset: int | None = None
    paper_size: int = 9
    scale: int = 100
    fit_width: int = 1
    fit_height: int = 1
    options: int = 0


def _margin_record_offsets(stream: bytes, sheet_offset: int) -> dict[str, int]:
    """{сторона: начало 8-байтного значения поля} для полей, записанных в листе."""
    found: dict[str, int] = {}
    offset = sheet_offset
    while offset + 4 <= len(stream):
        record_id, length = struct.unpack_from("<HH", stream, offset)
        payload = offset + 4
        if payload + length > len(stream):
            break
        if record_id in _MARGIN_RECORDS and length >= 8:
            found[_MARGIN_RECORDS[record_id]] = payload
        elif record_id == _RECORD_EOF:
            break
        offset = payload + length
    return found


def raise_margins_to_printer(path: Path, minimum: float | None = None) -> list[tuple[int, str, float]]:
    """Поднимает поля меньше кромки принтера до нее, как Excel при печати. Возвращает [(лист, сторона, было)]."""
    minimum = printer_margin_inches() if minimum is None else minimum
    if minimum <= 0:
        return []
    original = path.read_bytes()
    stream, sectors = _new_xls_workbook_stream(original)
    file_bytes = bytearray(original)
    raised: list[tuple[int, str, float]] = []
    for sheet_index, sheet_offset in enumerate(_xls_sheet_offsets(stream)):
        # Листа без записи поля это не касается: поле по умолчанию (0,75–1 дюйм) больше кромки.
        for side, value_offset in _margin_record_offsets(stream, sheet_offset).items():
            if side not in _POSITION_MARGINS:
                continue
            value = struct.unpack_from("<d", stream, value_offset)[0]
            if value + 1e-9 >= minimum:
                continue
            _write_new_xls_stream_bytes(file_bytes, sectors, value_offset, struct.pack("<d", minimum))
            raised.append((sheet_index, side, value))
    if raised:
        path.write_bytes(bytes(file_bytes))
    return raised


def _read_sheet_page_setup(stream: bytes, sheet_offset: int) -> tuple[_SheetPageSetup, dict[str, float]]:
    setup = _SheetPageSetup()
    margins = dict(_DEFAULT_MARGINS)
    offset = sheet_offset
    while offset + 4 <= len(stream):
        record_id, length = struct.unpack_from("<HH", stream, offset)
        payload = offset + 4
        if payload + length > len(stream):
            break
        if record_id == _RECORD_WSBOOL and length >= 2:
            setup.wsbool_offset = payload
            setup.wsbool_value = struct.unpack_from("<H", stream, payload)[0]
        elif record_id == _RECORD_SETUP and length >= 12:
            setup.setup_offset = payload
            (
                setup.paper_size,
                setup.scale,
                _page_start,
                setup.fit_width,
                setup.fit_height,
                setup.options,
            ) = struct.unpack_from("<HHHHHH", stream, payload)
        elif record_id in _MARGIN_RECORDS and length >= 8:
            margins[_MARGIN_RECORDS[record_id]] = struct.unpack_from("<d", stream, payload)[0]
        elif record_id == _RECORD_EOF:
            break
        offset = payload + length
    return setup, margins


def _print_area(book: xlrd.Book, sheet_index: int, sheet: xlrd.sheet.Sheet) -> tuple[int, int, int, int]:
    for name in book.name_obj_list:
        if name.name.lower() != "print_area" and not name.name.lower().endswith("!print_area"):
            continue
        if name.scope != sheet_index:
            continue
        try:
            _sheet, row_lo, row_hi, col_lo, col_hi = name.area2d()
        except Exception:  # noqa: BLE001 — область из нескольких кусков: считаем по листу
            break
        return row_lo, row_hi, col_lo, col_hi
    return 0, sheet.nrows, 0, sheet.ncols


def _excel_fit_scale(book: xlrd.Book, sheet_index: int, setup: _SheetPageSetup, margins: dict[str, float]) -> int:
    sheet = book.sheet_by_index(sheet_index)
    row_lo, row_hi, col_lo, col_hi = _print_area(book, sheet_index, sheet)
    default_row = (sheet.default_row_height or 0) / 20 or _DEFAULT_ROW_HEIGHT_PT
    default_col = sheet.standardwidth or ((sheet.defcolwidth or 8) * 256 + 182)

    def row_height(row: int) -> float:
        info = sheet.rowinfo_map.get(row)
        if info is None:
            return default_row
        return 0.0 if info.hidden else info.height / 20

    def col_width(col: int) -> float:
        info = sheet.colinfo_map.get(col)
        if info is not None and info.hidden:
            return 0.0
        width = info.width if info is not None else default_col
        return width / 256 * _LIBREOFFICE_CHAR_WIDTH_PT

    height = sum(row_height(row) for row in range(row_lo, row_hi))
    width = sum(col_width(col) for col in range(col_lo, col_hi))
    paper = _PAPER_SIZES_PT.get(setup.paper_size, _PAPER_SIZES_PT[9])
    portrait = bool(setup.options & _SETUP_PORTRAIT)
    page_width, page_height = paper if portrait else (paper[1], paper[0])
    available_width = page_width - (margins["left"] + margins["right"]) * 72
    available_height = page_height - (margins["top"] + margins["bottom"]) * 72

    ratios = [1.0]  # «вписать» только уменьшает
    if setup.fit_width and width > 0:
        ratios.append(available_width * setup.fit_width / width)
    if setup.fit_height and height > 0:
        ratios.append(available_height * setup.fit_height / height)
    return max(10, min(100, math.floor(min(ratios) * 100 + 1e-9)))


def _empty_result_formula_offsets(stream: bytes, sheet_offset: int) -> list[tuple[int, int]]:
    """[(начало формулы rgce, ее длина)] для формул с сохраненным пустым результатом."""
    found: list[tuple[int, int]] = []
    offset = sheet_offset
    while offset + 4 <= len(stream):
        record_id, length = struct.unpack_from("<HH", stream, offset)
        payload = offset + 4
        if payload + length > len(stream):
            break
        if record_id == _RECORD_FORMULA and length >= 22:
            # FORMULA: row, col, ixfe (6), результат (8), grbit (2), chn (4), cce (2), rgce.
            result_type = stream[payload + 6]
            result_marker = struct.unpack_from("<H", stream, payload + 12)[0]
            grbit = struct.unpack_from("<H", stream, payload + 14)[0]
            formula_length = struct.unpack_from("<H", stream, payload + 20)[0]
            if (
                result_marker == 0xFFFF
                and result_type == _FORMULA_RESULT_EMPTY_STRING
                and not grbit & _FORMULA_SHARED
                and 3 <= formula_length <= length - 22
            ):
                found.append((payload + 22, formula_length))
        elif record_id == _RECORD_EOF:
            break
        offset = payload + length
    return found


def keep_empty_formula_results(path: Path) -> int:
    """Формулы с сохраненным пустым результатом заменяет строкой из пробелов. Возвращает их число."""
    original = path.read_bytes()
    stream, sectors = _new_xls_workbook_stream(original)
    file_bytes = bytearray(original)
    replaced = 0
    for sheet_offset in _xls_sheet_offsets(stream):
        for rgce_offset, formula_length in _empty_result_formula_offsets(stream, sheet_offset):
            # tStr: длина в символах, флаг «однобайтные символы», сами пробелы — ровно formula_length байт.
            spaces = formula_length - 3
            token = bytes([_PTG_STR, spaces, 0x00]) + b" " * spaces
            _write_new_xls_stream_bytes(file_bytes, sectors, rgce_offset, token)
            replaced += 1
    if replaced:
        path.write_bytes(bytes(file_bytes))
    return replaced


def prepare_xls_copy_for_pdf(path: Path) -> None:
    """Готовит временную копию бланка к сборке PDF: поля, масштаб и пустые формулы — как у Excel."""
    # Масштаб — от полей бланка, как его выверяли (ГИМС 87 %); затем поля до кромки: это только
    # сдвиг бланка на листе, как у Excel, на масштаб он не влияет.
    freeze_excel_fit_to_page(path)
    raise_margins_to_printer(path)
    keep_empty_formula_results(path)


def freeze_excel_fit_to_page(path: Path) -> list[tuple[str, int]]:
    """Заменяет в файле «вписать в страницу» масштабом Excel. Возвращает [(лист, масштаб %)]."""

    original = path.read_bytes()
    stream, sectors = _new_xls_workbook_stream(original)
    book = xlrd.open_workbook(file_contents=original, formatting_info=True, on_demand=False)
    file_bytes = bytearray(original)
    frozen: list[tuple[str, int]] = []
    for sheet_index, sheet_offset in enumerate(_xls_sheet_offsets(stream)):
        if sheet_index >= book.nsheets:
            break
        setup, margins = _read_sheet_page_setup(stream, sheet_offset)
        if setup.wsbool_offset is None or setup.setup_offset is None:
            continue
        if not setup.wsbool_value & _WSBOOL_FIT_TO_PAGE:
            continue
        # Настройки страницы не заданы (бумага, ориентация и масштаб в SETUP не действуют):
        # оставляем, как есть, чтобы не подставить случайные значения.
        if setup.options & _SETUP_NOT_INITIALIZED:
            continue
        scale = _excel_fit_scale(book, sheet_index, setup, margins)
        _write_new_xls_stream_bytes(file_bytes, sectors, setup.setup_offset + 2, struct.pack("<H", scale))
        _write_new_xls_stream_bytes(
            file_bytes,
            sectors,
            setup.wsbool_offset,
            struct.pack("<H", setup.wsbool_value & ~_WSBOOL_FIT_TO_PAGE),
        )
        frozen.append((book.sheet_by_index(sheet_index).name, scale))
    if frozen:
        path.write_bytes(bytes(file_bytes))
    return frozen
