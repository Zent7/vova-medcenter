"""Печатный агент: Word и Excel печатают только на принтер рабочего места.

COM-объекты Word и Excel подменяются. Проверяем, что принтер выбирается до печати, что имя с портом
(«… на USB001:») принимается, а если Office не выбрал принтер, печать отменяется, и лист не уходит
на принтер по умолчанию. Сбой при закрытии Word или Excel после печати не превращает напечатанный
документ в «не напечатано»: иначе сотрудник напечатал бы его второй раз.
"""

import importlib.util
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import patch


AGENT_PATH = Path(__file__).resolve().parents[2] / "print_agent" / "main.py"
_spec = importlib.util.spec_from_file_location("vova_print_agent_main_printer", AGENT_PATH)
agent = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = agent
_spec.loader.exec_module(agent)

PRINTER = "ПРИНТЕР на ХОЛОДИЛЬНИКЕ"
DEFAULT_PRINTER = "Принтер по умолчанию на Ne00:"


class FakeDocument:
    def __init__(self, app: "FakeOffice") -> None:
        self.app = app

    def PrintOut(self, **kwargs) -> None:
        if self.app.print_error is not None:
            raise self.app.print_error
        self.app.printed_on = kwargs.get("ActivePrinter") or self.app.ActivePrinter
        self.app.copies = kwargs.get("Copies")

    def Close(self, *args) -> None:
        if self.app.close_error is not None:
            raise self.app.close_error


class FakeOffice:
    """Имитация COM-приложения Word или Excel. ignore_printer=True: выбор принтера не срабатывает."""

    def __init__(
        self,
        *,
        ignore_printer: bool = False,
        close_error: Exception | None = None,
        print_error: Exception | None = None,
    ) -> None:
        self.ignore_printer = ignore_printer
        self.close_error = close_error
        self.print_error = print_error
        self._active = DEFAULT_PRINTER
        self.printed_on: str | None = None
        self.copies: int | None = None
        self.quit_called = False
        self.Visible = False
        self.DisplayAlerts = True
        self.Documents = self
        self.Workbooks = self

    @property
    def ActivePrinter(self) -> str:
        return self._active

    @ActivePrinter.setter
    def ActivePrinter(self, value: str) -> None:
        # Как в Office: имя принтера возвращается с портом.
        if not self.ignore_printer:
            self._active = f"{value} на USB001:"

    def Open(self, path: str, **kwargs) -> FakeDocument:
        return FakeDocument(self)

    def Quit(self) -> None:
        self.quit_called = True


def _com_modules(app: FakeOffice) -> dict:
    pythoncom = types.ModuleType("pythoncom")
    pythoncom.CoInitialize = lambda: None
    pythoncom.CoUninitialize = lambda: None
    client = types.ModuleType("win32com.client")
    client.DispatchEx = lambda name: app
    win32com = types.ModuleType("win32com")
    win32com.client = client
    return {"pythoncom": pythoncom, "win32com": win32com, "win32com.client": client}


class PrintToConfiguredPrinterTests(unittest.TestCase):
    def test_excel_prints_on_configured_printer(self) -> None:
        app = FakeOffice()
        with patch.dict(sys.modules, _com_modules(app)), patch.object(
            agent, "_windows_printer_names", return_value={PRINTER}
        ):
            agent.print_excel_workbook(Path("blank.xlsx"), PRINTER, 2)
        self.assertEqual(app.printed_on, PRINTER)
        self.assertEqual(app.copies, 2)
        self.assertTrue(app.quit_called)
        # Application.ActivePrinter в Excel не задаём: он падает с ошибкой 0x800A03EC, принтер идёт в PrintOut.
        self.assertEqual(app.ActivePrinter, DEFAULT_PRINTER)
        self.assertFalse(app.PrintCommunication)

    def test_word_prints_on_configured_printer(self) -> None:
        app = FakeOffice()
        with patch.dict(sys.modules, _com_modules(app)):
            agent.print_word_document(Path("certificate.docx"), PRINTER, 1)
        self.assertTrue(app.printed_on.startswith(PRINTER))
        self.assertEqual(app.copies, 1)
        self.assertFalse(app.DisplayAlerts)

    def test_excel_missing_printer_cancels_print(self) -> None:
        app = FakeOffice()
        with patch.dict(sys.modules, _com_modules(app)), patch.object(
            agent, "_windows_printer_names", return_value={"Другой принтер"}
        ):
            with self.assertRaises(agent.PrintAgentError):
                agent.print_excel_workbook(Path("blank.xlsx"), PRINTER, 1)
        self.assertIsNone(app.printed_on)

    def test_word_mismatch_cancels_print(self) -> None:
        app = FakeOffice(ignore_printer=True)
        with patch.dict(sys.modules, _com_modules(app)):
            with self.assertRaises(agent.PrintAgentError):
                agent.print_word_document(Path("certificate.docx"), PRINTER, 1)
        self.assertIsNone(app.printed_on)
        self.assertTrue(app.quit_called)


class CloseAfterPrintTests(unittest.TestCase):
    def setUp(self) -> None:
        self._log_patch = patch.object(agent.log, "warning")
        self.warning = self._log_patch.start()

    def tearDown(self) -> None:
        self._log_patch.stop()

    def test_word_close_error_after_printing_is_not_a_print_failure(self) -> None:
        app = FakeOffice(close_error=RuntimeError("Word не закрыл документ"))
        with patch.dict(sys.modules, _com_modules(app)):
            agent.print_word_document(Path("certificate.docx"), PRINTER, 1)
        self.assertTrue(app.printed_on.startswith(PRINTER))
        self.assertTrue(app.quit_called)
        self.warning.assert_called()

    def test_excel_close_error_after_printing_is_not_a_print_failure(self) -> None:
        app = FakeOffice(close_error=RuntimeError("Excel не закрыл книгу"))
        with patch.dict(sys.modules, _com_modules(app)), patch.object(
            agent, "_windows_printer_names", return_value={PRINTER}
        ):
            agent.print_excel_workbook(Path("blank.xlsx"), PRINTER, 1)
        self.assertEqual(app.printed_on, PRINTER)
        self.assertTrue(app.quit_called)

    def test_print_error_is_not_hidden_by_a_close_error(self) -> None:
        app = FakeOffice(print_error=RuntimeError("Принтер выключен"), close_error=RuntimeError("не закрылся"))
        with patch.dict(sys.modules, _com_modules(app)):
            with self.assertRaisesRegex(RuntimeError, "Принтер выключен"):
                agent.print_word_document(Path("certificate.docx"), PRINTER, 1)
        self.assertTrue(app.quit_called)


class RunForeverSurvivesErrorsTests(unittest.TestCase):
    def test_unexpected_error_does_not_stop_the_agent(self) -> None:
        calls: list[int] = []

        def fake_poll_once(**kwargs) -> bool:
            calls.append(1)
            if len(calls) == 1:
                raise ValueError("неожиданный ответ")
            raise KeyboardInterrupt  # конец бесконечного цикла для теста

        config = agent.AgentConfig(server="https://example.test", token="token")
        with patch.object(agent, "poll_once", side_effect=fake_poll_once), patch.object(
            agent.ServerClient, "heartbeat", return_value={}
        ), patch.object(agent.time, "sleep", return_value=None), patch.object(agent.log, "exception"):
            with self.assertRaises(KeyboardInterrupt):
                agent.run_forever(config, dry_run=True)
        self.assertEqual(len(calls), 2)


if __name__ == "__main__":
    unittest.main()
