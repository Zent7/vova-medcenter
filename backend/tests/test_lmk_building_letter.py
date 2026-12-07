"""В шаблонах ЛМК корпус в адресе печатается буквой «к.», а не словом «корпус»."""

from datetime import date
from types import SimpleNamespace

import pytest

from app.services import document_generator as generator


@pytest.mark.parametrize(
    ("address", "expected"),
    [
        ("ул. Ленина, д. 5, корпус 2, кв. 7", "ул. Ленина, д. 5, к. 2, кв. 7"),
        ("СПб, Пр-Кт Героев, 24 корп.2 кв.313", "СПб, Пр-Кт Героев, 24 к.2 кв.313"),
        ("ул. Мира, д. 3, Корп. 1", "ул. Мира, д. 3, к. 1"),
        ("Ул. Строителей, 10 корп.- кв.-", "Ул. Строителей, 10 к.- кв.-"),
        # Слово внутри названия улицы и запись «10к2» не трогаем.
        ("ул. Корпусная, д. 3", "ул. Корпусная, д. 3"),
        ("ул. Мира, 10к2", "ул. Мира, 10к2"),
        ("", ""),
    ],
)
def test_lmk_address_uses_letter_for_building(address, expected):
    assert generator._lmk_address(address) == expected


def _template(file_name: str):
    return SimpleNamespace(file_name=file_name, file_path=f"Templates/{file_name}")


@pytest.mark.parametrize("file_name", ["ЛМК_шаблон_2.docx", "ЛМК_справка_шаблон.docx", "ЛМК.xls"])
def test_lmk_templates_get_short_building(file_name):
    context = {
        "AddressCalc": "ул. Ленина, д. 5, корпус 2, кв. 7",
        "AddressEndCalc": "ул. Ленина, д. 5, корпус 2, кв. 7",
    }
    assert generator._lmk_context_overrides(_template(file_name), context) == {
        "AddressCalc": "ул. Ленина, д. 5, к. 2, кв. 7",
        "AddressEndCalc": "ул. Ленина, д. 5, к. 2, кв. 7",
    }


def test_other_templates_keep_building_word():
    context = {"AddressCalc": "ул. Ленина, д. 5, корпус 2"}
    assert generator._lmk_context_overrides(_template("Договор_шаблон_2.docx"), context) == {}


def test_lmk_xls_sheet_prints_short_building(monkeypatch):
    written = {}
    monkeypatch.setattr(
        generator,
        "_write_xls_pairs",
        lambda target, source, pairs: written.update(dict(pairs)),
    )
    context = {
        "LastName": "Иванов",
        "AddressCalc": "г. Казань, ул. Ленина, д. 5, корпус 2, кв. 7",
        "CityCalc": "Казань",
    }
    client = SimpleNamespace(last_name="Иванов", birth_date=date(1990, 1, 2))
    generator._fill_new_lmk_xls_sheet(None, None, context, client)
    assert written[(21, 1)] == "ул. Ленина, д. 5, к. 2, кв. 7"
