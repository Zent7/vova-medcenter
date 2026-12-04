"""Врач и оператор — одна учетная запись «Сотрудник».

Revision ID: 20261204_0033
Revises: 20261204_0032
Create Date: 2026-12-04

Роли doctor («Врач») и operator («Оператор»), а вместе с ними и самая старая registrar, сливаются
в одну роль employee («Сотрудник») с правами обеих: бланки, касса своих медцентров, просмотр
графика работы. Учетные записи этих ролей переходят в employee, сами роли удаляются. Админ и
председатель не меняются.

Сеансы не завершаются. Роль интерфейс узнает при входе, а входить нужно после каждой загрузки
страницы. Вкладка, открытая до обновления, работает на прежнем коде с прежней ролью; сервер дает
сотруднику права обеих ролей, так что ничего, что ей было доступно, не закрывается.

На пустой базе ролей еще нет: их заводит seed при запуске, и миграция ничего не меняет.

Откат возвращает роли «Врач» и «Оператор», но кто из сотрудников был врачом, а кто оператором,
после слияния не хранится: все сотрудники становятся операторами.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op


revision: str = "20261204_0033"
down_revision: str | None = "20261204_0032"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


EMPLOYEE_ROLE = (
    "employee",
    "Сотрудник",
    "Регистрация и поток пациентов, осмотры и заключения, бланки и касса своих медцентров",
)
LEGACY_ROLE_CODES = ("doctor", "operator", "registrar")
# Роли до слияния, какими их заводил seed: нужны только откату.
DOCTOR_ROLE = ("doctor", "Врач", "Работает с медицинской частью и заключениями")
OPERATOR_ROLE = ("operator", "Оператор", "Работает с регистрацией и потоком пациентов")

roles_table = sa.table(
    "roles",
    sa.column("id", sa.Integer()),
    sa.column("code", sa.String()),
    sa.column("name", sa.String()),
    sa.column("description", sa.String()),
)
users_table = sa.table(
    "users",
    sa.column("id", sa.Integer()),
    sa.column("role_id", sa.Integer()),
)


def _role_id(bind, code: str) -> int | None:
    return bind.execute(sa.select(roles_table.c.id).where(roles_table.c.code == code)).scalar_one_or_none()


def _ensure_role(bind, code: str, name: str, description: str) -> int:
    role_id = _role_id(bind, code)
    if role_id is None:
        bind.execute(sa.insert(roles_table).values(code=code, name=name, description=description))
        role_id = _role_id(bind, code)
    return role_id


def upgrade() -> None:
    bind = op.get_bind()
    legacy_ids = list(
        bind.execute(sa.select(roles_table.c.id).where(roles_table.c.code.in_(LEGACY_ROLE_CODES))).scalars()
    )
    if not legacy_ids:
        return

    employee_id = _ensure_role(bind, *EMPLOYEE_ROLE)
    bind.execute(sa.update(users_table).where(users_table.c.role_id.in_(legacy_ids)).values(role_id=employee_id))
    bind.execute(sa.delete(roles_table).where(roles_table.c.id.in_(legacy_ids)))


def downgrade() -> None:
    bind = op.get_bind()
    employee_id = _role_id(bind, EMPLOYEE_ROLE[0])
    if employee_id is None:
        return

    _ensure_role(bind, *DOCTOR_ROLE)
    operator_id = _ensure_role(bind, *OPERATOR_ROLE)
    bind.execute(sa.update(users_table).where(users_table.c.role_id == employee_id).values(role_id=operator_id))
    bind.execute(sa.delete(roles_table).where(roles_table.c.id == employee_id))
