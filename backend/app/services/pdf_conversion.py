"""Перевод документа Word или Excel в PDF для печати прямо из браузера.

На части ПК клиники Word не открывается по ссылке из программы: договор падает в «Загрузки»,
и его приходится искать и открывать вручную. PDF браузер показывает сам и сразу открывает
окно печати, как у графика работы. Так печатается договор, а справки ГИМС и водительская
(Excel) — если админ включил это в «Печать через PDF».

PDF собирается LibreOffice во временной папке и отдается без сохранения на диск: копия
с данными клиента не должна пережить удаление клиента (client_purge удаляет только .docx).
"""

from __future__ import annotations

import logging
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from queue import Queue
from threading import Lock, Thread

logger = logging.getLogger(__name__)

PDF_CONVERSION_TIMEOUT_SECONDS = 90
# LibreOffice тяжелый: больше двух переводов сразу сервер не тянет, остальные ждут.
PDF_CONVERSION_SLOTS = 2

# Каждый слот — свой профиль LibreOffice, который живет, пока жив сервер. Профиль с нуля
# LibreOffice создает при каждом запуске почти столько же, сколько собирает сам PDF, а два
# LibreOffice с общим профилем мешают друг другу, поэтому профиль у слота свой. Документы
# в профиле не остаются: сам перевод идет во временной папке, которая удаляется сразу.
_profile_slots: Queue[Path] = Queue()
_profile_slots_lock = Lock()
_profile_slots_ready = False


def _take_profile_slot() -> Path:
    global _profile_slots_ready
    with _profile_slots_lock:
        if not _profile_slots_ready:
            root = Path(tempfile.mkdtemp(prefix="soffice-profiles-"))
            for index in range(PDF_CONVERSION_SLOTS):
                _profile_slots.put(root / f"slot-{index}")
            _profile_slots_ready = True
    return _profile_slots.get()


class PdfConversionError(Exception):
    pass


def _soffice_binary() -> str | None:
    configured = os.environ.get("SOFFICE_BINARY", "").strip()
    if configured:
        return configured
    return shutil.which("soffice") or shutil.which("libreoffice")


# Фильтр экспорта LibreOffice по типу файла: Word собирает Writer, Excel — Calc.
PDF_EXPORT_FILTERS = {
    ".docx": "pdf:writer_pdf_Export",
    ".xls": "pdf:calc_pdf_Export",
    ".xlsx": "pdf:calc_pdf_Export",
}


def is_pdf_convertible(path: Path) -> bool:
    return path.suffix.lower() in PDF_EXPORT_FILTERS


def convert_office_file_to_pdf_bytes(source_path: Path) -> bytes:
    """Возвращает PDF документа Word или Excel. Ошибка перевода — PdfConversionError с текстом для сотрудника."""

    binary = _soffice_binary()
    if not binary:
        raise PdfConversionError("На сервере не установлен LibreOffice: PDF собрать нельзя")
    if not is_pdf_convertible(source_path):
        raise PdfConversionError("В PDF переводятся только документы Word и Excel")
    if not source_path.is_file():
        raise PdfConversionError("Файл документа не найден")

    profile = _take_profile_slot()
    converted = False
    try:
        content = _convert_with_profile(binary, source_path, profile)
        converted = True
        return content
    finally:
        if not converted:
            # После сбоя или зависания профиль мог остаться испорченным: следующий перевод
            # в этом слоте начнет с чистого.
            shutil.rmtree(profile, ignore_errors=True)
        _profile_slots.put(profile)


def _prepare_excel_copy(source: Path) -> None:
    """Временная копия бланка — как печатает Excel: масштаб и пустые формулы (app/services/xls_pdf_layout.py)."""
    from app.services.xls_pdf_layout import prepare_xls_copy_for_pdf

    try:
        prepare_xls_copy_for_pdf(source)
    except Exception:  # noqa: BLE001 — не вышло: PDF соберется из копии как есть
        logger.exception("Не удалось подготовить копию бланка Excel для PDF")


def _convert_with_profile(binary: str, source_path: Path, profile: Path) -> bytes:
    with tempfile.TemporaryDirectory(prefix="office-pdf-") as work_dir:
        work = Path(work_dir)
        # Латинское имя: LibreOffice и командная строка не спотыкаются о кириллицу и пробелы.
        source = work / f"document{source_path.suffix.lower()}"
        shutil.copyfile(source_path, source)
        if source.suffix == ".xls":
            _prepare_excel_copy(source)
        profile_url = profile.as_uri()
        command = [
            binary,
            "--headless",
            "--norestore",
            "--nolockcheck",
            f"-env:UserInstallation={profile_url}",
            "--convert-to",
            PDF_EXPORT_FILTERS[source.suffix],
            "--outdir",
            str(work),
            str(source),
        ]
        try:
            completed = subprocess.run(
                command,
                capture_output=True,
                timeout=PDF_CONVERSION_TIMEOUT_SECONDS,
                env={**os.environ, "HOME": str(work)},
                check=False,
            )
        except subprocess.TimeoutExpired as exc:
            raise PdfConversionError("LibreOffice не успел собрать PDF") from exc
        except OSError as exc:
            raise PdfConversionError("Не удалось запустить LibreOffice") from exc

        pdf_path = work / "document.pdf"
        if completed.returncode != 0 or not pdf_path.is_file() or pdf_path.stat().st_size == 0:
            logger.warning(
                "LibreOffice не собрал PDF из %s: код %s, %s",
                source_path.name,
                completed.returncode,
                (completed.stderr or b"").decode("utf-8", "replace")[-500:],
            )
            details = ((completed.stderr or b"") + (completed.stdout or b"")).decode("utf-8", "replace").strip()
            raise PdfConversionError(
                f"Не удалось собрать PDF из документа (LibreOffice: код {completed.returncode}"
                + (f", {details[-300:]}" if details else "")
                + ")"
            )
        return pdf_path.read_bytes()


# Итог проверки при запуске: «ok», «not_checked» или текст ошибки. Показывается в /api/v1/health,
# чтобы без входа в программу было видно, собирает ли сервер PDF договора (Word) и справок (Excel).
pdf_self_check_status = "not_checked"
pdf_excel_self_check_status = "not_checked"

_TEMPLATES_DIR = Path(__file__).resolve().parents[3] / "assets" / "templates"
_SELF_CHECK_TEMPLATE = _TEMPLATES_DIR / "Centers" / "center-b" / "Договор_шаблон_2.docx"
_EXCEL_SELF_CHECK_TEMPLATE = _TEMPLATES_DIR / "Templates" / "ГИМС (судна).xls"


def _self_check(template: Path) -> str:
    try:
        content = convert_office_file_to_pdf_bytes(template)
        status = "ok" if content.startswith(b"%PDF") else "error: ответ LibreOffice — не PDF"
    except PdfConversionError as exc:
        status = f"error: {exc}"
    except Exception as exc:  # noqa: BLE001 — проверка не должна ронять запуск сервера
        logger.exception("Проверка сборки PDF упала")
        status = f"error: {exc.__class__.__name__}: {exc}"
    if status != "ok":
        logger.warning("Сервер не собирает PDF из %s: %s", template.name, status)
    return status


def run_pdf_self_check(template: Path = _SELF_CHECK_TEMPLATE) -> str:
    """Собирает PDF из шаблона договора без данных клиента и запоминает итог."""
    global pdf_self_check_status
    pdf_self_check_status = _self_check(template)
    return pdf_self_check_status


def run_excel_pdf_self_check(template: Path = _EXCEL_SELF_CHECK_TEMPLATE) -> str:
    """То же для Excel: пустой бланк ГИМС. Заодно прогревает второй профиль LibreOffice."""
    global pdf_excel_self_check_status
    pdf_excel_self_check_status = _self_check(template)
    return pdf_excel_self_check_status


def _run_all_self_checks() -> None:
    run_pdf_self_check()
    run_excel_pdf_self_check()


def start_pdf_self_check() -> None:
    """Проверка в фоне: первый запуск LibreOffice занимает секунды, запуск сервера не ждет."""
    Thread(target=_run_all_self_checks, name="pdf-self-check", daemon=True).start()
