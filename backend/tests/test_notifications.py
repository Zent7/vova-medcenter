"""Уведомления админам в ntfy: запрос к серверу ntfy, отправка в фоне и триггеры.

Уведомление публикуется в топик ntfy: из настроек в программе, иначе из NTFY_* на сервере.
Почта и SMTP не используются.
Отправка идет в фоне после ответа, без топика ничего не уходит, а ошибка ntfy не ломает сохранение.
Триггеры: правка дня графика, первая смена, создание графика, смена времени смены, ФИО клиента,
удаление клиента.
"""

from datetime import date, time
import json
from pathlib import Path
import sys
import unittest
from unittest import mock

from fastapi import BackgroundTasks, HTTPException
from pydantic import ValidationError
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import app.models  # noqa: E402,F401
from app.api.v1.routes import clients as clients_routes  # noqa: E402
from app.api.v1.routes import staff as staff_routes  # noqa: E402
from app.api.v1.routes import work_schedule as schedule_routes  # noqa: E402
from app.core.security import hash_password  # noqa: E402
from app.db.base import Base  # noqa: E402
from app.models.center import Center  # noqa: E402
from app.models.user import Role, User  # noqa: E402
from app.schemas.client import ClientCreate, ClientUpdate  # noqa: E402
from app.schemas.user_admin import (  # noqa: E402
    StaffCenterScheduleCreate,
    StaffEmailUpdate,
    StaffScheduleUpdate,
    StaffUserCreate,
)
from app.schemas.work_schedule import (  # noqa: E402
    WorkScheduleDayUpdate,
    WorkScheduleFactItem,
    WorkScheduleFactsUpdate,
)
from app.services import work_schedule as schedule_service  # noqa: E402
from app.services import notifications  # noqa: E402


# Настоящая отправка, сохраненная до подмены в тестах.
REAL_SEND_NTFY = notifications.send_ntfy


def schedule(pattern: str = "2/2", start: time = time(9), end: time = time(20), center_id: int = 1) -> StaffCenterScheduleCreate:
    return StaffCenterScheduleCreate(center_id=center_id, pattern=pattern, shift_start=start, shift_end=end)


def client_create(last_name: str, center_ids: list[int]) -> ClientCreate:
    return ClientCreate(
        last_name=last_name,
        first_name="Иван",
        middle_name="Иванович",
        birth_date=date(1990, 1, 1),
        center_ids=center_ids,
    )


def client_update(last_name: str, **extra) -> ClientUpdate:
    return ClientUpdate(last_name=last_name, first_name="Иван", middle_name="Иванович", birth_date=date(1990, 1, 1), **extra)


class NotificationTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine)
        self.sent: list[tuple[list[str], str, str]] = []
        self.configs: list[notifications.NtfyConfig] = []
        patcher = mock.patch.object(notifications, "send_ntfy", side_effect=self._capture)
        patcher.start()
        self.addCleanup(patcher.stop)
        for name, value in (("ntfy_url", "https://ntfy.example.com/"), ("ntfy_topic", "medcenter-test"), ("ntfy_token", None)):
            setting = mock.patch.object(notifications.settings, name, value)
            setting.start()
            self.addCleanup(setting.stop)
        with self.Session() as db:
            db.add(Center(id=1, code="center-a", name="Мед-Авто"))
            roles = {code: Role(code=code, name=code) for code in ("admin", "employee")}
            db.add_all(roles.values())
            db.flush()
            db.add_all(
                [
                    User(
                        role_id=roles["admin"].id,
                        login="admin",
                        password_hash=hash_password("admin123"),
                        full_name="Евгений",
                        email="logdog3@yandex.ru",
                        is_active=True,
                    ),
                    User(
                        role_id=roles["admin"].id,
                        login="admin2",
                        password_hash=hash_password("admin234"),
                        full_name="Без почты",
                        email=None,
                        is_active=True,
                    ),
                    User(
                        role_id=roles["admin"].id,
                        login="retired",
                        password_hash=hash_password("retired1"),
                        full_name="Уволен",
                        email="old@example.com",
                        is_active=False,
                    ),
                    User(
                        role_id=roles["employee"].id,
                        login="boris",
                        password_hash=hash_password("boris123"),
                        full_name="Борис",
                        email="boris@example.com",
                        is_active=True,
                        center_id=1,
                    ),
                ]
            )
            db.commit()

    def tearDown(self):
        Base.metadata.drop_all(self.engine)
        self.engine.dispose()

    def _capture(self, config, title, message, *, tags=None) -> None:
        self.configs.append(config)
        self.sent.append((list(tags or []), title, message))

    def _user(self, db, login: str) -> User:
        return db.execute(select(User).where(User.login == login)).scalar_one()

    @staticmethod
    def _run(background: BackgroundTasks) -> None:
        """Выполняет отложенные уведомления так же, как их выполнит сервер после ответа."""
        for task in background.tasks:
            task.func(*task.args, **task.kwargs)

    def test_a_change_is_sent_to_ntfy(self):
        with self.Session() as db:
            background = BackgroundTasks()
            notifications.notify_change(
                background, db, title="Изменен график работы", actor="Евгений", lines=["Сотрудник: Борис"]
            )
            self.assertEqual(len(background.tasks), 1)
            self._run(background)

        tags, title, body = self.sent[0]
        self.assertEqual(tags, ["pencil2"])
        self.assertEqual(title, "Медцентр: Изменен график работы")
        self.assertIn("Кто изменил: Евгений", body)
        self.assertIn("Сотрудник: Борис", body)

    def test_no_ntfy_topic_means_nothing_is_queued(self):
        with mock.patch.object(notifications.settings, "ntfy_topic", "  "), self.Session() as db:
            background = BackgroundTasks()
            notifications.notify_change(background, db, title="Изменен график работы", actor="Евгений", lines=[])

        self.assertEqual(background.tasks, [])

    def test_a_failed_send_is_logged_and_does_not_raise(self):
        with mock.patch.object(notifications, "send_ntfy", side_effect=OSError("ntfy недоступен")):
            with self.assertLogs(notifications.logger, level="ERROR"):
                notifications._deliver(notifications.NtfyConfig("https://ntfy.sh", "t"), "Медцентр: тест", "Текст")

    def test_nothing_is_configured_without_a_topic(self):
        with mock.patch.object(notifications.settings, "ntfy_topic", None), self.Session() as db:
            self.assertIsNone(notifications.resolve_ntfy_config(db))
            notifications.send_deletion_notification(db, "Удален клиент", "Текст")
        self.assertEqual(self.sent, [])

    def test_ntfy_request_is_json_in_utf8_to_the_server(self):
        config = notifications.NtfyConfig("https://ntfy.example.com/", "medcenter-test")
        with mock.patch("urllib.request.urlopen") as urlopen:
            REAL_SEND_NTFY(config, "Медцентр: Изменено ФИО клиента", "Было: Петров", tags=["pencil2"])

        request = urlopen.call_args.args[0]
        self.assertEqual(urlopen.call_args.kwargs["timeout"], notifications.NTFY_TIMEOUT_SECONDS)
        self.assertEqual(request.full_url, "https://ntfy.example.com/")
        self.assertEqual(request.get_method(), "POST")
        self.assertEqual(request.get_header("Content-type"), "application/json")
        self.assertIsNone(request.get_header("Authorization"))
        self.assertEqual(
            json.loads(request.data.decode("utf-8")),
            {
                "topic": "medcenter-test",
                "title": "Медцентр: Изменено ФИО клиента",
                "message": "Было: Петров",
                "tags": ["pencil2"],
            },
        )

    def test_ntfy_token_is_sent_as_bearer(self):
        with mock.patch("urllib.request.urlopen") as urlopen:
            REAL_SEND_NTFY(notifications.NtfyConfig("https://ntfy.sh", "t", token="tk_secret"), "Тема", "Текст")

        self.assertEqual(urlopen.call_args.args[0].get_header("Authorization"), "Bearer tk_secret")

    def test_server_settings_are_used_when_the_program_has_none(self):
        with mock.patch.object(notifications.settings, "ntfy_token", " tk_env "), self.Session() as db:
            config = notifications.resolve_ntfy_config(db)
        self.assertEqual(config, notifications.NtfyConfig("https://ntfy.example.com/", "medcenter-test", "tk_env", "server"))

    def test_staff_email_is_trimmed_and_checked(self):
        self.assertEqual(StaffEmailUpdate(email="  logdog3@yandex.ru ").email, "logdog3@yandex.ru")
        self.assertIsNone(StaffEmailUpdate(email="   ").email)
        self.assertIsNone(StaffEmailUpdate(email=None).email)
        for bad in ("нет почты", "logdog3.yandex.ru", "a@b", "a b@yandex.ru", "a@b.", "@yandex.ru"):
            with self.subTest(bad=bad), self.assertRaises(ValidationError):
                StaffEmailUpdate(email=bad)
        with self.assertRaises(ValidationError) as caught:
            StaffEmailUpdate(email="a@b")
        self.assertEqual(caught.exception.errors()[0]["msg"], "Укажите почту в формате name@example.com")

    def test_admin_changes_the_email_of_an_employee(self):
        with self.Session() as db:
            boris = self._user(db, "boris")
            updated = staff_routes.update_staff_email(
                user_id=boris.id,
                payload=StaffEmailUpdate(email="new@example.com"),
                _=self._user(db, "admin"),
                db=db,
            )
            self.assertEqual(updated.email, "new@example.com")
            with self.assertRaises(HTTPException) as caught:
                staff_routes.update_staff_email(
                    user_id=999_999, payload=StaffEmailUpdate(email="x@example.com"), _=self._user(db, "admin"), db=db
                )
            self.assertEqual(caught.exception.status_code, 404)

    def test_a_day_edit_is_reported_with_the_new_time(self):
        with self.Session() as db:
            boris = self._user(db, "boris")
            background = BackgroundTasks()
            schedule_routes.update_day(
                user_id=boris.id,
                work_date=date(2026, 11, 5),
                payload=WorkScheduleDayUpdate(kind="shift", start_time=time(9), end_time=time(20)),
                background_tasks=background,
                center_id=1,
                admin=self._user(db, "admin"),
                db=db,
            )
            self._run(background)

        _, subject, body = self.sent[0]
        self.assertEqual(subject, "Медцентр: Изменен график работы")
        self.assertIn("Сотрудник: Борис", body)
        self.assertIn("Медцентр: Мед-Авто", body)
        self.assertIn("Дата: 05.11.2026", body)
        self.assertIn("Стало: смена 09:00-20:00", body)

    def test_a_new_employee_with_a_schedule_is_reported(self):
        with self.Session() as db:
            admin = self._user(db, "admin")
            background = BackgroundTasks()
            staff_routes.create_staff(
                payload=StaffUserCreate(
                    login="ivan",
                    password="pass1234",
                    full_name="Иван Сотрудников",
                    role_code="employee",
                    center_ids=[1],
                    schedules=[schedule()],
                ),
                background_tasks=background,
                current_user=admin,
                db=db,
            )
            self._run(background)

        _, subject, body = self.sent[0]
        self.assertEqual(subject, "Медцентр: Создан график работы")
        self.assertIn("Сотрудник: Иван Сотрудников", body)
        self.assertIn("Медцентр: Мед-Авто, график: 2/2, 09:00-20:00", body)
        # Первая смена по умолчанию — сегодня: в письме она указана, чтобы админ мог ее поправить.
        self.assertIn("Первая смена: ", body)

    def test_a_new_employee_without_a_schedule_reports_nothing(self):
        with self.Session() as db:
            background = BackgroundTasks()
            staff_routes.create_staff(
                payload=StaffUserCreate(
                    login="petr",
                    password="pass1234",
                    full_name="Петр",
                    role_code="employee",
                    center_ids=[1],
                ),
                background_tasks=background,
                current_user=self._user(db, "admin"),
                db=db,
            )

        self.assertEqual(background.tasks, [])

    def test_a_schedule_time_change_shows_before_and_after(self):
        with self.Session() as db:
            boris = self._user(db, "boris")
            admin = self._user(db, "admin")
            background = BackgroundTasks()
            staff_routes.update_staff_schedules(
                user_id=boris.id,
                payload=StaffScheduleUpdate(schedules=[schedule()]),
                background_tasks=background,
                admin=admin,
                db=db,
            )
            self._run(background)

            again = BackgroundTasks()
            staff_routes.update_staff_schedules(
                user_id=boris.id,
                payload=StaffScheduleUpdate(schedules=[schedule()]),
                background_tasks=again,
                admin=admin,
                db=db,
            )

        _, subject, body = self.sent[0]
        self.assertEqual(subject, "Медцентр: Изменено время работы")
        self.assertIn("Медцентр: Мед-Авто, было: без графика, стало: 2/2, 09:00-20:00", body)
        self.assertEqual(again.tasks, [])

    def test_a_client_name_change_is_reported_after_the_client_is_added(self):
        with self.Session() as db:
            admin = self._user(db, "admin")
            created = clients_routes.create_client(client_create("Петров", [1]), db=db, current_user=admin)
            background = BackgroundTasks()
            clients_routes.update_client(
                created.id,
                client_update("Иванов"),
                background_tasks=background,
                current_user=admin,
                db=db,
            )
            self._run(background)

            same_name = BackgroundTasks()
            clients_routes.update_client(
                created.id,
                client_update("Иванов", phone="+7 900 111-22-33"),
                background_tasks=same_name,
                current_user=admin,
                db=db,
            )

        _, subject, body = self.sent[0]
        self.assertEqual(subject, "Медцентр: Изменено ФИО клиента")
        self.assertIn("Было: Петров Иван Иванович", body)
        self.assertIn("Стало: Иванов Иван Иванович", body)
        self.assertEqual(same_name.tasks, [])

    def test_a_typo_fix_in_the_client_name_is_not_reported(self):
        with self.Session() as db:
            admin = self._user(db, "admin")
            created = clients_routes.create_client(client_create("Сидоров", [1]), db=db, current_user=admin)
            for last_name in ("Сидорович", "Сидорова", "сидорова"):
                background = BackgroundTasks()
                clients_routes.update_client(
                    created.id, client_update(last_name), background_tasks=background, current_user=admin, db=db
                )
                with self.subTest(last_name=last_name):
                    self.assertEqual(background.tasks, [])

    def test_name_typo_rules(self):
        self.assertTrue(clients_routes.is_name_typo_fix("Иванов", "Иваное"))
        self.assertTrue(clients_routes.is_name_typo_fix("Сидоров", "Сидорович"))
        self.assertFalse(clients_routes.is_name_typo_fix("Петров", "Смирнов"))
        # В коротком слове две буквы — уже другое слово.
        self.assertFalse(clients_routes.is_name_typo_fix("Ян", "Ли"))
        self.assertFalse(clients_routes.is_name_typo_fix("", "Иванович"))
        self.assertTrue(
            clients_routes.is_full_name_change(("Петров", "Семен", "Петрович"), ("Смирнов", "Андрей", "Степанович"))
        )
        self.assertFalse(
            clients_routes.is_full_name_change(("Сидоров", "Николай", "Артемович"), ("Сидорович", "Николай", "Артемович"))
        )

    def test_a_fact_change_reports_only_the_changed_day(self):
        with self.Session() as db:
            boris = self._user(db, "boris")
            for day in (3, 4, 5):
                schedule_service.put_day(db, boris, 1, date(2026, 11, day), "shift", time(9), time(20))
            schedule_service.put_facts(
                db, boris, 1, [{"work_date": date(2026, 11, 3), "start_time": time(9, 30), "end_time": time(20)}]
            )
            db.commit()
            background = BackgroundTasks()
            schedule_routes.update_facts(
                user_id=boris.id,
                payload=WorkScheduleFactsUpdate(
                    items=[
                        WorkScheduleFactItem(work_date=date(2026, 11, 3), start_time=time(9, 30), end_time=time(20)),
                        WorkScheduleFactItem(work_date=date(2026, 11, 4), start_time=time(9), end_time=time(21)),
                        WorkScheduleFactItem(work_date=date(2026, 11, 5), start_time=None, end_time=None),
                    ]
                ),
                background_tasks=background,
                center_id=1,
                admin=self._user(db, "admin"),
                db=db,
            )
            self._run(background)

        _, subject, body = self.sent[0]
        self.assertEqual(subject, "Медцентр: Изменено фактическое время работы")
        self.assertIn("04.11.2026: факт 09:00-21:00", body)
        self.assertNotIn("03.11.2026", body)
        self.assertNotIn("05.11.2026", body)

    def test_a_client_deletion_is_sent_to_ntfy(self):
        with self.Session() as db:
            admin = self._user(db, "admin")
            created = clients_routes.create_client(client_create("Петров", [1]), db=db, current_user=admin)
            clients_routes.delete_client(created.id, db=db, current_user=admin)

        tags, title, body = self.sent[0]
        self.assertEqual(tags, ["wastebasket"])
        self.assertTrue(title.startswith("Медцентр: Удален клиент"))
        self.assertIn("ФИО: Петров Иван Иванович", body)


if __name__ == "__main__":
    unittest.main()
