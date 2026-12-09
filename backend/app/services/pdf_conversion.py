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
from threading import BoundedSemaphore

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
            raise PdfConversionError("Не удалось собрать PDF из документа")
        return pdf_path.read_bytes()
