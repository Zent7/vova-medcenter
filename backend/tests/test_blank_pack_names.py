"""Пачке бланков можно присвоить название, по которому оператор находит свою пачку.

Название дают при разбивке партии или позже, на вкладке «Пачки»; его можно поменять
и убрать. Номера, остатки и выдача из пачки от названия не зависят. Каждое изменение
названия пишется в историю, а пачку чужого медцентра переименовать нельзя.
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
from pydantic import ValidationError
from sqlalchemy import create_engine, inspect, select, text
from sqlalchemy.orm import sessionmaker


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import app.models  # noqa: E402,F401
from app.api.v1.routes.blanks import (  # noqa: E402
    get_batches,
    rename_batch_part_endpoint,
    split_batch_endpoint,
)
from app.db.base import Base  # noqa: E402
from app.models.audit_log import AuditLog  # noqa: E402
from app.models.blank_form import (  # noqa: E402
    BLANK_BATCH_PART_NAME_MAX_LENGTH,
    BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE,
    BlankBatchPart,
    BlankType,
)
from app.models.center import Center  # noqa: E402
from app.schemas.blank_form import BlankBatchPartNameUpdate, BlankBatchPartSplitRequest  # noqa: E402
from app.services.blank_forms import (  # noqa: E402
    BlankPartNameInvalidError,
    BlankPartNotFoundError,
    create_batch,
    get_next_free_form,
    list_batch_parts_with_counts,
    rename_batch_part,
    split_batch_into_parts,
)


MIGRATION_PATH = (
    Path(__file__).resolve().parents[1] / "migrations" / "versions" / "20261204_0032_add_blank_batch_part_name.py"
)
ADMIN = SimpleNamespace(id=1, sees_all_centers=True, work_centers=[])


class BlankPackNamesTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.db = sessionmaker(bind=self.engine)()
        self.own = Center(code="center-a", name="Центр А")
        self.foreign = Center(code="center-b", name="Центр Б")
        self.db.add_all([self.own, self.foreign])
        self.db.add(BlankType(code=BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE, name="Водительская", is_active=True))
        self.db.flush()
        self.batch = self._batch(self.own, "41")
        self.db.commit()
        self.operator = SimpleNamespace(id=2, sees_all_centers=False, work_centers=[self.own])

    def tearDown(self):
        self.db.close()
        self.engine.dispose()

    def _batch(self, center, series):
        return create_batch(
            self.db,
            blank_type=BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE,
            series=series,
            number_from_input="1",
            number_to_input="30",
            received_at=None,
            comment=None,
            center_id=center.id,
            user_id=1,
        )

    def _split(self, names=None, batch=None):
        batch = batch or self.batch
        parts = split_batch_into_parts(
            self.db,
            batch_id=batch.id,
            ranges=[(1, 10), (11, 20), (21, 30)],
            names=names,
            user_id=1,
        )
        self.db.commit()
        return parts

    def _history(self, action):
        return list(self.db.execute(select(AuditLog).where(AuditLog.action == action).order_by(AuditLog.id)).scalars())

    def test_split_gives_names_to_packs_in_range_order(self):
        parts = self._split(["Иванова", None, "  Кабинет   2 "])

        self.assertEqual([part.name for part in parts], ["Иванова", None, "Кабинет 2"])
        listed = list_batch_parts_with_counts(self.db, [self.batch.id])[self.batch.id]
        self.assertEqual([(item["part_no"], item["name"]) for item in listed], [(1, "Иванова"), (2, None), (3, "Кабинет 2")])
        self.assertEqual(self._history("split_parts")[0].payload_json["names"], ["Иванова", None, "Кабинет 2"])

    def test_packs_split_without_names_stay_unnamed(self):
        parts = split_batch_into_parts(self.db, batch_id=self.batch.id, pack_size=10, user_id=1)
        self.db.commit()

        self.assertEqual([part.name for part in parts], [None, None, None])
        self.assertNotIn("names", self._history("split_parts")[0].payload_json)

    def test_name_is_assigned_changed_and_removed_with_history(self):
        first, _second, _third = self._split()

        for name in ["Петрова", "Сидорова", "   "]:
            rename_batch_part(self.db, part_id=first.id, name=name, user_id=7)
            self.db.commit()

        self.db.refresh(first)
        self.assertIsNone(first.name)
        history = self._history("rename")
        self.assertEqual(
            [(entry.payload_json["old_name"], entry.payload_json["name"]) for entry in history],
            [(None, "Петрова"), ("Петрова", "Сидорова"), ("Сидорова", None)],
        )
        self.assertEqual({(entry.entity_type, entry.entity_id, entry.user_id, entry.center_id) for entry in history}, {
            ("blank_batch_part", first.id, 7, self.own.id),
        })
        self.assertEqual(history[0].payload_json["part_no"], 1)
        self.assertEqual(history[0].payload_json["batch_id"], self.batch.id)

    def test_same_name_again_writes_no_history(self):
        first, second, _third = self._split(["Иванова", None, None])

        rename_batch_part(self.db, part_id=first.id, name=" Иванова ", user_id=1)
        rename_batch_part(self.db, part_id=second.id, name="", user_id=1)

        self.assertEqual(self._history("rename"), [])

    def test_name_becomes_one_line_without_control_characters(self):
        first, *_ = self._split()

        rename_batch_part(self.db, part_id=first.id, name="Иванова\nкаб.\t3\x00", user_id=1)

        self.assertEqual(first.name, "Иванова каб. 3")

    def test_too_long_name_is_refused_and_nothing_changes(self):
        too_long = "Я" * (BLANK_BATCH_PART_NAME_MAX_LENGTH + 1)
        with self.assertRaises(BlankPartNameInvalidError):
            split_batch_into_parts(
                self.db, batch_id=self.batch.id, ranges=[(1, 30)], names=[too_long], user_id=1
            )
        self.assertEqual(self.db.query(BlankBatchPart).count(), 0)

        first, *_ = self._split(["Иванова", None, None])
        with self.assertRaises(BlankPartNameInvalidError):
            rename_batch_part(self.db, part_id=first.id, name=too_long, user_id=1)
        self.assertEqual(first.name, "Иванова")

        longest = "Я" * BLANK_BATCH_PART_NAME_MAX_LENGTH
        rename_batch_part(self.db, part_id=first.id, name=longest, user_id=1)
        self.assertEqual(first.name, longest)

    def test_every_pack_needs_its_own_name_entry(self):
        with self.assertRaises(BlankPartNameInvalidError):
            split_batch_into_parts(
                self.db, batch_id=self.batch.id, ranges=[(1, 10), (11, 30)], names=["Иванова"], user_id=1
            )
        self.assertEqual(self.db.query(BlankBatchPart).count(), 0)

    def test_missing_pack_or_pack_of_deleted_batch_cannot_be_renamed(self):
        first, *_ = self._split()

        with self.assertRaises(BlankPartNotFoundError):
            rename_batch_part(self.db, part_id=first.id + 100, name="Иванова", user_id=1)

        self.batch.deleted_at = datetime.now(timezone.utc)
        self.db.commit()
        with self.assertRaises(BlankPartNotFoundError):
            rename_batch_part(self.db, part_id=first.id, name="Иванова", user_id=1)

    def test_name_does_not_change_which_numbers_the_pack_gives(self):
        _first, second, _third = self._split()

        rename_batch_part(self.db, part_id=second.id, name="Иванова", user_id=1)
        self.db.commit()

        form = get_next_free_form(self.db, blank_type=BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE, batch_part_id=second.id)
        self.assertEqual(form.number_value, 11)
        self.assertEqual(form.batch_part_id, second.id)

    def test_api_split_passes_names_and_returns_them(self):
        payload = BlankBatchPartSplitRequest(parts=[
            {"number_from": 1, "number_to": 10, "name": "Иванова"},
            {"number_from": 11, "number_to": 30},
        ])

        response = split_batch_endpoint(self.batch.id, payload, db=self.db, current_user=self.operator)

        self.assertEqual([(part.part_no, part.name, part.free_count) for part in response], [
            (1, "Иванова", 10), (2, None, 20),
        ])

    def test_api_split_refuses_too_long_name_with_400(self):
        payload = BlankBatchPartSplitRequest(parts=[
            {"number_from": 1, "number_to": 30, "name": "Я" * (BLANK_BATCH_PART_NAME_MAX_LENGTH + 1)},
        ])

        with self.assertRaises(HTTPException) as raised:
            split_batch_endpoint(self.batch.id, payload, db=self.db, current_user=self.operator)

        self.assertEqual(raised.exception.status_code, 400)
        self.assertIn("Название пачки", raised.exception.detail)
        self.assertEqual(self.db.query(BlankBatchPart).count(), 0)

    def test_api_rename_returns_pack_with_its_counts(self):
        _first, second, _third = self._split()

        response = rename_batch_part_endpoint(
            self.batch.id, second.id, BlankBatchPartNameUpdate(name=" Иванова "), db=self.db, current_user=self.operator
        )

        self.assertEqual((response.id, response.part_no, response.name), (second.id, 2, "Иванова"))
        self.assertEqual((response.number_from, response.number_to, response.free_count), (11, 20, 10))
        batches = get_batches(blank_type=None, center_id=self.own.id, db=self.db, current_user=self.operator)
        self.assertEqual([part.name for part in batches[0].parts], [None, "Иванова", None])

    def test_api_rename_with_empty_name_removes_it(self):
        first, *_ = self._split(["Иванова", None, None])

        response = rename_batch_part_endpoint(
            self.batch.id, first.id, BlankBatchPartNameUpdate(name=""), db=self.db, current_user=ADMIN
        )

        self.assertIsNone(response.name)

    def test_api_rename_refuses_pack_of_another_center(self):
        foreign_batch = self._batch(self.foreign, "77")
        self.db.commit()
        foreign_part, *_ = self._split(batch=foreign_batch)

        with self.assertRaises(HTTPException) as raised:
            rename_batch_part_endpoint(
                foreign_batch.id, foreign_part.id, BlankBatchPartNameUpdate(name="Иванова"),
                db=self.db, current_user=self.operator,
            )

        self.assertEqual(raised.exception.status_code, 403)
        self.db.refresh(foreign_part)
        self.assertIsNone(foreign_part.name)

    def test_api_rename_refuses_pack_of_another_batch_or_missing_pack(self):
        other_batch = self._batch(self.own, "42")
        self.db.commit()
        first, *_ = self._split()

        for batch_id, part_id in [(other_batch.id, first.id), (self.batch.id, first.id + 100)]:
            with self.subTest(batch_id=batch_id, part_id=part_id), self.assertRaises(HTTPException) as raised:
                rename_batch_part_endpoint(
                    batch_id, part_id, BlankBatchPartNameUpdate(name="Иванова"), db=self.db, current_user=ADMIN
                )
            self.assertEqual(raised.exception.status_code, 404)
        self.db.refresh(first)
        self.assertIsNone(first.name)

    def test_api_rename_refuses_too_long_name_with_400(self):
        first, *_ = self._split(["Иванова", None, None])

        with self.assertRaises(HTTPException) as raised:
            rename_batch_part_endpoint(
                self.batch.id, first.id, BlankBatchPartNameUpdate(name="Я" * (BLANK_BATCH_PART_NAME_MAX_LENGTH + 1)),
                db=self.db, current_user=ADMIN,
            )

        self.assertEqual(raised.exception.status_code, 400)
        self.db.refresh(first)
        self.assertEqual(first.name, "Иванова")

    def test_name_update_request_needs_the_name_field_as_text_or_null(self):
        self.assertIsNone(BlankBatchPartNameUpdate(name=None).name)
        self.assertEqual(BlankBatchPartNameUpdate(name="Иванова").name, "Иванова")
        for payload in [{}, {"name": 5}]:
            with self.subTest(payload=payload), self.assertRaises(ValidationError):
                BlankBatchPartNameUpdate(**payload)


class BlankPackNameMigrationTests(unittest.TestCase):
    def load_migration(self):
        spec = importlib.util.spec_from_file_location("blank_pack_name_migration", MIGRATION_PATH)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def test_existing_packs_get_an_empty_name_column(self):
        engine = create_engine("sqlite:///:memory:")
        with engine.begin() as connection:
            # Пачки в том виде, в каком их создала миграция 20261027_0025.
            connection.execute(text(
                "CREATE TABLE blank_batch_parts (id INTEGER PRIMARY KEY, batch_id INTEGER NOT NULL, "
                "part_no INTEGER NOT NULL, number_from INTEGER NOT NULL, number_to INTEGER NOT NULL, "
                "created_at TIMESTAMP, updated_at TIMESTAMP)"
            ))
            connection.execute(text(
                "INSERT INTO blank_batch_parts (id, batch_id, part_no, number_from, number_to) VALUES (1, 5, 1, 1, 500)"
            ))

            with Operations.context(MigrationContext.configure(connection)):
                self.load_migration().upgrade()

            self.assertIn("name", {column["name"] for column in inspect(connection).get_columns("blank_batch_parts")})
            self.assertEqual(
                connection.execute(text("SELECT part_no, number_from, number_to, name FROM blank_batch_parts")).all(),
                [(1, 1, 500, None)],
            )
        engine.dispose()

    def test_fresh_database_that_already_has_the_column_is_left_alone(self):
        engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(engine)
        with engine.begin() as connection:
            with Operations.context(MigrationContext.configure(connection)):
                self.load_migration().upgrade()
            self.assertIn("name", {column["name"] for column in inspect(connection).get_columns("blank_batch_parts")})
        engine.dispose()


if __name__ == "__main__":
    unittest.main()
