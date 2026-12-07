import unittest

from app.services.document_context import _address_with_district_word


class AddressDistrictWordTests(unittest.TestCase):
    """В договоре адрес печатается строкой: у района должно стоять слово «район»."""

    def test_district_without_word_gets_it(self):
        address = "Россия, Санкт-Петербург, Московский, Санкт-Петербург, пр. Юрия Гагарина, д. 28, корп. 1, кв. лит. А"
        self.assertEqual(
            _address_with_district_word(address),
            "Россия, Санкт-Петербург, Московский район, Санкт-Петербург, пр. Юрия Гагарина, д. 28, корп. 1, кв. лит. А",
        )

    def test_short_address_with_district(self):
        address = "Россия, Ленинградская область, Всеволожский, Мурино, ул. Центральная, д. 10"
        self.assertEqual(
            _address_with_district_word(address),
            "Россия, Ленинградская область, Всеволожский район, Мурино, ул. Центральная, д. 10",
        )

    def test_district_already_named_is_kept(self):
        for address in (
            "Россия, Ленинградская область, Всеволожский район, Мурино, ул. Центральная, д. 10",
            "Россия, Ленинградская область, Всеволожский р-н, Мурино, ул. Центральная, д. 10",
            "Россия, Санкт-Петербург, Санкт-Петербург, пр. Невский, д. 10, кв. 5",
            "Россия, Ленинградская обл., г. Гатчина, мкр. Северный, д. 4",
        ):
            with self.subTest(address):
                self.assertEqual(_address_with_district_word(address), address)

    def test_address_without_street_is_kept(self):
        address = "Россия, Москва, Зеленоград"
        self.assertEqual(_address_with_district_word(address), address)


if __name__ == "__main__":
    unittest.main()
