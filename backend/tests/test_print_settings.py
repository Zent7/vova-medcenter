"""Печать справок ГИМС и водительской через PDF: переключатели админа и откат без выкладки."""

import os
from pathlib import Path
import sys
import unittest

from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

os.environ.setdefault("ALLOW_SQLITE", "true")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import app.models  # noqa: E402,F401
from app.api import router as api_router  # noqa: E402
from app.api.v1.routes import print_settings as routes  # noqa: E402
from app.api.v1.routes.auth import get_current_user, require_admin  # noqa: E402
from app.core.security import hash_password  # noqa: E402
from app.db.base import Base  # noqa: E402
from app.models.audit_log import AuditLog  # noqa: E402
from app.models.user import Role, User  # noqa: E402
from app.schemas.print_settings import PrintSettingsUpdate  # noqa: E402


class PrintSettingsTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine)
        with self.Session() as db:
            role = Role(code="admin", name="Админ")
            db.add(role)
            db.flush()
            db.add(User(role_id=role.id, login="admin", password_hash=hash_password("admin123"), full_name="Вова", is_active=True))
            db.commit()

    def tearDown(self):
        Base.metadata.drop_all(self.engine)
        self.engine.dispose()

    def _admin(self, db) -> User:
        return db.execute(select(User).where(User.login == "admin")).scalar_one()

    def test_by_default_gims_goes_through_pdf_and_driver_as_before(self):
        with self.Session() as db:
            settings = routes.read_print_settings(db=db)
        self.assertEqual((settings.pdf_gims, settings.pdf_driver), (True, False))
        self.assertTrue(settings.pdf_other, "остальные документы по умолчанию открываются PDF-ом")

    def test_admin_switches_other_documents_and_old_tab_keeps_them(self):
        with self.Session() as db:
            saved = routes.update_print_settings(
                PrintSettingsUpdate(pdf_gims=True, pdf_driver=False, pdf_other=False), admin=self._admin(db), db=db
            )
            self.assertFalse(saved.pdf_other)
        with self.Session() as db:
            # Вкладка старой версии присылает только две справки: остальные документы остаются выключенными.
            saved = routes.update_print_settings(
                PrintSettingsUpdate(pdf_gims=False, pdf_driver=True), admin=self._admin(db), db=db
            )
            self.assertEqual((saved.pdf_gims, saved.pdf_driver, saved.pdf_other), (False, True, False))
        with self.Session() as db:
            saved = routes.update_print_settings(
                PrintSettingsUpdate(pdf_gims=False, pdf_driver=True, pdf_other=True), admin=self._admin(db), db=db
            )
            self.assertTrue(saved.pdf_other)

    def test_first_save_from_old_tab_keeps_other_documents_on(self):
        with self.Session() as db:
            saved = routes.update_print_settings(
                PrintSettingsUpdate(pdf_gims=True, pdf_driver=True), admin=self._admin(db), db=db
            )
            self.assertTrue(saved.pdf_other)

    def test_admin_switches_both_and_can_roll_back(self):
        with self.Session() as db:
            saved = routes.update_print_settings(PrintSettingsUpdate(pdf_gims=True, pdf_driver=True), admin=self._admin(db), db=db)
            self.assertEqual((saved.pdf_gims, saved.pdf_driver), (True, True))
        with self.Session() as db:
            rolled_back = routes.update_print_settings(
                PrintSettingsUpdate(pdf_gims=False, pdf_driver=False), admin=self._admin(db), db=db
            )
            self.assertEqual((rolled_back.pdf_gims, rolled_back.pdf_driver), (False, False))
        with self.Session() as db:
            again = routes.read_print_settings(db=db)
            self.assertEqual((again.pdf_gims, again.pdf_driver), (False, False))
            logs = db.execute(select(AuditLog).where(AuditLog.entity_type == "print_settings")).scalars().all()
            self.assertEqual(len(logs), 2)

    def test_everyone_reads_only_admin_changes(self):
        by_method = {}
        for route in routes.router.routes:
            for method in route.methods:
                by_method[method] = [dependency.call for dependency in route.dependant.dependencies]
        self.assertIn(get_current_user, by_method["GET"])
        self.assertIn(require_admin, by_method["PUT"])
        paths = {route.path for route in api_router.protected_router.routes}
        self.assertIn("/print-settings", paths)


if __name__ == "__main__":
    unittest.main()
