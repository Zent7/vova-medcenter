"""Работник LibreOffice: держит LibreOffice запущенным и собирает PDF по запросам.

Запускается отдельным процессом системного Python (/usr/bin/python3), у которого есть модуль
uno из пакета python3-uno; модули программы сюда не импортируются. Запуск LibreOffice на каждый
документ занимает большую часть времени сборки PDF, поэтому LibreOffice здесь стартует один раз.

Протокол — строки JSON. Из stdin: {"source": путь, "target": путь, "filter": "writer_pdf_Export"}.
В stdout: {"ok": true} или {"ok": false, "error": текст}. Первая строка после запуска — готовность
{"ready": true} или {"ready": false, "error": текст}. Закрытый stdin — LibreOffice закрывается.

    python3 office_worker.py <soffice> <папка профиля>
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
import uuid
from pathlib import Path

CONNECT_TIMEOUT_SECONDS = 60


def _reply(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def _property(name: str, value):
    import uno  # noqa: F401 — модуль uno настраивает импорт com.sun.star
    from com.sun.star.beans import PropertyValue

    item = PropertyValue()
    item.Name = name
    item.Value = value
    return item


def _start_office(soffice: str, profile: Path) -> tuple[subprocess.Popen, object]:
    import uno

    pipe_name = f"medcenter-office-{uuid.uuid4().hex}"
    office = subprocess.Popen(
        [
            soffice,
            "--headless",
            "--invisible",
            "--nologo",
            "--norestore",
            "--nodefault",
            "--nolockcheck",
            f"-env:UserInstallation={profile.as_uri()}",
            f"--accept=pipe,name={pipe_name};urp;StarOffice.ComponentContext",
        ],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    local_context = uno.getComponentContext()
    resolver = local_context.ServiceManager.createInstanceWithContext(
        "com.sun.star.bridge.UnoUrlResolver", local_context
    )
    deadline = time.monotonic() + CONNECT_TIMEOUT_SECONDS
    last_error: Exception | None = None
    while time.monotonic() < deadline:
        if office.poll() is not None:
            raise RuntimeError(f"LibreOffice завершился при запуске с кодом {office.returncode}")
        try:
            context = resolver.resolve(f"uno:pipe,name={pipe_name};urp;StarOffice.ComponentContext")
            desktop = context.ServiceManager.createInstanceWithContext("com.sun.star.frame.Desktop", context)
            return office, desktop
        except Exception as exc:  # noqa: BLE001 — LibreOffice еще не открыл канал
            last_error = exc
            time.sleep(0.1)
    office.kill()
    raise RuntimeError(f"LibreOffice не открыл канал за {CONNECT_TIMEOUT_SECONDS} с: {last_error}")


def _convert(desktop, source: str, target: str, filter_name: str) -> None:
    import uno

    document = desktop.loadComponentFromURL(
        uno.systemPathToFileUrl(source),
        "_blank",
        0,
        (_property("Hidden", True), _property("ReadOnly", True)),
    )
    if document is None:
        raise RuntimeError("LibreOffice не открыл документ")
    try:
        document.storeToURL(uno.systemPathToFileUrl(target), (_property("FilterName", filter_name),))
    finally:
        try:
            document.close(True)
        except Exception:  # noqa: BLE001 — документ уже закрыт
            document.dispose()


def main() -> int:
    soffice, profile = sys.argv[1], Path(sys.argv[2])
    os.environ["HOME"] = str(profile.parent)
    try:
        office, desktop = _start_office(soffice, profile)
    except Exception as exc:  # noqa: BLE001 — причина уходит в программу
        _reply({"ready": False, "error": str(exc)})
        return 1
    _reply({"ready": True})
    try:
        for line in sys.stdin:
            if not line.strip():
                continue
            try:
                request = json.loads(line)
                _convert(desktop, request["source"], request["target"], request["filter"])
                _reply({"ok": True})
            except Exception as exc:  # noqa: BLE001 — ошибка одного документа не роняет работника
                _reply({"ok": False, "error": f"{exc.__class__.__name__}: {exc}"})
                if office.poll() is not None:
                    return 1
    finally:
        try:
            desktop.terminate()
        except Exception:  # noqa: BLE001
            pass
        try:
            office.wait(timeout=10)
        except Exception:  # noqa: BLE001
            office.kill()
    return 0


if __name__ == "__main__":
    sys.exit(main())
