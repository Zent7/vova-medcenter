"""Врач и оператор — одна учетная запись «Сотрудник».

Миграция 20261204_0033 переводит учетки ролей doctor, operator и самой старой registrar в роль
employee и удаляет прежние роли; админ и председатель не меняются. Сеансы при этом не
завершаются: открытая вкладка продолжает работать, а сервер уже дает ей права обеих ролей.
Seed на новой базе заводит только сотрудника и админа: роль председателя убрала миграция
20261205_0035. Откат возвращает роли врача и оператора и делает всех сотрудников операторами:
кто был врачом, после слияния не хранится.
"""

from __future__ import annotations

import importlib.util
import os
from pathlib import Path
import sys
import unittest

from alembic.migration import MigrationContext
from alembic.operations import Operations
from fastapi import HTTPException
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session


os.environ.setdefault("ALLOW_SQLITE", "true")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import app.models  # noqa: E402,F401
from app.api.v1.routes import auth as auth_routes  # noqa: E402
from app.api.v1.routes import payments as payments_routes  # noqa: E402
from app.api.v1.routes import work_schedule as schedule_routes  # noqa: E402
from app.api.v1.routes import xml_exports as xml_exports_routes  # noqa: E402
from app.db.base import Base  # noqa: E402
from app.models.user import Role, User  # noqa: E402
from app.services.seed import seed_reference_data  # noqa: E402


MIGRATION_PATH = (
    Path(__file__).resolve().parents[1] / "migrations" / "versions" / "20261204_0033_merge_doctor_operator_roles.py"
)


def load_migration():
    spec = importlib.util.spec_from_file_location("merge_doctor_operator_roles", MIGRATION_PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class EmployeeRoleMigrationTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.migration = load_migration()

    def tearDown(self):
        self.engine.dispose()

    def _migrate(self, step: str = "upgrade") -> None:
        with self.engine.begin() as connection:
            with Operations.context(MigrationContext.configure(connection)):
                getattr(self.migration, step)()

    def _add_accounts(self, accounts: dict[str, str]) -> None:
        """Учетки как в базе до слияния: логин -> роль; недостающие роли заводятся."""
        with Session(self.engine) as db:
            roles = {role.code: role for role in db.execute(select(Role)).scalars()}
            for role_code in accounts.values():
                if role_code not in roles:
                    roles[role_code] = Role(code=role_code, name=role_code)
                    db.add(roles[role_code])
            db.flush()
            for login, role_code in accounts.items():
                db.add(User(role_id=roles[role_code].id, login=login, password_hash="x", full_name=login, is_active=True))
            db.commit()

    def _role_by_login(self) -> dict[str, str]:
        with Session(self.engine) as db:
            return dict(db.execute(select(User.login, Role.code).join(Role, User.role_id == Role.id)).all())

    def _role_codes(self) -> list[str]:
        with Session(self.engine) as db:
            return sorted(db.execute(select(Role.code)).scalars())

    def test_doctors_operators_and_registrars_become_employees(self):
        self._add_accounts(
            {
                "admin": "admin",
                "chairman": "chairman",
                "boris": "doctor",
                "viktor": "doctor",
                "anna": "operator",
                "old": "registrar",
            }
        )

        self._migrate()

        self.assertEqual(
            self._role_by_login(),
            {
                "admin": "admin",
                "chairman": "chairman",
                "boris": "employee",
                "viktor": "employee",
                "anna": "employee",
                "old": "employee",
            },
        )
        self.assertEqual(self._role_codes(), ["admin", "chairman", "employee"])
        with Session(self.engine) as db:
            employee = db.execute(select(Role).where(Role.code == "employee")).scalar_one()
            self.assertEqual(employee.name, "Сотрудник")

    def test_open_session_keeps_working_with_the_rights_of_both_roles(self):
        self._add_accounts({"boris": "doctor", "anna": "operator"})
        with Session(self.engine) as db:
            tokens = {
                user.login: auth_routes.build_access_token(user) for user in db.execute(select(User)).scalars()
            }

        self._migrate()

        with Session(self.engine) as db:
            for login, token in tokens.items():
                # Токен, выданный до обновления, остается действительным: выходить заново не нужно.
                user = auth_routes.get_current_user(authorization=f"Bearer {token}", db=db)
                self.assertEqual(user.login, login)
                # Бывший врач получил кассу, бывший оператор — то же, что было; график видят оба.
                self.assertIs(payments_routes.require_cash_access(current_user=user), user)
                self.assertIs(schedule_routes.require_schedule_viewer(current_user=user), user)
                # Служебные разделы и разделы админа по-прежнему закрыты.
                for guard in (auth_routes.require_admin, xml_exports_routes.require_xml_export_access):
                    with self.assertRaises(HTTPException) as raised:
                        guard(current_user=user)
                    self.assertEqual(raised.exception.status_code, 403, login)

    def test_an_existing_employee_role_is_reused(self):
        self._add_accounts({"ivan": "employee", "boris": "doctor"})

        self._migrate()

        self.assertEqual(self._role_by_login(), {"ivan": "employee", "boris": "employee"})
        self.assertEqual(self._role_codes(), ["employee"])

    def test_a_fresh_database_and_a_second_run_change_nothing(self):
        self._migrate()
        self.assertEqual(self._role_codes(), [])

        self._add_accounts({"admin": "admin", "boris": "doctor"})
        self._migrate()
        self._migrate()
        self.assertEqual(self._role_by_login(), {"admin": "admin", "boris": "employee"})
        self.assertEqual(self._role_codes(), ["admin", "employee"])

    def test_downgrade_brings_back_doctor_and_operator_and_makes_employees_operators(self):
        self._add_accounts({"admin": "admin", "chairman": "chairman", "boris": "doctor", "anna": "operator"})
        self._migrate()

        self._migrate("downgrade")

        self.assertEqual(
            self._role_by_login(),
            {"admin": "admin", "chairman": "chairman", "boris": "operator", "anna": "operator"},
        )
        self.assertEqual(self._role_codes(), ["admin", "chairman", "doctor", "operator"])


class SeedRolesTests(unittest.TestCase):
    # Роль «Председатель» и встроенную учетку chairman seed больше не заводит (миграция 20261205_0035).
    def test_seed_creates_only_employee_and_admin(self):
        engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(engine)
        try:
            # Первый запуск на пустой базе и следующий запуск на заполненной.
            for _ in range(2):
                with Session(engine) as db:
                    seed_reference_data(db)
                    db.commit()

            with Session(engine) as db:
                roles = {role.code: role.name for role in db.execute(select(Role)).scalars()}
                self.assertEqual(roles, {"employee": "Сотрудник", "admin": "Админ"})
                accounts = dict(db.execute(select(User.login, Role.code).join(Role, User.role_id == Role.id)).all())
                self.assertEqual(accounts, {"admin": "admin"})
        finally:
            engine.dispose()


if __name__ == "__main__":
    unittest.main()
