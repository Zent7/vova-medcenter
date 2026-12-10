"""Настройки ntfy в программе: админ задает сервер, топик и токен, проверяет отправку.

Настройки из программы главнее NTFY_* на сервере; пустой топик возвращает серверные. Токен через
API не отдается и в журнал не пишется. Тестовое уведомление показывает админу ошибку ntfy.
"""

from pathlib import Path
import sys
import unittest
from unittest import mock
import urllib.error

from fastapi import BackgroundTasks, HTTPException
from pydantic import ValidationError
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import app.models  # noqa: E402,F401
from app.api import router as api_router  # noqa: E402
from app.api.v1.routes import notification_settings as routes  # noqa: E402
from app.api.v1.routes.auth import require_admin  # noqa: E402
from app.core.security import hash_password  # noqa: E402
from app.db.base import Base  # noqa: E402
from app.models.audit_log import AuditLog  # noqa: E402
from app.models.user import Role, User  # noqa: E402
from app.schemas.notification_settings import NotificationSettingsUpdate  # noqa: E402
from app.services import notifications  # noqa: E402


class NotificationSettingsTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine)
        for name, value in (("ntfy_url", "https://ntfy.sh"), ("ntfy_topic", None), ("ntfy_token", None)):
            patcher = mock.patch.object(notifications.settings, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.sent: list[tuple[notifications.NtfyConfig, str, str]] = []
        patcher = mock.patch.object(notifications, "send_ntfy", side_effect=self._capture)
        patcher.start()
        self.addCleanup(patcher.stop)
        with self.Session() as db:
            role = Role(code="admin", name="Админ")
            db.add(role)
            db.flush()
            db.add(User(role_id=role.id, login="admin", password_hash=hash_password("admin123"), full_name="Вова", is_active=True))
            db.commit()

    def tearDown(self):
        Base.metadata.drop_all(self.engine)
        self.engine.dispose()

    def _capture(self, config, title, message, *, tags=None) -> None:
        self.sent.append((config, title, message))

    def _admin(self, db) -> User:
        return db.execute(select(User).where(User.login == "admin")).scalar_one()

    def _save(self, db, **fields):
        return routes.update_notification_settings(NotificationSettingsUpdate(**fields), admin=self._admin(db), db=db)

    def test_without_any_settings_notifications_are_off(self):
        with self.Session() as db:
            read = routes.read_notification_settings(_=self._admin(db), db=db)
            self.assertEqual(read.source, "off")
            self.assertIsNone(read.active_topic)
            self.assertEqual(read.ntfy_url, "https://ntfy.sh")
            background = BackgroundTasks()
            notifications.notify_change(background, db, title="Тест", actor="Вова", lines=[])
            self.assertEqual(background.tasks, [])

    def test_admin_saves_a_topic_and_changes_go_there(self):
        with self.Session() as db:
            read = self._save(db, ntfy_topic="  medcenter-a1b2c3 ", ntfy_token="tk_secret")
            self.assertEqual((read.source, read.active_topic, read.has_token), ("program", "medcenter-a1b2c3", True))
            self.assertNotIn("tk_secret", read.model_dump_json())

            background = BackgroundTasks()
            notifications.notify_change(background, db, title="Изменено ФИО клиента", actor="Вова", lines=["Было: А"])
            for task in background.tasks:
                task.func(*task.args, **task.kwargs)

        config, title, _ = self.sent[0]
        self.assertEqual(config, notifications.NtfyConfig("https://ntfy.sh", "medcenter-a1b2c3", "tk_secret", "program"))
        self.assertEqual(title, "Медцентр: Изменено ФИО клиента")

    def test_program_settings_win_over_the_server_and_an_empty_topic_returns_to_it(self):
        with mock.patch.object(notifications.settings, "ntfy_topic", "server-topic"), self.Session() as db:
            self.assertEqual(notifications.resolve_ntfy_config(db).source, "server")
            self._save(db, ntfy_topic="program-topic")
            self.assertEqual(notifications.resolve_ntfy_config(db).topic, "program-topic")
            read = self._save(db, ntfy_topic="")
            self.assertEqual((read.source, read.active_topic, read.ntfy_topic), ("server", "server-topic", None))

    def test_an_empty_token_keeps_the_old_one_and_clear_token_removes_it(self):
        with self.Session() as db:
            self._save(db, ntfy_topic="medcenter-x", ntfy_token="tk_one")
            self.assertTrue(self._save(db, ntfy_topic="medcenter-x", ntfy_token="").has_token)
            self.assertEqual(notifications.resolve_ntfy_config(db).token, "tk_one")
            self.assertFalse(self._save(db, ntfy_topic="medcenter-x", clear_token=True).has_token)

    def test_own_server_url_is_normalized_and_checked(self):
        self.assertEqual(NotificationSettingsUpdate(ntfy_url=" https://ntfy.example.ru/ ").ntfy_url, "https://ntfy.example.ru")
        self.assertEqual(NotificationSettingsUpdate(ntfy_url="").ntfy_url, "https://ntfy.sh")
        for bad in ("ntfy.sh", "ftp://ntfy.sh", "https://ntfy .sh"):
            with self.subTest(bad=bad), self.assertRaises(ValidationError):
                NotificationSettingsUpdate(ntfy_url=bad)

    def test_topic_must_be_a_valid_ntfy_name(self):
        for bad in ("медцентр", "a b", "a/b", "x" * 65):
            with self.subTest(bad=bad), self.assertRaises(ValidationError):
                NotificationSettingsUpdate(ntfy_topic=bad)
        with self.assertRaises(ValidationError):
            NotificationSettingsUpdate(ntfy_token="tk one")
        with self.assertRaises(ValidationError) as caught:
            NotificationSettingsUpdate(ntfy_topic="медцентр")
        self.assertEqual(caught.exception.errors()[0]["msg"], "Топик: латиница, цифры, «-» и «_», не больше 64 символов")

    def test_the_audit_log_keeps_neither_topic_nor_token(self):
        with self.Session() as db:
            self._save(db, ntfy_topic="medcenter-secret", ntfy_token="tk_secret")
            log = db.execute(select(AuditLog).where(AuditLog.entity_type == "notification_settings")).scalar_one()
        self.assertEqual(log.payload_json, {"ntfy_url": "https://ntfy.sh", "topic_set": True, "token_set": True})

    def test_test_notification_goes_to_the_saved_topic(self):
        with self.Session() as db:
            self._save(db, ntfy_topic="medcenter-x")
            result = routes.send_test_notification(admin=self._admin(db), db=db)
        self.assertEqual((result.topic, result.url), ("medcenter-x", "https://ntfy.sh"))
        config, title, message = self.sent[0]
        self.assertEqual(title, "Медцентр: проверка уведомлений")
        self.assertIn("Вова", message)

    def test_test_notification_without_a_topic_asks_for_one(self):
        with self.Session() as db, self.assertRaises(HTTPException) as caught:
            routes.send_test_notification(admin=self._admin(db), db=db)
        self.assertEqual(caught.exception.status_code, 400)

    def test_test_notification_shows_the_ntfy_error(self):
        denied = urllib.error.HTTPError("https://ntfy.sh/", 403, "Forbidden", {}, None)
        with self.Session() as db:
            self._save(db, ntfy_topic="medcenter-x")
            with mock.patch.object(notifications, "send_ntfy", side_effect=denied), self.assertRaises(HTTPException) as caught:
                routes.send_test_notification(admin=self._admin(db), db=db)
            self.assertEqual(caught.exception.status_code, 502)
            self.assertIn("код 403", caught.exception.detail)
            self.assertIn("токен", caught.exception.detail)

            with mock.patch.object(notifications, "send_ntfy", side_effect=urllib.error.URLError("timed out")), self.assertRaises(
                HTTPException
            ) as caught:
                routes.send_test_notification(admin=self._admin(db), db=db)
            self.assertIn("timed out", caught.exception.detail)

    def test_routes_are_admin_only_and_mounted(self):
        for route in routes.router.routes:
            dependencies = [dependency.call for dependency in route.dependant.dependencies]
            self.assertIn(require_admin, dependencies, route.path)
        paths = {route.path for route in api_router.protected_router.routes}
        self.assertIn("/notification-settings", paths)
        self.assertIn("/notification-settings/test", paths)


if __name__ == "__main__":
    unittest.main()
