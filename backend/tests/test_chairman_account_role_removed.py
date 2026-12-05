"""Учетные записи — только «Сотрудник» и «Админ»: роли «Председатель» больше нет.

Миграция 20261205_0035 переводит встроенную учетку chairman в роль «Сотрудник» отключенной и
удаляет роль chairman. Войти по учетке нельзя, открытый сеанс заканчивается на следующем запросе,
а журнал и документы, которые на нее ссылаются, остаются. Председатель комиссии — врач в осмотре
(doctor_roles.code = "chairman"), его миграция не трогает. Откат возвращает роль и включает учетку.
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
from sqlalchemy.orm import Session, sessionmaker


os.environ.setdefault("ALLOW_SQLITE", "true")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import app.models  # noqa: E402,F401
from app.api.v1.routes import auth as auth_routes  # noqa: E402
from app.api.v1.routes import staff as staff_routes  # noqa: E402
from app.core.security import hash_password  # noqa: E402
from app.db.base import Base  # noqa: E402
from app.models.audit_log import AuditLog  # noqa: E402
from app.models.service import DoctorRole  # noqa: E402
from app.models.user import Role, User  # noqa: E402
from app.schemas.auth import LoginRequest  # noqa: E402


MIGRATION_PATH = (
    Path(__file__).resolve().parents[1] / "migrations" / "versions" / "20261205_0035_remove_chairman_account_role.py"
)


def load_migration():
    spec = importlib.util.spec_from_file_location("remove_chairman_account_role", MIGRATION_PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class ChairmanAccountRoleMigrationTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine)
        self.migration = load_migration()
        self.original_session_local = auth_routes.SessionLocal
        auth_routes.SessionLocal = self.Session

    def tearDown(self):
        auth_routes.SessionLocal = self.original_session_local
        self.engine.dispose()

    def _migrate(self, step: str = "upgrade") -> None:
        with self.engine.begin() as connection:
            with Operations.context(MigrationContext.configure(connection)):
                getattr(self.migration, step)()

    def _add_accounts(self, accounts: dict[str, str]) -> None:
        """Учетки как в базе до обновления: логин -> роль; недостающие роли заводятся."""
        with Session(self.engine) as db:
            roles = {role.code: role for role in db.execute(select(Role)).scalars()}
            for role_code in accounts.values():
                if role_code not in roles:
                    roles[role_code] = Role(code=role_code, name=role_code)
                    db.add(roles[role_code])
            db.flush()
            for login, role_code in accounts.items():
                db.add(
                    User(
                        role_id=roles[role_code].id,
                        login=login,
                        password_hash=hash_password(f"{login}123"),
                        full_name=login,
                        is_active=True,
                    )
                )
            db.commit()

    def _accounts(self) -> dict[str, tuple[str, bool]]:
        with Session(self.engine) as db:
            rows = db.execute(select(User.login, Role.code, User.is_active).join(Role, User.role_id == Role.id)).all()
            return {login: (role_code, is_active) for login, role_code, is_active in rows}

    def _role_codes(self) -> list[str]:
        with Session(self.engine) as db:
            return sorted(db.execute(select(Role.code)).scalars())

    def test_chairman_account_becomes_a_disabled_employee_and_the_role_is_gone(self):
        self._add_accounts({"admin": "admin", "anna": "employee", "chairman": "chairman"})
        with Session(self.engine) as db:
            chairman_id = db.execute(select(User.id).where(User.login == "chairman")).scalar_one()
            # Журнал ссылается на учетку: стереть ее нельзя, поэтому она остается отключенной.
            db.add(AuditLog(user_id=chairman_id, entity_type="client", entity_id=1, action="create"))
            db.commit()

        self._migrate()

        self.assertEqual(
            self._accounts(),
            {"admin": ("admin", True), "anna": ("employee", True), "chairman": ("employee", False)},
        )
        self.assertEqual(self._role_codes(), ["admin", "employee"])
        with Session(self.engine) as db:
            self.assertEqual(db.execute(select(AuditLog.user_id)).scalar_one(), chairman_id)
            # В списке сотрудников учетка видна отключенной, как любая отключенная учетка.
            admin = db.execute(select(User).where(User.login == "admin")).scalar_one()
            listed = {user.login: user for user in staff_routes.list_staff(_=admin, db=db)}
            self.assertEqual(set(listed), {"admin", "anna", "chairman"})
            self.assertFalse(listed["chairman"].is_active)

    def test_open_chairman_session_ends_and_the_old_password_no_longer_signs_in(self):
        self._add_accounts({"chairman": "chairman", "anna": "employee"})
        with Session(self.engine) as db:
            tokens = {user.login: auth_routes.build_access_token(user) for user in db.execute(select(User)).scalars()}

        self._migrate()

        with Session(self.engine) as db:
            with self.assertRaises(HTTPException) as raised:
                auth_routes.get_current_user(authorization=f"Bearer {tokens['chairman']}", db=db)
            self.assertEqual(raised.exception.status_code, 401)
            # Сеанс сотрудника не задет.
            self.assertEqual(auth_routes.get_current_user(authorization=f"Bearer {tokens['anna']}", db=db).login, "anna")
        with self.assertRaises(HTTPException) as raised:
            auth_routes.login(LoginRequest(login="chairman", password="chairman123"))
        self.assertEqual(raised.exception.status_code, 401)

    def test_employee_role_is_created_when_the_database_has_none(self):
        self._add_accounts({"admin": "admin", "chairman": "chairman"})

        self._migrate()

        self.assertEqual(self._accounts(), {"admin": ("admin", True), "chairman": ("employee", False)})
        with Session(self.engine) as db:
            employee = db.execute(select(Role).where(Role.code == "employee")).scalar_one()
            self.assertEqual(employee.name, "Сотрудник")

    def test_role_without_accounts_is_simply_removed(self):
        self._add_accounts({"admin": "admin"})
        with Session(self.engine) as db:
            db.add(Role(code="chairman", name="Председатель"))
            db.commit()

        self._migrate()

        self.assertEqual(self._role_codes(), ["admin"])
        self.assertEqual(self._accounts(), {"admin": ("admin", True)})

    def test_a_fresh_database_and_a_second_run_change_nothing(self):
        self._migrate()
        self.assertEqual(self._role_codes(), [])

        self._add_accounts({"admin": "admin", "chairman": "chairman"})
        self._migrate()
        self._migrate()
        self.assertEqual(self._accounts(), {"admin": ("admin", True), "chairman": ("employee", False)})
        self.assertEqual(self._role_codes(), ["admin", "employee"])

    def test_chairman_doctor_specialty_is_not_touched(self):
        with Session(self.engine) as db:
            db.add(DoctorRole(code="chairman", name="Председатель", sort_order=130, is_active=True))
            db.commit()
        self._add_accounts({"chairman": "chairman"})

        self._migrate()

        with Session(self.engine) as db:
            specialty = db.execute(select(DoctorRole).where(DoctorRole.code == "chairman")).scalar_one()
            self.assertEqual((specialty.name, specialty.is_active), ("Председатель", True))

    def test_downgrade_brings_back_the_chairman_account(self):
        self._add_accounts({"admin": "admin", "anna": "employee", "chairman": "chairman"})
        self._migrate()

        self._migrate("downgrade")

        self.assertEqual(
            self._accounts(),
            {"admin": ("admin", True), "anna": ("employee", True), "chairman": ("chairman", True)},
        )
        self.assertEqual(self._role_codes(), ["admin", "chairman", "employee"])
        with Session(self.engine) as db:
            role = db.execute(select(Role).where(Role.code == "chairman")).scalar_one()
            self.assertEqual(role.name, "Председатель")

    def test_downgrade_without_the_chairman_account_changes_nothing(self):
        self._add_accounts({"admin": "admin", "anna": "employee"})
        self._migrate()

        self._migrate("downgrade")

        self.assertEqual(self._accounts(), {"admin": ("admin", True), "anna": ("employee", True)})
        self.assertEqual(self._role_codes(), ["admin", "employee"])


if __name__ == "__main__":
    unittest.main()
