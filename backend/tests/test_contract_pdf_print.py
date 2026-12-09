"""Договор печатается из браузера через PDF: Word на части ПК не открывается по ссылке."""

from pathlib import Path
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
        with mock.patch.object(documents, "convert_docx_to_pdf_bytes", return_value=b"%PDF-1.7 test") as convert:
            response = documents.download_generated_file_as_pdf(docx.name, None)
        convert.assert_called_once_with(docx.resolve())
        self.assertEqual(response.media_type, "application/pdf")
        self.assertEqual(response.body, b"%PDF-1.7 test")
        self.assertTrue(response.headers["content-disposition"].startswith("inline;"))
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual(sorted(path.name for path in self.tmp.rglob("*")), ["contracts", docx.name])

    def test_pdf_route_refuses_excel_and_missing_files(self):
        (self.tmp / "blank.xls").write_bytes(b"xls")
        with self.assertRaises(HTTPException) as caught:
            documents.download_generated_file_as_pdf("blank.xls", None)
        self.assertEqual(caught.exception.status_code, 400)
        with self.assertRaises(HTTPException) as caught:
            documents.download_generated_file_as_pdf("нет.docx", None)
        self.assertEqual(caught.exception.status_code, 404)

    def test_conversion_error_is_503_with_reason(self):
        (self.tmp / "d.docx").write_bytes(b"docx")
        with mock.patch.object(
            documents, "convert_docx_to_pdf_bytes", side_effect=pdf_conversion.PdfConversionError("нет LibreOffice")
        ):
            with self.assertRaises(HTTPException) as caught:
                documents.download_generated_file_as_pdf("d.docx", None)
        self.assertEqual(caught.exception.status_code, 503)
        self.assertEqual(caught.exception.detail, "нет LibreOffice")


class PdfConversionTests(unittest.TestCase):
    def test_missing_libreoffice_gives_readable_error(self):
        with mock.patch.object(pdf_conversion, "_soffice_binary", return_value=None):
            with self.assertRaises(pdf_conversion.PdfConversionError):
                pdf_conversion.convert_docx_to_pdf_bytes(CONTRACT_TEMPLATE)

    @unittest.skipUnless(pdf_conversion._soffice_binary(), "LibreOffice не установлен")
    def test_contract_template_converts_to_pdf(self):
        content = pdf_conversion.convert_docx_to_pdf_bytes(CONTRACT_TEMPLATE)
        self.assertTrue(content.startswith(b"%PDF"))
        self.assertGreater(len(content), 10_000)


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

    def test_health_shows_pdf_status(self):
        from app.api.v1.routes import health

        pdf_conversion.pdf_self_check_status = "ok"
        with mock.patch.object(health, "engine") as engine:
            engine.dialect.name = "postgresql"
            engine.url.render_as_string.return_value = "postgresql://***"
            self.assertEqual(health.healthcheck()["pdf_conversion"], "ok")


if __name__ == "__main__":
    unittest.main()
