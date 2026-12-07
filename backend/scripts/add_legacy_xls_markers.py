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

import math
import struct
import sys
from pathlib import Path

from xlrd.compdoc import CompDoc

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

SECTOR_SIZE = 512
FREE_SECTOR = 0xFFFFFFFF
END_OF_CHAIN = 0xFFFFFFFE
FAT_SECTOR = 0xFFFFFFFD
MAX_RECORD_DATA = 8224

BOF, EOF, BOUNDSHEET, SST, CONTINUE, EXTSST = 0x0809, 0x000A, 0x0085, 0x00FC, 0x003C, 0x00FF
INDEX, DBCELL, ROW = 0x020B, 0x00D7, 0x0208
LABELSST, BLANK, MULBLANK = 0x00FD, 0x0201, 0x00BE


# --- Compound file -----------------------------------------------------------


def read_compound_streams(file_bytes: bytes) -> tuple[bytes, list[bytearray], dict[str, bytes]]:
    """Header, directory entries (128 bytes each) and the regular streams by name."""
    document = CompDoc(file_bytes)
    if document.sec_size != SECTOR_SIZE:
        raise ValueError("Поддерживаются только файлы с секторами 512 байт")
    header = file_bytes[:SECTOR_SIZE]
    directory_start = struct.unpack_from("<i", header, 0x30)[0]
    directory = bytearray()
    sector = directory_start
    while sector >= 0:
        offset = (sector + 1) * SECTOR_SIZE
        directory += file_bytes[offset:offset + SECTOR_SIZE]
        sector = document.SAT[sector]
    entries = [bytearray(directory[index:index + 128]) for index in range(0, len(directory), 128)]
    streams: dict[str, bytes] = {}
    for entry in entries:
        entry_type = entry[0x42]
        name_length = struct.unpack_from("<H", entry, 0x40)[0]
        name = entry[:max(0, name_length - 2)].decode("utf-16le")
        size = struct.unpack_from("<I", entry, 0x78)[0]
        if entry_type == 5 and size:
            raise ValueError("Файл с мини-потоками не поддерживается")
        if entry_type == 2 and size:
            if size < 4096:
                raise ValueError(f"Поток {name!r} лежит в мини-потоке: не поддерживается")
            streams[name] = document.get_named_stream(name)[:size]
    return header, entries, streams


def write_compound_file(header: bytes, entries: list[bytearray], streams: dict[str, bytes]) -> bytes:
    """Build a version-3 compound file: streams, then directory, then FAT."""
    data_sectors: list[bytes] = []
    fat_chains: list[tuple[int, int]] = []

    def place(payload: bytes) -> int:
        start = len(data_sectors)
        count = max(1, math.ceil(len(payload) / SECTOR_SIZE))
        padded = payload.ljust(count * SECTOR_SIZE, b"\0")
        data_sectors.extend(padded[index:index + SECTOR_SIZE] for index in range(0, len(padded), SECTOR_SIZE))
        fat_chains.append((start, count))
        return start

    new_entries = [bytearray(entry) for entry in entries]
    for entry in new_entries:
        entry_type = entry[0x42]
        name_length = struct.unpack_from("<H", entry, 0x40)[0]
        name = entry[:max(0, name_length - 2)].decode("utf-16le")
        if entry_type == 2 and name in streams:
            payload = streams[name]
            struct.pack_into("<I", entry, 0x74, place(payload))
            struct.pack_into("<II", entry, 0x78, len(payload), 0)
        elif entry_type == 5:
            struct.pack_into("<I", entry, 0x74, END_OF_CHAIN)
            struct.pack_into("<II", entry, 0x78, 0, 0)
    directory_start = place(b"".join(new_entries))

    fat_count = 1
    while fat_count * (SECTOR_SIZE // 4) < len(data_sectors) + fat_count:
        fat_count += 1
    if fat_count > 109:
        raise ValueError("Файл слишком велик для заголовка без DIFAT")
    fat = [FREE_SECTOR] * (fat_count * SECTOR_SIZE // 4)
    for start, count in fat_chains:
        for index in range(start, start + count):
            fat[index] = index + 1 if index + 1 < start + count else END_OF_CHAIN
    fat_first = len(data_sectors)
    for index in range(fat_first, fat_first + fat_count):
        fat[index] = FAT_SECTOR

    new_header = bytearray(header)
    struct.pack_into("<I", new_header, 0x2C, fat_count)
    struct.pack_into("<I", new_header, 0x30, directory_start)
    struct.pack_into("<I", new_header, 0x3C, END_OF_CHAIN)
    struct.pack_into("<I", new_header, 0x40, 0)
    struct.pack_into("<I", new_header, 0x44, END_OF_CHAIN)
    struct.pack_into("<I", new_header, 0x48, 0)
    difat = [fat_first + index for index in range(fat_count)] + [FREE_SECTOR] * (109 - fat_count)
    struct.pack_into("<109I", new_header, 0x4C, *difat)
    fat_bytes = struct.pack(f"<{len(fat)}I", *fat)
    return bytes(new_header) + b"".join(data_sectors) + fat_bytes


# --- BIFF8 workbook stream -----------------------------------------------------


def parse_records(stream: bytes) -> list[tuple[int, int, bytes]]:
    records = []
    offset = 0
    while offset + 4 <= len(stream):
        record_id, length = struct.unpack_from("<HH", stream, offset)
        records.append((offset, record_id, stream[offset + 4:offset + 4 + length]))
        offset += 4 + length
    return records


def _sst_string_starts(chunks: list[tuple[int, bytes]], count: int) -> list[tuple[int, int]]:
    """(chunk index, position in chunk data) of every SST string start.

    ``chunks`` are the SST record data (after its 8-byte header) and the data
    of its CONTINUE records."""
    starts: list[tuple[int, int]] = []
    chunk_index, position = 0, 0

    def take(length: int) -> None:
        nonlocal chunk_index, position
        while length:
            available = len(chunks[chunk_index][1]) - position
            if available <= 0:
                chunk_index, position = chunk_index + 1, 0
                continue
            step = min(length, available)
            position += step
            length -= step

    def read(length: int) -> bytes:
        nonlocal chunk_index, position
        if position >= len(chunks[chunk_index][1]):
            chunk_index, position = chunk_index + 1, 0
        data = chunks[chunk_index][1][position:position + length]
        if len(data) != length:
            raise ValueError("Заголовок строки SST разорван между записями")
        position += length
        return data

    for _ in range(count):
        if position >= len(chunks[chunk_index][1]):
            chunk_index, position = chunk_index + 1, 0
        starts.append((chunk_index, position))
        char_count, flags = struct.unpack("<HB", read(3))
        runs = struct.unpack("<H", read(2))[0] if flags & 0x08 else 0
        ext_length = struct.unpack("<I", read(4))[0] if flags & 0x04 else 0
        wide = bool(flags & 0x01)
        remaining = char_count
        while remaining:
            if position >= len(chunks[chunk_index][1]):
                chunk_index, position = chunk_index + 1, 0
                wide = bool(read(1)[0] & 0x01)
            char_size = 2 if wide else 1
            fits = (len(chunks[chunk_index][1]) - position) // char_size
            step = min(remaining, fits)
            position += step * char_size
            remaining -= step
        take(4 * runs + ext_length)
    return starts


def _encode_sst_string(text: str) -> bytes:
    encoded = text.encode("utf-16le")
    return struct.pack("<HB", len(text), 0x01) + encoded


def add_markers_to_workbook_stream(stream: bytes, sheet_name: str, markers: dict[tuple[int, int], str]) -> bytes:
    """Put each marker string into its (row, col) cell of ``sheet_name``."""
    records = parse_records(stream)

    # Sheet substream bounds.
    sheet_bof = None
    for _, record_id, data in records:
        if record_id != BOUNDSHEET:
            continue
        name_length, high_byte = data[6], data[7]
        raw_name = data[8:8 + name_length * (2 if high_byte else 1)]
        name = raw_name.decode("utf-16le" if high_byte else "latin-1")
        if name == sheet_name:
            sheet_bof = struct.unpack_from("<I", data, 0)[0]
    if sheet_bof is None:
        raise ValueError(f"Лист {sheet_name!r} не найден")
    sheet_start = next(index for index, (offset, _, _) in enumerate(records) if offset == sheet_bof)
    sheet_end = next(index for index in range(sheet_start, len(records)) if records[index][1] == EOF)

    # Shared strings: the new markers go to the end of the table.
    sst_index = next(index for index, record in enumerate(records) if record[1] == SST)
    sst_end = sst_index + 1
    while records[sst_end][1] == CONTINUE:
        sst_end += 1
    total_refs, unique_count = struct.unpack_from("<II", records[sst_index][2], 0)
    marker_items = sorted(markers.items())
    new_string_index = {cell: unique_count + index for index, (cell, _) in enumerate(marker_items)}

    # Cells of the sheet.
    pending = dict(new_string_index)
    added_refs = 0
    new_sheet_records: list[tuple[int, int, bytes]] = []  # (original offset, id, data)
    for offset, record_id, data in records[sheet_start:sheet_end + 1]:
        if record_id == LABELSST:
            row, col, xf = struct.unpack_from("<HHH", data, 0)
            if (row, col) in pending:
                new_sheet_records.append((offset, LABELSST, struct.pack("<HHHI", row, col, xf, pending.pop((row, col)))))
                continue
        elif record_id == BLANK:
            row, col, xf = struct.unpack_from("<HHH", data, 0)
            if (row, col) in pending:
                new_sheet_records.append((offset, LABELSST, struct.pack("<HHHI", row, col, xf, pending.pop((row, col)))))
                added_refs += 1
                continue
        elif record_id == MULBLANK:
            row, first_col = struct.unpack_from("<HH", data, 0)
            last_col = struct.unpack_from("<H", data, len(data) - 2)[0]
            xfs = struct.unpack_from(f"<{last_col - first_col + 1}H", data, 4)
            if any((row, col) in pending for col in range(first_col, last_col + 1)):
                run: list[tuple[int, int]] = []

                def flush_run() -> None:
                    if len(run) == 1:
                        new_sheet_records.append((offset, BLANK, struct.pack("<HHH", row, run[0][0], run[0][1])))
                    elif run:
                        new_sheet_records.append((
                            offset, MULBLANK,
                            struct.pack(f"<HH{len(run)}HH", row, run[0][0], *(xf for _, xf in run), run[-1][0]),
                        ))
                    run.clear()

                for col, xf in zip(range(first_col, last_col + 1), xfs):
                    if (row, col) in pending:
                        flush_run()
                        new_sheet_records.append((offset, LABELSST, struct.pack("<HHHI", row, col, xf, pending.pop((row, col)))))
                        added_refs += 1
                    else:
                        run.append((col, xf))
                flush_run()
                continue
        else:
            if record_id in (0x0203, 0x027E, 0x00BD, 0x0205, 0x0006, 0x0204) and len(data) >= 4:
                row, col = struct.unpack_from("<HH", data, 0)
                if (row, col) in pending:
                    raise ValueError(f"Клетка {row + 1}:{col + 1} содержит число или формулу")
        new_sheet_records.append((offset, record_id, data))
    if pending:
        missing = ", ".join(f"{row + 1}:{col + 1}" for row, col in sorted(pending))
        raise ValueError(f"На листе нет записей клеток {missing}")

    # SST: header counts and new CONTINUE records with whole marker strings.
    sst_data = bytearray(records[sst_index][2])
    struct.pack_into("<II", sst_data, 0, total_refs + added_refs, unique_count + len(marker_items))
    sst_records: list[tuple[int, int, bytes]] = [(records[sst_index][0], SST, bytes(sst_data))]
    sst_records += [(offset, record_id, data) for offset, record_id, data in records[sst_index + 1:sst_end]]
    chunk = b""
    for _, text in marker_items:
        encoded = _encode_sst_string(text)
        if len(chunk) + len(encoded) > MAX_RECORD_DATA:
            sst_records.append((-1, CONTINUE, chunk))
            chunk = b""
        chunk += encoded
    if chunk:
        sst_records.append((-1, CONTINUE, chunk))

    # EXTSST keeps one entry per dsst strings: give it its final size now.
    string_count = unique_count + len(marker_items)
    extsst_index = next(index for index, record in enumerate(records) if record[1] == EXTSST)
    dsst = max(struct.unpack_from("<H", records[extsst_index][2], 0)[0], 8)
    while math.ceil(string_count / dsst) > 128:
        dsst += 1
    extsst_record = (records[extsst_index][0], EXTSST, bytes(2 + 8 * math.ceil(string_count / dsst)))
    if not sst_end <= extsst_index < sheet_start:
        raise ValueError("EXTSST стоит не после таблицы строк")
    new_records = (
        records[:sst_index] + sst_records + records[sst_end:extsst_index] + [extsst_record]
        + records[extsst_index + 1:sheet_start] + new_sheet_records + records[sheet_end + 1:]
    )

    # Old record start -> new record start.
    positions: dict[int, int] = {}
    position = 0
    new_offsets: list[int] = []
    for offset, _, data in new_records:
        if offset >= 0 and offset not in positions:
            positions[offset] = position
        new_offsets.append(position)
        position += 4 + len(data)
    positions.setdefault(len(stream), position)

    def moved(old_position: int) -> int:
        if old_position not in positions:
            raise ValueError(f"Смещение {old_position} не указывает на начало записи")
        return positions[old_position]

    old_by_offset = {offset: index for index, (offset, _, _) in enumerate(records)}
    patched: list[tuple[int, bytes]] = []
    for (offset, record_id, data), new_offset in zip(new_records, new_offsets):
        if record_id == BOUNDSHEET:
            data = struct.pack("<I", moved(struct.unpack_from("<I", data, 0)[0])) + data[4:]
        elif record_id == INDEX:
            count = (len(data) - 16) // 4
            reserved, row_first, row_last, xf_position = struct.unpack_from("<IIII", data, 0)
            pointers = struct.unpack_from(f"<{count}I", data, 16)
            data = struct.pack(
                f"<IIII{count}I", reserved, row_first, row_last,
                moved(xf_position) if xf_position else 0, *(moved(pointer) for pointer in pointers),
            )
        elif record_id == DBCELL:
            first_row_back = struct.unpack_from("<I", data, 0)[0]
            count = (len(data) - 4) // 2
            row_offsets = struct.unpack_from(f"<{count}H", data, 4)
            old_first_row = offset - first_row_back
            # The first cell offset counts from the start of the record that
            # follows the block's first ROW record.
            old_base = old_first_row + 4 + len(records[old_by_offset[old_first_row]][2])
            old_targets = []
            target = old_base
            for row_offset in row_offsets:
                target += row_offset
                old_targets.append(target)
            new_first_row = moved(old_first_row)
            new_base = moved(old_base)
            new_row_offsets = []
            previous = new_base
            for target in old_targets:
                new_target = moved(target)
                new_row_offsets.append(new_target - previous)
                previous = new_target
            data = struct.pack(f"<I{count}H", new_offset - new_first_row, *new_row_offsets)
        patched.append((record_id, data))

    # EXTSST: a bucket entry for every dsst-th string. Its size was fixed
    # before the layout, so only the values are filled in here.
    sst_positions = [new_offsets[index] for index in range(sst_index, sst_index + len(sst_records))]
    chunks = [(0, patched[sst_index][1][8:])] + [
        (0, patched[index][1]) for index in range(sst_index + 1, sst_index + len(sst_records))
    ]
    starts = _sst_string_starts(chunks, string_count)
    for index, (record_id, data) in enumerate(patched):
        if record_id != EXTSST:
            continue
        buckets = []
        for string_index in range(0, string_count, dsst):
            chunk_index, chunk_position = starts[string_index]
            in_record = chunk_position + (12 if chunk_index == 0 else 4)
            buckets.append(struct.pack("<IHH", sst_positions[chunk_index] + in_record, in_record, 0))
        patched[index] = (record_id, struct.pack("<H", dsst) + b"".join(buckets))

    output = b"".join(struct.pack("<HH", record_id, len(data)) + data for record_id, data in patched)
    if len(output) != position:
        raise ValueError("Размер потока Workbook разошёлся с расчётом смещений")
    return output


def add_markers_to_xls(file_bytes: bytes, sheet_name: str, markers: dict[tuple[int, int], str]) -> bytes:
    header, entries, streams = read_compound_streams(file_bytes)
    streams["Workbook"] = add_markers_to_workbook_stream(streams["Workbook"], sheet_name, markers)
    return write_compound_file(header, entries, streams)


def missing_legacy_markers(file_bytes: bytes, spec) -> dict[tuple[str, tuple[int, int]], str]:
    """Placeholders of the spec fields whose marker is not in the file yet."""
    import xlrd

    from app.services.new_xls_templates import legacy_xls_markers, legacy_xls_placeholder

    book = xlrd.open_workbook(file_contents=file_bytes, formatting_info=True)
    texts = [
        value
        for sheet in book.sheets()
        for row_index in range(sheet.nrows)
        for value in sheet.row_values(row_index)
        if isinstance(value, str) and value
    ]
    return {
        (field.sheet_name, field.source_cell): legacy_xls_placeholder(spec, field)
        for field in spec.fields
        if not any(marker in text for marker in legacy_xls_markers(spec, field) for text in texts)
    }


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
