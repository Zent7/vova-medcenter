"""Учетные записи сотрудников и отчеты доступны только админу, касса — админу и сотруднику.

Тесты проверяют и саму проверку роли, и то, что ею закрыты все маршруты разделов: без этого
новый маршрут остался бы открытым.

XML-выгрузки открыты только админу.

Учетные записи бывают двух ролей: «Сотрудник» (employee) — врач и оператор с правами обеих —
и «Админ». Роли doctor и operator больше не назначаются, роли «Председатель» (chairman) больше
нет: учетка с оставшейся в базе строкой этой роли ничего не открывает.
"""

from pathlib import Path
import sys
import unittest

from fastapi import BackgroundTasks, HTTPException
from fastapi.routing import APIRoute
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import app.models  # noqa: E402,F401
from app.api.v1.routes import audit_logs as audit_logs_routes  # noqa: E402
from app.api.v1.routes import auth as auth_routes  # noqa: E402
from app.api.v1.routes import payments as payments_routes  # noqa: E402
from app.api.v1.routes import reports as reports_routes  # noqa: E402
from app.api.v1.routes import staff as staff_routes  # noqa: E402
from app.api.v1.routes import xml_exports as xml_exports_routes  # noqa: E402
from app.core.security import hash_password  # noqa: E402
from app.db.base import Base  # noqa: E402
from app.models.center import Center  # noqa: E402
from app.models.user import Role, User  # noqa: E402
from app.schemas.user_admin import StaffUserCreate  # noqa: E402


def _dependency_calls(dependant) -> set:
    calls = set()
    for child in dependant.dependencies:
        calls.add(child.call)
        calls |= _dependency_calls(child)
    return calls


class AdminOnlyAccessTests(unittest.TestCase):
    ROLE_CODES = ("chairman", "admin", "employee")

    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine)
        with self.Session() as db:
            roles = {code: Role(code=code, name=code) for code in self.ROLE_CODES}
            db.add_all(roles.values())
            db.flush()
            db.add_all(
                User(
                    role_id=roles[code].id,
                    login=code,
                    password_hash=hash_password(f"{code}123"),
                    full_name=f"Сотрудник {code}",
                    is_active=True,
                )
                for code in self.ROLE_CODES
            )
            db.commit()

    def tearDown(self):
        Base.metadata.drop_all(self.engine)
        self.engine.dispose()

    def _user(self, db, login: str) -> User:
        return db.execute(select(User).where(User.login == login)).scalar_one()

    def test_only_admin_passes_the_admin_check(self):
        with self.Session() as db:
            self.assertEqual(auth_routes.require_admin(current_user=self._user(db, "admin")).login, "admin")
            for login in ("chairman", "employee"):
                with self.assertRaises(HTTPException) as raised:
                    auth_routes.require_admin(current_user=self._user(db, login))
                self.assertEqual(raised.exception.status_code, 403, login)

    def test_every_staff_and_report_route_requires_admin(self):
        for module in (staff_routes, reports_routes):
            routes = [route for route in module.router.routes if isinstance(route, APIRoute)]
            self.assertTrue(routes, module.__name__)
            for route in routes:
                self.assertIn(
                    auth_routes.require_admin,
                    _dependency_calls(route.dependant),
                    f"{module.__name__}: {sorted(route.methods)} {route.path} открыт не только админу",
                )

    def test_audit_log_is_closed_to_everyone_but_admin(self):
        # В журнале ставки и правки графика сотрудников: сотрудник его не читает.
        routes = [route for route in audit_logs_routes.router.routes if isinstance(route, APIRoute)]
        self.assertTrue(routes)
        for route in routes:
            self.assertIn(
                auth_routes.require_admin,
                _dependency_calls(route.dependant),
                f"{sorted(route.methods)} {route.path} открыт не только админу",
            )

    def test_cash_is_open_to_admin_and_employee_only(self):
        with self.Session() as db:
            for login in ("admin", "employee"):
                user = self._user(db, login)
                self.assertEqual(payments_routes.require_cash_access(current_user=user).login, login)
            for login in ("chairman",):
                with self.assertRaises(HTTPException) as raised:
                    payments_routes.require_cash_access(current_user=self._user(db, login))
                self.assertEqual(raised.exception.status_code, 403, login)

        routes = [route for route in payments_routes.router.routes if isinstance(route, APIRoute)]
        self.assertEqual(sorted(route.path for route in routes), ["", "/cash-report"])
        for route in routes:
            # Кассовый отчет — админу и сотруднику, сырой список платежей — только админу.
            guard = payments_routes.require_cash_access if route.path == "/cash-report" else auth_routes.require_admin
            self.assertIn(guard, _dependency_calls(route.dependant), f"{sorted(route.methods)} {route.path}")

    def test_employee_sees_cash_only_of_own_centers(self):
        with self.Session() as db:
            main = Center(code="center-a", name="Центр А")
            extra = Center(code="center-b", name="Центр Б")
            foreign = Center(code="center-c", name="Центр В")
            db.add_all([main, extra, foreign])
            db.flush()
            employee = self._user(db, "employee")
            employee.center = main
            employee.extra_centers = [extra]
            db.flush()
            admin = self._user(db, "admin")

            self.assertEqual(payments_routes._cash_center_id(employee, None), main.id)
            self.assertEqual(payments_routes._cash_center_id(employee, extra.id), extra.id)
            with self.assertRaises(HTTPException) as raised:
                payments_routes._cash_center_id(employee, foreign.id)
            self.assertEqual(raised.exception.status_code, 403)

            self.assertIsNone(payments_routes._cash_center_id(admin, None))
            self.assertEqual(payments_routes._cash_center_id(admin, foreign.id), foreign.id)

            # Сотруднику без медцентра касса не открывается, даже если центр не назван.
            without_center = User(
                role_id=employee.role_id, login="no-center", password_hash="x", full_name="Без центра", is_active=True
            )
            db.add(without_center)
            db.flush()
            with self.assertRaises(HTTPException) as raised:
                payments_routes._cash_center_id(without_center, None)
            self.assertEqual(raised.exception.status_code, 403)

    def test_xml_exports_are_admin_only(self):
        with self.Session() as db:
            admin = self._user(db, "admin")
            self.assertEqual(xml_exports_routes.require_xml_export_access(current_user=admin).login, "admin")
            # Роли «Председатель» больше нет: оставшаяся в базе строка роли ничего не открывает.
            for login in ("employee", "chairman"):
                with self.assertRaises(HTTPException) as raised:
                    xml_exports_routes.require_xml_export_access(current_user=self._user(db, login))
                self.assertEqual(raised.exception.status_code, 403, login)

        routes = [route for route in xml_exports_routes.router.routes if isinstance(route, APIRoute)]
        self.assertTrue(routes)
        for route in routes:
            self.assertIn(
                xml_exports_routes.require_xml_export_access,
                _dependency_calls(route.dependant),
                f"{sorted(route.methods)} {route.path} открыт не только админу",
            )

    def test_admin_creates_and_deletes_staff_but_not_self(self):
        with self.Session() as db:
            center = Center(code="center-a", name="Центр")
            db.add(center)
            db.flush()
            payload = StaffUserCreate(
                login="new", password="temp12345", full_name="Новый", role_code="employee", center_id=center.id
            )
            admin = self._user(db, "admin")
            created = staff_routes.create_staff(payload=payload, background_tasks=BackgroundTasks(), current_user=admin, db=db)
            self.assertEqual(created.login, "new")

            staff_routes.delete_staff_user(user_id=created.id, current_user=admin, db=db)
            self.assertIsNone(db.execute(select(User).where(User.login == "new")).scalar_one_or_none())

            with self.assertRaises(HTTPException) as raised:
                staff_routes.delete_staff_user(user_id=admin.id, current_user=admin, db=db)
            self.assertEqual(raised.exception.status_code, 400)
            self.assertEqual(raised.exception.detail, "Нельзя удалить свою учетную запись")

            # Учетная запись чужой роли — не сотрудник: ее нет ни в списке, ни среди удаляемых.
            with self.assertRaises(HTTPException) as raised:
                staff_routes.delete_staff_user(user_id=self._user(db, "chairman").id, current_user=admin, db=db)
            self.assertEqual(raised.exception.status_code, 404)
            listed = {user.login for user in staff_routes.list_staff(_=admin, db=db)}
            self.assertEqual(listed, {"admin", "employee"})


    def test_only_employee_and_admin_are_offered_and_listed_first_employee(self):
        with self.Session() as db:
            roles = staff_routes.list_staff_roles(_=self._user(db, "admin"), db=db)
            self.assertEqual([role.code for role in roles], ["employee", "admin"])

    def test_former_doctor_and_operator_roles_cannot_be_assigned(self):
        with self.Session() as db:
            # Даже если в базе остались строки прежних ролей, учетку с ними не создать.
            db.add_all([Role(code="doctor", name="Врач"), Role(code="operator", name="Оператор")])
            center = Center(code="center-a", name="Центр")
            db.add(center)
            db.flush()
            admin = self._user(db, "admin")
            for role_code in ("doctor", "operator", "chairman"):
                payload = StaffUserCreate(
                    login=f"new-{role_code}", password="temp12345", full_name="Новый", role_code=role_code, center_id=center.id
                )
                with self.assertRaises(HTTPException) as raised:
                    staff_routes.create_staff(
                        payload=payload, background_tasks=BackgroundTasks(), current_user=admin, db=db
                    )
                self.assertEqual(raised.exception.status_code, 400, role_code)
                self.assertEqual(raised.exception.detail, "Недопустимая роль сотрудника", role_code)


if __name__ == "__main__":
    unittest.main()
