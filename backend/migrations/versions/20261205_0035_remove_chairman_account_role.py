"""Учетные записи — только «Сотрудник» и «Админ»: роль «Председатель» убрана.

Revision ID: 20261205_0035
Revises: 20261205_0034
Create Date: 2026-12-05

Роль chairman («Председатель») была только у встроенной учетной записи chairman, которую seed
заводил с паролем по умолчанию; назначить эту роль сотруднику было нельзя. Председатель
комиссии — врач в осмотре (специальность chairman в doctor_roles), его миграция не трогает:
карточки председателя, справки и подписи остаются как были.

Учетные записи роли chairman переходят в роль «Сотрудник» отключенными: войти по ним больше
нельзя, открытый сеанс закончится на следующем запросе. Стирать их нельзя: на них ссылаются
журнал и документы. Сама роль удаляется.

На пустой базе ролей еще нет: их заводит seed при запуске, и миграция ничего не меняет.

Откат возвращает роль «Председатель» встроенной учетной записи chairman и включает ее, как
делал прежний seed при каждом запуске.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op


revision: str = "20261205_0035"
down_revision: str | None = "20261205_0034"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


EMPLOYEE_ROLE = (
    "employee",
    "Сотрудник",
    "Регистрация и поток пациентов, осмотры и заключения, бланки и касса своих медцентров",
)
# Роль, какой ее заводил прежний seed: нужна только откату.
CHAIRMAN_ROLE = ("chairman", "Председатель", "Управляет доступом и создает учетные записи сотрудников")
CHAIRMAN_LOGIN = "chairman"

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
    sa.column("login", sa.String()),
    sa.column("is_active", sa.Boolean()),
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
    chairman_id = _role_id(bind, CHAIRMAN_ROLE[0])
    if chairman_id is None:
        return

    has_users = bind.execute(
        sa.select(users_table.c.id).where(users_table.c.role_id == chairman_id).limit(1)
    ).first()
    if has_users is not None:
        employee_id = _ensure_role(bind, *EMPLOYEE_ROLE)
        bind.execute(
            sa.update(users_table)
            .where(users_table.c.role_id == chairman_id)
            .values(role_id=employee_id, is_active=False)
        )
    bind.execute(sa.delete(roles_table).where(roles_table.c.id == chairman_id))


def downgrade() -> None:
    bind = op.get_bind()
    has_chairman_login = bind.execute(
        sa.select(users_table.c.id).where(users_table.c.login == CHAIRMAN_LOGIN)
    ).first()
    if has_chairman_login is None:
        return

    chairman_id = _ensure_role(bind, *CHAIRMAN_ROLE)
    bind.execute(
        sa.update(users_table)
        .where(users_table.c.login == CHAIRMAN_LOGIN)
        .values(role_id=chairman_id, is_active=True)
    )
