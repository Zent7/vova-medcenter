"""Пачку бланков можно удалить: её номера возвращаются в «Без пачки».

Удалённая пачка пропадает из вкладки «Пачки» и из списка «Пачка оператора». Её свободные
номера оператор берёт пунктом «Без пачки» или делает из них новую пачку; выданные номера
и история выдачи не меняются. Номера сохраняют ссылку на удалённую пачку, поэтому автоподбор
«Без пачки» не перескакивает через свободные номера из-за выданных номеров другой пачки.
Окно печати, открытое до удаления, номер из удалённой пачки не получит.
"""

from __future__ import annotations

from datetime import datetime, timezone
import importlib.util
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest

from alembic.migration import MigrationContext
from alembic.operations import Operations
from fastapi import HTTPException
from sqlalchemy import create_engine, inspect, select, text
from sqlalchemy.orm import sessionmaker


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import app.models  # noqa: E402,F401
from app.api.v1.routes.blanks import (  # noqa: E402
    delete_batch_part_endpoint,
    get_batches,
    get_exact_form,
    get_next_form,
    rename_batch_part_endpoint,
)
from app.db.base import Base  # noqa: E402
from app.models.audit_log import AuditLog  # noqa: E402
from app.models.blank_form import (  # noqa: E402
    BLANK_STATUS_FREE,
    BLANK_STATUS_ISSUED,
    BLANK_STATUS_SPOILED,
    BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE,
    BlankBatchPart,
    BlankForm,
    BlankType,
)
from app.models.center import Center  # noqa: E402
from app.schemas.blank_form import BlankBatchPartNameUpdate  # noqa: E402
from app.services.blank_forms import (  # noqa: E402
    BlankPartGoneError,
    BlankPartNotFoundError,
    BlankPartsExistError,
    clear_free_center_blanks,
    create_batch,
    delete_batch_part,
    get_form_by_printed_number,
    get_next_free_form,
    list_batch_parts_with_counts,
    list_unassigned_free_ranges,
    rename_batch_part,
    split_batch_into_parts,
)


DRIVER = BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE
MIGRATION_PATH = (
    Path(__file__).resolve().parents[1] / "migrations" / "versions" / "20261205_0034_add_blank_batch_part_deleted_at.py"
)
ADMIN = SimpleNamespace(id=1, sees_all_centers=True, work_centers=[])


class BlankPackDeleteTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.db = sessionmaker(bind=self.engine)()
        self.own = Center(code="center-a", name="Центр А")
        self.foreign = Center(code="center-b", name="Центр Б")
        self.db.add_all([self.own, self.foreign, BlankType(code=DRIVER, name="Водительская", is_active=True)])
        self.db.flush()
        self.batch = self._batch(self.own, "41", 1, 10)
        self.db.commit()
        self.operator = SimpleNamespace(id=2, sees_all_centers=False, work_centers=[self.own])

    def tearDown(self):
        self.db.close()
        self.engine.dispose()

    def _batch(self, center, series, number_from, number_to):
        return create_batch(
            self.db, blank_type=DRIVER, series=series, number_from_input=str(number_from),
            number_to_input=str(number_to), received_at=None, comment=None, center_id=center.id, user_id=1,
        )

    def _split(self, ranges, names=None, batch=None):
        parts = split_batch_into_parts(
            self.db, batch_id=(batch or self.batch).id, ranges=ranges, names=names, user_id=1,
        )
        self.db.commit()
        return parts

    def _form(self, number, batch=None):
        return self.db.execute(
            select(BlankForm).where(BlankForm.batch_id == (batch or self.batch).id, BlankForm.number_value == number)
        ).scalar_one()

    def _set_status(self, numbers, status):
        for number in numbers:
            form = self._form(number)
            form.status = status
            if status == BLANK_STATUS_ISSUED:
                form.issued_at = datetime.now(timezone.utc)
        self.db.commit()

    def _next_outside(self):
        form = get_next_free_form(self.db, blank_type=DRIVER, center_id=self.own.id, series="41", outside_parts=True)
        return form.number_value if form else None

    def _take_outside(self):
        number = self._next_outside()
        self._set_status([number], BLANK_STATUS_ISSUED)
        return number

    def _active_parts(self, batch=None):
        batch_id = (batch or self.batch).id
        return list_batch_parts_with_counts(self.db, [batch_id]).get(batch_id, [])

    def _unassigned(self, batch=None):
        batch_id = (batch or self.batch).id
        return [
            (item["number_from"], item["number_to"], item["free_count"])
            for item in list_unassigned_free_ranges(self.db, [batch_id]).get(batch_id, [])
        ]

    def test_deleted_pack_leaves_the_list_and_its_free_numbers_become_numbers_without_pack(self):
        first, second, third = self._split([(1, 3), (4, 6), (7, 10)], names=[None, "Иванова", None])
        self._set_status([4], BLANK_STATUS_ISSUED)
        self._set_status([5], BLANK_STATUS_SPOILED)

        result = delete_batch_part(self.db, part_id=second.id, user_id=7)
        self.db.commit()

        self.assertEqual(
            (result["part_no"], result["name"], result["number_from"], result["number_to"]), (2, "Иванова", 4, 6)
        )
        self.assertEqual((result["free_count"], result["issued_count"]), (1, 1))
        self.assertEqual([item["part_no"] for item in self._active_parts()], [1, 3])
        self.assertEqual(self._unassigned(), [(6, 6, 1)])
        # Выданный и испорченный номера остаются такими же, с прежней ссылкой на пачку.
        self.assertEqual(
            [(self._form(number).status, self._form(number).batch_part_id) for number in (4, 5, 6)],
            [(BLANK_STATUS_ISSUED, second.id), (BLANK_STATUS_SPOILED, second.id), (BLANK_STATUS_FREE, second.id)],
        )
        self.assertIsNotNone(self.db.get(BlankBatchPart, second.id).deleted_at)
        self.assertIsNone(self.db.get(BlankBatchPart, first.id).deleted_at)
        self.assertIsNone(self.db.get(BlankBatchPart, third.id).deleted_at)

    def test_deletion_is_written_to_history(self):
        _first, second = self._split([(1, 5), (6, 10)], names=[None, "Иванова"])
        self._set_status([6, 7], BLANK_STATUS_ISSUED)

        delete_batch_part(self.db, part_id=second.id, user_id=7)
        self.db.commit()

        entry = self.db.execute(select(AuditLog).where(AuditLog.action == "delete")).scalar_one()
        self.assertEqual(
            (entry.entity_type, entry.entity_id, entry.user_id, entry.center_id),
            ("blank_batch_part", second.id, 7, self.own.id),
        )
        self.assertEqual(entry.payload_json, {
            "batch_id": self.batch.id, "part_no": 2, "name": "Иванова", "number_from": 6, "number_to": 10,
            "forms_by_status": {"free": 3, "issued": 2},
        })

    def test_outside_numbers_are_not_skipped_because_of_issued_numbers_of_a_deleted_pack(self):
        # Партия 1–10: пачки 2–4 и 6–8, без пачки 1, 5, 9, 10. Из второй пачки выдали 6 и 7.
        _first, second = self._split([(2, 4), (6, 8)])
        self._set_status([6, 7], BLANK_STATUS_ISSUED)

        delete_batch_part(self.db, part_id=second.id, user_id=1)
        self.db.commit()

        # «Без пачки» начинает с 1, а не с 8: выданные 6 и 7 были в своей пачке.
        self.assertEqual([self._take_outside() for _ in range(5)], [1, 5, 8, 9, 10])
        self.assertIsNone(self._next_outside())

    def test_numbers_of_a_deleted_pack_are_not_skipped_because_of_issued_numbers_without_pack(self):
        # Пачка 1–5 так и не пригодилась, а без пачки уже выдали 8.
        (first,) = self._split([(1, 5)])
        self._set_status([8], BLANK_STATUS_ISSUED)
        self.assertEqual(self._next_outside(), 9)

        delete_batch_part(self.db, part_id=first.id, user_id=1)
        self.db.commit()

        self.assertEqual(self._unassigned(), [(1, 7, 7), (9, 10, 2)])
        self.assertEqual([self._take_outside() for _ in range(3)], [1, 2, 3])

    def test_numbers_of_a_deleted_pack_continue_after_its_last_issued_number(self):
        (first,) = self._split([(1, 5)])
        self._set_status([1, 2], BLANK_STATUS_ISSUED)
        self._set_status([4], BLANK_STATUS_ISSUED)

        delete_batch_part(self.db, part_id=first.id, user_id=1)
        self.db.commit()

        # Номер 3 пропущен ещё в пачке и не предлагается, как и до удаления.
        self.assertEqual(self._next_outside(), 5)

    def test_numbers_of_a_deleted_pack_can_be_picked_by_hand_as_numbers_without_pack(self):
        _first, second = self._split([(1, 5), (6, 10)])
        delete_batch_part(self.db, part_id=second.id, user_id=1)
        self.db.commit()

        form = get_form_by_printed_number(
            self.db, blank_type=DRIVER, center_id=self.own.id, series="41", number_input="8", outside_parts=True,
        )
        self.assertEqual(form.number_value, 8)
        self.assertIsNone(get_form_by_printed_number(
            self.db, blank_type=DRIVER, center_id=self.own.id, series="41", number_input="3", outside_parts=True,
        ))

    def test_print_window_opened_before_deletion_gets_no_number_from_the_deleted_pack(self):
        first, second = self._split([(1, 5), (6, 10)])
        delete_batch_part(self.db, part_id=second.id, user_id=1)
        self.db.commit()

        with self.assertRaises(BlankPartGoneError):
            get_next_free_form(self.db, blank_type=DRIVER, center_id=self.own.id, series="41", batch_part_id=second.id)
        with self.assertRaises(BlankPartGoneError):
            get_form_by_printed_number(
                self.db, blank_type=DRIVER, center_id=self.own.id, series="41", number_input="7",
                batch_part_id=second.id,
            )
        form = get_next_free_form(self.db, blank_type=DRIVER, center_id=self.own.id, series="41", batch_part_id=first.id)
        self.assertEqual(form.number_value, 1)

    def test_api_lookups_answer_409_for_a_deleted_pack(self):
        _first, second = self._split([(1, 5), (6, 10)])
        delete_batch_part(self.db, part_id=second.id, user_id=1)
        self.db.commit()

        calls = [
            lambda: get_next_form(
                blank_type=DRIVER, center_id=self.own.id, series="41", auto_create=False, strict_only=True,
                batch_part_id=second.id, outside_parts=False, db=self.db, current_user=self.operator,
            ),
            lambda: get_exact_form(
                blank_type=DRIVER, center_id=self.own.id, series="41", number="7", strict_only=True,
                batch_part_id=second.id, outside_parts=False, db=self.db, current_user=self.operator,
            ),
        ]
        for call in calls:
            with self.assertRaises(HTTPException) as raised:
                call()
            self.assertEqual(raised.exception.status_code, 409)
            self.assertIn("пачки больше нет", raised.exception.detail)

        taken = get_next_form(
            blank_type=DRIVER, center_id=self.own.id, series="41", auto_create=False, strict_only=True,
            batch_part_id=None, outside_parts=True, db=self.db, current_user=self.operator,
        )
        self.assertEqual(taken.number_value, 6)

    def test_new_pack_takes_numbers_of_a_deleted_pack_and_gets_the_next_number(self):
        first, second = self._split([(1, 5), (6, 10)], names=["Иванова", "Петрова"])
        self._set_status([6, 7], BLANK_STATUS_ISSUED)
        delete_batch_part(self.db, part_id=second.id, user_id=1)
        self.db.commit()

        (third,) = self._split([(6, 10)], names=["Сидорова"])

        self.assertEqual(third.part_no, 3)
        self.assertEqual(
            [(item["part_no"], item["name"], item["free_count"], item["issued_count"]) for item in self._active_parts()],
            [(1, "Иванова", 5, 0), (3, "Сидорова", 3, 2)],
        )
        self.assertEqual({self._form(number).batch_part_id for number in range(6, 11)}, {third.id})
        self.assertEqual(self._unassigned(), [])
        # Новая пачка продолжает после выданных 6 и 7.
        form = get_next_free_form(self.db, blank_type=DRIVER, center_id=self.own.id, series="41", batch_part_id=third.id)
        self.assertEqual(form.number_value, 8)

    def test_new_pack_may_overlap_only_the_deleted_pack(self):
        first, second = self._split([(1, 5), (6, 10)])
        delete_batch_part(self.db, part_id=second.id, user_id=1)
        self.db.commit()

        with self.assertRaises(BlankPartsExistError):
            split_batch_into_parts(self.db, batch_id=self.batch.id, ranges=[(5, 7)], user_id=1)
        self.db.rollback()
        (third,) = self._split([(7, 9)])
        self.assertEqual(self._unassigned(), [(6, 6, 1), (10, 10, 1)])
        self.assertEqual([item["id"] for item in self._active_parts()], [first.id, third.id])

    def test_batch_without_packs_left_can_be_split_evenly_again(self):
        first, second = self._split([(1, 5), (6, 10)])
        for part in (first, second):
            delete_batch_part(self.db, part_id=part.id, user_id=1)
        self.db.commit()

        self.assertEqual(self._active_parts(), [])
        self.assertEqual(self._unassigned(), [(1, 10, 10)])
        parts = split_batch_into_parts(self.db, batch_id=self.batch.id, pack_size=4, user_id=1)
        self.db.commit()

        self.assertEqual([(part.part_no, part.number_from, part.number_to) for part in parts], [
            (3, 1, 4), (4, 5, 8), (5, 9, 10),
        ])
        self.assertEqual(self._unassigned(), [])

    def test_deleted_pack_cannot_be_renamed_or_deleted_again(self):
        _first, second = self._split([(1, 5), (6, 10)])
        delete_batch_part(self.db, part_id=second.id, user_id=1)
        self.db.commit()

        with self.assertRaises(BlankPartNotFoundError):
            rename_batch_part(self.db, part_id=second.id, name="Иванова", user_id=1)
        with self.assertRaises(BlankPartNotFoundError):
            delete_batch_part(self.db, part_id=second.id, user_id=1)
        self.assertEqual(len(self.db.execute(select(AuditLog).where(AuditLog.action == "delete")).all()), 1)

    def test_clearing_free_numbers_removes_a_deleted_pack_with_no_numbers_left(self):
        _first, second = self._split([(1, 5), (6, 10)])
        delete_batch_part(self.db, part_id=second.id, user_id=1)
        self.db.commit()

        clear_free_center_blanks(self.db, center_id=self.own.id, user_id=1)
        self.db.commit()

        self.assertEqual(self.db.query(BlankBatchPart).count(), 0)

    def test_api_delete_returns_the_pack_and_batches_show_its_numbers_without_pack(self):
        _first, second = self._split([(1, 5), (6, 10)], names=[None, "Иванова"])
        self._set_status([6], BLANK_STATUS_ISSUED)

        response = delete_batch_part_endpoint(self.batch.id, second.id, db=self.db, current_user=self.operator)

        self.assertEqual(
            (response.id, response.batch_id, response.part_no, response.name, response.free_count, response.issued_count),
            (second.id, self.batch.id, 2, "Иванова", 4, 1),
        )
        batches = get_batches(blank_type=None, center_id=self.own.id, db=self.db, current_user=self.operator)
        self.assertEqual([part.part_no for part in batches[0].parts], [1])
        self.assertEqual(
            [(item.number_from, item.number_to, item.free_count) for item in batches[0].unassigned_ranges],
            [(7, 10, 4)],
        )
        self.assertEqual(batches[0].unassigned_free_count, 4)
        # Окно разбивки подписывает новую пачку тем номером, который она получит.
        self.assertEqual(batches[0].next_part_no, 3)

    def test_batches_tell_the_number_of_the_next_pack(self):
        fresh = self._batch(self.own, "42", 1, 10)
        self.db.commit()
        first, second = self._split([(1, 5), (6, 10)])
        for part in (first, second):
            delete_batch_part(self.db, part_id=part.id, user_id=1)
        self.db.commit()

        batches = get_batches(blank_type=None, center_id=self.own.id, db=self.db, current_user=self.operator)
        by_id = {batch.id: batch for batch in batches}
        self.assertEqual((by_id[self.batch.id].parts, by_id[self.batch.id].next_part_no), ([], 3))
        self.assertEqual(by_id[fresh.id].next_part_no, 1)
        (third,) = self._split([(1, 10)])
        self.assertEqual(third.part_no, 3)

    def test_api_delete_refuses_pack_of_another_center(self):
        foreign_batch = self._batch(self.foreign, "77", 1, 10)
        self.db.commit()
        (foreign_part,) = self._split([(1, 10)], batch=foreign_batch)

        with self.assertRaises(HTTPException) as raised:
            delete_batch_part_endpoint(foreign_batch.id, foreign_part.id, db=self.db, current_user=self.operator)

        self.assertEqual(raised.exception.status_code, 403)
        self.db.refresh(foreign_part)
        self.assertIsNone(foreign_part.deleted_at)

    def test_api_delete_refuses_pack_of_another_batch_missing_or_deleted_pack(self):
        other_batch = self._batch(self.own, "42", 1, 10)
        self.db.commit()
        first, second = self._split([(1, 5), (6, 10)])
        delete_batch_part(self.db, part_id=second.id, user_id=1)
        self.db.commit()

        for batch_id, part_id in [(other_batch.id, first.id), (self.batch.id, first.id + 100), (self.batch.id, second.id)]:
            with self.subTest(batch_id=batch_id, part_id=part_id), self.assertRaises(HTTPException) as raised:
                delete_batch_part_endpoint(batch_id, part_id, db=self.db, current_user=ADMIN)
            self.assertEqual(raised.exception.status_code, 404)
        self.db.refresh(first)
        self.assertIsNone(first.deleted_at)

    def test_api_rename_refuses_deleted_pack(self):
        _first, second = self._split([(1, 5), (6, 10)])
        delete_batch_part(self.db, part_id=second.id, user_id=1)
        self.db.commit()

        with self.assertRaises(HTTPException) as raised:
            rename_batch_part_endpoint(
                self.batch.id, second.id, BlankBatchPartNameUpdate(name="Иванова"), db=self.db, current_user=ADMIN,
            )
        self.assertEqual(raised.exception.status_code, 404)


class BlankPackDeleteMigrationTests(unittest.TestCase):
    def load_migration(self):
        spec = importlib.util.spec_from_file_location("blank_pack_delete_migration", MIGRATION_PATH)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def _old_tables(self, connection):
        # Пачки и номера в том виде, в каком они были после миграции 20261204_0032.
        connection.execute(text(
            "CREATE TABLE blank_batch_parts (id INTEGER PRIMARY KEY, batch_id INTEGER NOT NULL, "
            "part_no INTEGER NOT NULL, number_from INTEGER NOT NULL, number_to INTEGER NOT NULL, "
            "name VARCHAR(120), created_at TIMESTAMP, updated_at TIMESTAMP)"
        ))
        connection.execute(text(
            "CREATE TABLE blank_forms (id INTEGER PRIMARY KEY, batch_id INTEGER, number_value INTEGER, "
            "batch_part_id INTEGER REFERENCES blank_batch_parts (id))"
        ))
        connection.execute(text(
            "INSERT INTO blank_batch_parts (id, batch_id, part_no, number_from, number_to, name) "
            "VALUES (1, 5, 1, 1, 2, 'Иванова'), (2, 5, 2, 3, 4, NULL)"
        ))
        connection.execute(text(
            "INSERT INTO blank_forms (id, batch_id, number_value, batch_part_id) "
            "VALUES (11, 5, 1, 1), (12, 5, 2, 1), (13, 5, 3, 2), (14, 5, 4, 2), (15, 5, 5, NULL)"
        ))

    def test_existing_packs_stay_as_they_are(self):
        engine = create_engine("sqlite:///:memory:")
        with engine.begin() as connection:
            self._old_tables(connection)
            with Operations.context(MigrationContext.configure(connection)):
                self.load_migration().upgrade()

            self.assertIn("deleted_at", {column["name"] for column in inspect(connection).get_columns("blank_batch_parts")})
            self.assertEqual(
                connection.execute(text("SELECT id, part_no, name, deleted_at FROM blank_batch_parts ORDER BY id")).all(),
                [(1, 1, "Иванова", None), (2, 2, None, None)],
            )
        engine.dispose()

    def test_fresh_database_that_already_has_the_column_is_left_alone(self):
        engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(engine)
        with engine.begin() as connection:
            with Operations.context(MigrationContext.configure(connection)):
                self.load_migration().upgrade()
            self.assertIn("deleted_at", {column["name"] for column in inspect(connection).get_columns("blank_batch_parts")})
        engine.dispose()

    def test_downgrade_leaves_numbers_of_deleted_packs_without_pack(self):
        engine = create_engine("sqlite:///:memory:")
        with engine.begin() as connection:
            self._old_tables(connection)
            with Operations.context(MigrationContext.configure(connection)):
                migration = self.load_migration()
                migration.upgrade()
                connection.execute(text("UPDATE blank_batch_parts SET deleted_at = '2026-12-05 10:00:00' WHERE id = 2"))
                migration.downgrade()

            self.assertNotIn(
                "deleted_at", {column["name"] for column in inspect(connection).get_columns("blank_batch_parts")}
            )
            self.assertEqual(connection.execute(text("SELECT id FROM blank_batch_parts")).scalars().all(), [1])
            self.assertEqual(
                connection.execute(text("SELECT number_value, batch_part_id FROM blank_forms ORDER BY id")).all(),
                [(1, 1), (2, 1), (3, None), (4, None), (5, None)],
            )
        engine.dispose()


if __name__ == "__main__":
    unittest.main()
