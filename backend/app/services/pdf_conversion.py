"""Перевод документа Word или Excel в PDF для печати прямо из браузера.

На части ПК клиники Word не открывается по ссылке из программы: договор падает в «Загрузки»,
и его приходится искать и открывать вручную. PDF браузер показывает сам и сразу открывает
окно печати, как у графика работы. Так печатается договор, а справки ГИМС и водительская
(Excel) — если админ включил это в «Печать через PDF».

PDF собирается LibreOffice во временной папке и отдается без сохранения на диск: копия
с данными клиента не должна пережить удаление клиента (client_purge удаляет только .docx).
"""

from __future__ import annotations

import json
import logging
import os
import selectors
import shutil
import signal
import subprocess
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from queue import Queue
from threading import Lock, Thread

logger = logging.getLogger(__name__)

PDF_CONVERSION_TIMEOUT_SECONDS = 90
# LibreOffice тяжелый: больше двух переводов сразу сервер не тянет, остальные ждут.
PDF_CONVERSION_SLOTS = 2

# Каждый слот — свой профиль LibreOffice и свой работник (app/services/office_worker.py), который
# держит LibreOffice запущенным: запуск LibreOffice на каждый документ занимал большую часть сборки.
# Два LibreOffice с общим профилем мешают друг другу, поэтому профиль у слота свой. Документы
# в профиле не остаются: сам перевод идет во временной папке, которая удаляется сразу.
# Нет работника (нет python3-uno) или он сбоит — PDF собирается, как раньше: запуском LibreOffice.
OFFICE_WORKER_SCRIPT = Path(__file__).resolve().with_name("office_worker.py")
OFFICE_WORKER_START_TIMEOUT_SECONDS = 60


@dataclass
class _Slot:
    profile: Path
    worker: "_OfficeWorker | None" = None


_slots: Queue[_Slot] = Queue()
_slots_lock = Lock()
_slots_ready = False
# Почему работник не используется (пусто — используется). Показывается в /api/v1/health.
office_worker_disabled_reason = ""


def _take_slot() -> _Slot:
    global _slots_ready
    with _slots_lock:
        if not _slots_ready:
            root = Path(tempfile.mkdtemp(prefix="soffice-profiles-"))
            for index in range(PDF_CONVERSION_SLOTS):
                _slots.put(_Slot(profile=root / f"slot-{index}"))
            _slots_ready = True
    return _slots.get()


def _office_worker_python() -> str | None:
    configured = os.environ.get("OFFICE_WORKER_PYTHON", "").strip()
    if configured.lower() in {"off", "none", "0"}:
        return None
    candidate = configured or "/usr/bin/python3"
    return candidate if Path(candidate).is_file() else None


class OfficeWorkerError(Exception):
    pass


class _OfficeWorker:
    def __init__(self, python: str, binary: str, profile: Path):
        profile.parent.mkdir(parents=True, exist_ok=True)
        self.process = subprocess.Popen(
            [python, str(OFFICE_WORKER_SCRIPT), binary, str(profile)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            encoding="utf-8",
            # Своя группа процессов: при зависании снимаем и работника, и его LibreOffice.
            start_new_session=True,
        )
        ready = self._read(OFFICE_WORKER_START_TIMEOUT_SECONDS)
        if not ready.get("ready"):
            self.stop()
            raise OfficeWorkerError(ready.get("error") or "работник LibreOffice не запустился")

    def _read(self, timeout: float) -> dict:
        selector = selectors.DefaultSelector()
        selector.register(self.process.stdout, selectors.EVENT_READ)
        try:
            if not selector.select(timeout):
                raise OfficeWorkerError(f"работник LibreOffice не ответил за {int(timeout)} с")
        finally:
            selector.close()
        line = self.process.stdout.readline()
        if not line:
            raise OfficeWorkerError(f"работник LibreOffice завершился (код {self.process.poll()})")
        try:
            return json.loads(line)
        except ValueError as exc:
            raise OfficeWorkerError(f"непонятный ответ работника LibreOffice: {line[:200]}") from exc

    def alive(self) -> bool:
        return self.process.poll() is None

    def convert(self, source: Path, target: Path, filter_name: str, timeout: float) -> None:
        request = {"source": str(source), "target": str(target), "filter": filter_name}
        try:
            self.process.stdin.write(json.dumps(request, ensure_ascii=False) + "\n")
            self.process.stdin.flush()
        except OSError as exc:
            raise OfficeWorkerError(f"работник LibreOffice не принял документ: {exc}") from exc
        reply = self._read(timeout)
        if not reply.get("ok"):
            raise OfficeWorkerError(reply.get("error") or "работник LibreOffice не собрал PDF")

    def stop(self) -> None:
        try:
            if self.process.stdin:
                self.process.stdin.close()
            self.process.wait(timeout=5)
        except Exception:  # noqa: BLE001 — не закрылся сам: снимаем всю группу
            try:
                os.killpg(self.process.pid, signal.SIGKILL)
            except OSError:
                pass
            try:
                self.process.wait(timeout=5)
            except Exception:  # noqa: BLE001
                pass


def _slot_worker(slot: _Slot, binary: str) -> "_OfficeWorker | None":
    global office_worker_disabled_reason
    if slot.worker is not None and slot.worker.alive():
        return slot.worker
    slot.worker = None
    if office_worker_disabled_reason:
        return None
    python = _office_worker_python()
    if not python:
        office_worker_disabled_reason = "нет системного Python с модулем uno (python3-uno)"
        return None
    try:
        slot.worker = _OfficeWorker(python, binary, slot.profile)
    except Exception as exc:  # noqa: BLE001 — не вышло: собираем запуском LibreOffice, как раньше
        office_worker_disabled_reason = f"работник LibreOffice не запустился: {exc}"
        logger.warning("PDF собирается без работника LibreOffice: %s", office_worker_disabled_reason)
        shutil.rmtree(slot.profile, ignore_errors=True)
        return None
    return slot.worker


def _stop_slot_worker(slot: _Slot) -> None:
    if slot.worker is not None:
        slot.worker.stop()
        slot.worker = None
    # После сбоя или зависания профиль мог остаться испорченным.
    shutil.rmtree(slot.profile, ignore_errors=True)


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


def convert_office_file_to_pdf_bytes(source_path: Path, *, fit_to_printer: bool = False) -> bytes:
    """Возвращает PDF документа Word или Excel. Ошибка перевода — PdfConversionError с текстом для сотрудника.

    Пустые листы в конце убираются. fit_to_printer (договор) ужимает лист Word так, чтобы его
    края не попали в непечатаемую кромку принтера (app/services/pdf_pages.py)."""
    from app.services.pdf_pages import contract_safe_margin_points, docx_smallest_margin_points, finish_pdf

    content = _convert_office_file_to_pdf_bytes(source_path)
    fit_from = None
    if fit_to_printer and source_path.suffix.lower() == ".docx":
        fit_from = docx_smallest_margin_points(source_path)
    return finish_pdf(content, fit_margin_from=fit_from, fit_margin_to=contract_safe_margin_points())


def _convert_office_file_to_pdf_bytes(source_path: Path) -> bytes:
    binary = _soffice_binary()
    if not binary:
        raise PdfConversionError("На сервере не установлен LibreOffice: PDF собрать нельзя")
    if not is_pdf_convertible(source_path):
        raise PdfConversionError("В PDF переводятся только документы Word и Excel")
    if not source_path.is_file():
        raise PdfConversionError("Файл документа не найден")

    slot = _take_slot()
    try:
        with tempfile.TemporaryDirectory(prefix="office-pdf-") as work_dir:
            work = Path(work_dir)
            # Латинское имя: LibreOffice и командная строка не спотыкаются о кириллицу и пробелы.
            source = work / f"document{source_path.suffix.lower()}"
            shutil.copyfile(source_path, source)
            if source.suffix == ".xls":
                _prepare_excel_copy(source)
            target = work / "document.pdf"
            worker = _slot_worker(slot, binary)
            if worker is not None:
                try:
                    worker.convert(
                        source,
                        target,
                        PDF_EXPORT_FILTERS[source.suffix].split(":", 1)[1],
                        PDF_CONVERSION_TIMEOUT_SECONDS,
                    )
                    if target.is_file() and target.stat().st_size > 0:
                        return target.read_bytes()
                    raise OfficeWorkerError("работник LibreOffice не записал PDF")
                except OfficeWorkerError as exc:
                    logger.warning("Работник LibreOffice не собрал PDF из %s: %s", source_path.name, exc)
                    _stop_slot_worker(slot)
                    target.unlink(missing_ok=True)
            try:
                return _convert_with_cli(binary, source_path, source, work, slot.profile)
            except Exception:
                shutil.rmtree(slot.profile, ignore_errors=True)
                raise
    finally:
        _slots.put(slot)


def _prepare_excel_copy(source: Path) -> None:
    """Временная копия бланка — как печатает Excel: масштаб и пустые формулы (app/services/xls_pdf_layout.py)."""
    from app.services.xls_pdf_layout import prepare_xls_copy_for_pdf

    try:
        prepare_xls_copy_for_pdf(source)
    except Exception:  # noqa: BLE001 — не вышло: PDF соберется из копии как есть
        logger.exception("Не удалось подготовить копию бланка Excel для PDF")


def _convert_with_cli(binary: str, source_path: Path, source: Path, work: Path, profile: Path) -> bytes:
    """Запасной путь: запуск LibreOffice на один документ."""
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
# Сколько собирается PDF договора, когда LibreOffice уже запущен: по нему видно, быстр ли сервер.
pdf_warm_conversion_ms: int | None = None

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


def pdf_engine_status() -> str:
    """Как сервер собирает PDF: работником LibreOffice или запуском LibreOffice на каждый документ."""
    if office_worker_disabled_reason:
        return f"libreoffice-per-document: {office_worker_disabled_reason}"
    return "libreoffice-worker"


def _run_all_self_checks() -> None:
    # Договор и бланк Excel запускают работников обоих слотов: первый договор после
    # перезапуска сервера не ждет запуска LibreOffice.
    global pdf_warm_conversion_ms
    run_pdf_self_check()
    run_excel_pdf_self_check()
    if pdf_self_check_status == "ok":
        started = time.monotonic()
        _self_check(_SELF_CHECK_TEMPLATE)
        pdf_warm_conversion_ms = int((time.monotonic() - started) * 1000)


def start_pdf_self_check() -> None:
    """Проверка в фоне: первый запуск LibreOffice занимает секунды, запуск сервера не ждет."""
    Thread(target=_run_all_self_checks, name="pdf-self-check", daemon=True).start()
