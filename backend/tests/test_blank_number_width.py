"""Номер бланка в базе — ровно тот, что ввёл оператор, без добавленных нулей.

В декабре 2026 года партия серии 6863 с номерами 8501–8508 легла в базу как
6863008501–6863008508: программа считала, что номер не короче 6 цифр.
"""

from pathlib import Path
import sys
import unittest

from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import app.models  # noqa: E402,F401
from app.db.base import Base  # noqa: E402
from app.models.blank_form import BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE, BlankForm, BlankType  # noqa: E402
from app.models.center import Center  # noqa: E402
from app.services.blank_forms import create_batch, get_form_by_printed_number  # noqa: E402


DRIVER = BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE


class BlankNumberWidthTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.db = sessionmaker(bind=self.engine)()
        self.center = Center(code="width-center", name="Медцентр")
        self.db.add_all([self.center, BlankType(code=DRIVER, name="Водительская")])
        self.db.flush()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()

    def _numbers(self, series, number_from, number_to):
        batch = create_batch(
            self.db, blank_type=DRIVER, series=series, number_from_input=number_from,
            number_to_input=number_to, received_at=None, comment=None,
            center_id=self.center.id, user_id=None,
        )
        forms = self.db.execute(
            select(BlankForm).where(BlankForm.batch_id == batch.id).order_by(BlankForm.number_value)
        ).scalars()
        return batch, [form.full_number for form in forms]

    def test_number_with_series_gets_no_zeros(self):
        batch, numbers = self._numbers("6863", "8501", "8508")
        self.assertEqual(batch.number_width, 4)
        self.assertEqual(numbers[0], "68638501")
        self.assertEqual(numbers[-1], "68638508")

    def test_long_series_and_short_number(self):
        _batch, numbers = self._numbers("4042633", "5620", "5620")
        self.assertEqual(numbers, ["40426335620"])

    def test_zeros_typed_by_operator_are_kept(self):
        batch, numbers = self._numbers(None, "000001", "000003")
        self.assertEqual(batch.number_width, 6)
        self.assertEqual(numbers, ["000001", "000002", "000003"])

    def test_range_crossing_a_digit_is_not_padded(self):
        _batch, numbers = self._numbers("77", "98", "101")
        self.assertEqual(numbers, ["7798", "7799", "77100", "77101"])

    def test_typed_number_finds_the_blank(self):
        self._numbers("6863", "8501", "8508")
        form = get_form_by_printed_number(
            self.db, blank_type=DRIVER, center_id=self.center.id, series="6863", number_input="8505",
        )
        self.assertEqual(form.full_number, "68638505")


if __name__ == "__main__":
    unittest.main()
