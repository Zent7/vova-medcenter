"""Перевод договора из Word в PDF для печати прямо из браузера.

На части ПК клиники Word не открывается по ссылке из программы: договор падает в «Загрузки»,
и его приходится искать и открывать вручную. PDF браузер показывает сам и сразу открывает
окно печати, как у графика работы.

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
from threading import BoundedSemaphore, Thread

logger = logging.getLogger(__name__)

PDF_CONVERSION_TIMEOUT_SECONDS = 90
# LibreOffice тяжелый: больше двух переводов сразу сервер не тянет, остальные ждут.
_conversion_slots = BoundedSemaphore(2)


class PdfConversionError(Exception):
    pass


def _soffice_binary() -> str | None:
    configured = os.environ.get("SOFFICE_BINARY", "").strip()
    if configured:
        return configured
    return shutil.which("soffice") or shutil.which("libreoffice")


def convert_docx_to_pdf_bytes(docx_path: Path) -> bytes:
    """Возвращает PDF документа Word. Ошибка перевода — PdfConversionError с текстом для сотрудника."""

    binary = _soffice_binary()
    if not binary:
        raise PdfConversionError("На сервере не установлен LibreOffice: PDF собрать нельзя")
    if not docx_path.is_file():
        raise PdfConversionError("Файл документа не найден")

    with _conversion_slots, tempfile.TemporaryDirectory(prefix="docx-pdf-") as work_dir:
        work = Path(work_dir)
        # Латинское имя: LibreOffice и командная строка не спотыкаются о кириллицу и пробелы.
        source = work / "document.docx"
        shutil.copyfile(docx_path, source)
        # Свой профиль на каждый перевод: два LibreOffice с общим профилем мешают друг другу.
        profile_url = (work / "profile").as_uri()
        command = [
            binary,
            "--headless",
            "--norestore",
            "--nolockcheck",
            f"-env:UserInstallation={profile_url}",
            "--convert-to",
            "pdf:writer_pdf_Export",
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
                docx_path.name,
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
# чтобы без входа в программу было видно, собирает ли сервер PDF договора.
pdf_self_check_status = "not_checked"

_SELF_CHECK_TEMPLATE = Path(__file__).resolve().parents[3] / "assets" / "templates" / "Centers" / "center-b" / "Договор_шаблон_2.docx"


def run_pdf_self_check(template: Path = _SELF_CHECK_TEMPLATE) -> str:
    """Собирает PDF из шаблона договора без данных клиента и запоминает итог."""
    global pdf_self_check_status
    try:
        content = convert_docx_to_pdf_bytes(template)
        pdf_self_check_status = "ok" if content.startswith(b"%PDF") else "error: ответ LibreOffice — не PDF"
    except PdfConversionError as exc:
        pdf_self_check_status = f"error: {exc}"
    except Exception as exc:  # noqa: BLE001 — проверка не должна ронять запуск сервера
        logger.exception("Проверка сборки PDF упала")
        pdf_self_check_status = f"error: {exc.__class__.__name__}: {exc}"
    if pdf_self_check_status != "ok":
        logger.warning("Сервер не собирает PDF договора: %s", pdf_self_check_status)
    return pdf_self_check_status


def start_pdf_self_check() -> None:
    """Проверка в фоне: первый запуск LibreOffice занимает секунды, запуск сервера не ждет."""
    Thread(target=run_pdf_self_check, name="pdf-self-check", daemon=True).start()
