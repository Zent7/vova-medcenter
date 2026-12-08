from __future__ import annotations

import os
import sys
import unittest
from decimal import Decimal
from pathlib import Path

from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session


os.environ.setdefault("ALLOW_SQLITE", "true")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import app.models  # noqa: E402,F401
from app.db.base import Base  # noqa: E402
from app.models.service import Service  # noqa: E402
from app.services.seed import _ensure_service_catalog  # noqa: E402


class ServicePriceKeptOnRestartTests(unittest.TestCase):
    """Цену, введённую на странице «Услуги», перезапуск бэкенда не трогает."""

    def setUp(self) -> None:
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.db = Session(self.engine)
        _ensure_service_catalog(self.db)

    def tearDown(self) -> None:
        self.db.close()
        self.engine.dispose()

    def _service(self, legacy_id: int) -> Service:
        return self.db.scalar(select(Service).where(Service.legacy_source_id == legacy_id))

    def test_new_service_gets_catalog_price(self) -> None:
        self.assertEqual(self._service(29).price, Decimal("3500.00"))
        self.assertEqual(self._service(8).price, Decimal("4000.00"))

    def test_edited_price_survives_restart(self) -> None:
        service = self._service(29)
        service.price = Decimal("4000.00")
        self.db.commit()

        _ensure_service_catalog(self.db)

        self.db.refresh(service)
        self.assertEqual(service.price, Decimal("4000.00"))


if __name__ == "__main__":
    unittest.main()
