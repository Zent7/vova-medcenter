"""Вписывает метки новых полей старого бланка XLS прямо в файл, без Excel.

Метки полей шаблонов обычно вписывают через Excel (скрипты .ps1 рядом). Здесь
Excel нет, а пересохранять книгу через xlutils нельзя: пропадут область
печати, поля, масштаб и шрифты заказчика. Поэтому скрипт правит сам поток
Workbook: добавляет строки меток в конец таблицы строк (SST), ставит на клетки
полей ссылки на них (LABELSST вместо пустой клетки или прежнего текста) и
пересчитывает смещения, которые от этого сдвинулись (BOUNDSHEET, INDEX,
DBCELL, EXTSST). Остальные записи книги переносятся байт в байт.

Вписываются только метки полей, которых в файле ещё нет, на клетки
``source_cell`` спецификации, поэтому повторный запуск ничего не меняет.

    python scripts/add_legacy_xls_markers.py "Выписка из Амб карты (профа).xls" путь/к/файлу.xls ...
"""

from __future__ import annotations

import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.services.xls_marker_writer import add_markers_to_xls, missing_legacy_markers  # noqa: E402


def main(argv: list[str]) -> int:
    from app.services.new_xls_templates import LEGACY_XLS_TEMPLATE_BY_FILE

    if len(argv) < 3:
        print(__doc__)
        return 2
    spec = LEGACY_XLS_TEMPLATE_BY_FILE[argv[1].casefold()]
    for path_text in argv[2:]:
        path = Path(path_text)
        file_bytes = path.read_bytes()
        missing = missing_legacy_markers(file_bytes, spec)
        if not missing:
            print(f"{path}: все метки на месте")
            continue
        by_sheet: dict[str, dict[tuple[int, int], str]] = {}
        for (sheet_name, cell), marker in missing.items():
            by_sheet.setdefault(sheet_name, {})[cell] = marker
        for sheet_name, sheet_markers in by_sheet.items():
            file_bytes = add_markers_to_xls(file_bytes, sheet_name, sheet_markers)
        path.write_bytes(file_bytes)
        print(f"{path}: вписано меток {len(missing)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
