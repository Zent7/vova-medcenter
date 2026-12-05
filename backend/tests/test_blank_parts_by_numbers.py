"""Пачки по произвольным номерам: из партии 1–10 пачки 2–4 и 6–8, без пачки 1, 5, 9, 10."""

from pathlib import Path
import sys
import unittest
from types import SimpleNamespace

from fastapi import HTTPException
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import app.models  # noqa: E402,F401
from app.api.v1.routes import blanks as blanks_routes  # noqa: E402
from app.db.base import Base  # noqa: E402
from app.models.audit_log import AuditLog  # noqa: E402
from app.models.blank_form import (  # noqa: E402
    BLANK_STATUS_FREE,
    BLANK_STATUS_ISSUED,
    BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE,
    BlankBatch,
    BlankBatchPart,
    BlankForm,
    BlankType,
)
from app.models.center import Center  # noqa: E402
from app.schemas.blank_form import BlankBatchPartSplitRequest  # noqa: E402
from app.services.blank_forms import (  # noqa: E402
    AUTO_NUMBER_BATCH_COMMENT,
    BlankPartsExistError,
    BlankRangeInvalidError,
    clear_center_blank_range,
    create_batch,
    get_form_by_printed_number,
    get_next_free_form,
    list_batch_parts_with_counts,
    list_unassigned_free_ranges,
    resolve_clear_range,
    split_batch_into_parts,
)


DRIVER = BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE
ADMIN = SimpleNamespace(id=1, sees_all_centers=True, work_centers=[])


class BlankPartsByNumbersTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.db = sessionmaker(bind=self.engine)()
        self.center = Center(code="numbers-center", name="Медцентр")
        self.db.add_all([self.center, BlankType(code=DRIVER, name="Водительская", is_active=True)])
        self.db.flush()
        self.batch = self._batch(1, 10)
        self.db.commit()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()

    def _batch(self, number_from, number_to, series="АБ"):
        return create_batch(
            self.db, blank_type=DRIVER, series=series, number_from_input=number_from, number_to_input=number_to,
            received_at=None, comment=None, center_id=self.center.id, user_id=1,
        )

    def _split(self, *ranges, batch=None):
        parts = split_batch_into_parts(self.db, batch_id=(batch or self.batch).id, ranges=list(ranges), user_id=1)
        self.db.commit()
        return parts

    def _form(self, number, batch=None):
        return self.db.execute(
            select(BlankForm).where(BlankForm.batch_id == (batch or self.batch).id, BlankForm.number_value == number)
        ).scalar_one()

    def _unassigned(self, batch=None):
        batch_id = (batch or self.batch).id
        return [
            (item["number_from"], item["number_to"], item["free_count"])
            for item in list_unassigned_free_ranges(self.db, [batch_id]).get(batch_id, [])
        ]

    def _next(self, **kwargs):
        form = get_next_free_form(self.db, blank_type=DRIVER, center_id=self.center.id, series="АБ", **kwargs)
        return form.number_value if form else None

    def _next_endpoint(self, **kwargs):
        params = dict(
            blank_type=DRIVER, center_id=self.center.id, series="АБ", auto_create=False, strict_only=True,
            batch_part_id=None, outside_parts=False,
        )
        params.update(kwargs)
        return blanks_routes.get_next_form(**params, db=self.db, current_user=ADMIN)

    def test_packs_2_4_and_6_8_leave_1_5_9_10_free_without_a_pack(self):
        first, second = self._split((2, 4), (6, 8))

        self.assertEqual([(part.part_no, part.number_from, part.number_to) for part in (first, second)], [(1, 2, 4), (2, 6, 8)])
        packs = {
            number: self._form(number).batch_part_id for number in range(1, 11)
        }
        self.assertEqual([number for number, part_id in packs.items() if part_id == first.id], [2, 3, 4])
        self.assertEqual([number for number, part_id in packs.items() if part_id == second.id], [6, 7, 8])
        self.assertEqual([number for number, part_id in packs.items() if part_id is None], [1, 5, 9, 10])
        self.assertTrue(all(self._form(number).status == BLANK_STATUS_FREE for number in range(1, 11)))
        self.assertEqual(self._unassigned(), [(1, 1, 1), (5, 5, 1), (9, 10, 2)])
        counts = list_batch_parts_with_counts(self.db, [self.batch.id])[self.batch.id]
        self.assertEqual([(item["part_no"], item["free_count"]) for item in counts], [(1, 3), (2, 3)])
        entry = self.db.execute(select(AuditLog).where(AuditLog.action == "split_parts")).scalar_one()
        self.assertEqual(entry.payload_json["ranges"], [{"number_from": 2, "number_to": 4}, {"number_from": 6, "number_to": 8}])

    def test_each_operator_takes_numbers_only_from_their_pack_or_from_numbers_without_a_pack(self):
        first, second = self._split((2, 4), (6, 8))

        self.assertEqual(self._next(batch_part_id=first.id), 2)
        self.assertEqual(self._next(batch_part_id=second.id), 6)
        self.assertEqual(self._next(outside_parts=True), 1)
        self._form(1).status = BLANK_STATUS_ISSUED
        self.db.commit()
        self.assertEqual(self._next(outside_parts=True), 5)
        self.assertEqual(self._next(batch_part_id=first.id), 2)
        for number in (5, 9, 10):
            self._form(number).status = BLANK_STATUS_ISSUED
        self.db.commit()
        self.assertIsNone(self._next(outside_parts=True))
        self.assertEqual(self._unassigned(), [])

    def test_numbers_issued_from_a_pack_do_not_hide_lower_numbers_without_a_pack(self):
        # Выдача 6 из пачки 6–8 прятала от «Без пачки» свободные 1 и 5: сравнение
        # с пачкой у номера без пачки давало в SQL NULL, и номер отбрасывался.
        _first, second = self._split((2, 4), (6, 8))
        self._form(6).status = BLANK_STATUS_ISSUED
        self.db.commit()

        self.assertEqual(self._next(outside_parts=True), 1)
        self.assertEqual(self._next(batch_part_id=second.id), 7)
        self.assertEqual(self._next_endpoint(outside_parts=True).number_value, 1)
        self.assertEqual(self._next(), 1)

    def test_a_number_typed_by_hand_without_a_pack_must_lie_outside_every_pack(self):
        self._split((2, 4), (6, 8))
        kwargs = dict(blank_type=DRIVER, center_id=self.center.id, series="АБ", outside_parts=True)
        self.assertIsNone(get_form_by_printed_number(self.db, number_input="000006", **kwargs))
        self.assertEqual(get_form_by_printed_number(self.db, number_input="000005", **kwargs).id, self._form(5).id)

    def test_more_packs_can_be_made_later_from_numbers_without_a_pack(self):
        self._split((2, 4), (6, 8))
        (third,) = self._split((9, 10))

        self.assertEqual((third.part_no, third.number_from, third.number_to), (3, 9, 10))
        self.assertEqual([self._form(number).batch_part_id for number in (9, 10)], [third.id, third.id])
        self.assertEqual(self._unassigned(), [(1, 1, 1), (5, 5, 1)])

    def test_a_new_pack_cannot_take_numbers_of_an_existing_pack(self):
        first, _second = self._split((2, 4), (6, 8))

        with self.assertRaises(BlankPartsExistError) as raised:
            split_batch_into_parts(self.db, batch_id=self.batch.id, ranges=[(9, 10), (3, 5)], user_id=1)
        self.db.rollback()
        self.assertIn("АБ000003–АБ000004 уже в пачке 1", str(raised.exception))
        self.assertEqual(self.db.query(BlankBatchPart).count(), 2)
        self.assertEqual([self._form(number).batch_part_id for number in (3, 5, 9, 10)], [first.id, None, None, None])
        with self.assertRaises(BlankPartsExistError):
            split_batch_into_parts(self.db, batch_id=self.batch.id, pack_size=5, user_id=1)

    def test_new_packs_must_not_overlap_each_other_whatever_their_order(self):
        with self.assertRaises(BlankRangeInvalidError) as raised:
            split_batch_into_parts(self.db, batch_id=self.batch.id, ranges=[(6, 8), (2, 6)], user_id=1)
        self.assertIn("пересекаться", str(raised.exception))
        self.assertEqual(self.db.query(BlankBatchPart).count(), 0)

    def test_packs_keep_the_order_in_which_they_were_entered(self):
        later, earlier = self._split((6, 8), (2, 4))
        self.assertEqual((later.part_no, earlier.part_no), (1, 2))
        self.assertEqual(self._form(7).batch_part_id, later.id)
        self.assertEqual(self._form(3).batch_part_id, earlier.id)

    def test_numbers_without_a_pack_include_other_batches_of_the_series_but_not_auto_numbers(self):
        first, _second = self._split((1, 4), (5, 10))
        unsplit = self._batch(11, 12)
        auto_batch = BlankBatch(
            center_id=self.center.id, blank_type=DRIVER, series="АБ", number_from=7, number_to=7,
            number_width=6, quantity=1, comment=AUTO_NUMBER_BATCH_COMMENT,
        )
        self.db.add(auto_batch)
        self.db.flush()
        self.db.add(BlankForm(
            batch_id=auto_batch.id, center_id=None, blank_type=DRIVER, series="АБ",
            number_value=7, full_number="АБ000007", status=BLANK_STATUS_FREE,
        ))
        self.db.commit()

        self.assertEqual(self._next(outside_parts=True), 11)
        self.assertEqual(self._unassigned(unsplit), [(11, 12, 2)])
        self.assertEqual(self._next(batch_part_id=first.id), 1)

    def test_batches_list_shows_free_numbers_without_a_pack(self):
        self._split((2, 4), (6, 8))
        self._form(9).status = BLANK_STATUS_ISSUED
        self.db.commit()

        (batch,) = blanks_routes.get_batches(blank_type=DRIVER, center_id=self.center.id, db=self.db, current_user=ADMIN)
        self.assertEqual([(part.number_from, part.number_to) for part in batch.parts], [(2, 4), (6, 8)])
        self.assertEqual(
            [(item.number_from, item.number_to, item.free_count) for item in batch.unassigned_ranges],
            [(1, 1, 1), (5, 5, 1), (10, 10, 1)],
        )
        self.assertEqual(batch.unassigned_free_count, 3)
        self.assertEqual(batch.free_count, 9)

    def test_api_splits_by_numbers_and_reports_a_clash_with_an_existing_pack(self):
        payload = BlankBatchPartSplitRequest(parts=[{"number_from": 2, "number_to": 4}, {"number_from": 6, "number_to": 8}])
        response = blanks_routes.split_batch_endpoint(self.batch.id, payload, db=self.db, current_user=ADMIN)
        self.assertEqual([(part.part_no, part.number_from, part.number_to, part.free_count) for part in response], [
            (1, 2, 4, 3), (2, 6, 8, 3),
        ])
        clash = BlankBatchPartSplitRequest(parts=[{"number_from": 8, "number_to": 10}])
        with self.assertRaises(HTTPException) as raised:
            blanks_routes.split_batch_endpoint(self.batch.id, clash, db=self.db, current_user=ADMIN)
        self.assertEqual(raised.exception.status_code, 409)
        self.assertIn("уже в пачке 2", raised.exception.detail)

    def test_new_packs_keep_their_names_and_continue_the_numbering(self):
        first, second = split_batch_into_parts(
            self.db, batch_id=self.batch.id, ranges=[(2, 4), (6, 8)], names=["Иванова", " "], user_id=1,
        )
        self.db.commit()
        payload = BlankBatchPartSplitRequest(parts=[{"number_from": 9, "number_to": 10, "name": "Петрова"}])
        response = blanks_routes.split_batch_endpoint(self.batch.id, payload, db=self.db, current_user=ADMIN)
        third = next(part for part in response if part.part_no == 3)

        self.assertEqual([(first.part_no, first.name), (second.part_no, second.name)], [(1, "Иванова"), (2, None)])
        self.assertEqual((third.part_no, third.name, third.number_from, third.number_to, third.free_count), (3, "Петрова", 9, 10, 2))
        counts = list_batch_parts_with_counts(self.db, [self.batch.id])[self.batch.id]
        self.assertEqual(
            sorted((item["part_no"], item["name"], item["number_from"], item["number_to"]) for item in counts),
            [(1, "Иванова", 2, 4), (2, None, 6, 8), (3, "Петрова", 9, 10)],
        )
        self.assertEqual(self._unassigned(), [(1, 1, 1), (5, 5, 1)])

    def test_a_pack_cannot_consist_only_of_numbers_removed_by_clearing(self):
        self._split((6, 8))
        clear_range = resolve_clear_range(
            self.db, center_id=self.center.id, blank_type=DRIVER, series="АБ", number_from="2", number_to="4",
        )
        clear_center_blank_range(self.db, center_id=self.center.id, clear_range=clear_range, only_free=True, user_id=1)
        self.db.commit()
        self.assertEqual(self._unassigned(), [(1, 1, 1), (5, 5, 1), (9, 10, 2)])

        with self.assertRaises(BlankRangeInvalidError) as raised:
            split_batch_into_parts(self.db, batch_id=self.batch.id, ranges=[(9, 10), (2, 4)], user_id=1)
        self.db.rollback()
        self.assertIn("Номеров АБ000002–АБ000004 в партии больше нет", str(raised.exception))
        self.assertEqual(self.db.query(BlankBatchPart).count(), 1)
        self.assertEqual([self._form(number).batch_part_id for number in (9, 10)], [None, None])
        with self.assertRaises(BlankRangeInvalidError) as raised:
            split_batch_into_parts(self.db, batch_id=self.batch.id, ranges=[(3, 3)], user_id=1)
        self.db.rollback()
        self.assertIn("Номера АБ000003 в партии больше нет: его удалили", str(raised.exception))

        # Пачка через удалённые номера берёт оставшиеся: 1 и 5.
        (pack,) = self._split((1, 5))
        self.assertEqual(pack.part_no, 2)
        self.assertEqual([self._form(number).batch_part_id for number in (1, 5)], [pack.id, pack.id])
        self.assertEqual(self._unassigned(), [(9, 10, 2)])

    def test_next_number_endpoint_without_a_pack(self):
        first, _second = self._split((2, 4), (6, 8))

        self.assertEqual(self._next_endpoint(outside_parts=True).number_value, 1)
        for kwargs in (dict(outside_parts=True, batch_part_id=first.id), dict(outside_parts=True, auto_create=True, strict_only=False)):
            with self.subTest(kwargs=kwargs), self.assertRaises(HTTPException) as raised:
                self._next_endpoint(**kwargs)
            self.assertEqual(raised.exception.status_code, 400)
        for number in (1, 5, 9, 10):
            self._form(number).status = BLANK_STATUS_ISSUED
        self.db.commit()
        with self.assertRaises(HTTPException) as raised:
            self._next_endpoint(outside_parts=True)
        self.assertEqual(raised.exception.status_code, 404)
        self.assertIn("без пачки", raised.exception.detail)
        self.assertEqual(self._next_endpoint(batch_part_id=first.id).number_value, 2)


if __name__ == "__main__":
    unittest.main()
