from __future__ import annotations

import calendar
from datetime import date, datetime
import re
from typing import Any

from app.models.client import Client
from app.models.encounter import Encounter


MONTH_NAMES = {
    1: "января",
    2: "февраля",
    3: "марта",
    4: "апреля",
    5: "мая",
    6: "июня",
    7: "июля",
    8: "августа",
    9: "сентября",
    10: "октября",
    11: "ноября",
    12: "декабря",
}

MONTH_NAMES_EN = {
    1: "January",
    2: "February",
    3: "March",
    4: "April",
    5: "May",
    6: "June",
    7: "July",
    8: "August",
    9: "September",
    10: "October",
    11: "November",
    12: "December",
}


def _text(value: Any) -> str:
    if value is None:
        return ""
    return str(value).strip()


def _date(value: date | None) -> str:
    return value.strftime("%d.%m.%y") if value else ""


def _add_calendar_months(value: date, months: int) -> date:
    month_index = value.month - 1 + months
    target_year = value.year + month_index // 12
    target_month = month_index % 12 + 1
    target_day = min(value.day, calendar.monthrange(target_year, target_month)[1])
    return date(target_year, target_month, target_day)


def _date_parts(value: date | None) -> tuple[str, str, str, str]:
    if value is None:
        return "", "", "", ""
    return value.strftime("%d"), value.strftime("%m"), str(value.year), MONTH_NAMES.get(value.month, "")


def _date_english(value: date | None) -> str:
    if value is None:
        return ""
    return f"{value.year}, {MONTH_NAMES_EN.get(value.month, '')}, {value.day:02d}"


def _age_on_date(birth_date: date | None, reference_date: date | None) -> str:
    if birth_date is None or reference_date is None:
        return ""
    age = reference_date.year - birth_date.year
    if (reference_date.month, reference_date.day) < (birth_date.month, birth_date.day):
        age -= 1
    return str(max(age, 0))


def _first_legacy_value(client: Client, *keys: str) -> str:
    payload = client.legacy_payload_json or {}
    lowered = {str(key).lower(): value for key, value in payload.items()}
    for key in keys:
        value = payload.get(key)
        if value in (None, ""):
            value = lowered.get(key.lower())
        if value not in (None, ""):
            return _text(value)
    return ""


# Типы улиц, которые разбор адреса узнаёт по приставке или по слову. Тот же список
# держит parseClientAddressSuggestion в client-modal.js: карточка клиента и печать
# должны разбирать одну и ту же строку одинаково.
STREET_TYPE_PATTERN = (
    r"ул\.|улица|пр\.|пр-?кт|пр-т|просп\.?|проспект|пр-д|проезд|пер\.|переулок|"
    r"наб\.|набережная|ш\.|шоссе|б-р|бул\.?|бульвар|пл\.|площадь|аллея|линия|тракт|мкр\.?|микрорайон"
)

_ADDRESS_MARKERS = {
    "subject": re.compile(
        r"обл\.?|область|край|респ\.?|республика|автоном|ао\b|округ|санкт-петербург|спб|москва|севастополь",
        re.IGNORECASE,
    ),
    # «микрорайон» — тип улицы, а не район.
    "district": re.compile(r"(?<!микро)район|р-н", re.IGNORECASE),
    "city": re.compile(r"(^|\s)(г\.|гор\.|город)\s*|санкт-петербург|спб|москва|севастополь", re.IGNORECASE),
    "street": re.compile(rf"(^|\s)({STREET_TYPE_PATTERN})\s*", re.IGNORECASE),
    "house": re.compile(r"(^|\s)(д\.|дом)\s*", re.IGNORECASE),
    "body": re.compile(r"(^|\s)(корпус|корп\.?|к\.)\s*", re.IGNORECASE),
    "apartment": re.compile(r"(^|\s)(кв\.|квартира)\s*", re.IGNORECASE),
}
# Населённый пункт с приставкой: отличает город от района и региона без слов «район» и «область».
_LOCALITY_PREFIX = re.compile(
    r"(^|\s)(г\.|гор\.|город|гп\.|пгт|пос\.|посёлок|поселок|село|дер\.|деревня)\s*",
    re.IGNORECASE,
)
_FEDERAL_CITY = re.compile(r"санкт-петербург|спб|москва|севастополь", re.IGNORECASE)
# Номер дома, корпуса или квартиры без приставки: 10, 10А, 5/2, 12-14, 10к2.
_ADDRESS_NUMBER = re.compile(r"\d+[\w/\-]{0,4}")


def _address_part_kind(part: str) -> str | None:
    return next(
        (kind for kind in ("street", "house", "body", "apartment") if _ADDRESS_MARKERS[kind].search(part)),
        None,
    )


def _address_tail_start(rest: list[str]) -> int | None:
    """Где в адресе после страны начинается улица с номерами. None — якоря нет.

    Карточка клиента склеивает только непустые части, поэтому пустой район или
    корпус сдвигает всё, что правее. Улицу и номера ищем по приставкам, а без
    них — по номерам в конце строки.
    """
    for index, part in enumerate(rest):
        kind = _address_part_kind(part)
        if kind is None:
            continue
        previous = rest[index - 1] if index >= 2 else ""
        if (
            kind != "street"
            and previous
            and not _ADDRESS_NUMBER.fullmatch(previous)
            and not any(marker.search(previous) for marker in _ADDRESS_MARKERS.values())
            and not _LOCALITY_PREFIX.search(previous)
        ):
            # «…, Невский, д. 10»: улица без типа стоит перед первым номером.
            return index - 1
        return index

    numbers = 0
    while numbers < 3 and numbers < len(rest) and _ADDRESS_NUMBER.fullmatch(rest[len(rest) - 1 - numbers]):
        numbers += 1
    if numbers == 0 or numbers == len(rest):
        return None
    return len(rest) - numbers - 1


def _fill_address_locality(head: list[str], result: dict[str, str]) -> None:
    others = list(head)

    def take(match) -> str:
        for index, part in enumerate(others):
            if match(part):
                return others.pop(index)
        return ""

    result["district"] = take(lambda part: bool(_ADDRESS_MARKERS["district"].search(part)))
    city = take(lambda part: bool(_LOCALITY_PREFIX.search(part)))
    subject = take(lambda part: bool(_ADDRESS_MARKERS["subject"].search(part)))
    if others and not city:
        city = others.pop()
    if others and not subject:
        subject = others.pop(0)
    if others and not result["district"]:
        result["district"] = others.pop(0)
    # Город федерального значения — и регион, и город.
    if subject and not city and _FEDERAL_CITY.search(subject):
        city = subject
    if city and not subject and _FEDERAL_CITY.search(city):
        subject = city
    result["subject"] = subject
    result["city"] = city


def _fill_address_tail(tail: list[str], result: dict[str, str]) -> None:
    numbers: list[str] = []
    for part in tail:
        kind = _address_part_kind(part)
        if kind == "street" and not result["street"]:
            result["street"] = part
        elif kind in ("house", "body", "apartment") and not result[kind]:
            result[kind] = _ADDRESS_MARKERS[kind].sub("", part).strip()
        elif kind is None and _ADDRESS_NUMBER.fullmatch(part):
            numbers.append(part)
        elif kind is None and not result["street"]:
            result["street"] = part

    slots = ("house", "body", "apartment")
    if not any(result[slot] for slot in slots):
        order = {1: ("house",), 2: ("house", "apartment"), 3: slots}.get(min(len(numbers), 3), ())
    else:
        order = tuple(slot for slot in ("house", "apartment", "body") if not result[slot])
    for slot, number in zip(order, numbers):
        result[slot] = number


def _split_country_address(rest: list[str], result: dict[str, str]) -> dict[str, str]:
    if len(rest) < 7:
        tail_start = _address_tail_start(rest)
        if tail_start is not None:
            _fill_address_locality(rest[:tail_start], result)
            _fill_address_tail(rest[tail_start:], result)
            return result
    # Полная запись «регион, район, город, улица, дом, корпус, квартира» или
    # адрес без улицы и номеров: части стоят на своих местах.
    for key, part in zip(("subject", "district", "city", "street", "house", "body", "apartment"), rest):
        result[key] = _ADDRESS_MARKERS[key].sub("", part).strip() if key in ("house", "body", "apartment") else part
    return result


def _split_address(address: str) -> dict[str, str]:
    parts = [part.strip() for part in re.split(r",|\n", address or "") if part.strip()]
    result = {
        "subject": "",
        "district": "",
        "city": "",
        "street": "",
        "house": "",
        "body": "",
        "apartment": "",
    }

    def is_country(part: str) -> bool:
        return part.lower().replace(".", "").strip() in {"россия", "рф", "российская федерация"}

    marker_patterns = _ADDRESS_MARKERS

    if parts and is_country(parts[0]):
        return _split_country_address(parts[1:], result)

    for part in parts:
        if not result["subject"] and marker_patterns["subject"].search(part):
            result["subject"] = part
        elif not result["district"] and marker_patterns["district"].search(part):
            result["district"] = part
        elif not result["city"] and marker_patterns["city"].search(part):
            result["city"] = part
        elif not result["street"] and marker_patterns["street"].search(part):
            result["street"] = part
        elif not result["house"] and marker_patterns["house"].search(part):
            result["house"] = marker_patterns["house"].sub("", part).strip()
        elif not result["body"] and marker_patterns["body"].search(part):
            result["body"] = marker_patterns["body"].sub("", part).strip()
        elif not result["apartment"] and marker_patterns["apartment"].search(part):
            result["apartment"] = marker_patterns["apartment"].sub("", part).strip()

    if not result["subject"] and parts:
        result["subject"] = next(
            (
                part
                for part in parts
                if not any(marker_patterns[key].search(part) for key in ("city", "street", "house", "body", "apartment"))
            ),
            "",
        )
    if not result["city"]:
        result["city"] = next(
            (
                part
                for part in parts
                if part
                and part != result["subject"]
                and part != result["district"]
                and not any(marker_patterns[key].search(part) for key in ("street", "house", "body", "apartment"))
            ),
            "",
        )
    return result


# Район уже назван районом (или это округ, поселение): слово «район» не нужно.
_DISTRICT_WORD_PRESENT = re.compile(r"(?<!микро)район|р-н|округ|поселени", re.IGNORECASE)


def _address_with_district_word(address: str, parts: dict[str, str] | None = None) -> str:
    """«…, Московский, Санкт-Петербург, пр. …» → «…, Московский район, …».

    В договоре и справках адрес печатается строкой, как его сохранила карточка,
    а район там часто вписан без слова «район». Слово добавляется, только когда
    в адресе есть улица или дом: без них район угадан лишь по месту в строке.
    """
    parts = parts if parts is not None else _split_address(address)
    district = parts.get("district", "").strip()
    if not district or _DISTRICT_WORD_PRESENT.search(district):
        return address
    if not (parts.get("street") or parts.get("house")):
        return address
    if district in (parts.get("subject", ""), parts.get("city", "")):
        return address
    pieces = (address or "").split(",")
    for index, piece in enumerate(pieces):
        if index and piece.strip() == district:
            pieces[index] = piece.replace(district, f"{district} район")
            return ",".join(pieces)
    return address


def _status(value: str | None) -> str:
    return {
        "draft": "Черновик",
        "completed": "Оформлено",
        "closed": "Закрыто",
    }.get(_text(value), "Создано")


def _payment_type(value: str | None) -> str:
    return {
        "cash": "наличные",
        "card": "карта",
        "invoice": "безналичный расчет",
    }.get(_text(value), _text(value))


def _category_context(category_text: str) -> dict[str, str]:
    categories = {
        "A": "",
        "B": "",
        "C": "",
        "D": "",
        "BE": "",
        "CE": "",
        "DE": "",
        "Tm": "",
        "Tb": "",
        "M": "",
        "A1": "",
        "B1": "",
        "C1": "",
        "D1": "",
        "C1E": "",
        "D1E": "",
    }
    aliases = {
        "A1": ("1A",),
        "B1": ("1B",),
        "C1": ("1C",),
        "D1": ("1D",),
        "C1E": ("1CE",),
        "D1E": ("1DE",),
    }
    source = category_text.upper()
    for key in categories:
        keys = (key, *aliases.get(key, ()))
        if any(re.search(rf"(^|[^A-Z0-9]){re.escape(item.upper())}([^A-Z0-9]|$)", source) for item in keys):
            categories[key] = "X"

    context: dict[str, str] = {}
    legacy_aliases = {
        "A1": "1A",
        "B1": "1B",
        "C1": "1C",
        "D1": "1D",
        "C1E": "1CE",
        "D1E": "1DE",
    }
    for key, value in categories.items():
        context[f"Category{key}"] = value
        context[f"Category{key}1"] = value
        context[f"{key}Calc"] = value
        context[f"Category{key}Calc"] = value
        legacy_key = legacy_aliases.get(key)
        if legacy_key:
            context[f"Category{legacy_key}"] = value
            context[f"Category{legacy_key}1"] = value
            context[f"{legacy_key}Calc"] = value
            context[f"Category{legacy_key}Calc"] = value
    return context


def build_document_context(
    client: Client,
    encounter: Encounter | None = None,
    *,
    service_names: list[str] | None = None,
    doctor_name: str | None = None,
    diagnosis: str | None = None,
    mkb10: str | None = None,
) -> dict[str, str]:
    birth_day, birth_month, birth_year, birth_month_name = _date_parts(client.birth_date)
    visit_day, visit_month, visit_year, visit_month_name = _date_parts(encounter.encounter_date if encounter else None)
    doc_day, doc_month, doc_year, doc_month_name = _date_parts(client.document_issued_date)

    full_name = " ".join(part for part in [client.last_name, client.first_name, client.middle_name] if part).strip()
    first_middle = " ".join(part for part in [client.first_name, client.middle_name] if part).strip()
    address = client.registration_text or client.address_text or ""
    address_parts = _split_address(address)
    address = _address_with_district_word(address, address_parts)
    services = ", ".join(name for name in (service_names or []) if name) or "Базовая услуга"
    visit_date = _date(encounter.encounter_date) if encounter else ""
    pool_valid_until = (
        _add_calendar_months(encounter.encounter_date, 6).strftime("%d.%m.%Y")
        if encounter
        else ""
    )
    visit_date_en = _date_english(encounter.encounter_date if encounter else None)
    contract_date = visit_date or _date(date.today())
    total_amount = _text(encounter.total_amount) if encounter else ""
    notes = _text(encounter.comment) if encounter else _text(client.notes)
    sex = _text(client.sex).strip().upper()
    sex_label = {
        "M": "муж",
        "MALE": "муж",
        "М": "муж",
        "МУЖ": "муж",
        "МУЖСКОЙ": "муж",
        "F": "жен",
        "FEMALE": "жен",
        "Ж": "жен",
        "ЖЕН": "жен",
        "ЖЕНСКИЙ": "жен",
    }.get(sex, _text(client.sex))
    sex_full_label = {"муж": "мужской", "жен": "женский"}.get(sex_label.lower(), sex_label)
    # Слово «именуем…» в договоре согласуется с полом клиента; без пола — обе формы.
    client_named_form = {"муж": "именуемый", "жен": "именуемая"}.get(sex_label.lower(), "именуем(ый/ая)")
    # Слова согласий договора («Я, гражданка …, уведомлена») для атрибутов шаблона.
    sex_key = {"муж": "муж", "жен": "жен"}.get(sex_label.lower(), "")
    client_sex_words = {
        "CitizenCalc": {"муж": "гражданин", "жен": "гражданка", "": "гражданин(ка)"}[sex_key],
        "NotifiedCalc": {"муж": "уведомлен", "жен": "уведомлена", "": "уведомлен(а)"}[sex_key],
        "AcquaintedCalc": {"муж": "ознакомлен", "жен": "ознакомлена", "": "ознакомлен(а)"}[sex_key],
        "RegisteredCalc": {"муж": "зарегистрирован", "жен": "зарегистрирована", "": "зарегистрирован(а)"}[sex_key],
    }
    normalized_sex = sex_label.casefold()
    if normalized_sex in {"f", "female", "жен", "женский"}:
        pool_admission = "Допущена"
        pool_healthy = "здорова"
    elif normalized_sex in {"m", "male", "муж", "мужской"}:
        pool_admission = "Допущен"
        pool_healthy = "здоров"
    else:
        pool_admission = "Допущен(а)"
        pool_healthy = "здоров(а)"
    work_place = _text(client.work_place) or _first_legacy_value(client, "Место работы", "WorkPlace", "qdfMain.WorkPlace", "CompanyName")
    post = _text(client.profession) or _first_legacy_value(client, "Должность", "Post", "qdfMain.Post") or "не указано"
    document_series = _text(client.document_series) or _first_legacy_value(client, "DocumentSeries", "qdfMain.DocumentSeries")
    document_number = _text(client.document_number) or _first_legacy_value(client, "DocumentNumber", "qdfMain.DocumentNumber")
    document_issued_by = _text(client.document_issued_by) or _first_legacy_value(client, "WhoGive", "qdfMain.WhoGive")
    document_issued_date = _date(client.document_issued_date) or _first_legacy_value(client, "DocumentDate", "qdfMain.DocumentDate")
    resolved_mkb10 = _text(mkb10) or _text(client.mkb10)
    resolved_diagnosis = _text(diagnosis) or "Здоров"
    resolved_doctor = _text(doctor_name) or "Врач"
    reference_number = _text(client.reference_number) or str(encounter.id if encounter else client.patient_number or client.id)
    category_values = _category_context(_text(client.admission_category))
    age = _age_on_date(client.birth_date, encounter.encounter_date if encounter else date.today())
    marine_address_line = address
    marine_region = address_parts["subject"]
    position_applied = _text(client.profession) or post

    context = {
        "ID": str(encounter.id if encounter else client.id),
        "ClientID": str(client.id),
        "PatientNumber": _text(client.patient_number),
        "CardNumber": _text(client.card_number),
        "Client": full_name,
        "FullName": full_name,
        "FIO": full_name,
        "ClientCalc": full_name,
        "ClientCalcUpper": full_name.upper(),
        "FullNameUpper": full_name.upper(),
        "LastName": _text(client.last_name),
        "LastNameCalc": _text(client.last_name),
        "FirstName": _text(client.first_name),
        "FirstNameCalc": _text(client.first_name),
        "MiddleName": _text(client.middle_name),
        "PatronymicCalc": _text(client.middle_name),
        "FirstMiddleCalc": first_middle,
        "ReferenceNumber": reference_number,
        "SeriesNumberCalc": reference_number,
        "BirthDate": _date(client.birth_date),
        "BirthDateCalc": _date(client.birth_date),
        "BirthCalc": _date(client.birth_date),
        "BirthDateCalc_DAY": birth_day,
        "MonthBirthDateCalc": birth_month,
        "BirthDateCalc_MONTH": birth_month,
        "BirthDateCalc_DATEMONTH": birth_month_name,
        "BirthDateCalc_YEAR": birth_year,
        "BirthDateCalc_DAY1": birth_day,
        "MonthBirthDateCalc1": birth_month,
        "BirthDateCalc_MONTH1": birth_month,
        "BirthDateCalc_DATEMONTH1": birth_month_name,
        "BirthDateCalc_YEAR1": birth_year,
        "BirthDateCalc_DIGIT1": birth_day[:1],
        "BirthDateCalc_DIGIT2": birth_day[1:2],
        "BirthDateCalc_DIGIT3": birth_month[:1],
        "BirthDateCalc_DIGIT4": birth_month[1:2],
        "BirthDateCalc_DIGIT5": birth_year[:1],
        "BirthDateCalc_DIGIT6": birth_year[1:2],
        "BirthDateCalc_DIGIT7": birth_year[2:3],
        "BirthDateCalc_DIGIT8": birth_year[3:4],
        "VisitDate": visit_date,
        "PrintDateTime": datetime.now().strftime("%d.%m.%Y %H:%M"),
        "VisitDate_EN": visit_date_en,
        "VisitDateMarine": visit_date_en,
        "ContractDate": contract_date,
        "VisitDate_DATEFULL": visit_date,
        "DateCalc": visit_date,
        "ServiceDateCalc": visit_date,
        "ServiceDateCalc1": visit_date,
        "VisitDate_DAY": visit_day,
        "MonthCalc": visit_month,
        "VisitDate_MONTH": visit_month,
        "VisitDate_DATEMONTH": visit_month_name,
        "VisitDate_YEAR": visit_year,
        "VisitDate_DAY1": visit_day,
        "MonthCalc1": visit_month,
        "VisitDate_MONTH1": visit_month,
        "VisitDate_DATEMONTH1": visit_month_name,
        "VisitDate_YEAR1": visit_year,
        "SubjectCalc": address_parts["subject"] or address,
        "SubjectCalc1": address_parts["subject"] or address,
        "SubDistrCalc": address_parts["district"],
        "AddressEndCalc": address,
        "AddressCalc": address,
        "MarineAddressLine": marine_address_line,
        "MarineRegion": marine_region,
        "CountryEN": "Russia",
        "DistrictCalc": address_parts["district"],
        "DistrictCalc1": address_parts["district"],
        "CityCalc": address_parts["city"],
        "CityCalc1": address_parts["city"],
        "StreetCalc": address_parts["street"],
        "StreetCalc1": address_parts["street"],
        "HouseNumberCalc": address_parts["house"],
        "HouseNumberCalc1": address_parts["house"],
        "HouseBodyCalc": address_parts["body"],
        "HouseBodyCalc1": address_parts["body"],
        "ApartmentNumberCalc": address_parts["apartment"],
        "ApartmentNumberCalc1": address_parts["apartment"],
        "Sex": sex_label,
        "SexCalc": sex_label,
        "SexFull": sex_full_label,
        "Gender": sex_label,
        "GenderCalc": sex_label,
        "GenderFull": sex_full_label,
        "ClientNamedForm": client_named_form,
        **client_sex_words,
        "RegisteredCalcCap": client_sex_words["RegisteredCalc"].capitalize(),
        "PoolAdmission": pool_admission,
        "PoolHealthy": pool_healthy,
        "PoolValidUntil": pool_valid_until,
        "Пол": sex_label,
        "ПолCalc": sex_label,
        "ПолПолный": sex_full_label,
        "qdfMain.Sex": sex_label,
        "Age": age,
        "AgeCalc": age,
        "RegistrType": "постоянная",
        "UserName": "Администратор системы",
        "StatusCalc": _status(encounter.status if encounter else None),
        "VisitAmount": total_amount,
        "AllPayment": total_amount,
        "PaymentType": _payment_type(encounter.payment_type if encounter else None),
        "Notes": notes,
        "Comment": notes,
        "OrderService": services,
        "qdfOrderServices": services,
        "Services": services,
        "ServiceName": services,
        "Post": post,
        "PositionApplied": position_applied,
        "CompanyName": work_place or "не указано",
        "WorkPlace": work_place,
        "Phone": _text(client.phone),
        "Email": _text(client.email),
        "SNILS": _text(client.snils),
        "PolisOMS": _text(client.oms_policy),
        "DocumentSeries": document_series,
        "DocumentNumber": document_number,
        "DocumentDate": document_issued_date,
        "DocumentDate_DAY": doc_day,
        "DocumentDate_MONTH": doc_month,
        "DocumentDate_DATEMONTH": doc_month_name,
        "DocumentDate_YEAR": doc_year,
        "WhoGive": document_issued_by,
        "MKB10": resolved_mkb10,
        "Mkb10": resolved_mkb10,
        "Diagnosis": resolved_diagnosis,
        "Diagnoz": resolved_diagnosis,
        "Doctor": resolved_doctor,
        "DoctorName": resolved_doctor,
        "qdfMain.AddressCalc": address,
        "qdfMain.Subject": address_parts["subject"] or address,
        "qdfMain.District": address_parts["district"],
        "qdfMain.City": address_parts["city"],
        "qdfMain.Street": address_parts["street"],
        "qdfMain.HouseNumber": address_parts["house"],
        "qdfMain.HouseBody": address_parts["body"],
        "qdfMain.ApartmentNumber": address_parts["apartment"],
        "qdfMain.BirthDate": _date(client.birth_date),
        "qdfMain.PolisOMS": _text(client.oms_policy),
        "qdfMain.SNILS": _text(client.snils),
        "qdfMain.Phone": _text(client.phone),
        "qdfMain.DocumentDate": document_issued_date,
        "qdfMain.DocumentNumber": document_number,
        "qdfMain.DocumentSeries": document_series,
        "qdfMain.Post": post,
        "qdfMain.WhoGive": document_issued_by,
        "qdfMain.WorkPlace": work_place,
        "qdfMain_Subject": address_parts["subject"] or address,
        "qdfMain_District": address_parts["district"],
        "qdfMain_City": address_parts["city"],
        "qdfMain_Street": address_parts["street"],
        "qdfMain_ApartmentNumber": address_parts["apartment"],
        "qdfMain_HouseBody": address_parts["body"],
        "qdfMain_HouseNumber": address_parts["house"],
        "ContractNumber": f"Д-{encounter.id if encounter else client.id}",
        "MainDoctorCalc": "Главный врач",
        "Harmfulness": _text(client.indications) or "не указано",
        "Therapist": "Терапевт",
        "Citizenship": _text(getattr(client, "citizenship", None)),
        "ArrivalCountry": _text(getattr(client, "arrival_country", None)),
        "TherapistCalc": "Терапевт",
        "Ophthalmolog": "Офтальмолог",
        "OphthalmologCalc": "Офтальмолог",
        "Neurolog": "Невролог",
        "NeurologCalc": "Невролог",
        "Otolaryngolog": "Отоларинголог",
        "OtolaryngologCalc": "Отоларинголог",
        "InstrumentalExamination": "Без отклонений",
        "InstrumentalExaminationCalc": "Без отклонений",
        "LaboratoryStudy": "Без отклонений",
        "LaboratoryStudyCalc": "Без отклонений",
        "Conclusion": "Годен",
        "SportDiagnosis": "",
        "SportMedicalRequirements": "",
        "SportContraindications": "",
        "SportEkg": "",
        "SportEkgConclusion": "",
        "SportFluorography": "",
        "SportConclusionText": "",
        "SportConclusion": "",
        "ChairmanDoctor": "",
        "SportDoctor": "",
        "MaritalStatus": "",
        "Weight": "",
        "Height": "",
        "HairColor": "",
        "EyeColor": "",
        "DistinguishingMark": "",
        "DriveShipCalc": "",
        "ManualControlCalc": "",
        "AutomaticTransmissionCalc": "",
        "ParkingSystemCalc": "",
        "VisionTCCalc": "",
        "HearingTCCalc": "",
        "3040": "",
        "3201": "",
        "DrSh": "",
        "DrSh1": "",
        "TCA": "",
        "TCB": "",
        "TCC": "",
        "A1Calc": category_values.get("Category1A", ""),
        "B1Calc": category_values.get("Category1B", ""),
        "C1Calc": category_values.get("Category1C", ""),
        "D1Calc": category_values.get("Category1D", ""),
        "C1ECalc": category_values.get("Category1CE", ""),
        "D1ECalc": category_values.get("Category1DE", ""),
        "RANGE!C2": "",
        "RANGE!C5": "",
        "RANGE!K14": "",
        "RANGE!X14": "",
    }
    context.update(category_values)
    return {key: _text(value) for key, value in context.items()}
