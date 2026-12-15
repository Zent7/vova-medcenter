"""Доводка PDF, собранного LibreOffice, перед печатью из браузера.

1. Пустые листы в конце убираются: без текста и картинок, пусть даже с линиями. Договор —
   таблица во всю высоту двух листов, а после таблицы в Word всегда стоит пустой абзац.
   Word умещает все на двух листах, LibreOffice переносит на третий пустой абзац или,
   когда ФИО клиента и адрес занимают лишнюю строку, хвост рамки таблицы. В декабре 2026
   договор печатался с лишним листом.

2. Договор вписывается в печатаемую область принтера. Поля договора 4 мм, а принтер у
   края листа не печатает (у МФУ клиники около 5–6 мм). Браузер печатает PDF в масштабе
   100 % от края листа, и в декабре 2026 у договора срезало верхнюю строку «Договор на
   оказание…». Лист договора ужимается к центру так, чтобы поля стали не меньше
   `PDF_CONTRACT_SAFE_MARGIN_MM` (по умолчанию 6 мм): у договора это 98 %. Бланки
   (справки, 071у) не ужимаются: их поля должны лечь на графы бланка.

Если доводка не удалась, отдается PDF, как его собрал LibreOffice.
"""

from __future__ import annotations

import io
import logging
import os
import re
import zipfile
from pathlib import Path

logger = logging.getLogger(__name__)

_POINTS_PER_MM = 72 / 25.4
_DEFAULT_CONTRACT_SAFE_MARGIN_MM = 6.0
# Операторы PDF, которые кладут на лист текст или картинку. Лист в конце без них пустой, даже
# если на нем есть линии: это хвост рамки таблицы, перенесенный с предыдущего листа.
_CONTENT_OPERATORS = {
    b"Tj", b"TJ", b"'", b'"',
    b"Do", b"sh", b"BI", b"INLINE IMAGE",
}


def contract_safe_margin_points() -> float:
    raw = os.environ.get("PDF_CONTRACT_SAFE_MARGIN_MM", "").strip().replace(",", ".")
    try:
        millimetres = float(raw) if raw else _DEFAULT_CONTRACT_SAFE_MARGIN_MM
    except ValueError:
        millimetres = _DEFAULT_CONTRACT_SAFE_MARGIN_MM
    return max(0.0, min(millimetres, 20.0)) * _POINTS_PER_MM


def docx_smallest_margin_points(path: Path) -> float | None:
    """Самое узкое поле страницы документа Word (в пунктах), None — если не прочиталось."""
    try:
        with zipfile.ZipFile(path) as archive:
            document = archive.read("word/document.xml").decode("utf-8", "replace")
    except (OSError, KeyError, zipfile.BadZipFile):
        return None
    margins: list[float] = []
    for tag in re.findall(r"<w:pgMar\b[^>]*>", document):
        for side in ("top", "right", "bottom", "left"):
            found = re.search(rf'\bw:{side}="(-?\d+)"', tag)
            if found:
                margins.append(abs(int(found.group(1))) / 20)
    return min(margins) if margins else None


def _page_is_blank(page) -> bool:
    from pypdf.generic import ContentStream

    contents = page.get_contents()
    if contents is None:
        return True
    if not isinstance(contents, ContentStream):
        contents = ContentStream(contents, page.pdf)
    return not any(operator in _CONTENT_OPERATORS for _operands, operator in contents.operations)


def finish_pdf(content: bytes, *, fit_margin_from: float | None = None, fit_margin_to: float = 0.0) -> bytes:
    """Убирает пустые листы в конце; при fit_margin_from < fit_margin_to ужимает листы к центру,
    чтобы поле fit_margin_from (пункты) стало fit_margin_to."""
    try:
        from pypdf import PdfReader, PdfWriter, Transformation

        reader = PdfReader(io.BytesIO(content))
        pages = list(reader.pages)
        keep = len(pages)
        while keep > 1 and _page_is_blank(pages[keep - 1]):
            keep -= 1
        shrink = fit_margin_from is not None and 0 <= fit_margin_from < fit_margin_to
        if keep == len(pages) and not shrink:
            return content

        writer = PdfWriter()
        for source_page in pages[:keep]:
            # Сначала в новый файл, потом ужимаем: pypdf правит содержимое только у листа писателя.
            page = writer.add_page(source_page)
            if not shrink:
                continue
            box = page.mediabox
            width, height = float(box.width), float(box.height)
            usable_width = width - 2 * fit_margin_from
            usable_height = height - 2 * fit_margin_from
            if usable_width <= 0 or usable_height <= 0:
                continue
            scale = min(
                (width - 2 * fit_margin_to) / usable_width,
                (height - 2 * fit_margin_to) / usable_height,
                1.0,
            )
            centre_x = float(box.left) + width / 2
            centre_y = float(box.bottom) + height / 2
            page.add_transformation(
                Transformation().scale(scale, scale).translate(centre_x * (1 - scale), centre_y * (1 - scale))
            )
        output = io.BytesIO()
        writer.write(output)
        return output.getvalue()
    except Exception as exc:  # noqa: BLE001 — не вышло: отдаем PDF как есть
        logger.warning("Не удалось доработать PDF, отдаем как есть: %s", exc)
        return content
