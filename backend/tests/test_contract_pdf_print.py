"""Договор (и на пробу справки ГИМС и водительская) печатается из браузера через PDF."""

from pathlib import Path
import re
import shutil
import sys
import tempfile
import unittest
from unittest import mock

from fastapi import HTTPException

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.api.v1.routes import documents  # noqa: E402
from app.services import pdf_conversion  # noqa: E402

REPO_ROOT = Path(__file__).resolve().parents[2]
CONTRACT_TEMPLATE = REPO_ROOT / "assets" / "templates" / "Centers" / "center-b" / "Договор_шаблон_2.docx"


class ContractPdfRouteTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        patcher = mock.patch.object(documents.settings, "generated_documents_dir", str(self.tmp))
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_pdf_route_returns_inline_pdf_and_keeps_nothing_on_disk(self):
        contracts = self.tmp / "contracts"
        contracts.mkdir()
        docx = contracts / "Договор_Иванов.docx"
        docx.write_bytes(b"docx")
        with mock.patch.object(documents, "convert_office_file_to_pdf_bytes", return_value=b"%PDF-1.7 test") as convert:
            response = documents.download_generated_file_as_pdf(docx.name, None)
        # Договор вписывается в печатаемую область принтера (app/services/pdf_pages.py).
        convert.assert_called_once_with(docx.resolve(), fit_to_printer=True)
        self.assertEqual(response.media_type, "application/pdf")
        self.assertEqual(response.body, b"%PDF-1.7 test")
        self.assertTrue(response.headers["content-disposition"].startswith("inline;"))
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual(sorted(path.name for path in self.tmp.rglob("*")), ["contracts", docx.name])

    def test_pdf_route_converts_excel_certificates(self):
        xls = self.tmp / "ГИМС (судна)_3.xls"
        xls.write_bytes(b"xls")
        with mock.patch.object(documents, "convert_office_file_to_pdf_bytes", return_value=b"%PDF-1.7 xls") as convert:
            response = documents.download_generated_file_as_pdf(xls.name, None)
        # Бланк не ужимается: поля должны лечь на графы.
        convert.assert_called_once_with(xls.resolve(), fit_to_printer=False)
        self.assertEqual(response.body, b"%PDF-1.7 xls")

    def test_pdf_route_refuses_xml_and_missing_files(self):
        (self.tmp / "miac.xml").write_bytes(b"<xml/>")
        with self.assertRaises(HTTPException) as caught:
            documents.download_generated_file_as_pdf("miac.xml", None)
        self.assertEqual(caught.exception.status_code, 400)
        with self.assertRaises(HTTPException) as caught:
            documents.download_generated_file_as_pdf("нет.docx", None)
        self.assertEqual(caught.exception.status_code, 404)

    def test_conversion_error_is_503_with_reason(self):
        (self.tmp / "d.docx").write_bytes(b"docx")
        with mock.patch.object(
            documents, "convert_office_file_to_pdf_bytes", side_effect=pdf_conversion.PdfConversionError("нет LibreOffice")
        ):
            with self.assertRaises(HTTPException) as caught:
                documents.download_generated_file_as_pdf("d.docx", None)
        self.assertEqual(caught.exception.status_code, 503)
        self.assertEqual(caught.exception.detail, "нет LibreOffice")


class PdfConversionTests(unittest.TestCase):
    def test_missing_libreoffice_gives_readable_error(self):
        with mock.patch.object(pdf_conversion, "_soffice_binary", return_value=None):
            with self.assertRaises(pdf_conversion.PdfConversionError):
                pdf_conversion.convert_office_file_to_pdf_bytes(CONTRACT_TEMPLATE)

    @unittest.skipUnless(pdf_conversion._soffice_binary(), "LibreOffice не установлен")
    def test_contract_template_converts_to_pdf(self):
        content = pdf_conversion.convert_office_file_to_pdf_bytes(CONTRACT_TEMPLATE)
        self.assertTrue(content.startswith(b"%PDF"))
        self.assertGreater(len(content), 10_000)

    @unittest.skipUnless(pdf_conversion._soffice_binary(), "LibreOffice не установлен")
    def test_gims_and_driver_blanks_convert_to_landscape_a4(self):
        from app.services.document_generator import _use_customer_xls_fonts

        templates = REPO_ROOT / "assets" / "templates" / "Centers" / "center-b"
        for name in ("ГИМС (судна).xls", "водительская лицевая.xls", "водительская обратн ст.xls"):
            with self.subTest(name=name):
                # Шрифты книги — как у сформированной справки (Arial Cyr 10), иначе метки шаблона шире.
                blank = Path(self.tmp_file(name).parent) / name
                shutil.copyfile(templates / name, blank)
                _use_customer_xls_fonts(blank)
                content = pdf_conversion.convert_office_file_to_pdf_bytes(blank)
                self.assertTrue(content.startswith(b"%PDF"))
                # Обе половины бланка — на листе A4 альбомом, как печатает Excel.
                width, height = (float(value) for value in re.search(rb"/MediaBox\s*\[0 0 ([\d.]+) ([\d.]+)\]", content).groups())
                self.assertAlmostEqual(width, 841.9, delta=1)
                self.assertAlmostEqual(height, 595.3, delta=1)
                if name.startswith("ГИМС"):
                    self.assertEqual(re.findall(rb"/Type\s*/Pages\b.*?/Count\s+(\d+)", content, re.S), [b"1"])

    def test_profile_slot_is_reset_after_failed_conversion(self):
        source = self.tmp_file("d.docx")
        with mock.patch.object(pdf_conversion, "_soffice_binary", return_value="/bin/soffice"), mock.patch.object(
            pdf_conversion, "_slot_worker", return_value=None
        ), mock.patch.object(
            pdf_conversion, "_convert_with_cli", side_effect=pdf_conversion.PdfConversionError("сбой")
        ):
            slot = pdf_conversion._take_slot()
            slot.profile.mkdir(parents=True, exist_ok=True)
            pdf_conversion._slots.put(slot)
            for _ in range(pdf_conversion.PDF_CONVERSION_SLOTS):
                with self.assertRaises(pdf_conversion.PdfConversionError):
                    pdf_conversion.convert_office_file_to_pdf_bytes(source)
        self.assertFalse(slot.profile.exists(), "испорченный профиль удален: следующий перевод начнет с чистого")
        self.assertEqual(pdf_conversion._slots.qsize(), pdf_conversion.PDF_CONVERSION_SLOTS)

    def test_profile_survives_successful_conversion(self):
        source = self.tmp_file("d.docx")
        with mock.patch.object(pdf_conversion, "_soffice_binary", return_value="/bin/soffice"), mock.patch.object(
            pdf_conversion, "_slot_worker", return_value=None
        ), mock.patch.object(pdf_conversion, "_convert_with_cli", return_value=b"%PDF") as convert:
            for _ in range(3):
                pdf_conversion.convert_office_file_to_pdf_bytes(source)
        profiles = {call.args[4] for call in convert.call_args_list}
        self.assertLessEqual(len(profiles), pdf_conversion.PDF_CONVERSION_SLOTS, "профили слотов переиспользуются")

    def test_running_worker_builds_pdf_without_cli(self):
        source = self.tmp_file("d.docx")

        class Worker:
            calls = []

            def convert(self, src, target, filter_name, timeout):
                self.calls.append(filter_name)
                Path(target).write_bytes(b"%PDF-worker")

        worker = Worker()
        with mock.patch.object(pdf_conversion, "_soffice_binary", return_value="/bin/soffice"), mock.patch.object(
            pdf_conversion, "_slot_worker", return_value=worker
        ), mock.patch.object(pdf_conversion, "_convert_with_cli") as cli:
            content = pdf_conversion.convert_office_file_to_pdf_bytes(source)
        self.assertEqual(content, b"%PDF-worker")
        self.assertEqual(worker.calls, ["writer_pdf_Export"])
        cli.assert_not_called()

    def test_failed_worker_is_stopped_and_cli_builds_pdf(self):
        source = self.tmp_file("d.docx")

        class Worker:
            def convert(self, *args):
                raise pdf_conversion.OfficeWorkerError("завис")

        with mock.patch.object(pdf_conversion, "_soffice_binary", return_value="/bin/soffice"), mock.patch.object(
            pdf_conversion, "_slot_worker", return_value=Worker()
        ), mock.patch.object(pdf_conversion, "_stop_slot_worker") as stop, mock.patch.object(
            pdf_conversion, "_convert_with_cli", return_value=b"%PDF-cli"
        ):
            content = pdf_conversion.convert_office_file_to_pdf_bytes(source)
        self.assertEqual(content, b"%PDF-cli", "договор все равно печатается — прежним способом")
        stop.assert_called_once()

    def test_worker_is_off_without_system_python(self):
        with mock.patch.dict("os.environ", {"OFFICE_WORKER_PYTHON": "off"}):
            self.assertIsNone(pdf_conversion._office_worker_python())

    def tmp_file(self, name):
        folder = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, folder, ignore_errors=True)
        path = folder / name
        path.write_bytes(b"x")
        return path


class PdfSelfCheckTests(unittest.TestCase):
    def tearDown(self):
        pdf_conversion.pdf_self_check_status = "not_checked"

    def test_self_check_reports_reason_for_health(self):
        with mock.patch.object(pdf_conversion, "_soffice_binary", return_value=None):
            status = pdf_conversion.run_pdf_self_check()
        self.assertTrue(status.startswith("error: На сервере не установлен LibreOffice"))
        self.assertEqual(pdf_conversion.pdf_self_check_status, status)

    def test_self_check_template_is_the_bundled_contract(self):
        self.assertTrue(pdf_conversion._SELF_CHECK_TEMPLATE.is_file())
        self.assertTrue(pdf_conversion._EXCEL_SELF_CHECK_TEMPLATE.is_file())

    def test_excel_self_check_reports_reason_for_health(self):
        with mock.patch.object(pdf_conversion, "_soffice_binary", return_value=None):
            status = pdf_conversion.run_excel_pdf_self_check()
        self.assertTrue(status.startswith("error: На сервере не установлен LibreOffice"))
        pdf_conversion.pdf_excel_self_check_status = "not_checked"

    def test_health_shows_pdf_status(self):
        from app.api.v1.routes import health

        pdf_conversion.pdf_self_check_status = "ok"
        with mock.patch.object(health, "engine") as engine:
            engine.dialect.name = "postgresql"
            engine.url.render_as_string.return_value = "postgresql://***"
            result = health.healthcheck()
        self.assertEqual(result["pdf_conversion"], "ok")
        self.assertIn("pdf_conversion_excel", result)


if __name__ == "__main__":
    unittest.main()
