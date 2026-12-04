"""Печатные агенты в программе: токен выдает и отзывает только админ.

Проверяем, что: оператор не проходит проверку админа; токен показывается при выдаче, в списке его нет
и в базе лежит только хеш; выданный токен работает как токен агента; отзыв сразу закрывает доступ;
агент без связи показан не в сети; выдача для несуществующего медцентра отклоняется.
"""

from pathlib import Path
import sys
import unittest

from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import app.models  # noqa: E402,F401
from app.api.v1.routes import print_agents as routes  # noqa: E402
from app.api.v1.routes.auth import require_admin  # noqa: E402
from app.core.security import hash_password  # noqa: E402
from app.db.base import Base  # noqa: E402
from app.models.center import Center  # noqa: E402
from app.models.print_queue import PrintAgent  # noqa: E402
from app.models.user import Role, User  # noqa: E402
from app.schemas.print_agent import PrintAgentCreate, PrintAgentRead  # noqa: E402
from app.services.print_queue import PrintQueueError, authenticate_agent, touch_agent, utc_now  # noqa: E402


class PrintAgentsAdminTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine)
        with self.Session() as db:
            admin_role = Role(code="admin", name="Администратор")
            employee_role = Role(code="employee", name="Сотрудник")
            db.add_all([admin_role, employee_role])
            db.flush()
            center = Center(code="center-a", name="Медцентр 1")
            db.add(center)
            db.flush()
            admin = User(
                role_id=admin_role.id,
                login="admin",
                password_hash=hash_password("x"),
                full_name="Админ",
                center_id=center.id,
            )
            employee = User(
                role_id=employee_role.id,
                login="op",
                password_hash=hash_password("x"),
                full_name="Сотрудник",
                center_id=center.id,
            )
            db.add_all([admin, employee])
            db.commit()
            self.center_id = center.id
            self.admin_id = admin.id
            self.employee_id = employee.id

    def test_only_admin_passes_the_guard(self):
        with self.Session() as db:
            admin = db.get(User, self.admin_id)
            self.assertIs(require_admin(admin), admin)
            employee = db.get(User, self.employee_id)
            with self.assertRaises(HTTPException) as caught:
                require_admin(employee)
            self.assertEqual(caught.exception.status_code, 403)

    def test_create_returns_token_once_and_stores_only_its_hash(self):
        with self.Session() as db:
            created = routes.create_print_agent(
                PrintAgentCreate(name="  Регистратура, ПК 1 ", center_id=self.center_id, printer_name="HP LaserJet"),
                db=db,
            )
            self.assertTrue(created.token)
            self.assertEqual(created.name, "Регистратура, ПК 1")
            self.assertEqual(created.center_name, "Медцентр 1")
            self.assertEqual(created.printer_name, "HP LaserJet")
            self.assertFalse(created.online)
            stored = db.get(PrintAgent, created.id)
            self.assertNotEqual(stored.token_hash, created.token)
            self.assertEqual(authenticate_agent(db, created.token).id, created.id)

    def test_list_shows_status_and_never_the_token(self):
        with self.Session() as db:
            created = routes.create_print_agent(PrintAgentCreate(name="ПК 1"), db=db)
            rows = routes.list_print_agents(db=db)
            self.assertEqual(len(rows), 1)
            self.assertNotIn("token", PrintAgentRead.model_fields)
            self.assertFalse(hasattr(rows[0], "token"))
            self.assertIsNone(rows[0].center_id)
            self.assertIsNone(rows[0].center_name)
            self.assertFalse(rows[0].online)
            touch_agent(db, db.get(PrintAgent, created.id), utc_now())
            self.assertTrue(routes.list_print_agents(db=db)[0].online)

    def test_unknown_center_is_rejected(self):
        with self.Session() as db:
            with self.assertRaises(HTTPException) as caught:
                routes.create_print_agent(PrintAgentCreate(name="ПК", center_id=999), db=db)
            self.assertEqual(caught.exception.status_code, 404)

    def test_revoke_closes_the_token_at_once(self):
        with self.Session() as db:
            created = routes.create_print_agent(PrintAgentCreate(name="ПК 1", center_id=self.center_id), db=db)
            revoked = routes.revoke_print_agent(created.id, db=db)
            self.assertIsNotNone(revoked.revoked_at)
            self.assertFalse(revoked.online)
            with self.assertRaises(PrintQueueError) as caught:
                authenticate_agent(db, created.token)
            self.assertEqual(caught.exception.status_code, 401)

    def test_revoke_unknown_agent_returns_404(self):
        with self.Session() as db:
            with self.assertRaises(HTTPException) as caught:
                routes.revoke_print_agent(12345, db=db)
            self.assertEqual(caught.exception.status_code, 404)


if __name__ == "__main__":
    unittest.main()
