from __future__ import annotations

from copy import copy as copy_object
from datetime import date, datetime
from pathlib import Path
import re
import shutil
import struct
import tempfile
import xml.etree.ElementTree as ET
import zipfile
from functools import lru_cache
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from xml.sax.saxutils import escape as escape_xml_text
from xml.etree.ElementTree import ParseError

from openpyxl import load_workbook
from openpyxl.cell.cell import MergedCell
from openpyxl.utils import get_column_letter
import xlrd
import xlwt
from sqlalchemy import func, or_, select, text
from sqlalchemy.orm import Session
from xlrd import xldate
from xlrd.compdoc import CompDoc
from xlutils.copy import copy as copy_xls_workbook

from app.core.config import settings
from app.models.blank_form import (
    BLANK_STATUS_FREE,
    BLANK_STATUS_ISSUED,
    BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE,
    BLANK_TYPE_GIMS_MEDICAL_CERTIFICATE,
    BLANK_TYPE_GUARD_MEDICAL_CERTIFICATE,
    BlankForm,
)
from app.models.center import Center
from app.models.client import Client
from app.models.doctor_exam import DoctorExam
from app.models.document_journal import DocumentJournalEntry
from app.models.document_template import DocumentTemplate
from app.models.encounter import Encounter
from app.models.encounter_service import EncounterService
from app.models.generated_document import GeneratedDocument
from app.models.medical_record import MedicalRecord, MedicalRecordEntry
from app.models.service import Service
from app.schemas.document_generation import DocumentGenerateResponse
from app.services.audit import write_audit_log
from app.services.blank_forms import (
    duplicate_original_of,
    issue_specific_blank,
    issue_next_blank,
    resolve_required_blank_type,
    reuse_blank_for_existing_document,
)
from app.services.doctor_directory import get_center_doctor_names
from app.services.driver_rules import TRACTOR_CATEGORY_KEYS, TRACTOR_EXTENDED_CATEGORIES
from app.services.driver_rules import driver_category_tokens as _driver_category_tokens
from app.services.driver_rules import expand_implied_driver_categories as _expand_implied_driver_categories
from app.services.document_context import (
    MONTH_NAMES,
    _add_calendar_months,
    _split_address,
    build_document_context,
)
from app.services.medical_autofill import required_doctor_roles_for_encounter
from app.services.new_xls_templates import (
    LEGACY_XLS_TEMPLATE_BY_FILE,
    NEW_XLS_TEMPLATE_BY_FILE,
    NEW_XLS_TEMPLATE_BY_SHEET,
    PLACEHOLDER_FILL,
    PLACEHOLDER_LENGTH,
    PROF2_PROTOCOL_NUMBER_CELL,
    PZ2_ANTHROPOMETRY_KEYS,
    PZ2_HEALTH_GROUPS,
    PZ2_LAB_FIRST_ROW,
    TRACTOR_BACK_CATEGORY_CELLS,
    TRACTOR_BACK_INDICATION_CELLS,
    TRACTOR_BACK_RESTRICTION_CELLS,
    LegacyXlsTemplateSpec,
    NewXlsTemplateSpec,
    legacy_xls_markers,
    legacy_xls_marker_locations,
    new_xls_marker,
    new_xls_markers,
    strip_new_xls_placeholder_padding,
)
from app.services.template_catalog import get_templates_root, resolve_template_file

W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
NS = {"w": W_NS}
ET.register_namespace("w", W_NS)

SOAP_NS = "http://schemas.xmlsoap.org/soap/envelope/"
MIAC_NS = "http://iac.spb.ru/mb#"
XMLDSIG_NS = "http://www.w3.org/2000/09/xmldsig#"
MIAC_DRIVER_TEMPLATE = "Водительская(новая).xml"
MIAC_GUARD_TEMPLATE = "Чод_новый.xml"
MIAC_GIMS_TEMPLATE = "ГИМС_шаблон_для_загрузки_из_файла.xml"
# Поля водительского XML МИАЦ и категории справки, которые в них попадают.
DRIVER_MIAC_CATEGORIES = (
    ("categoryA", "A"),
    ("categoryB", "B"),
    ("categoryC", "C"),
    ("categoryD", "D"),
    ("categoryBE", "BE"),
    ("categoryCE", "CE"),
    ("categoryDE", "DE"),
    ("categoryTm", "Tm"),
    ("categoryTb", "Tb"),
    ("categoryM", "M"),
)
DRIVER_MIAC_SUBCATEGORIES = (
    ("subCategoryA1", "A1"),
    ("subCategoryB1", "B1"),
    ("subCategoryC1", "C1"),
    ("subCategoryD1", "D1"),
    ("subCategoryC1E", "C1E"),
    ("subCategoryD1E", "D1E"),
)
# Отметки оборота справки (см. _driver_flag_context_values) и их поля в XML.
DRIVER_MIAC_RESTRICTION_TOKENS = (("catAM", "TCA"), ("catBBE", "TCB"), ("catCCED", "TCC"))
DRIVER_MIAC_INDICATION_TOKENS = (
    ("manual", "ManualControlCalc"),
    ("automatic", "AutomaticTransmissionCalc"),
    ("parktronic", "ParkingSystemCalc"),
    ("correctVision", "VisionTCCalc"),
    ("lossHearing", "HearingTCCalc"),
)
# Справка ЛМК печатается на чистом листе А4, поэтому номерной бланк для неё
# не расходуется, а порядковый номер подставляется в документ автоматически.
LMK_CERTIFICATE_TEMPLATE = "ЛМК_справка_шаблон.docx"
# Заключение врачебной психиатрической комиссии (справка 342н): «Протокол ВК №»
# получает порядковый номер медцентра, как справка ЛМК.
PROF2_CERTIFICATE_TEMPLATE = "Справка_342н_псих_освид.xls"

CHAIRMAN_EXAM_DATE_TEMPLATE_FILES = frozenset(
    {
        "cправкабассейн_шаблон.docx",
        "гс новый формат.xls",
        "гт.xls",
        "гто1144_шаблон.docx",
        "гто_шаблон.docx",
        "скк 070 новый формат.xls",
        "скк 72 новый формат.xls",
        "спорт.xls",
    }
)
CHAIRMAN_CERTIFICATE_082_TEMPLATE_FILES = frozenset({"082у_шаблон.docx"})

# Справка ГТО: четыре строки «допущен к…». Врач снимает лишнюю галочкой в карточке
# председателя, а в бланке строка остаётся и зачёркивается — как велит подпись
# «лишнее вычеркнуть». В шаблоне у строки стоит метка с пустым значением, по ней
# генератор находит абзац; снята ли строка, говорит парная метка с суффиксом.
GTO_ADMISSION_STRIKE_SUFFIX = "Struck"
GTO_ADMISSION_LINES: tuple[tuple[str, str], ...] = (
    ("GtoAdmitTraining", "gtoAdmitTraining"),
    ("GtoAdmitCompetitions", "gtoAdmitCompetitions"),
    ("GtoAdmitPhysicalEvents", "gtoAdmitPhysicalEvents"),
    ("GtoAdmitComplex", "gtoAdmitComplex"),
)
# Метка шаблона и поле карточки председателя (fields_json) у строк спортсмена.
GTO_ATHLETE_FIELDS: tuple[tuple[str, str], ...] = (
    ("GtoAthleteRegistryNumber", "gtoAthleteRegistryNumber"),
    ("GtoEventName", "gtoEventName"),
    ("GtoSportKind", "gtoSportKind"),
    ("GtoSportDiscipline", "gtoSportDiscipline"),
    ("GtoTrainingStage", "gtoTrainingStage"),
)

# Справка 095/у: «школу / детское дошкольное учреждение» в заголовке и «студенту /
# учащемуся / ребёнку…» в строке под датой выдачи врач отмечает галочками в карточке
# председателя. В бланке печатается только отмеченное, а подпись «(нужное
# подчеркнуть)» убрана из шаблона. Третье значение — отметка в карточке, в
# которой этих полей ещё нет: то же, что карточка показывает по умолчанию.
CERTIFICATE_095_INSTITUTION_KINDS: tuple[tuple[str, str, bool], ...] = (
    ("certificate095KindSchool", "школу", True),
    ("certificate095KindPreschool", "детское дошкольное учреждение", False),
)
CERTIFICATE_095_STUDENT_STATUSES: tuple[tuple[str, str, bool], ...] = (
    ("certificate095StatusStudent", "студенту", False),
    ("certificate095StatusPupil", "учащемуся", True),
    ("certificate095StatusChild", "ребенку, посещающему дошкольное учреждение", False),
)

# Справка в бассейн печатает три подписи: строку дерматолога, строку терапевта
# и итоговую строку «Врач». Каждая берёт фамилию из своего осмотра.
POOL_CERTIFICATE_TEMPLATE_FILES = frozenset({"cправкабассейн_шаблон.docx"})

# Справка 086у печатается из шаблонов, где фамилии врачей набраны обычным текстом,
# без маркеров. Строки узнаём по началу абзаца и подставляем врача из осмотра.
CERTIFICATE_086_DOCUMENT_MARKER = "врача выдавшего медицинскую справку"
CERTIFICATE_086_DOCTOR_ROWS: tuple[tuple[str, str], ...] = (
    ("врач-терапевт", "Certificate086TherapistDoctor"),
    ("врач-хирург", "Certificate086SurgeonDoctor"),
    ("врач-невролог", "Certificate086NeurologistDoctor"),
    ("врач-офтальмолог", "Certificate086OphthalmologistDoctor"),
    ("врач-оториноларинголог", "Certificate086OtolaryngologistDoctor"),
    ("гинеколог", "Certificate086GynecologistDoctor"),
    ("ф.и.о. врача выдавшего", "Certificate086IssuerDoctor"),
)
CERTIFICATE_086_PARAGRAPH_PATTERN = re.compile(
    r"<w:p(?![\w:])(?:\s[^>]*?)?(?<!/)>.*?</w:p>",
    re.S,
)
CERTIFICATE_086_TEXT_NODE_PATTERN = re.compile(r"(<w:t\b[^>]*>)(.*?)(</w:t>)", re.S)
CERTIFICATE_086_DOCTOR_NAME_PATTERN = re.compile(
    r"[А-ЯЁ][а-яё]+(?:-[А-ЯЁ][а-яё]+)?\s*[А-ЯЁ]\.\s*(?:[А-ЯЁ]\.?)?"
)
CERTIFICATE_086_NAME_TAIL_PATTERN = re.compile(r"[\s_.\-]*")
CERTIFICATE_086_NAME_INDENT = " " * 12

ET.register_namespace("soapenv", SOAP_NS)
ET.register_namespace("mb", MIAC_NS)

PROF_EXTRACT_DOCTOR_ROWS: tuple[tuple[str, str, int], ...] = (
    ("therapist", "Терапевт", 32),
    ("psychiatrist", "Психиатр", 34),
    ("psychiatrist-narcologist", "Психиатр-нарколог", 37),
    ("neurologist", "Невролог", 39),
    ("otolaryngologist", "Отоларинголог", 41),
    ("surgeon", "Хирург", 43),
    ("gynecologist", "Гинеколог", 45),
    ("ophthalmologist", "Офтальмолог", 48),
    ("dermatologist", "Дерматовенеролог", 50),
    ("dentist", "Стоматолог", 52),
)
PROF_EXTRACT_DOCTOR_COL = 44
PROF_EXTRACT_DATE_COL = 59
PROF_EXTRACT_CONCLUSION_COL = 65
PROF_EXTRACT_SEQUENCE_COL = 42
PROF_EXTRACT_CLEARED_DOCTOR_ROWS: tuple[int, ...] = ()
PROF_EXTRACT_CLIENT_DOCTOR_FIELDS = {
    "therapist": "doctor_therapist",
    "psychiatrist": "doctor_psychiatrist",
    "psychiatrist-narcologist": "doctor_psychiatrist",
    "neurologist": "doctor_neurologist",
    "otolaryngologist": "doctor_otolaryngologist",
    "surgeon": "doctor_surgeon",
    "gynecologist": "doctor_gynecologist",
    "ophthalmologist": "doctor_ophthalmologist",
    "dermatologist": "doctor_dermatologist",
    "dentist": "doctor_stomatologist",
}
PROF_AMB_EXAM_BLOCKS: tuple[dict[str, tuple[int, int]], ...] = (
    {
        "date_cell": (1, 23),
        "title_cell": (2, 10),
        "complaints_cell": (3, 10),
        "anamnesis_cell": (4, 13),
        "objective_cell": (6, 1),
        "diagnosis_cell": (9, 1),
        "doctor_cell": (14, 11),
    },
    {
        "date_cell": (15, 23),
        "title_cell": (16, 10),
        "complaints_cell": (17, 10),
        "anamnesis_cell": (18, 13),
        "objective_cell": (20, 1),
        "diagnosis_cell": (23, 1),
        "doctor_cell": (28, 11),
    },
    {
        "date_cell": (51, 24),
        "title_cell": (52, 10),
        "complaints_cell": (53, 10),
        "anamnesis_cell": (54, 13),
        "objective_cell": (56, 1),
        "diagnosis_cell": (59, 1),
        "doctor_cell": (64, 11),
    },
    {
        "date_cell": (51, 55),
        "title_cell": (52, 41),
        "complaints_cell": (53, 41),
        "anamnesis_cell": (54, 44),
        "objective_cell": (56, 32),
        "diagnosis_cell": (59, 32),
        "doctor_cell": (64, 42),
    },
    {
        "date_cell": (66, 24),
        "title_cell": (67, 10),
        "complaints_cell": (68, 10),
        "anamnesis_cell": (69, 13),
        "objective_cell": (71, 1),
        "diagnosis_cell": (74, 1),
        "doctor_cell": (79, 11),
    },
    {
        "date_cell": (66, 55),
        "title_cell": (67, 41),
        "complaints_cell": (68, 41),
        "anamnesis_cell": (69, 42),
        "objective_cell": (71, 32),
        "diagnosis_cell": (74, 32),
        "doctor_cell": (79, 42),
    },
    {
        "date_cell": (81, 24),
        "title_cell": (82, 10),
        "complaints_cell": (83, 10),
        "anamnesis_cell": (84, 13),
        "objective_cell": (86, 1),
        "diagnosis_cell": (89, 1),
        "doctor_cell": (94, 11),
    },
    {
        "date_cell": (81, 55),
        "title_cell": (82, 41),
        "complaints_cell": (83, 41),
        "anamnesis_cell": (84, 44),
        "objective_cell": (86, 32),
        "diagnosis_cell": (89, 32),
        "doctor_cell": (94, 42),
    },
    {
        "date_cell": (96, 24),
        "title_cell": (97, 10),
        "complaints_cell": (98, 10),
        "anamnesis_cell": (99, 13),
        "objective_cell": (101, 1),
        "diagnosis_cell": (104, 1),
        "doctor_cell": (109, 11),
    },
    {
        "date_cell": (96, 55),
        "title_cell": (97, 41),
        "complaints_cell": (98, 41),
        "anamnesis_cell": (99, 44),
        "objective_cell": (101, 32),
        "diagnosis_cell": (104, 32),
        "doctor_cell": (109, 42),
    },
)


def _is_contract_template(template: DocumentTemplate) -> bool:
    text = " ".join(
        [
            str(template.name or ""),
            str(template.code or ""),
            str(template.file_name or ""),
        ]
    ).lower()
    return "договор" in text or "contract" in text


# Подпись «Подпись» под линиями договора убирается. Только отдельным словом: до декабря 2026
# шаблон резал и «подпись» внутри слов («подтверждаю это своей подписью» печаталось как
# «своей ю»), и ФИО генерального директора — «в лице Баронина Виктора Евгеньевича» и под его
# подписью. Клиника попросила ФИО вернуть: оно в тексте шаблона, программа его не трогает.
CONTRACT_SIGNATURE_CAPTION_PATTERN = re.compile(
    # После «подпись» не буква — ни сразу, ни в следующем куске текста того же абзаца.
    r"(?<![А-Яа-яЁё])П\s*о\s*д\s*п\s*и\s*с\s*ь(?!(?:<(?!/w:p>)[^>]+>)*[А-Яа-яЁё])",
    re.IGNORECASE,
)


def _cleanup_contract_xml(xml_text: str) -> str:
    return CONTRACT_SIGNATURE_CAPTION_PATTERN.sub("", xml_text)


# В тексте шаблона слово перед «в дальнейшем «Потребитель»» без окончания: его согласуем с полом клиента.
CONTRACT_CLIENT_NAMED_PATTERN = re.compile(r"именуем(?= в дальнейшем «Потребитель»)")


def _fill_contract_client_named_form(xml_text: str, context: dict[str, str]) -> str:
    named_form = context.get("ClientNamedForm")
    if not named_form:
        return xml_text
    return CONTRACT_CLIENT_NAMED_PATTERN.sub(named_form, xml_text)


# В согласиях договора («Я, гражданка …, настоящим уведомлена», «уведомлен(а)»)
# слова написаны в женском роде или с «(а)»: согласуем их с полом клиента.
# Без пола — обе формы, как у «именуем(ый/ая)». Word режет слова на куски
# текста («З» + «арегистрирован» + «(» + «а» + «)»), поэтому между буквами
# допускаем теги разметки.
# (основа слова, его формы в шаблоне, окончание для муж / жен / без пола)
CONTRACT_SEX_AGREEMENT_WORDS = (
    ("граждан", ("ка", "ин(ка)"), {"муж": "ин", "жен": "ка", "": "ин(ка)"}),
    ("уведомлен", ("а", "(а)"), {"муж": "", "жен": "а", "": "(а)"}),
    ("ознакомлен", ("а", "(а)"), {"муж": "", "жен": "а", "": "(а)"}),
    ("зарегистрирован", ("а", "(а)"), {"муж": "", "жен": "а", "": "(а)"}),
)
_XML_TAGS_PATTERN = r"(?:<[^>]+>)*"
_XML_TAG_OR_CHAR = re.compile(r"<[^>]+>|.", re.S)


def _tag_tolerant_pattern(text: str) -> str:
    return _XML_TAGS_PATTERN.join(re.escape(char) for char in text)


def _contract_sex_word_pattern(stem: str, template_endings: tuple[str, ...]) -> re.Pattern[str]:
    first, rest = stem[0], stem[1:]
    stem_pattern = f"[{first.upper()}{first}]" + _XML_TAGS_PATTERN + _tag_tolerant_pattern(rest)
    endings_pattern = "|".join(
        _tag_tolerant_pattern(ending) for ending in sorted(template_endings, key=len, reverse=True)
    )
    return re.compile(
        r"(?<![А-Яа-яЁё])" + stem_pattern + _XML_TAGS_PATTERN + f"(?:{endings_pattern})" + r"(?![А-Яа-яЁё(])"
    )


def _replace_word_ending(matched_xml: str, stem_length: int, ending: str) -> str:
    """Оставляет основу и все теги, а буквы окончания заменяет на ending."""

    parts: list[str] = []
    letters = 0
    for piece in _XML_TAG_OR_CHAR.findall(matched_xml):
        if piece.startswith("<") and len(piece) > 1:
            parts.append(piece)
            continue
        letters += 1
        if letters <= stem_length:
            parts.append(piece)
            if letters == stem_length:
                parts.append(ending)
    return "".join(parts)


def _fill_contract_client_sex_forms(xml_text: str, context: dict[str, str]) -> str:
    sex = str(context.get("Sex") or "").strip().casefold()
    sex = sex if sex in {"муж", "жен"} else ""
    for stem, template_endings, endings in CONTRACT_SEX_AGREEMENT_WORDS:
        pattern = _contract_sex_word_pattern(stem, template_endings)
        ending = endings[sex]
        xml_text = pattern.sub(
            lambda match, stem_length=len(stem), ending=ending: _replace_word_ending(
                match.group(0), stem_length, ending
            ),
            xml_text,
        )
    return xml_text


# Свои копии договора, которые центр загрузил до появления атрибутов, держат
# слова пола текстом («гражданка», «уведомлен(а)»). При старте переписываем
# их на атрибуты, чтобы заказчик видел в шаблоне то же, что в общем договоре.
# (основа слова -> атрибут для строчной буквы, атрибут для заглавной или None)
CONTRACT_SEX_WORD_ATTRIBUTES = {
    "граждан": ("[CitizenCalc]", None),
    "уведомлен": ("[NotifiedCalc]", None),
    "ознакомлен": ("[AcquaintedCalc]", None),
    "зарегистрирован": ("[RegisteredCalc]", "[RegisteredCalcCap]"),
}
CONTRACT_CLIENT_NAMED_WORD_PATTERN = re.compile(
    r"(?<![А-Яа-яЁё])"
    + _tag_tolerant_pattern("именуем")
    + r"(?![А-Яа-яЁё(])(?="
    + _XML_TAGS_PATTERN
    + r"\s"
    + _XML_TAGS_PATTERN
    + _tag_tolerant_pattern("в")
    + r")"
)
CONTRACT_BACKUP_SUFFIX = ".before-attributes-"


def _replace_word_with_attribute(matched_xml: str, attribute: str) -> str:
    """Оставляет все теги, а буквы слова заменяет атрибутом на месте первой буквы."""

    parts: list[str] = []
    placed = False
    for piece in _XML_TAG_OR_CHAR.findall(matched_xml):
        if piece.startswith("<") and len(piece) > 1:
            parts.append(piece)
        elif not placed:
            parts.append(attribute)
            placed = True
    return "".join(parts)


def contract_sex_words_to_attributes(xml_text: str) -> str:
    """Слова пола клиента в договоре («гражданка», «уведомлен(а)», «именуем») -> атрибуты."""

    xml_text = CONTRACT_CLIENT_NAMED_WORD_PATTERN.sub(
        lambda match: _replace_word_with_attribute(match.group(0), "[ClientNamedForm]"), xml_text
    )
    for stem, template_endings, _endings in CONTRACT_SEX_AGREEMENT_WORDS:
        lower_attribute, upper_attribute = CONTRACT_SEX_WORD_ATTRIBUTES[stem]

        def to_attribute(match: re.Match[str], lower=lower_attribute, upper=upper_attribute) -> str:
            first_letter = re.sub(r"<[^>]+>", "", match.group(0))[:1]
            attribute = upper if first_letter.isupper() else lower
            if attribute is None:
                return match.group(0)
            return _replace_word_with_attribute(match.group(0), attribute)

        xml_text = _contract_sex_word_pattern(stem, template_endings).sub(to_attribute, xml_text)
    return xml_text


def convert_center_contract_copies_to_attributes() -> list[str]:
    """Переписать слова пола в своих копиях договора центров на атрибуты.

    Файл меняется только если в нём нашлись такие слова; прежний файл остаётся
    рядом с суффиксом ``.before-attributes-<время>`` (программа его не читает).
    Возвращает записи «center-<id>/файл» изменённых копий.
    """
    from app.services.template_catalog import get_template_overrides_root

    root = get_template_overrides_root()
    if not root.is_dir():
        return []
    converted: list[str] = []
    for center_dir in sorted(root.iterdir()):
        if not center_dir.is_dir() or not re.fullmatch(r"center-\d+", center_dir.name):
            continue
        for path in sorted(center_dir.iterdir()):
            if not path.is_file() or path.suffix.lower() != ".docx" or "договор" not in path.name.casefold():
                continue
            try:
                with zipfile.ZipFile(path) as source:
                    xml_text = source.read("word/document.xml").decode("utf-8")
                    converted_xml = contract_sex_words_to_attributes(xml_text)
                    if converted_xml == xml_text:
                        continue
                    ET.fromstring(converted_xml)
                    partial = path.with_name(f"{path.name}.converting")
                    with zipfile.ZipFile(partial, "w", zipfile.ZIP_DEFLATED) as target:
                        for item in source.infolist():
                            data = source.read(item.filename)
                            if item.filename == "word/document.xml":
                                data = converted_xml.encode("utf-8")
                            target.writestr(item, data)
                stamp = datetime.now().strftime("%Y%m%d%H%M%S")
                shutil.copy2(path, path.with_name(f"{path.name}{CONTRACT_BACKUP_SUFFIX}{stamp}"))
                partial.replace(path)
                converted.append(f"{center_dir.name}/{path.name}")
            except (OSError, KeyError, UnicodeDecodeError, zipfile.BadZipFile, ParseError):
                continue
    return converted


def _prof_29n_static_doctor_replacements(context: dict[str, str]) -> list[str]:
    return [
        _first_non_empty(context.get("Prof29ChairmanDoctor"), context.get("Doctor")),
        _first_non_empty(context.get("Prof29PathologistDoctor"), context.get("Prof29ChairmanDoctor"), context.get("Doctor")),
        context.get("Prof29PsychiatristNarcologistDoctor", ""),
        context.get("Prof29PsychiatristDoctor", ""),
    ]


def _replace_prof_29n_static_doctor_names(xml_text: str, context: dict[str, str]) -> str:
    if "Председатель врачебной комиссии" not in xml_text or "Психиат" not in xml_text:
        return xml_text

    for replacement in _prof_29n_static_doctor_replacements(context):
        replacement = str(replacement or "").strip()
        if not replacement:
            continue
        xml_text = re.sub(
            r"Сибирцев\s+В\.А",
            escape_xml_text(replacement),
            xml_text,
            count=1,
        )
    return xml_text


def _append_paragraph_name(paragraph_xml: str, node: re.Match[str], replacement: str) -> str:
    open_tag = node.group(1)
    if "xml:space" not in open_tag:
        open_tag = f'{open_tag[:-1]} xml:space="preserve">'
    node_text = f"{node.group(2)}{CERTIFICATE_086_NAME_INDENT}{replacement}"
    return paragraph_xml[: node.start()] + open_tag + node_text + node.group(3) + paragraph_xml[node.end() :]


def _replace_paragraph_trailing_name(paragraph_xml: str, replacement: str) -> str:
    text_nodes = list(CERTIFICATE_086_TEXT_NODE_PATTERN.finditer(paragraph_xml))
    if not text_nodes:
        return paragraph_xml

    paragraph_text = "".join(node.group(2) for node in text_nodes)
    name_match = None
    for candidate in CERTIFICATE_086_DOCTOR_NAME_PATTERN.finditer(paragraph_text):
        name_match = candidate
    if name_match is None:
        # В женском шаблоне строка хирурга идёт без фамилии — дописываем её в конец.
        return _append_paragraph_name(paragraph_xml, text_nodes[-1], replacement)
    if not CERTIFICATE_086_NAME_TAIL_PATTERN.fullmatch(paragraph_text[name_match.end() :]):
        return paragraph_xml

    edits: list[tuple[int, int, str]] = []
    consumed = 0
    inserted = False
    for node in text_nodes:
        node_text = node.group(2)
        node_start = consumed
        node_end = consumed + len(node_text)
        consumed = node_end
        if node_end <= name_match.start() or node_start >= name_match.end():
            continue
        prefix = node_text[: max(0, name_match.start() - node_start)]
        suffix = node_text[name_match.end() - node_start :] if name_match.end() <= node_end else ""
        edits.append((node.start(2), node.end(2), prefix + ("" if inserted else replacement) + suffix))
        inserted = True

    for start, end, node_text in reversed(edits):
        paragraph_xml = paragraph_xml[:start] + node_text + paragraph_xml[end:]
    return paragraph_xml


def _replace_certificate_086_static_doctor_names(xml_text: str, context: dict[str, str]) -> str:
    if CERTIFICATE_086_DOCUMENT_MARKER not in xml_text:
        return xml_text

    def replace_paragraph(match: re.Match[str]) -> str:
        paragraph_xml = match.group(0)
        if "<w:txbxContent" in paragraph_xml:
            # Абзацы внутри надписей (шапка бланка) строк врачей не содержат.
            return paragraph_xml
        paragraph_text = "".join(
            node.group(2) for node in CERTIFICATE_086_TEXT_NODE_PATTERN.finditer(paragraph_xml)
        ).strip().casefold()
        for marker, context_key in CERTIFICATE_086_DOCTOR_ROWS:
            if not paragraph_text.startswith(marker):
                continue
            doctor_name = str(context.get(context_key, "") or "").strip()
            if not doctor_name:
                return paragraph_xml
            return _replace_paragraph_trailing_name(paragraph_xml, escape_xml_text(doctor_name))
        return paragraph_xml

    return CERTIFICATE_086_PARAGRAPH_PATTERN.sub(replace_paragraph, xml_text)


GTO_RUN_PATTERN = re.compile(r"<w:r(?:\s[^>]*)?(?<!/)>.*?</w:r>", re.S)


def _strike_run(match: re.Match[str]) -> str:
    run_xml = match.group(0)
    if "<w:strike" in run_xml:
        return run_xml
    open_end = run_xml.index(">") + 1
    if run_xml.startswith("<w:rPr/>", open_end):
        return run_xml[:open_end] + "<w:rPr><w:strike/></w:rPr>" + run_xml[open_end + len("<w:rPr/>") :]
    if run_xml.startswith("<w:rPr>", open_end):
        properties_end = run_xml.index("</w:rPr>", open_end)
        return run_xml[:properties_end] + "<w:strike/>" + run_xml[properties_end:]
    return run_xml[:open_end] + "<w:rPr><w:strike/></w:rPr>" + run_xml[open_end:]


def _strike_unadmitted_gto_lines(xml_text: str, context: dict[str, str]) -> str:
    """Зачёркивает в справке ГТО строки «допущен к…», снятые в карточке председателя."""

    markers = [
        f"[{token}]"
        for token, _field_key in GTO_ADMISSION_LINES
        if context.get(f"{token}{GTO_ADMISSION_STRIKE_SUFFIX}")
    ]
    if not markers:
        return xml_text

    def strike_paragraph(match: re.Match[str]) -> str:
        paragraph_xml = match.group(0)
        # Метку Word мог разрезать на несколько кусков текста, поэтому ищем её
        # в тексте абзаца целиком, а не в разметке.
        paragraph_text = _normalize_token_key(re.sub(r"<[^>]+>", "", paragraph_xml))
        if not any(marker in paragraph_text for marker in markers):
            return paragraph_xml
        return GTO_RUN_PATTERN.sub(_strike_run, paragraph_xml)

    return CERTIFICATE_086_PARAGRAPH_PATTERN.sub(strike_paragraph, xml_text)


def _normalize_token_key(value: str) -> str:
    return re.sub(r"\s+", "", value.replace("|", ""))


def _token_key_pattern(key: str) -> str:
    return r"\s*\.\s*".join(re.escape(part) for part in key.split("."))


@lru_cache(maxsize=4096)
def _token_patterns(key: str) -> tuple[re.Pattern[str], re.Pattern[str], str]:
    """Скомпилированные шаблоны токена: [|Key|], [Key] и кусок, без которого токена в тексте нет.

    Ключей контекста сотни, абзацев с токенами десятки: re.sub со строкой шаблона компилировал
    их заново на каждом абзаце (кэш модуля re вмещает 512), и договор собирался около секунды.
    """
    key_pattern = _token_key_pattern(key)
    return (
        re.compile(rf"\[\s*\|\s*{key_pattern}\s*\|\s*\]"),
        re.compile(rf"\[\s*{key_pattern}\s*\]"),
        key.split(".", 1)[0],
    )


def _substitute_token(text: str, key: str, replacement) -> str:
    piped, plain, required = _token_patterns(key)
    if required not in text:
        return text
    text = piped.sub(replacement, text)
    return plain.sub(replacement, text)


def _context_token_variants(context: dict[str, str]) -> list[tuple[str, str]]:
    variants: list[tuple[str, str]] = []
    seen: set[str] = set()
    for key, value in context.items():
        normalized = _normalize_token_key(key)
        if not normalized or normalized in seen:
            continue
        seen.add(normalized)
        variants.append((normalized, value))
    return variants


def _normalized_context_lookup(context: dict[str, str]) -> dict[str, str]:
    return {normalized: value for normalized, value in _context_token_variants(context)}


def _has_context_bookmarks(xml_text: str, context: dict[str, str]) -> bool:
    bookmark_names = re.findall(r'w:bookmarkStart\b[^>]*\bw:name="([^"]+)"', xml_text)
    if not bookmark_names:
        return False
    context_keys = set(context.keys())
    return any(name and not name.startswith("_") and name in context_keys for name in bookmark_names)


def _replace_text_tokens(xml_text: str, context: dict[str, str], *, xml_escape: bool = False) -> str:
    for key, value in _context_token_variants(context):
        # Значение вставляется прямо в разметку Word: & и < в нём ломали бы документ,
        # а обратный слэш строка замены прочитала бы как ссылку на группу.
        replacement = (lambda _match, text=escape_xml_text(value): text) if xml_escape else value
        xml_text = _substitute_token(xml_text, key, replacement)
    return xml_text


# Справка 082/у: строки, которые карточка председателя меняет в бланке. В бланке
# заказчика они вписаны текстом («Страна: Болгария», «Сроком – на 1 год»,
# «Сибирцев В.А»), а не метками, и Word режет их на куски, поэтому абзац
# узнаём по началу текста и переписываем целиком одним куском.
CERTIFICATE_082_DEFAULT_FINDINGS = (
    "клинически здоров, инфекционными заболеваниями не болеет. Не страдает заболеваниями, "
    "способными нанести вред здоровью людей, оговоренными в Международном Положении "
    "о медико-санитарных правилах от 2005г."
)
CERTIFICATE_082_DEFAULT_TERM = "1 год"
CERTIFICATE_082_PARAGRAPH_PATTERN = re.compile(r"<w:p(?![\w:])(?:\s[^>]*?)?(?<!/)>(?:(?!<w:p(?![\w:])).)*?</w:p>", re.S)
CERTIFICATE_082_RUN_PATTERN = re.compile(r"<w:r(?![\w:])(?:\s[^>]*?)?(?<!/)>.*?</w:r>", re.S)
# Точка после инициалов бывает в соседнем куске текста («В.А» + «. »): её тоже забираем,
# иначе после «Петров П.П.» осталась бы вторая точка.
CERTIFICATE_082_STATIC_DOCTOR_PATTERN = re.compile(
    r"Сибирцев\s+В\.\s*А(?:\.|(</w:t></w:r>(?:(?!<w:t\b|</w:p>).)*?<w:t\b[^>]*>)\.)?",
    re.S,
)


def _is_chairman_082_template(template_path: Path) -> bool:
    return template_path.name.casefold() in CHAIRMAN_CERTIFICATE_082_TEMPLATE_FILES


def _certificate_082_paragraph_lines(context: dict[str, str]) -> list[tuple[str, str]]:
    findings = " ".join(str(context.get("Certificate082Findings", "") or "").split())
    country = str(context.get("Country", "") or "").strip()
    term = str(context.get("Certificate082Term", "") or "").strip().rstrip(".")
    return [
        ("при осмотре установлено", f"При осмотре установлено: {findings}".rstrip()),
        ("страна", f"Страна: {country}".rstrip()),
        ("сроком", f"Сроком – на {term}." if term else "Сроком –"),
    ]


def _rewrite_paragraph_text(paragraph_xml: str, text: str) -> str:
    runs = list(CERTIFICATE_082_RUN_PATTERN.finditer(paragraph_xml))
    text_runs = [run for run in runs if "<w:t" in run.group(0)]
    if not text_runs:
        return paragraph_xml
    first_text = "".join(re.findall(r"<w:t\b[^>]*>([^<]*)</w:t>", text_runs[0].group(0)))
    indent = first_text[: len(first_text) - len(first_text.lstrip())]
    run_properties = re.search(r"<w:rPr>.*?</w:rPr>", text_runs[0].group(0), re.S)
    new_run = (
        f"<w:r>{run_properties.group(0) if run_properties else ''}"
        f'<w:t xml:space="preserve">{escape_xml_text(indent + text)}</w:t></w:r>'
    )
    start = text_runs[0].start()
    end = text_runs[-1].end()
    # Закладки и пометки правописания между кусками текста больше ни к чему не относятся.
    return paragraph_xml[:start] + new_run + paragraph_xml[end:]


def _replace_chairman_082_static_lines(
    template_path: Path,
    xml_text: str,
    context: dict[str, str],
) -> str:
    if not _is_chairman_082_template(template_path):
        return xml_text
    pending = _certificate_082_paragraph_lines(context)

    def replace_paragraph(match: re.Match[str]) -> str:
        paragraph_xml = match.group(0)
        paragraph_text = "".join(re.findall(r"<w:t\b[^>]*>([^<]*)</w:t>", paragraph_xml)).strip().casefold()
        for index, (marker, line) in enumerate(pending):
            if paragraph_text.startswith(marker):
                pending.pop(index)
                return _rewrite_paragraph_text(paragraph_xml, line)
        return paragraph_xml

    return CERTIFICATE_082_PARAGRAPH_PATTERN.sub(replace_paragraph, xml_text)


def _replace_chairman_082_static_doctor(
    template_path: Path,
    xml_text: str,
    context: dict[str, str],
) -> str:
    """В строках «Председатель комиссии» и «Врач терапевт» — врачи карточек, «Фамилия И.О.»."""
    if not _is_chairman_082_template(template_path):
        return xml_text
    chairman = _first_non_empty(context.get("Certificate082ChairmanDoctor"), _doctor_short_name(context.get("Doctor")))
    therapist = _first_non_empty(context.get("Certificate082TherapistDoctor"), chairman)
    names = iter([chairman, therapist])

    def replace_name(match: re.Match[str]) -> str:
        name = next(names, therapist)
        if not name:
            return match.group(0)
        return escape_xml_text(name) + (match.group(1) or "")

    return CERTIFICATE_082_STATIC_DOCTOR_PATTERN.sub(replace_name, xml_text)


def _append_bookmark_value(tree: ET.ElementTree, context: dict[str, str]) -> ET.ElementTree:
    root = tree.getroot()
    for bookmark in root.findall(".//w:bookmarkStart", NS):
        bookmark_name = bookmark.attrib.get(f"{{{W_NS}}}name")
        if not bookmark_name or bookmark_name.startswith("_"):
            continue
        if bookmark_name not in context:
            continue

        parent = _find_parent(root, bookmark)
        if parent is None:
            continue

        bookmark_id = bookmark.attrib.get(f"{{{W_NS}}}id")
        value = context.get(bookmark_name, "")
        if value is None:
            value = ""

        # Remove existing text nodes until the matching bookmark end.
        removing = False
        to_remove: list[ET.Element] = []
        for child in list(parent):
            if child is bookmark:
                removing = True
                continue
            if removing and child.tag == f"{{{W_NS}}}bookmarkEnd" and child.attrib.get(f"{{{W_NS}}}id") == bookmark_id:
                break
            if removing and child.tag == f"{{{W_NS}}}r":
                to_remove.append(child)

        for node in to_remove:
            parent.remove(node)

        if value:
            run = ET.Element(f"{{{W_NS}}}r")
            text = ET.SubElement(run, f"{{{W_NS}}}t")
            text.text = value
            insert_index = list(parent).index(bookmark) + 1
            parent.insert(insert_index, run)
    return tree


def _replace_split_token_nodes(tree: ET.ElementTree, context: dict[str, str]) -> ET.ElementTree:
    root = tree.getroot()
    text_nodes = root.findall(".//w:t", NS)
    normalized_context = _normalized_context_lookup(context)
    index = 0

    while index < len(text_nodes):
        current_text = (text_nodes[index].text or "").strip()
        if current_text != "[":
            index += 1
            continue

        end_index = index + 1
        token_parts: list[str] = []
        found_end = False
        while end_index < len(text_nodes):
            part = (text_nodes[end_index].text or "").strip()
            if part == "]":
                found_end = True
                break
            token_parts.append(part)
            end_index += 1

        if not found_end:
            index += 1
            continue

        raw_token = "".join(token_parts)
        normalized_token = _normalize_token_key(raw_token)
        if normalized_token in normalized_context:
            text_nodes[index].text = normalized_context[normalized_token]
            for clear_index in range(index + 1, end_index + 1):
                text_nodes[clear_index].text = ""

        index = end_index + 1

    return tree


def _replace_text_node_tokens(tree: ET.ElementTree, context: dict[str, str]) -> ET.ElementTree:
    variants = _context_token_variants(context)
    for text_node in tree.getroot().findall(".//w:t", NS):
        text = text_node.text or ""
        if "[" not in text:
            continue
        for key, value in variants:
            text = _substitute_token(text, key, lambda _match, value=value: value)
        text_node.text = text
    return tree


def _replace_paragraph_tokens(tree: ET.ElementTree, context: dict[str, str]) -> ET.ElementTree:
    variants = _context_token_variants(context)
    for paragraph in tree.getroot().findall(".//w:p", NS):
        text_nodes = paragraph.findall(".//w:t", NS)
        if not text_nodes:
            continue
        text = "".join(node.text or "" for node in text_nodes)
        if "[" not in text:
            continue
        replaced = text
        for key, value in variants:
            replaced = _substitute_token(replaced, key, lambda _match, value=value: value)
        if replaced == text:
            continue
        text_nodes[0].text = replaced
        for node in text_nodes[1:]:
            node.text = ""
    return tree


def _find_parent(root: ET.Element, node: ET.Element) -> ET.Element | None:
    for parent in root.iter():
        for child in list(parent):
            if child is node:
                return parent
    return None


def _set_cell_text(cell: ET.Element, value: str) -> None:
    text_nodes = cell.findall(".//w:t", NS)
    if text_nodes:
        text_nodes[0].text = value
        for node in text_nodes[1:]:
            node.text = ""
        return

    paragraph = cell.find("w:p", NS)
    if paragraph is None:
        paragraph = ET.SubElement(cell, f"{{{W_NS}}}p")
    run = paragraph.find("w:r", NS)
    if run is None:
        run = ET.SubElement(paragraph, f"{{{W_NS}}}r")
    text = ET.SubElement(run, f"{{{W_NS}}}t")
    text.text = value


def _expand_service_rows(tree: ET.ElementTree, service_rows: list[dict[str, str]]) -> ET.ElementTree:
    root = tree.getroot()
    token = "qdfOrderServices_Ordinal_Service_Quantity_ServiceDate"
    for table in root.findall(".//w:tbl", NS):
        rows = table.findall("w:tr", NS)
        for row in rows:
            if len(row.findall("w:tc", NS)) < 4:
                continue
            row_text = "".join(text.text or "" for text in row.findall(".//w:t", NS))
            if token not in row_text:
                continue

            row_index = list(table).index(row)
            table.remove(row)
            if not service_rows:
                return tree
            for offset, item in enumerate(service_rows):
                new_row = ET.fromstring(ET.tostring(row, encoding="utf-8"))
                cells = new_row.findall("w:tc", NS)
                values = [
                    item.get("ordinal", ""),
                    item.get("service", ""),
                    item.get("quantity", "1"),
                    item.get("date", ""),
                ]
                for cell, value in zip(cells, values):
                    _set_cell_text(cell, value)
                table.insert(row_index + offset, new_row)
            return tree

    return tree


def _document_namespace_declarations(xml_text: str) -> list[tuple[str, str]]:
    document_start = xml_text.find("<w:document")
    if document_start < 0:
        return []
    document_start_end = xml_text.find(">", document_start)
    if document_start_end < 0:
        return []
    root_tag = xml_text[document_start:document_start_end]
    declarations = re.findall(
        r'\s+xmlns(?::([A-Za-z_][\w.-]*))?="([^"]+)"',
        root_tag,
    )
    for prefix, namespace_uri in declarations:
        if prefix == "xml":
            continue
        try:
            ET.register_namespace(prefix or "", namespace_uri)
        except ValueError:
            continue
    return declarations


def _restore_document_namespace_declarations(
    serialized_xml: bytes,
    declarations: list[tuple[str, str]],
) -> bytes:
    if not declarations:
        return serialized_xml

    xml_text = serialized_xml.decode("utf-8")
    document_start = xml_text.find("<w:document")
    if document_start < 0:
        return serialized_xml
    document_start_end = xml_text.find(">", document_start)
    if document_start_end < 0:
        return serialized_xml

    root_tag = xml_text[document_start:document_start_end]
    missing_attributes: list[str] = []
    for prefix, namespace_uri in declarations:
        attribute_name = f"xmlns:{prefix}" if prefix else "xmlns"
        if re.search(rf"\s+{re.escape(attribute_name)}=", root_tag):
            continue
        missing_attributes.append(f'{attribute_name}="{namespace_uri}"')
    if not missing_attributes:
        return serialized_xml

    insertion = " " + " ".join(missing_attributes)
    xml_text = xml_text[:document_start_end] + insertion + xml_text[document_start_end:]
    return xml_text.encode("utf-8")


def _generate_docx(
    template_path: Path,
    output_path: Path,
    context: dict[str, str],
    service_rows: list[dict[str, str]] | None = None,
    cleanup_xml: bool = False,
) -> None:
    with zipfile.ZipFile(template_path, "r") as source_zip:
        with zipfile.ZipFile(output_path, "w", compression=zipfile.ZIP_DEFLATED) as target_zip:
            for item in source_zip.infolist():
                file_bytes = source_zip.read(item.filename)
                if item.filename == "word/document.xml":
                    xml_text = file_bytes.decode("utf-8")
                    namespace_declarations = _document_namespace_declarations(xml_text)
                    xml_text = _strike_unadmitted_gto_lines(xml_text, context)
                    xml_text = _replace_text_tokens(xml_text, context, xml_escape=True)
                    xml_text = _replace_chairman_082_static_lines(template_path, xml_text, context)
                    xml_text = _replace_chairman_082_static_doctor(template_path, xml_text, context)
                    xml_text = _replace_prof_29n_static_doctor_names(xml_text, context)
                    xml_text = _replace_certificate_086_static_doctor_names(xml_text, context)
                    if cleanup_xml:
                        xml_text = _cleanup_contract_xml(xml_text)
                        xml_text = _fill_contract_client_named_form(xml_text, context)
                        xml_text = _fill_contract_client_sex_forms(xml_text, context)
                    needs_tree_pass = (
                        "[" in xml_text
                        or _has_context_bookmarks(xml_text, context)
                        or (
                            bool(service_rows)
                            and "qdfOrderServices_Ordinal_Service_Quantity_ServiceDate" in xml_text
                        )
                    )
                    if needs_tree_pass:
                        try:
                            tree = ET.ElementTree(ET.fromstring(xml_text))
                            tree = _replace_paragraph_tokens(tree, context)
                            tree = _replace_text_node_tokens(tree, context)
                            tree = _replace_split_token_nodes(tree, context)
                            tree = _append_bookmark_value(tree, context)
                            tree = _expand_service_rows(tree, service_rows or [])
                            file_bytes = _restore_document_namespace_declarations(
                                ET.tostring(tree.getroot(), encoding="utf-8", xml_declaration=True),
                                namespace_declarations,
                            )
                        except ParseError:
                            # Some client templates contain non-standard Word XML fragments.
                            # In that case we still keep token replacement instead of failing generation.
                            file_bytes = xml_text.encode("utf-8")
                    else:
                        file_bytes = xml_text.encode("utf-8")
                target_zip.writestr(item, file_bytes)


def _generate_xml(template_path: Path, output_path: Path, context: dict[str, str]) -> None:
    xml_text = template_path.read_text(encoding="utf-8", errors="ignore")
    xml_text = _replace_text_tokens(xml_text, context)
    for key, value in context.items():
        xml_text = xml_text.replace(f"{{{{{key}}}}}", value)
    output_path.write_text(xml_text, encoding="utf-8")


def _miac_xml_kind(template: DocumentTemplate) -> str | None:
    file_name = str(template.file_name or Path(template.file_path or "").name)
    if file_name.casefold() == MIAC_DRIVER_TEMPLATE.casefold():
        return "driver"
    if file_name.casefold() == MIAC_GUARD_TEMPLATE.casefold():
        return "guard"
    if file_name.casefold() == MIAC_GIMS_TEMPLATE.casefold():
        return "gims"
    return None


def _miac_text(value: object) -> str:
    return str(value or "").strip()


def _miac_add(parent: ET.Element, tag: str, value: object = "") -> ET.Element:
    node = ET.SubElement(parent, tag)
    node.text = _miac_text(value)
    return node


def _miac_mb_add(parent: ET.Element, tag: str, value: object = "") -> ET.Element:
    return _miac_add(parent, f"{{{MIAC_NS}}}{tag}", value)


def _miac_clean_locality(value: str) -> str:
    return re.sub(
        r"^\s*(?:г\.?|гор\.?|город|п\.?|пос\.?|поселок|посёлок|гп\.?|село|деревня)\s*",
        "",
        value,
        flags=re.IGNORECASE,
    ).strip()


def _miac_address_parts(address: str) -> dict[str, str]:
    parsed = _split_address(address)
    result = {
        "place": parsed.get("subject", ""),
        "area": parsed.get("district", ""),
        "city": _miac_clean_locality(parsed.get("city", "")),
        "town": "",
        "street": parsed.get("street", ""),
        "house": parsed.get("house", ""),
        "building": parsed.get("body", ""),
        "flat": parsed.get("apartment", ""),
    }

    town_pattern = re.compile(
        r"^\s*(?:п\.?|пос\.?|поселок|посёлок|гп\.?|село|деревня)\s+",
        re.IGNORECASE,
    )
    for part in (item.strip() for item in re.split(r",|\n", address or "")):
        if town_pattern.search(part):
            result["town"] = town_pattern.sub("", part).strip()
            if _miac_clean_locality(parsed.get("city", "")).casefold() == result["town"].casefold():
                result["city"] = ""
            break

    normalized = (address or "").casefold().replace("ё", "е")
    federal_city = ""
    if "санкт-петербург" in normalized or re.search(r"\bспб\b", normalized):
        federal_city = "Санкт-Петербург"
    elif "севастополь" in normalized:
        federal_city = "Севастополь"
    elif re.search(r"\bмосква\b", normalized):
        federal_city = "Москва"
    if federal_city:
        result["place"] = federal_city
        result["city"] = federal_city
    return result


def _miac_completed_chairman(exams: list[DoctorExam]) -> DoctorExam | None:
    return next(
        (
            exam
            for exam in exams
            if str(exam.doctor_role_id or "").strip().casefold() == "chairman"
            and bool(exam.is_completed)
            and exam.deleted_at is None
        ),
        None,
    )


def _miac_chairman_values(exams: list[DoctorExam]) -> tuple[DoctorExam | None, str, date | None, str]:
    chairman = _miac_completed_chairman(exams)
    if chairman is None:
        return None, "", None, ""
    fields = chairman.fields_json or {}
    conclusion = _first_non_empty(
        _exam_field(fields, "conclusionText", "issuedConclusion", "conclusion", "diagnosis"),
        chairman.result_text,
        chairman.diagnosis,
    )
    conclusion_date = None
    if chairman.completed_at:
        completed_at = chairman.completed_at
        if completed_at.tzinfo is not None:
            try:
                completed_at = completed_at.astimezone(ZoneInfo(settings.xml_exports_timezone))
            except (ZoneInfoNotFoundError, ValueError):
                pass
        conclusion_date = completed_at.date()
    return chairman, conclusion, conclusion_date, _miac_text(chairman.doctor_name)


def _validate_miac_values(
    *,
    client: Client,
    blank_form: BlankForm | None,
    chairman: DoctorExam | None,
    conclusion: str,
    conclusion_date: date | None,
    doctor_name: str,
) -> None:
    missing: list[str] = []
    if blank_form is None or not _miac_text(blank_form.full_number):
        missing.append("номер выданного бланка")
    if not _miac_text(client.last_name):
        missing.append("фамилия пациента")
    if not _miac_text(client.first_name):
        missing.append("имя пациента")
    if client.birth_date is None:
        missing.append("дата рождения пациента")
    if chairman is None:
        missing.append("завершённый осмотр председателя комиссии")
    if not conclusion:
        missing.append("заключение председателя комиссии")
    if conclusion_date is None:
        missing.append("дата заключения председателя комиссии")
    if not doctor_name:
        missing.append("ФИО председателя комиссии")
    if missing:
        raise ValueError("Невозможно сформировать XML МИАЦ. Заполните: " + ", ".join(missing))


def _miac_is_unfit(fields: dict, conclusion: str) -> bool:
    """Решение председателя: радиокнопка «Годен/Не годен», без неё — текст заключения.

    «Противопоказания отсутствуют» тоже содержит слово «противопоказан», поэтому
    по тексту противопоказания считаем выявленными, только если нет отрицания.
    """
    decision = _miac_text(fields.get("conclusion") or conclusion).casefold().replace("ё", "е")
    if decision.startswith(("не годен", "негоден")):
        return True
    if "противопоказан" not in decision:
        return False
    return not re.search(r"не выявлен|не установлен|не имеет|отсутств|\bнет\b", decision)


def _build_miac_guard_xml(
    client: Client,
    blank_form: BlankForm,
    exams: list[DoctorExam],
) -> ET.ElementTree:
    chairman, conclusion, conclusion_date, doctor_name = _miac_chairman_values(exams)
    _validate_miac_values(
        client=client,
        blank_form=blank_form,
        chairman=chairman,
        conclusion=conclusion,
        conclusion_date=conclusion_date,
        doctor_name=doctor_name,
    )
    address = _miac_address_parts(_miac_text(client.registration_text) or _miac_text(client.address_text))

    root = ET.Element("BlankSecurity")
    request = ET.SubElement(root, "Request")
    blank_info = ET.SubElement(request, "blankInfo")
    _miac_add(blank_info, "id", blank_form.full_number)
    duplicate = ET.SubElement(blank_info, "duplicate")
    _miac_add(duplicate, "duplicateId")
    _miac_add(duplicate, "isDuplicated", "false")
    _miac_add(blank_info, "isSpoiled", "false")

    security_blank = ET.SubElement(root, "SecurityBlank")
    user_info = ET.SubElement(security_blank, "userInfo")
    _miac_add(user_info, "surname", client.last_name)
    _miac_add(user_info, "name", client.first_name)
    _miac_add(user_info, "patronymic", client.middle_name)
    _miac_add(user_info, "birthday", client.birth_date.strftime("%d.%m.%Y"))
    address_node = ET.SubElement(security_blank, "address")
    for tag in ("place", "area", "city", "town", "street", "house", "building", "flat"):
        _miac_add(address_node, tag, address[tag])
    medical = ET.SubElement(security_blank, "medConclusion")
    _miac_add(medical, "conclusion", conclusion)
    _miac_add(medical, "dateConclusion", conclusion_date.strftime("%d.%m.%Y"))
    _miac_add(medical, "fioDoctor", doctor_name)
    return ET.ElementTree(root)


def _build_miac_driver_xml(
    client: Client,
    blank_form: BlankForm,
    exams: list[DoctorExam],
    *,
    duplicate_of: BlankForm | None = None,
) -> ET.ElementTree:
    chairman, conclusion, conclusion_date, doctor_name = _miac_chairman_values(exams)
    _validate_miac_values(
        client=client,
        blank_form=blank_form,
        chairman=chairman,
        conclusion=conclusion,
        conclusion_date=conclusion_date,
        doctor_name=doctor_name,
    )
    fields = chairman.fields_json or {}
    actual_address = _miac_text(client.address_text)
    address = _miac_address_parts(actual_address or _miac_text(client.registration_text))
    address_type = "1" if actual_address else "0"

    root = ET.Element(f"{{{SOAP_NS}}}Envelope", {"xmlns:xd": XMLDSIG_NS})
    ET.SubElement(root, f"{{{SOAP_NS}}}Header")
    body = ET.SubElement(root, f"{{{SOAP_NS}}}Body")
    request = ET.SubElement(body, f"{{{MIAC_NS}}}fillGibddBlankV4Request")
    blank_info = _miac_mb_add(request, "blankInfo")
    _miac_mb_add(blank_info, "id", blank_form.full_number)
    _miac_mb_add(blank_info, "isSpoiled", "false")
    # Дубликат утраченной справки: серия и номер первоначального бланка в том же виде, что id.
    duplicate = _miac_mb_add(blank_info, "duplicate")
    _miac_mb_add(duplicate, "isDuplicated", _bool_text(duplicate_of is not None))
    _miac_mb_add(duplicate, "duplicateId", duplicate_of.full_number if duplicate_of is not None else "")

    client_info = _miac_mb_add(request, "clientInfo")
    _miac_mb_add(client_info, "surname", client.last_name)
    _miac_mb_add(client_info, "name", client.first_name)
    _miac_mb_add(client_info, "patronymic", client.middle_name)
    _miac_mb_add(client_info, "birthday", client.birth_date.isoformat())
    address_node = _miac_mb_add(client_info, "address")
    _miac_mb_add(address_node, "type", address_type)
    for tag in ("place", "area", "city", "town", "street", "house", "building", "flat"):
        _miac_mb_add(address_node, tag, address[tag])

    # XML повторяет бумажную справку: те же строки осмотров, те же категории
    # (B открывает B1 и M) и те же отметки показаний и ограничений с оборота.
    therapist, ophthalmologist, neurologist, otolaryngologist, instrumental, laboratory = (
        _driver_certificate_lines(client, _exam_map(exams))
    )
    selected = _driver_categories_for_documents(client, exams)
    flags = _driver_flag_context_values(client, exams)
    restriction_values = {tag: bool(flags[token]) for tag, token in DRIVER_MIAC_RESTRICTION_TOKENS}
    indication_values = {tag: flags[token] == "true" for tag, token in DRIVER_MIAC_INDICATION_TOKENS}

    conclusion_node = _miac_mb_add(request, "conclusion")
    inspection = _miac_mb_add(conclusion_node, "inspectionResult")
    # Психиатра и нарколога пациент проходит в диспансере. В образце заказчика,
    # который МИАЦ принял, эти две строки заполнены постоянным текстом.
    for tag, value in (
        ("therapist", therapist),
        ("ophthalmologist", ophthalmologist),
        ("psychiatrist", "Обследование врачом-психиатром"),
        ("narcologist", "Обследование врачом-психиатром-наркологом"),
        ("neurologist", neurologist),
        ("otorhinolaryngologist", otolaryngologist),
        ("instrumentalResearch", instrumental),
        ("laboratoryTest", laboratory),
    ):
        _miac_mb_add(inspection, tag, value)

    medical = _miac_mb_add(conclusion_node, "medConclusion")
    _miac_mb_add(medical, "contraindication", _bool_text(_miac_is_unfit(fields, conclusion)))
    _miac_mb_add(medical, "indication", _bool_text(any(indication_values.values())))
    _miac_mb_add(medical, "restriction", _bool_text(any(restriction_values.values())))
    _miac_mb_add(medical, "returnLicence", _bool_text(_truthy_driver_value(fields.get("licenseRevoked"))))
    _miac_mb_add(medical, "dateConclusion", conclusion_date.isoformat())
    _miac_mb_add(medical, "fioDoctor", doctor_name)

    category_node = _miac_mb_add(request, "category")
    categories = _miac_mb_add(category_node, "category")
    for tag, category in DRIVER_MIAC_CATEGORIES:
        _miac_mb_add(categories, tag, _bool_text(category in selected))
    _miac_mb_add(categories, "cat_tractor", _bool_text(_truthy_driver_value(fields.get("categoryTractor"))))
    _miac_mb_add(categories, "cat_vehicle", "false")
    _miac_mb_add(categories, "cat_ship", flags["DriveShipCalc"])

    subcategories = _miac_mb_add(category_node, "subCategory")
    for tag, category in DRIVER_MIAC_SUBCATEGORIES:
        _miac_mb_add(subcategories, tag, _bool_text(category in selected))

    restrictions = _miac_mb_add(request, "restrictions")
    for tag, value in restriction_values.items():
        _miac_mb_add(restrictions, tag, _bool_text(value))
    indications = _miac_mb_add(request, "indications")
    for tag, value in indication_values.items():
        _miac_mb_add(indications, tag, _bool_text(value))
    return ET.ElementTree(root)


def _build_miac_gims_xml(
    client: Client,
    blank_form: BlankForm,
    exams: list[DoctorExam],
) -> ET.ElementTree:
    chairman, conclusion, conclusion_date, doctor_name = _miac_chairman_values(exams)
    _validate_miac_values(
        client=client,
        blank_form=blank_form,
        chairman=chairman,
        conclusion=conclusion,
        conclusion_date=conclusion_date,
        doctor_name=doctor_name,
    )
    snils = "".join(char for char in _miac_text(getattr(client, "snils", "")) if char.isdigit())
    if len(snils) != 11:
        raise ValueError("Невозможно сформировать XML МИАЦ. Заполните: корректный СНИЛС пациента (11 цифр)")

    fields = chairman.fields_json or {}
    actual_address = _miac_text(client.address_text)
    address = _miac_address_parts(actual_address or _miac_text(client.registration_text))
    address_type = "1" if actual_address else "0"
    restriction_keys = (
        "restrictionOnManagement",
        "restrictionAM",
        "restrictionBBE",
        "restrictionCCE",
        "restrictionNoHands",
        "restrictionNoLegs",
    )
    # «Лишение прав» отмечают в карточке клиента, председателю оно приходит как licenseRevoked.
    reexamination_keys = ("reexaminationAfterBan", "licenseRevoked", "returnLicence", "returnLicense")

    root = ET.Element(f"{{{MIAC_NS}}}fillShipBlankRequset")
    blank_info = _miac_mb_add(root, "blankInfo")
    _miac_mb_add(blank_info, "id", blank_form.full_number)
    # В образце ГИМС от МИАЦ у неповторного бланка нет поля duplicateId.
    duplicate = _miac_mb_add(blank_info, "duplicate")
    _miac_mb_add(duplicate, "isDuplicated", "false")
    _miac_mb_add(blank_info, "isSpoiled", "false")

    client_info = _miac_mb_add(root, "clientInfo")
    _miac_mb_add(client_info, "surname", client.last_name)
    _miac_mb_add(client_info, "name", client.first_name)
    _miac_mb_add(client_info, "patronymic", client.middle_name)
    _miac_mb_add(client_info, "birthday", client.birth_date.strftime("%d.%m.%Y"))
    _miac_mb_add(client_info, "snils", snils)
    address_node = _miac_mb_add(client_info, "address")
    _miac_mb_add(address_node, "type", address_type)
    for tag in ("place", "area"):
        _miac_mb_add(address_node, tag, address[tag])
    _miac_mb_add(address_node, "town", address["town"] or address["city"])
    for tag in ("street", "house", "building", "flat"):
        _miac_mb_add(address_node, tag, address[tag])

    conclusion_node = _miac_mb_add(root, "conclusion")
    medical = _miac_mb_add(conclusion_node, "medConclusion")
    _miac_mb_add(medical, "contraindicationToManagement", _bool_text(_miac_is_unfit(fields, conclusion)))
    _miac_mb_add(
        medical,
        "restrictionOnManagement",
        _bool_text(any(_truthy_driver_value(fields.get(key)) for key in restriction_keys)),
    )
    _miac_mb_add(
        medical,
        "reexaminationAfterBan",
        _bool_text(any(_truthy_driver_value(fields.get(key)) for key in reexamination_keys)),
    )
    _miac_mb_add(medical, "dateConclusion", conclusion_date.strftime("%d.%m.%Y"))
    _miac_mb_add(medical, "fioDoctor", doctor_name)
    return ET.ElementTree(root)


def _generate_miac_xml(
    output_path: Path,
    *,
    kind: str,
    client: Client,
    blank_form: BlankForm,
    exams: list[DoctorExam],
    duplicate_of: BlankForm | None = None,
) -> None:
    if kind == "driver":
        tree = _build_miac_driver_xml(client, blank_form, exams, duplicate_of=duplicate_of)
    elif kind == "gims":
        tree = _build_miac_gims_xml(client, blank_form, exams)
    else:
        tree = _build_miac_guard_xml(client, blank_form, exams)
    ET.indent(tree, space="   ")
    # Пишем так же, как образец заказчика, который МИАЦ уже принял: заголовок
    # в двойных кавычках и пустое поле парой тегов <mb:town></mb:town>.
    body = ET.tostring(tree.getroot(), encoding="unicode", short_empty_elements=False)
    output_path.write_bytes(f'<?xml version="1.0" encoding="UTF-8"?>\n{body}\n'.encode("utf-8"))


def miac_xml_blank_type(kind: str) -> str | None:
    return {
        "driver": BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE,
        "guard": BLANK_TYPE_GUARD_MEDICAL_CERTIFICATE,
        "gims": BLANK_TYPE_GIMS_MEDICAL_CERTIFICATE,
    }.get(kind)


def miac_xml_templates_by_blank_type(db: Session) -> dict[str, DocumentTemplate]:
    """Активные XML-шаблоны МИАЦ, разложенные по типу номерного бланка."""

    templates: dict[str, DocumentTemplate] = {}
    for template in db.execute(
        select(DocumentTemplate)
        .where(func.lower(DocumentTemplate.template_type) == "xml")
        .order_by(DocumentTemplate.is_active.desc(), DocumentTemplate.id.desc())
    ).scalars().all():
        kind = _miac_xml_kind(template)
        blank_type = miac_xml_blank_type(kind) if kind else None
        if blank_type is not None:
            templates.setdefault(blank_type, template)
    return templates


MIAC_XML_REPLACED_REASON = "rebuilt"
_UNSAFE_FILE_NAME_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f\s]+')


def _miac_xml_file_stem(blank_form: BlankForm) -> str:
    stem = _UNSAFE_FILE_NAME_CHARS.sub("_", str(blank_form.full_number or "")).strip("._")
    return stem or f"blank_{blank_form.id}"


def _publish_miac_xml_by_blank_number(db: Session, source_path: Path, blank_form: BlankForm) -> Path:
    """Переносит готовый XML МИАЦ в файл с именем по номеру бланка: «<номер>.xml».

    Перепечатка того же бланка заменяет его прошлый файл: прежняя запись
    помечается заменённой, и в выгрузке остаётся один, последний, файл бланка.
    Если имя уже занято другим бланком с тем же номером (другой тип или центр),
    к имени добавляется id бланка.
    """

    stem = _miac_xml_file_stem(blank_form)
    candidates = [source_path.parent / f"{stem}.xml", source_path.parent / f"{stem}_{blank_form.id}.xml"]
    for target in candidates:
        resolved = str(target.resolve())
        holders = db.execute(
            select(GeneratedDocument).where(
                GeneratedDocument.file_path == resolved,
                GeneratedDocument.file_deleted_at.is_(None),
            )
        ).scalars().all()
        if any(holder.blank_form_id != blank_form.id for holder in holders):
            continue
        source_path.replace(target)
        now = datetime.now(ZoneInfo("UTC"))
        for holder in holders:
            holder.file_deleted_at = now
            holder.file_delete_reason = MIAC_XML_REPLACED_REASON
            db.add(holder)
        return target
    return source_path


def generate_miac_xml_for_blank(
    db: Session,
    *,
    template: DocumentTemplate,
    blank_form: BlankForm,
    output_dir: Path,
) -> GeneratedDocument:
    """XML МИАЦ по уже выданному бланку из текущих данных базы.

    Без журналов, медкарты и выдачи номеров: их сделала печать справки, а дневную
    выгрузку пересобирают сколько угодно раз после правки данных клиента.
    """

    kind = _miac_xml_kind(template)
    if kind is None:
        raise ValueError(f"Шаблон {template.name!r} не является XML-шаблоном МИАЦ")

    client = db.get(Client, blank_form.client_id) if blank_form.client_id else None
    if client is None or client.deleted_at is not None:
        raise ValueError("Клиент бланка не найден")
    encounter = db.get(Encounter, blank_form.encounter_id) if blank_form.encounter_id else None
    if encounter is None or encounter.deleted_at is not None:
        raise ValueError("Обращение бланка не найдено")

    exams = list(_load_encounter_document_values(db, client, encounter)["exams"])

    output_dir.mkdir(parents=True, exist_ok=True)
    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    output_file_name = f"{Path(template.file_name).stem}_{client.id}_{blank_form.id}_{timestamp}.xml"
    output_path = output_dir / output_file_name

    try:
        _generate_miac_xml(
            output_path,
            kind=kind,
            client=client,
            blank_form=blank_form,
            exams=exams,
            duplicate_of=duplicate_original_of(db, blank_form),
        )
    except Exception:
        output_path.unlink(missing_ok=True)
        raise
    output_path = _publish_miac_xml_by_blank_number(db, output_path, blank_form)
    output_file_name = output_path.name

    generated_document = GeneratedDocument(
        encounter_id=encounter.id,
        client_id=client.id,
        template_id=template.id,
        document_number=blank_form.full_number,
        series=blank_form.series,
        file_name=output_file_name,
        file_path=str(output_path.resolve()),
        generated_by_user_id=1,
        blank_form_id=blank_form.id,
        blank_number_snapshot=blank_form.full_number,
    )
    db.add(generated_document)
    db.flush()
    return generated_document


def _resolve_miac_issued_blank(
    db: Session,
    *,
    blank_type: str,
    client_id: int,
    encounter_id: int,
    center_id: int,
    blank_form_id: int | None,
) -> BlankForm:
    if blank_form_id is not None:
        form = db.get(BlankForm, blank_form_id)
    else:
        form = db.execute(
            select(BlankForm)
            .where(
                BlankForm.blank_type == blank_type,
                BlankForm.client_id == client_id,
                BlankForm.encounter_id == encounter_id,
                BlankForm.center_id == center_id,
                BlankForm.status == BLANK_STATUS_ISSUED,
            )
            .order_by(BlankForm.issued_at.desc(), BlankForm.id.desc())
            .limit(1)
        ).scalar_one_or_none()
    if form is None:
        raise ValueError("XML МИАЦ формируется только для уже выданного номерного бланка")
    if (
        form.status != BLANK_STATUS_ISSUED
        or form.blank_type != blank_type
        or form.client_id != client_id
        or form.encounter_id != encounter_id
        or form.center_id != center_id
    ):
        raise ValueError("Выбранный бланк не является выданным бланком этого пациента и обращения")
    return form


def _xml_export_date_folder() -> str:
    try:
        tzinfo = ZoneInfo(settings.xml_exports_timezone)
    except ZoneInfoNotFoundError:
        tzinfo = ZoneInfo("Europe/Moscow")
    return datetime.now(tzinfo).date().isoformat()


class _XlsxSheetAdapter:
    def __init__(self, worksheet):
        self.worksheet = worksheet
        self.name = worksheet.title

    @property
    def nrows(self) -> int:
        return self.worksheet.max_row

    @property
    def ncols(self) -> int:
        return self.worksheet.max_column

    @property
    def merged_cells(self) -> list[tuple[int, int, int, int]]:
        return [
            (cell_range.min_row - 1, cell_range.max_row, cell_range.min_col - 1, cell_range.max_col)
            for cell_range in self.worksheet.merged_cells.ranges
        ]

    def cell_value(self, row_index: int, col_index: int):
        value = self.worksheet.cell(row=row_index + 1, column=col_index + 1).value
        return "" if value is None else value

    def _writable_cell(self, row_index: int, col_index: int):
        row = row_index + 1
        column = col_index + 1
        cell = self.worksheet.cell(row=row, column=column)
        if not isinstance(cell, MergedCell):
            return cell
        for cell_range in self.worksheet.merged_cells.ranges:
            if cell.coordinate in cell_range:
                return self.worksheet.cell(row=cell_range.min_row, column=cell_range.min_col)
        return cell

    def write_cell(self, row_index: int, col_index: int, value: object) -> None:
        cell = self._writable_cell(row_index, col_index)
        if isinstance(cell, MergedCell):
            return
        cell.value = value

    def write(self, row_index: int, col_index: int, value: object, style=None) -> None:
        self.write_cell(row_index, col_index, value)

    def write_merge(
        self,
        start_row: int,
        end_row: int,
        start_col: int,
        end_col: int,
        value: object,
        style=None,
    ) -> None:
        start = f"{get_column_letter(start_col + 1)}{start_row + 1}"
        end = f"{get_column_letter(end_col + 1)}{end_row + 1}"
        range_name = f"{start}:{end}"
        if not any(str(cell_range) == range_name for cell_range in self.worksheet.merged_cells.ranges):
            self.worksheet.merge_cells(range_name)
        self.write_cell(start_row, start_col, value)


class _XlsxBookAdapter:
    is_xlsx = True

    def __init__(self, workbook):
        self.workbook = workbook

    def sheet_names(self) -> list[str]:
        return list(self.workbook.sheetnames)

    def sheets(self) -> list[_XlsxSheetAdapter]:
        return [_XlsxSheetAdapter(sheet) for sheet in self.workbook.worksheets]

    def sheet_by_index(self, index: int) -> _XlsxSheetAdapter:
        return _XlsxSheetAdapter(self.workbook.worksheets[index])

    def get_sheet(self, index: int) -> _XlsxSheetAdapter:
        return self.sheet_by_index(index)

    def save(self, output_path: str | Path) -> None:
        self.workbook.save(output_path)

    def keep_only_sheets(self, target_sheet_names: tuple[str, ...]) -> None:
        kept_sheet = next((self.workbook[name] for name in target_sheet_names if name in self.workbook.sheetnames), None)
        if kept_sheet is None:
            raise ValueError(f"В шаблоне не найден лист для печати: {target_sheet_names[0]}")
        for sheet in list(self.workbook.worksheets):
            if sheet is not kept_sheet:
                self.workbook.remove(sheet)
        self.workbook.active = 0

    def iter_auto_markers(self) -> list[tuple[int, object, int, int, str]]:
        markers: list[tuple[int, object, int, int, str]] = []
        for sheet_index, worksheet in enumerate(self.workbook.worksheets):
            source_sheet = _XlsxSheetAdapter(worksheet)
            seen_merges: set[str] = set()
            for row in worksheet.iter_rows():
                for cell in row:
                    if not _xlsx_cell_is_yellow(cell):
                        continue
                    row_index = cell.row - 1
                    col_index = cell.column - 1
                    merge = next((cell_range for cell_range in worksheet.merged_cells.ranges if cell.coordinate in cell_range), None)
                    if merge is not None:
                        merge_key = str(merge)
                        if merge_key in seen_merges:
                            continue
                        seen_merges.add(merge_key)
                        row_index = merge.min_row - 1
                        col_index = merge.min_col - 1
                    label = _normalize_xls_auto_label(source_sheet.cell_value(row_index, col_index))
                    if "авто" in label:
                        markers.append((sheet_index, source_sheet, row_index, col_index, label))
        return markers


def _xlsx_cell_is_yellow(cell) -> bool:
    fill = cell.fill
    if fill is None or fill.fill_type in (None, "none"):
        return False
    color = fill.fgColor
    if color is None:
        return False
    if color.type == "indexed":
        return color.indexed == 13
    rgb = str(color.rgb or "").upper()
    return rgb in {"FFFFFF00", "FFFF00"}


def _write_xls_cell(target_sheet, source_sheet, row_index: int, col_index: int, value: object, style=None) -> None:
    if hasattr(target_sheet, "write_cell"):
        target_sheet.write_cell(row_index, col_index, value)
        return

    existing_xf_idx = None
    existing_row = target_sheet._Worksheet__rows.get(row_index)
    if existing_row is not None:
        existing_cell = existing_row._Row__cells.get(col_index)
        if existing_cell is not None:
            existing_xf_idx = getattr(existing_cell, "xf_idx", None)

    if style is not None:
        target_sheet.write(row_index, col_index, value, style)
        return

    target_sheet.write(row_index, col_index, value)
    row = target_sheet._Worksheet__rows.get(row_index)
    if row is None:
        return
    cell = row._Row__cells.get(col_index)
    if cell is None:
        return
    if existing_xf_idx is not None:
        cell.xf_idx = existing_xf_idx
        return
    try:
        cell.xf_idx = source_sheet.cell_xf_index(row_index, col_index)
    except IndexError:
        # Some legacy sheets have blank trailing rows without style metadata.
        # In that case we keep the written value without cloning formatting.
        return


def _xls_cell_style(
    source_book,
    source_sheet,
    row_index: int,
    col_index: int,
    *,
    shrink_to_fit: bool | None = None,
    num_format_str: str | None = None,
):
    if getattr(source_book, "is_xlsx", False):
        return None

    xf = source_book.xf_list[source_sheet.cell_xf_index(row_index, col_index)]
    style = xlwt.XFStyle()

    if num_format_str is not None:
        style.num_format_str = num_format_str
    else:
        try:
            style.num_format_str = source_book.format_map[xf.format_key].format_str
        except KeyError:
            pass

    source_font = source_book.font_list[xf.font_index]
    font = xlwt.Font()
    font.height = source_font.height
    font.italic = bool(source_font.italic)
    font.struck_out = bool(source_font.struck_out)
    font.outline = bool(source_font.outline)
    font.shadow = bool(source_font.shadow)
    font.colour_index = source_font.colour_index
    font.bold = bool(source_font.bold)
    font._weight = source_font.weight
    font.escapement = source_font.escapement
    font.underline = source_font.underline_type
    font.family = source_font.family
    font.charset = source_font.character_set
    font.name = source_font.name
    style.font = font

    source_alignment = xf.alignment
    alignment = xlwt.Alignment()
    alignment.horz = source_alignment.hor_align
    alignment.vert = source_alignment.vert_align
    alignment.dire = source_alignment.text_direction
    alignment.rota = source_alignment.rotation
    alignment.wrap = source_alignment.text_wrapped
    should_shrink = source_alignment.shrink_to_fit if shrink_to_fit is None else shrink_to_fit
    alignment.shri = xlwt.Alignment.SHRINK_TO_FIT if should_shrink else 0
    alignment.inde = source_alignment.indent_level
    style.alignment = alignment

    source_border = xf.border
    borders = xlwt.Borders()
    borders.left = source_border.left_line_style
    borders.right = source_border.right_line_style
    borders.top = source_border.top_line_style
    borders.bottom = source_border.bottom_line_style
    borders.diag = source_border.diag_line_style
    borders.left_colour = source_border.left_colour_index
    borders.right_colour = source_border.right_colour_index
    borders.top_colour = source_border.top_colour_index
    borders.bottom_colour = source_border.bottom_colour_index
    borders.diag_colour = source_border.diag_colour_index
    borders.need_diag1 = source_border.diag_down
    borders.need_diag2 = source_border.diag_up
    style.borders = borders

    source_background = xf.background
    pattern = xlwt.Pattern()
    pattern.pattern = source_background.fill_pattern
    pattern.pattern_fore_colour = source_background.pattern_colour_index
    pattern.pattern_back_colour = source_background.background_colour_index
    style.pattern = pattern

    source_protection = xf.protection
    protection = xlwt.Protection()
    protection.cell_locked = source_protection.cell_locked
    protection.formula_hidden = source_protection.formula_hidden
    style.protection = protection

    return style


def _xls_shrink_to_fit_style(source_book, source_sheet, row_index: int, col_index: int):
    return _xls_cell_style(source_book, source_sheet, row_index, col_index, shrink_to_fit=True)


def _copy_xls_target_cell_style(target_sheet, target_row: int, target_col: int, source_row: int, source_col: int) -> None:
    if hasattr(target_sheet, "write_cell"):
        return

    target_row_obj = target_sheet._Worksheet__rows.get(target_row)
    if target_row_obj is None:
        return
    target_cell = target_row_obj._Row__cells.get(target_col)
    if target_cell is None:
        return

    source_row_obj = target_sheet._Worksheet__rows.get(source_row)
    if source_row_obj is None:
        return
    source_cell = source_row_obj._Row__cells.get(source_col)
    if source_cell is None:
        return
    source_xf_idx = getattr(source_cell, "xf_idx", None)
    if source_xf_idx is not None:
        target_cell.xf_idx = source_xf_idx


def _amb_text_date(value: date | datetime | None) -> str:
    """Дата текстом для карты 25у: в её клетках без формата даты выходит серийный номер."""
    if value in (None, ""):
        return ""
    if isinstance(value, datetime):
        value = value.date()
    if value <= date(1900, 1, 1):
        return ""
    return value.strftime("%d.%m.%Y")


def _amb_street_line(context: dict[str, str], address: str) -> str:
    """Строка «улица» карты 25у: в шаблоне нет клеток дома, корпуса и квартиры,
    поэтому они идут за улицей, как и раньше."""
    street = context.get("StreetCalc", "")
    if not street:
        return address
    house = context.get("HouseNumberCalc", "")
    body = context.get("HouseBodyCalc", "")
    apartment = context.get("ApartmentNumberCalc", "")
    return ", ".join(
        part
        for part in [street, house, f"корп. {body}" if body else "", f"кв. {apartment}" if apartment else ""]
        if part
    )


def _xls_excel_date(value: date | datetime | str | None) -> float | str:
    if value in (None, ""):
        return ""
    if isinstance(value, datetime):
        value = value.date()
    if not isinstance(value, date):
        return str(value)
    if value <= date(1900, 1, 1):
        return ""
    if value < date(1900, 3, 1):
        return value.strftime("%d.%m.%y")
    return xldate.xldate_from_date_tuple((value.year, value.month, value.day), 0)


def _prof_xls_display_date(value: date | datetime | str | None) -> str:
    if value in (None, ""):
        return ""
    if isinstance(value, datetime):
        value = value.date()
    if isinstance(value, date):
        return value.strftime("%d.%m.%y")
    return str(value)


def _exam_field(fields: dict, *keys: str) -> str:
    lowered = {str(key).lower(): value for key, value in fields.items()}
    for key in keys:
        value = fields.get(key)
        if value in (None, ""):
            value = lowered.get(key.lower())
        if value not in (None, ""):
            return str(value).strip()
    return ""


def _build_exam_export(exam: DoctorExam | None) -> dict[str, object]:
    if exam is None:
        return {
            "date": "",
            "title": "",
            "complaints": "",
            "anamnesis": "",
            "objective": "",
            "diagnosis": "",
            "doctor": "",
        }

    fields = exam.fields_json or {}
    result_text = str(exam.result_text or "").strip()
    diagnosis = (
        str(exam.diagnosis or "").strip()
        or _exam_field(fields, "diagnosis", "diagnosisShort", "diagnosisText", "diagnoz", "conclusion")
        or result_text
    )
    objective = (
        _exam_field(
            fields,
            "objective",
            "objectiveData",
            "objectiveText",
            "status",
            "statusLocalis",
            "inspection",
            "exam",
            "result",
        )
        or result_text
    )
    return {
        "date": exam.completed_at.date() if exam.completed_at else "",
        "title": _exam_field(fields, "conclusionTitle", "title", "caption"),
        "complaints": _exam_field(fields, "complaints", "complaint", "complaintsText"),
        "anamnesis": _exam_field(fields, "anamnesis", "anamnesisText", "history", "anamnesisVitae"),
        "objective": objective,
        "diagnosis": diagnosis,
        "doctor": str(exam.doctor_name or "").strip(),
    }


def _prof_extract_exam_date(exam: DoctorExam, encounter: Encounter | None) -> object:
    if exam.completed_at:
        return exam.completed_at.date()
    if encounter is not None:
        return encounter.encounter_date
    return ""


def _prof_extract_exam_conclusion(exam: DoctorExam) -> str:
    fields = exam.fields_json or {}
    conclusion = _exam_field(fields, "conclusion", "result", "decision", "fit")
    if not conclusion:
        conclusion = str(exam.result_text or exam.diagnosis or "").strip()

    normalized = conclusion.strip().lower()
    if normalized == "годен":
        return "годен"
    if normalized == "не годен":
        return "не годен"
    return conclusion


def _prof_extract_doctor_name(client: Client | None, role_id: str, exam_data: dict[str, object]) -> str:
    exam_doctor = str(exam_data.get("doctor") or "").strip()
    generic_exam_names = {
        str(role_id or "").strip().casefold(),
        next(
            (
                specialty.casefold()
                for candidate_role_id, specialty, _ in PROF_EXTRACT_DOCTOR_ROWS
                if candidate_role_id == role_id
            ),
            "",
        ),
        "врач",
    }
    if exam_doctor and exam_doctor.casefold() not in generic_exam_names:
        return exam_doctor

    client_field = PROF_EXTRACT_CLIENT_DOCTOR_FIELDS.get(role_id)
    if client is not None and client_field:
        client_value = str(getattr(client, client_field, "") or "").strip()
        if client_value:
            return client_value
    return ""


def _exam_export_with_client_doctor(
    exam: DoctorExam | None,
    client: Client | None,
    role_id: str,
) -> dict[str, object]:
    data = _build_exam_export(exam)
    data["doctor"] = _prof_extract_doctor_name(client, role_id, data)
    return data


def _exam_conclusion_line_for_role(
    exam: DoctorExam | None,
    client: Client | None,
    role_id: str,
    fallback: str = "Противопоказания отсутствуют",
) -> str:
    data = _exam_export_with_client_doctor(exam, client, role_id)
    doctor = str(data.get("doctor") or "").strip()
    conclusion = _first_non_empty(data.get("diagnosis"), data.get("objective"), data.get("title"), fallback)
    return " ".join(part for part in [doctor, conclusion] if part).strip()


def _prof_extract_doctor_row_values(
    exams_by_role: dict[str, DoctorExam],
    encounter: Encounter | None,
    client: Client | None = None,
    required_doctors: dict[str, str] | None = None,
) -> list[tuple[int, str, object, str]]:
    """Строки таблицы «План осмотра» по врачам с отметкой на главном экране.

    Врач с закрытым осмотром идёт с датой и заключением. Врач с открытой
    карточкой и врач, которого требуют услуги обращения, но осмотра у него ещё
    нет (``required_doctors``: код специальности -> ФИО из справочника центра),
    идут с одной фамилией, а дата и заключение остаются пустыми. Снятый с
    обращения врач в таблицу не попадает, пока его осмотр не закрыт.
    """

    rows: list[tuple[int, str, object, str]] = []
    row_indices = [row_index for _, _, row_index in PROF_EXTRACT_DOCTOR_ROWS]
    suppressed_roles = {
        str(role_id or "").strip() for role_id in (getattr(encounter, "suppressed_doctor_role_ids", None) or [])
    }
    required_doctors = required_doctors or {}
    for role_id, specialty, row_index in PROF_EXTRACT_DOCTOR_ROWS:
        exam = exams_by_role.get(role_id)
        completed = exam is not None and exam.is_completed
        if not completed and (role_id in suppressed_roles or (exam is None and role_id not in required_doctors)):
            continue

        exam_data = _build_exam_export(exam) if exam is not None else {"doctor": required_doctors.get(role_id, "")}
        doctor_name = _prof_extract_doctor_name(client, role_id, exam_data)
        doctor_line = " ".join(part for part in [specialty, doctor_name] if part).strip()
        target_row_index = row_indices[len(rows)]
        rows.append(
            (
                target_row_index,
                doctor_line,
                _prof_extract_exam_date(exam, encounter) if completed else "",
                _prof_extract_exam_conclusion(exam) if completed else "",
            )
        )
    return rows


def _prof_amb_exam_block_values(
    exams_by_role: dict[str, DoctorExam],
    encounter: Encounter | None,
    client: Client | None = None,
) -> list[tuple[str, dict[str, object]]]:
    blocks: list[tuple[str, dict[str, object]]] = []
    for role_id, specialty, _ in PROF_EXTRACT_DOCTOR_ROWS:
        exam = exams_by_role.get(role_id)
        if exam is None or not exam.is_completed:
            continue

        data = _build_exam_export(exam)
        data["doctor"] = _prof_extract_doctor_name(client, role_id, data)
        if not data.get("date"):
            data["date"] = _prof_extract_exam_date(exam, encounter)
        if not str(data.get("title") or "").strip():
            data["title"] = f"Врач {specialty.lower()}"
        blocks.append((role_id, data))
    return blocks


def _is_rural_address(*parts: str) -> bool:
    text = " ".join(part for part in parts if part).lower()
    return bool(re.search(r"\b(пос|пгт|село|дер|деревня|снт|рп|гп)\b", text))


def _split_policy(policy: str) -> tuple[str, str]:
    cleaned = re.sub(r"\s+", " ", str(policy or "").strip())
    if not cleaned:
        return "", ""
    parts = cleaned.split(" ", 1)
    if len(parts) == 1:
        digits = re.sub(r"\D", "", parts[0])
        if len(digits) > 10:
            return digits[:-10], digits[-10:]
        return "", parts[0]
    return parts[0], parts[1]


def _split_document(series: str, number: str) -> tuple[str, str]:
    merged = " ".join(part for part in [str(series or "").strip(), str(number or "").strip()] if part).strip()
    digits = re.sub(r"\D", "", merged)
    if len(digits) >= 10:
        return digits[:4], digits[4:10]
    return str(series or "").strip(), str(number or "").strip()


def _clear_xls_cells(target_sheet, source_sheet, coordinates: list[tuple[int, int]]) -> None:
    for row_index, col_index in coordinates:
        _write_xls_cell(target_sheet, source_sheet, row_index, col_index, "")


def _prof_amb_doctor_name_range(doctor_cell: tuple[int, int]) -> tuple[int, int, int]:
    row_index, col_index = doctor_cell
    end_col = 62 if col_index >= 32 else 31
    return row_index, col_index, end_col


def _fill_exam_block(
    target_sheet,
    source_sheet,
    data: dict[str, object],
    *,
    source_book=None,
    date_cell: tuple[int, int],
    title_cell: tuple[int, int],
    complaints_cell: tuple[int, int],
    anamnesis_cell: tuple[int, int],
    objective_cell: tuple[int, int],
    diagnosis_cell: tuple[int, int],
    doctor_cell: tuple[int, int],
) -> None:
    date_style = (
        _xls_cell_style(source_book, source_sheet, *date_cell, shrink_to_fit=False, num_format_str="@")
        if source_book is not None
        else None
    )
    _write_xls_cell(target_sheet, source_sheet, *date_cell, _prof_xls_display_date(data.get("date")), date_style)
    _write_xls_cell(target_sheet, source_sheet, *title_cell, str(data.get("title") or ""))
    _write_xls_cell(target_sheet, source_sheet, *complaints_cell, str(data.get("complaints") or ""))
    _write_xls_cell(target_sheet, source_sheet, *anamnesis_cell, str(data.get("anamnesis") or ""))
    _write_xls_cell(target_sheet, source_sheet, *objective_cell, str(data.get("objective") or ""))
    _write_xls_cell(target_sheet, source_sheet, *diagnosis_cell, str(data.get("diagnosis") or ""))
    doctor_value = str(data.get("doctor") or "").strip()
    doctor_row, doctor_start_col, doctor_end_col = _prof_amb_doctor_name_range(doctor_cell)
    doctor_style = (
        _xls_cell_style(source_book, source_sheet, *doctor_cell, shrink_to_fit=False)
        if source_book is not None
        else None
    )
    if doctor_value and source_book is not None and doctor_end_col > doctor_start_col:
        target_sheet.write_merge(doctor_row, doctor_row, doctor_start_col, doctor_end_col, doctor_value, doctor_style)
    elif doctor_value:
        _write_xls_cell(target_sheet, source_sheet, *doctor_cell, doctor_value, doctor_style)
    else:
        _clear_xls_cells(
            target_sheet,
            source_sheet,
            [(doctor_row, col_index) for col_index in range(doctor_start_col, doctor_end_col + 1)],
        )


def _clear_prof_amb_exam_block(target_sheet, source_sheet, block: dict[str, tuple[int, int]]) -> None:
    date_cell = block["date_cell"]
    title_cell = block["title_cell"]
    doctor_cell = block["doctor_cell"]
    label_col = max(0, title_cell[1] - 9)
    end_col = min(source_sheet.ncols, label_col + 31)
    coordinates: set[tuple[int, int]] = set(block.values())
    doctor_row, doctor_start_col, doctor_end_col = _prof_amb_doctor_name_range(doctor_cell)
    coordinates.update((doctor_row, col_index) for col_index in range(doctor_start_col, doctor_end_col + 1))
    for row_index in range(date_cell[0], doctor_cell[0] + 1):
        for col_index in range(label_col, end_col):
            if source_sheet.cell_value(row_index, col_index) not in ("", None):
                coordinates.add((row_index, col_index))
    _clear_xls_cells(target_sheet, source_sheet, sorted(coordinates))


def _hide_prof_amb_unused_trailing_rows(target_sheet, source_sheet, source_book, used_block_count: int) -> None:
    paired_blocks = PROF_AMB_EXAM_BLOCKS[2::2]
    used_paired_block_count = max(0, used_block_count - 2)
    visible_row_group_count = (used_paired_block_count + 1) // 2
    if visible_row_group_count >= len(paired_blocks):
        return

    first_hidden_row = paired_blocks[visible_row_group_count]["date_cell"][0] - 1
    last_hidden_row = PROF_AMB_EXAM_BLOCKS[-1]["doctor_cell"][0]
    for row_index in range(first_hidden_row, last_hidden_row + 1):
        if hasattr(target_sheet, "worksheet"):
            for col_index in range(source_sheet.ncols):
                source_cell = source_sheet.worksheet.cell(row=row_index + 1, column=col_index + 1)
                if not source_cell.border.left.style and not source_cell.border.right.style:
                    continue
                target_cell = target_sheet.worksheet.cell(row=row_index + 1, column=col_index + 1)
                border = copy_object(target_cell.border)
                border.left = copy_object(border.left)
                border.left.style = None
                border.right = copy_object(border.right)
                border.right.style = None
                target_cell.border = border
            target_sheet.worksheet.row_dimensions[row_index + 1].hidden = True
        else:
            for col_index in range(source_sheet.ncols):
                xf = source_book.xf_list[source_sheet.cell_xf_index(row_index, col_index)]
                if not xf.border.left_line_style and not xf.border.right_line_style:
                    continue
                style = _xls_cell_style(source_book, source_sheet, row_index, col_index)
                style.borders.left = xlwt.Borders.NO_LINE
                style.borders.right = xlwt.Borders.NO_LINE
                _write_xls_cell(target_sheet, source_sheet, row_index, col_index, "", style)
            target_sheet.row(row_index).hidden = 1


def _write_xls_pairs(target_sheet, source_sheet, pairs: list[tuple[tuple[int, int], object]]) -> None:
    for (row_index, col_index), value in pairs:
        _write_xls_cell(target_sheet, source_sheet, row_index, col_index, value)


def _normalize_xls_auto_label(value: object) -> str:
    text = str(value or "").strip().lower().replace("ё", "е")
    return re.sub(r"[^0-9a-zа-я]+", " ", text).strip()


def _iter_xls_auto_markers(source_book) -> list[tuple[int, object, int, int, str]]:
    if hasattr(source_book, "iter_auto_markers"):
        return source_book.iter_auto_markers()

    markers: list[tuple[int, object, int, int, str]] = []
    for sheet_index, source_sheet in enumerate(source_book.sheets()):
        seen_merges: set[tuple[int, int, int, int]] = set()
        for row_index in range(source_sheet.nrows):
            for col_index in range(source_sheet.ncols):
                try:
                    xf_index = source_sheet.cell_xf_index(row_index, col_index)
                    bg_index = source_book.xf_list[xf_index].background.pattern_colour_index
                except IndexError:
                    continue
                if bg_index != 13:
                    continue

                merge = next(
                    (
                        item
                        for item in source_sheet.merged_cells
                        if item[0] <= row_index < item[1] and item[2] <= col_index < item[3]
                    ),
                    None,
                )
                if merge is not None:
                    if merge in seen_merges:
                        continue
                    seen_merges.add(merge)
                    row_index, col_index = merge[0], merge[2]

                label = _normalize_xls_auto_label(source_sheet.cell_value(row_index, col_index))
                if "авто" in label:
                    markers.append((sheet_index, source_sheet, row_index, col_index, label))
    return markers


def _xls_auto_marker_values(
    context: dict[str, str],
    client: Client,
    encounter: Encounter | None,
    exams_by_role: dict[str, DoctorExam],
) -> list[tuple[tuple[str, ...], object]]:
    issue_date = encounter.encounter_date if encounter else date.today()
    therapist = _exam_export_with_client_doctor(exams_by_role.get("therapist"), client, "therapist")
    chairman = _build_exam_export(exams_by_role.get("chairman"))
    return [
        (("терапевт",), _exam_conclusion_line_for_role(exams_by_role.get("therapist"), client, "therapist")),
        (("офтальмолог", "окулист"), _exam_conclusion_line_for_role(exams_by_role.get("ophthalmologist"), client, "ophthalmologist")),
        (("невролог",), _exam_conclusion_line_for_role(exams_by_role.get("neurologist"), client, "neurologist")),
        (("лор", "отоларинголог"), _exam_conclusion_line_for_role(exams_by_role.get("otolaryngologist"), client, "otolaryngologist")),
        (("хирург",), _exam_conclusion_line_for_role(exams_by_role.get("surgeon"), client, "surgeon")),
        (("психиатр нарколог", "психиатр-нарколог", "нарколог"), _exam_conclusion_line_for_role(exams_by_role.get("psychiatrist-narcologist"), client, "psychiatrist-narcologist")),
        (("психиатр",), _exam_conclusion_line_for_role(exams_by_role.get("psychiatrist"), client, "psychiatrist")),
        (("дермат",), _exam_conclusion_line_for_role(exams_by_role.get("dermatologist"), client, "dermatologist")),
        (("гинеколог",), _exam_conclusion_line_for_role(exams_by_role.get("gynecologist"), client, "gynecologist")),
        (("председатель", "глав врач", "главный врач", "подписант"), _first_non_empty(chairman.get("doctor"), therapist.get("doctor"), context.get("Doctor"))),
        (("врач",), _first_non_empty(therapist.get("doctor"), context.get("Doctor"))),
        (("фио", "пациент"), context.get("ClientCalc", "")),
        (("дата рождения", "др"), _xls_excel_date(client.birth_date)),
        (("возраст",), _age_at_date(client.birth_date, issue_date)),
        (("пол",), context.get("SexCalc", "")),
        (("адрес",), context.get("AddressCalc", "")),
        (("телефон",), context.get("Phone", "")),
        (("снилс",), context.get("SNILS", "")),
        (("паспорт серия", "серия"), context.get("DocumentSeries", "")),
        (("паспорт номер", "номер паспорта"), context.get("DocumentNumber", "")),
        (("кем выдан",), context.get("WhoGive", "")),
        (("дата выдачи",), context.get("DocumentDate", "")),
        (("организация", "место работы", "работа"), context.get("CompanyName", "")),
        (("должность", "профессия"), _first_non_empty(context.get("Post"), context.get("PositionApplied"))),
        (("услуга", "услуги"), context.get("Services", "")),
        (("номер бланка", "бланк"), context.get("BlankFullNumber") or context.get("BlankNumber", "")),
        (("номер",), context.get("ReferenceNumber", "")),
        (("дата",), _xls_excel_date(issue_date)),
        (("заключение", "итог"), context.get("Conclusion", "")),
    ]


def _apply_xls_auto_markers(
    source_book,
    target_book,
    context: dict[str, str],
    client: Client,
    encounter: Encounter | None,
    exams_by_role: dict[str, DoctorExam],
) -> None:
    values = _xls_auto_marker_values(context, client, encounter, exams_by_role)
    for sheet_index, source_sheet, row_index, col_index, label in _iter_xls_auto_markers(source_book):
        value = None
        for aliases, candidate in values:
            if any(alias in label for alias in aliases):
                value = candidate
                break
        if value is None:
            continue
        target_sheet = target_book.get_sheet(sheet_index)
        _write_xls_cell(target_sheet, source_sheet, row_index, col_index, value)


def _exam_map(exams: list[DoctorExam]) -> dict[str, DoctorExam]:
    result: dict[str, DoctorExam] = {}
    for exam in exams:
        role_key = str(exam.doctor_role_id or "").strip().lower()
        result.setdefault(role_key, exam)
    return result


def _exam_doctor_name(exam: DoctorExam | None) -> str:
    return str(getattr(exam, "doctor_name", "") or "").strip()


def _first_non_empty(*values: object) -> str:
    for value in values:
        text = str(value or "").strip()
        if text:
            return text
    return ""


def _exam_conclusion_line(exam: DoctorExam | None, fallback: str = "Противопоказания отсутствуют") -> str:
    data = _build_exam_export(exam)
    doctor = str(data.get("doctor") or "").strip()
    conclusion = _first_non_empty(data.get("diagnosis"), data.get("objective"), data.get("title"), fallback)
    return " ".join(part for part in [doctor, conclusion] if part).strip()


def _age_at_date(birth_date: date | None, on_date: date | None) -> str:
    if birth_date is None:
        return ""
    check_date = on_date or date.today()
    years = check_date.year - birth_date.year - ((check_date.month, check_date.day) < (birth_date.month, birth_date.day))
    return str(years)


def _sheet_pair(source_book, target_book, sheet_name: str):
    if sheet_name not in source_book.sheet_names():
        return None, None, None
    index = source_book.sheet_names().index(sheet_name)
    return source_book.sheet_by_index(index), target_book.get_sheet(index), index


def _sheet_pair_any(source_book, target_book, sheet_names: tuple[str, ...]):
    for sheet_name in sheet_names:
        source_sheet, target_sheet, index = _sheet_pair(source_book, target_book, sheet_name)
        if source_sheet is not None and target_sheet is not None:
            return source_sheet, target_sheet, index
    return None, None, None


def _fill_contract_xls_sheet(
    source_sheet,
    target_sheet,
    context: dict[str, str],
    client: Client,
    encounter: Encounter | None,
    runtime_values: dict[str, object],
) -> None:
    service_rows = runtime_values.get("service_rows", [])
    first_service = service_rows[0]["service"] if service_rows else context.get("Services", "")
    quantity = service_rows[0]["quantity"] if service_rows else "1"
    total_amount = str(encounter.total_amount or "") if encounter else ""
    doctor_name = context.get("UserName", "")
    full_name = context.get("ClientCalc", "")
    birth_date = context.get("BirthDateCalc", "")
    address = context.get("AddressCalc", "")
    passport_summary = (
        f"Паспорт РФ Серия:{context.get('DocumentSeries', '')} "
        f"Номер:{context.get('DocumentNumber', '')} "
        f"Кем выдан: {context.get('WhoGive', '')} - {context.get('DocumentDate', '')}"
    ).strip()
    _write_xls_pairs(
        target_sheet,
        source_sheet,
        [
            ((6, 2), f"Я, {full_name}, {birth_date} г. рождения,"),
            ((8, 6), address),
            ((8, 33), f"/ {doctor_name}" if doctor_name else ""),
            ((12, 34), context.get("ReferenceNumber", "")),
            ((14, 37), _xls_excel_date(encounter.encounter_date if encounter else date.today())),
            ((21, 1), f"{full_name} ( {context.get('Phone', '')} )"),
            ((24, 1), full_name),
            ((27, 16), _xls_excel_date(encounter.encounter_date if encounter else date.today())),
            ((31, 1), f"Я, {full_name}, {birth_date} г. рождения, зарегистрированная по адресу:"),
            ((32, 1), address),
            ((33, 1), passport_summary),
            ((33, 23), first_service),
            ((33, 37), quantity),
            ((33, 39), total_amount),
            ((37, 28), f"/ {full_name}" if full_name else ""),
            ((48, 1), f"Настоящее согласие дано мной {context.get('VisitDate', '')} и действует бессрочно."),
            ((55, 1), full_name),
            ((82, 23), total_amount),
            ((82, 33), f"/ {doctor_name}" if doctor_name else ""),
            ((86, 23), total_amount),
            ((86, 33), f"/ {doctor_name}" if doctor_name else ""),
            ((89, 33), f"Ф.И.О.: {full_name}" if full_name else ""),
            ((91, 33), f"Адрес места жительства: {address}" if address else ""),
            ((93, 35), client.document_type or "Паспорт РФ"),
            ((94, 35), context.get("DocumentSeries", "")),
            ((95, 35), context.get("DocumentNumber", "")),
            ((96, 33), f"Кем выдан: {context.get('WhoGive', '')}".strip()),
            ((99, 35), _xls_excel_date(client.document_issued_date)),
            ((100, 35), context.get("Phone", "")),
            ((106, 36), f"/ {full_name}" if full_name else ""),
        ],
    )


def _fill_086_xls_sheet(
    source_sheet,
    target_sheet,
    context: dict[str, str],
    client: Client,
    encounter: Encounter | None,
    exams_by_role: dict[str, DoctorExam],
) -> None:
    issue_date = encounter.encounter_date if encounter else date.today()
    _write_xls_pairs(
        target_sheet,
        source_sheet,
        [
            ((10, 12), context.get("ReferenceNumber", "")),
            ((13, 5), context.get("ClientCalc", "")),
            ((14, 5), _xls_excel_date(client.birth_date)),
            ((15, 10), context.get("SubjectCalc", "")),
            ((16, 3), context.get("DistrictCalc", "")),
            ((17, 4), context.get("CityCalc", "")),
            ((17, 9), " ".join(
                part
                for part in [
                    context.get("StreetCalc", ""),
                    context.get("HouseNumberCalc", ""),
                    context.get("ApartmentNumberCalc", ""),
                ]
                if part
            )),
            ((18, 5), _first_non_empty(context.get("WorkPlace"), context.get("CompanyName"), "по месту требования")),
            ((23, 4), _first_non_empty(_build_exam_export(exams_by_role.get("therapist")).get("diagnosis"), "Дз: практически здоров")),
            ((23, 15), _build_exam_export(exams_by_role.get("therapist")).get("doctor", "")),
            ((24, 4), _build_exam_export(exams_by_role.get("surgeon")).get("diagnosis", "")),
            ((24, 15), _build_exam_export(exams_by_role.get("surgeon")).get("doctor", "")),
            ((25, 4), _build_exam_export(exams_by_role.get("neurologist")).get("diagnosis", "")),
            ((25, 15), _build_exam_export(exams_by_role.get("neurologist")).get("doctor", "")),
            ((27, 5), _build_exam_export(exams_by_role.get("otolaryngologist")).get("diagnosis", "")),
            ((27, 15), _build_exam_export(exams_by_role.get("otolaryngologist")).get("doctor", "")),
            ((44, 1), context.get("Conclusion", "")),
            ((48, 1), _xls_excel_date(issue_date)),
            ((50, 12), _first_non_empty(_build_exam_export(exams_by_role.get("therapist")).get("doctor"), context.get("Doctor", ""))),
            ((53, 12), _first_non_empty(_build_exam_export(exams_by_role.get("chairman")).get("doctor"), _build_exam_export(exams_by_role.get("therapist")).get("doctor"), context.get("Doctor", ""))),
        ],
    )


def _fill_eeg_xls_sheet(
    source_sheet,
    target_sheet,
    context: dict[str, str],
    client: Client,
    encounter: Encounter | None,
    exams: list[DoctorExam],
) -> None:
    eeg_exam = next((exam for exam in exams if "ээг" in f"{exam.result_text or ''} {exam.diagnosis or ''}".lower()), None)
    eeg_data = _build_exam_export(eeg_exam)
    doctor_name = _first_non_empty(eeg_data.get("doctor"), context.get("Doctor"))
    _write_xls_pairs(
        target_sheet,
        source_sheet,
        [
            ((9, 8), _xls_excel_date(encounter.encounter_date if encounter else date.today())),
            ((11, 8), context.get("ClientCalc", "")),
            ((13, 8), _age_at_date(client.birth_date, encounter.encounter_date if encounter else None)),
            ((15, 8), context.get("CardNumber", "") or context.get("ReferenceNumber", "")),
            ((17, 8), doctor_name),
        ],
    )


def _fill_chod_xls_sheet(
    source_sheet,
    target_sheet,
    context: dict[str, str],
    encounter: Encounter | None,
) -> None:
    issue_date = encounter.encounter_date if encounter else date.today()
    _write_xls_pairs(
        target_sheet,
        source_sheet,
        [
            ((17, 15), context.get("BlankNumber", "") or context.get("ReferenceNumber", "")),
            ((20, 3), context.get("ClientCalc", "")),
            ((21, 11), context.get("BirthDateCalc_DAY", "")),
            ((21, 16), context.get("BirthDateCalc_MONTH", "")),
            ((21, 20), context.get("BirthDateCalc_YEAR", "")),
            ((23, 3), context.get("SubjectCalc", "")),
            ((24, 5), context.get("DistrictCalc", "")),
            ((25, 4), context.get("CityCalc", "")),
            ((27, 5), context.get("StreetCalc", "")),
            ((28, 5), " ".join(part for part in [context.get("HouseNumberCalc", ""), context.get("ApartmentNumberCalc", "")] if part)),
            ((30, 16), _xls_excel_date(issue_date)),
            ((36, 12), context.get("Doctor", "")),
        ],
    )


def _psych342_sex_phrase(value: str) -> str:
    """«мужского пола» / «женского пола» для строки о дате рождения справки 342н."""
    text = str(value or "").strip()
    lowered = text.casefold()
    if lowered.startswith("муж") or lowered in {"m", "male"}:
        return "мужского пола"
    if lowered.startswith("жен") or lowered in {"f", "female"}:
        return "женского пола"
    return f"{text} пола" if text else ""


def _fill_prof2_xls_sheet(
    source_sheet,
    target_sheet,
    context: dict[str, str],
    client: Client,
    encounter: Encounter | None,
    exams_by_role: dict[str, DoctorExam] | None = None,
) -> None:
    """Справка 342н (лист «Проф2»). Председатель правит в своей карточке все поля
    справки; пустое поле карточки печатается из записи клиента, как раньше."""
    chairman = (exams_by_role or {}).get("chairman")
    card = (chairman.fields_json or {}) if chairman else {}

    def card_value(key: str) -> str:
        return _first_field_value(card, key)

    issue_date = encounter.encounter_date if encounter else date.today()
    client_birth_date = (
        client.birth_date.strftime("%d.%m.%Y")
        if client.birth_date and client.birth_date > date(1900, 1, 1)
        else ""
    )
    birth_date = card_value("psych342BirthDate") or client_birth_date
    if birth_date == "01.01.1900":
        birth_date = ""
    sex_phrase = _psych342_sex_phrase(
        card_value("psych342Sex") or context.get("SexFull") or context.get("SexCalc", "")
    )
    birth_and_sex = " ".join(
        part
        for part in [
            f"{birth_date} года рождения," if birth_date else "",
            f"{sex_phrase}," if sex_phrase else "",
            "зарегистрированному по адресу:",
        ]
        if part
    )
    company = card_value("psych342Organization") or context.get("CompanyName", "")
    position = card_value("psych342Position") or _first_non_empty(
        context.get("Post"), context.get("PositionApplied")
    )
    if position == "не указано":
        position = ""
    # «Перечень выполняемых работ и вредных и (или) опасных производственных
    # факторов»: в новой карточке по умолчанию «не имеет». В карточке, где этого
    # поля ещё нет, печатаем, как раньше, вредности клиента.
    if "psych342WorkFactors" in card:
        work_factors = card_value("psych342WorkFactors")
    else:
        work_factors = _first_non_empty(context.get("Harmfulness"), context.get("Services"))
    pairs = [
        ((4, 29), _xls_excel_date(issue_date)),
        (PROF2_PROTOCOL_NUMBER_CELL, context.get("ProtocolNumber", "")),
        ((8, 6), card_value("psych342PatientName") or context.get("ClientCalc", "")),
        ((10, 1), birth_and_sex),
        ((11, 1), context.get("AddressCalc", "")),
        ((14, 10), company),
        ((21, 17), _xls_excel_date(issue_date)),
        ((28, 1), position),
        ((30, 1), work_factors),
        ((39, 2), _xls_excel_date(issue_date)),
    ]
    # Эти клетки — поля шаблона: пустое поле печатается так, как стояло в бланке
    # («-» в подразделении, «не имеет.» в конце фразы о противопоказаниях).
    pairs += [
        ((16, 6), card_value("psych342Department") or "-"),
        ((16, 27), card_value("psych342EmployerPhone")),
        ((16, 31), card_value("psych342EmployerEmail")),
        ((20, 1), card_value("psych342Okved")),
        # «…противопоказаний к работе в должности … не имеет.» — при решении
        # «Непригоден» противопоказания есть.
        ((35, 29), "имеет." if card_value("psych342Decision") == "Непригоден" else "не имеет."),
    ]
    _write_xls_pairs(target_sheet, source_sheet, pairs)


def _health_group_mark(value: object) -> str:
    """29н отводит под группу здоровья одну узкую клетку, поэтому из записи
    вида "II группа здоровья" берём только номер, а свободный текст оставляем."""
    text = str(value or "").strip()
    if not text:
        return ""
    match = re.match(r"^(IV|III|II|I|V)(?![A-Za-z])", text, re.IGNORECASE)
    return match.group(1).upper() if match else text


def _prof_harmful_factors(context: dict[str, str], exams_by_role: dict[str, DoctorExam]) -> str:
    """Строка «Вредный производственный фактор» в 29н: её председатель пишет
    в «Пункты вредности» своей карточки (поле medicalRequirements). Пока там
    пусто, печатаем вредные факторы клиента из его записи."""
    chairman = exams_by_role.get("chairman")
    requirement = _first_field_value(chairman.fields_json or {}, "medicalRequirements") if chairman else ""
    harmfulness = requirement or context.get("Harmfulness", "")
    return "" if harmfulness == "не указано" else harmfulness


def _fill_prof_conclusion_29n_sheet(
    source_sheet,
    target_sheet,
    context: dict[str, str],
    client: Client,
    encounter: Encounter | None,
    exams_by_role: dict[str, DoctorExam],
) -> None:
    """Fill the customer's own 29н conclusion sheet, kept as it is in his folder."""
    issue_date = encounter.encounter_date if encounter else date.today()
    position = _first_non_empty(context.get("Post"), context.get("PositionApplied"))
    if position == "не указано":
        position = ""
    harmfulness = _prof_harmful_factors(context, exams_by_role)
    chairman = _build_exam_export(exams_by_role.get("chairman"))
    therapist = _exam_export_with_client_doctor(exams_by_role.get("therapist"), client, "therapist")
    psychiatrist = _exam_export_with_client_doctor(
        exams_by_role.get("psychiatrist"), client, "psychiatrist"
    )
    narcologist = _exam_export_with_client_doctor(
        exams_by_role.get("psychiatrist-narcologist"), client, "psychiatrist-narcologist"
    )
    signer = _first_non_empty(chairman.get("doctor"), therapist.get("doctor"), context.get("Doctor"))
    _write_xls_pairs(
        target_sheet,
        source_sheet,
        [
            ((19, 13), _first_non_empty(context.get("BlankNumber"), context.get("ReferenceNumber"))),
            ((12, 42), str(narcologist.get("doctor") or "")),
            ((21, 5), context.get("ClientCalc", "")),
            ((22, 6), _first_non_empty(context.get("SexFull"), context.get("SexCalc"))),
            ((22, 15), _xls_excel_date(client.birth_date)),
            ((23, 6), _xls_blank_or_dash(context.get("WorkPlace"))),
            ((24, 9), _first_non_empty(context.get("CompanyName"), context.get("WorkPlace"))),
            ((26, 6), _prof_workshop(context, exams_by_role)),
            ((28, 13), position),
            ((28, 42), str(psychiatrist.get("doctor") or "")),
            ((31, 2), harmfulness),
            ((34, 14), _prof_health_group(context, exams_by_role)),
            ((39, 14), signer),
            ((42, 1), position),
            ((43, 14), signer),
            ((45, 7), _xls_excel_date(issue_date)),
        ],
    )


def _restriction_text(value: object) -> str:
    text = str(value or "").strip().lower()
    if not text or text in {"0", "нет", "false", "no", "не установлено"}:
        return "Не Установлено"
    return "Установлено"


def _xls_blank_or_dash(value: object) -> str:
    text = str(value or "").strip()
    return text or "-"


def _driver_exam_line(exam: DoctorExam | None, client: Client, role_id: str) -> str:
    data = _exam_export_with_client_doctor(exam, client, role_id)
    doctor = str(data.get("doctor") or "").strip()
    if not doctor:
        return "Противопоказания Отсутствуют"
    parts = doctor.split(maxsplit=1)
    if len(parts) > 1:
        initials = re.findall(r"[^\W\d_]+", parts[1], re.UNICODE)
        doctor = parts[0] + " " + " ".join(f"{part[0].upper()}." for part in initials)
    return f"{doctor} Противопоказания Отсутствуют"


def _driver_certificate_lines(
    client: Client,
    exams_by_role: dict[str, DoctorExam],
    *,
    tractor: bool = False,
) -> list[str]:
    exams = list(exams_by_role.values())
    selected = _driver_categories_for_documents(client, exams)
    extended = bool(selected & {"C", "D", "CE", "DE", "C1", "D1", "C1E", "D1E", "Tm", "Tb"})
    if tractor:
        extended = _tractor_certificate_extended(exams, fallback=extended)
    chairman = _driver_latest_chairman(exams)
    fields = (chairman.fields_json or {}) if chairman else {}
    lines = [
        _driver_exam_line(exams_by_role.get(role), client, role)
        if role in {"therapist", "ophthalmologist"} or extended else "Не Установлено"
        for role in ("therapist", "ophthalmologist", "neurologist", "otolaryngologist")
    ]
    return lines + [
        "ЭЭГ Без Патологии" if extended else "Не Установлено",
        "" if _truthy_driver_value(fields.get("licenseRevoked")) else "Не Установлено",
    ]


TRACTOR_CATEGORY_FIELD_KEYS = {category: f"tractorCategory{category}" for category in TRACTOR_CATEGORY_KEYS}


def _tractor_categories_from_chairman(fields: dict) -> set[str] | None:
    if not any(field_key in fields for field_key in TRACTOR_CATEGORY_FIELD_KEYS.values()):
        return None
    return {
        category
        for category, field_key in TRACTOR_CATEGORY_FIELD_KEYS.items()
        if _truthy_driver_value(fields.get(field_key))
    }


# Невролог и ЛОР на лицевой тракторной справки печатаются на категории C, D и E
# из карточки председателя. Карточка, сохранённая до тракторных категорий,
# печатается как раньше — по водительским галочкам (fallback).
def _tractor_certificate_extended(exams: list[DoctorExam], *, fallback: bool) -> bool:
    chairman = _driver_completed_chairman(exams)
    categories = _tractor_categories_from_chairman(chairman.fields_json or {}) if chairman else None
    if categories is None:
        return fallback
    return bool(categories & TRACTOR_EXTENDED_CATEGORIES)


DRIVER_XLS_CATEGORY_KEYS = ("A", "B", "C", "D", "BE", "CE", "DE", "Tm", "Tb", "M", "A1", "B1", "C1", "D1", "C1E", "D1E")
DRIVER_XLS_CATEGORY_MARK = "✓"
DRIVER_XLS_CATEGORY_CELLS_LEFT = (
    (10, 2),
    (10, 4),
    (10, 6),
    (10, 8),
    (10, 10),
    (10, 12),
    (10, 14),
    (10, 16),
    (10, 18),
    (10, 20),
    (10, 22),
    (10, 24),
    (10, 26),
    (10, 28),
    (10, 30),
    (10, 32),
)
DRIVER_XLS_CATEGORY_CELLS_RIGHT = (
    (10, 35),
    (10, 37),
    (10, 39),
    (10, 41),
    (10, 43),
    (10, 45),
    (10, 47),
    (10, 49),
    (10, 51),
    (10, 53),
    (10, 55),
    (10, 57),
    (10, 59),
    (10, 61),
    (10, 63),
    (10, 65),
)
DRIVER_CATEGORY_FIELD_KEYS = {
    "A": "categoryA",
    "B": "categoryB",
    "C": "categoryC",
    "D": "categoryD",
    "BE": "categoryBE",
    "CE": "categoryCE",
    "DE": "categoryDE",
    "Tm": "categoryTram",
    "Tb": "categoryTrolleybus",
    "M": "categoryM",
    "A1": "categoryA1",
    "B1": "categoryB1",
    "C1": "categoryC1",
    "D1": "categoryD1",
    "C1E": "categoryC1E",
    "D1E": "categoryD1E",
}
DRIVER_XLS_FRONT_SHEET_NAMES = ("Водительская Лицевая", "Вод.Лиц22")
DRIVER_XLS_BACK_SHEET_NAMES = ("Водительская Оборотная", "Вод.Об22", "Вод.Оборот")
DRIVER_CATEGORY_LEGACY_ALIASES = {
    "A1": "1A",
    "B1": "1B",
    "C1": "1C",
    "D1": "1D",
    "C1E": "1CE",
    "D1E": "1DE",
}
DRIVER_XML_CATEGORY_TOKENS = {
    "A": ("ACalc", "CategoryA"),
    "B": ("BCalc", "CategoryB"),
    "C": ("CCalc", "CategoryC"),
    "D": ("DCalc", "CategoryD"),
    "BE": ("BECalc", "CategoryBE"),
    "CE": ("CECalc", "CategoryCE"),
    "DE": ("DECalc", "CategoryDE"),
    "Tm": ("TmCalc", "CategoryTm"),
    "Tb": ("TbCalc", "CategoryTb"),
    "M": ("MCalc", "CategoryM"),
    "A1": ("A1Calc", "CategoryA1", "Category1A"),
    "B1": ("B1Calc", "CategoryB1", "Category1B"),
    "C1": ("C1Calc", "CategoryC1", "Category1C"),
    "D1": ("D1Calc", "CategoryD1", "Category1D"),
    "C1E": ("C1ECalc", "CategoryC1E", "Category1CE"),
    "D1E": ("D1ECalc", "CategoryD1E", "Category1DE"),
}
DRIVER_INDICATION_TOKEN_FIELDS = {
    "ManualControlCalc": ("indicationManual", ("с ручным упр", "ручн.управ", "ручн управ")),
    "AutomaticTransmissionCalc": ("indicationAutomatic", ("автоматич. трансмисс", "автоматической трансмисс", "с автоматом")),
    "ParkingSystemCalc": ("indicationAcoustic", ("акустич. парковочная", "акустической парковочной", "парковочная система")),
    "VisionTCCalc": ("indicationGlasses", ("коррекции зрения", "очки", "линзы")),
    "HearingTCCalc": ("indicationHearingAid", ("компенсации потери слуха", "слуховой аппарат")),
}
DRIVER_RESTRICTION_TOKEN_FIELDS = {
    "TCA": ("restrictionAM", ("am",)),
    "TCB": ("restrictionBBE", ("b be", "bbe")),
    "TCC": ("restrictionCCE", ("c ce", "cce")),
}
DRIVER_XLS_BACK_STATUS_ROWS = (
    (14, "TCA"),
    (17, "TCB"),
    (20, "TCC"),
    (25, "ManualControlCalc"),
    (27, "AutomaticTransmissionCalc"),
    (29, "ParkingSystemCalc"),
    (31, "VisionTCCalc"),
    (33, "HearingTCCalc"),
)
DRIVER_XLS_BACK_STATUS_COLS = (29, 62)


def _truthy_driver_value(value: object) -> bool:
    if isinstance(value, bool):
        return value
    text = str(value or "").strip().lower()
    return text not in {"", "0", "false", "no", "нет", "не установлено", "z"}


def _driver_completed_chairman(exams: list[DoctorExam]) -> DoctorExam | None:
    return next(
        (
            exam
            for exam in exams
            if str(exam.doctor_role_id or "").strip().lower() == "chairman" and bool(exam.is_completed)
        ),
        None,
    )


def _driver_latest_chairman(exams: list[DoctorExam]) -> DoctorExam | None:
    return next(
        (
            exam
            for exam in exams
            if str(exam.doctor_role_id or "").strip().lower() == "chairman"
        ),
        None,
    )


def _driver_categories_from_chairman(fields: dict) -> set[str] | None:
    exact_fields = {field_key for field_key in DRIVER_CATEGORY_FIELD_KEYS.values() if field_key in fields}
    if "categoryE" in fields:
        exact_fields.add("categoryE")
    if exact_fields:
        selected = {
            category
            for category, field_key in DRIVER_CATEGORY_FIELD_KEYS.items()
            if _truthy_driver_value(fields.get(field_key))
        }
        if _truthy_driver_value(fields.get("categoryE")) and not selected.intersection({"BE", "CE", "DE"}):
            selected.update({"BE", "CE", "DE"})
        return _expand_implied_driver_categories(selected)
    driver_categories = fields.get("driverCategories")
    if str(driver_categories or "").strip():
        return _driver_category_tokens(driver_categories)
    return None


def _driver_categories_from_context(context: dict[str, str], client: Client) -> set[str]:
    selected = {
        category
        for category in DRIVER_XLS_CATEGORY_KEYS
        if _truthy_driver_value(context.get(f"Category{category}") or context.get(f"{category}Calc"))
    }
    selected.update(_driver_category_tokens(client.admission_category))
    return selected


def _driver_categories_for_documents(client: Client, exams: list[DoctorExam]) -> set[str]:
    chairman = _driver_completed_chairman(exams)
    chairman_categories = _driver_categories_from_chairman(chairman.fields_json or {}) if chairman else None
    if chairman_categories is not None:
        return chairman_categories
    return _driver_category_tokens(getattr(client, "admission_category", ""))


def _driver_category_context_values(selected: set[str], true_value: str = "X", false_value: str = "") -> dict[str, str]:
    context: dict[str, str] = {}
    for category in DRIVER_XLS_CATEGORY_KEYS:
        value = true_value if category in selected else false_value
        for key in (
            f"Category{category}",
            f"Category{category}1",
            f"{category}Calc",
            f"Category{category}Calc",
        ):
            context[key] = value
        legacy_key = DRIVER_CATEGORY_LEGACY_ALIASES.get(category)
        if legacy_key:
            for key in (
                f"Category{legacy_key}",
                f"Category{legacy_key}1",
                f"{legacy_key}Calc",
                f"Category{legacy_key}Calc",
            ):
                context[key] = value
    return context


def _driver_text_contains(value: object, needles: tuple[str, ...]) -> bool:
    text = str(value or "").strip().lower().replace("ё", "е")
    return any(needle in text for needle in needles)


def _driver_field_or_text_flag(fields: dict, field_key: str, fallback_text: object, labels: tuple[str, ...]) -> bool:
    if field_key in fields:
        return _truthy_driver_value(fields.get(field_key))
    return _driver_text_contains(fallback_text, labels)


# Показания и ограничения на обороте справки берутся только из отмеченных
# галочек. Выбранная категория сама по себе ограничением не является:
# у здорового водителя все три строки должны печататься как "не установлено".
def _driver_flag_context_values(client: Client, exams: list[DoctorExam]) -> dict[str, str]:
    chairman = _driver_completed_chairman(exams) or _driver_latest_chairman(exams)
    fields = (chairman.fields_json or {}) if chairman else {}
    fallback_text = client.indications or ""
    context: dict[str, str] = {}
    for token, (field_key, labels) in DRIVER_INDICATION_TOKEN_FIELDS.items():
        context[token] = "true" if _driver_field_or_text_flag(fields, field_key, fallback_text, labels) else "false"
    for token, (field_key, labels) in DRIVER_RESTRICTION_TOKEN_FIELDS.items():
        context[token] = "X" if _driver_field_or_text_flag(fields, field_key, fallback_text, labels) else ""
    context["DriveShipCalc"] = "true" if _truthy_driver_value(fields.get("categoryBoat")) else "false"
    return context


def _driver_document_context_overrides(client: Client, exams: list[DoctorExam]) -> dict[str, str]:
    selected = _driver_categories_for_documents(client, exams)
    return {
        **_driver_category_context_values(selected),
        **_driver_flag_context_values(client, exams),
    }


def _bool_text(value: bool) -> str:
    return "true" if value else "false"


def _driver_xml_context_overrides(context: dict[str, str], client: Client, exams: list[DoctorExam]) -> dict[str, str]:
    selected = _driver_categories_for_documents(client, exams)
    overrides: dict[str, str] = {}
    for category, token_names in DRIVER_XML_CATEGORY_TOKENS.items():
        value = _bool_text(category in selected)
        for token_name in token_names:
            overrides[token_name] = value

    flag_context = _driver_flag_context_values(client, exams)
    overrides.update(
        {
            token_name: flag_context[token_name]
            for token_name in DRIVER_INDICATION_TOKEN_FIELDS
        }
    )
    overrides["DriveShipCalc"] = flag_context["DriveShipCalc"]
    overrides["CategoryACalc"] = _bool_text(bool(flag_context.get("TCA")))
    overrides["CategoryBCalc"] = _bool_text(bool(flag_context.get("TCB")))
    overrides["CategoryCCalc"] = _bool_text(bool(flag_context.get("TCC")))
    return overrides


# Невыбранная категория остаётся пустой: Z-образный прочерк в её клетке рисуют
# границы самого шаблона, а не буква «Z». В отмеченной клетке прочерк снимается
# вместе со стилем — см. _patch_driver_saved_xls_category_marks.
def _driver_category_marks(context: dict[str, str], client: Client, exams_by_role: dict[str, DoctorExam]) -> list[str]:
    chairman = exams_by_role.get("chairman")
    chairman_categories = _driver_categories_from_chairman(chairman.fields_json or {}) if chairman and chairman.is_completed else None
    selected = chairman_categories if chairman_categories is not None else _driver_categories_from_context(context, client)
    return [DRIVER_XLS_CATEGORY_MARK if category in selected else "" for category in DRIVER_XLS_CATEGORY_KEYS]


def _driver_marker_style(source_book, source_sheet, row_index: int, col_index: int):
    if getattr(source_book, "is_xlsx", False):
        return None

    xf = source_book.xf_list[source_sheet.cell_xf_index(row_index, col_index)]
    source_border = xf.border

    style = xlwt.XFStyle()
    font = xlwt.Font()
    font.name = "Arial"
    font.height = 320
    font.bold = False
    font.italic = False
    font.underline = xlwt.Font.UNDERLINE_NONE
    style.font = font

    alignment = xlwt.Alignment()
    alignment.horz = xlwt.Alignment.HORZ_CENTER
    alignment.vert = xlwt.Alignment.VERT_CENTER
    style.alignment = alignment

    return style


def _write_driver_marker_cells(source_book, source_sheet, target_sheet, cells: tuple[tuple[int, int], ...], marks: list[str]) -> None:
    for (row_index, col_index), mark in zip(cells, marks):
        target_sheet.write(row_index, col_index, mark, _driver_marker_style(source_book, source_sheet, row_index, col_index))


# Бланк ВУ — две части на одном альбомном листе A4, и обе заполняются
# одинаково: так печатала программа заказчика. Правая половина не дубль. В
# августе её приняли за лишнюю копию, стёрли и спрятали, и справка месяц
# выходила заполненной наполовину. Не стирать, не прятать и не вырезать её из
# области печати — это проверяет test_driver_blank_halves.py.
def _fill_driver_xls_sheets(
    source_book,
    target_book,
    context: dict[str, str],
    client: Client,
    encounter: Encounter | None,
    exams_by_role: dict[str, DoctorExam],
) -> None:
    driver_lines = [
        *_driver_certificate_lines(client, exams_by_role),
        _build_exam_export(exams_by_role.get("chairman")).get("doctor"),
    ]
    issue_date = encounter.encounter_date if encounter else date.today()
    front_source, front_target, _ = _sheet_pair_any(source_book, target_book, DRIVER_XLS_FRONT_SHEET_NAMES)
    if front_source and front_target:
        _write_xls_pairs(
            front_target,
            front_source,
            [
                ((15, 2), context.get("ClientCalc", "")),
                ((15, 28), context.get("ClientCalc", "")),
                ((16, 8), context.get("BirthDateCalc_DAY", "")),
                ((16, 15), context.get("BirthDateCalc_DATEMONTH", "")),
                ((16, 22), context.get("BirthDateCalc_YEAR", "")),
                ((16, 35), context.get("BirthDateCalc_DAY", "")),
                ((16, 41), context.get("BirthDateCalc_DATEMONTH", "")),
                ((16, 48), context.get("BirthDateCalc_YEAR", "")),
                ((18, 9), context.get("SubjectCalc", "")),
                ((18, 36), context.get("SubjectCalc", "")),
                ((19, 4), _xls_blank_or_dash(context.get("DistrictCalc"))),
                ((19, 31), _xls_blank_or_dash(context.get("DistrictCalc"))),
                ((20, 4), context.get("CityCalc", "")),
                ((20, 30), context.get("CityCalc", "")),
                ((21, 2), context.get("StreetCalc", "")),
                ((21, 18), context.get("HouseNumberCalc", "")),
                ((21, 30), context.get("StreetCalc", "")),
                ((21, 45), context.get("HouseNumberCalc", "")),
                ((22, 3), _xls_blank_or_dash(context.get("HouseBodyCalc"))),
                ((22, 12), context.get("ApartmentNumberCalc", "")),
                ((22, 31), _xls_blank_or_dash(context.get("HouseBodyCalc"))),
                ((22, 38), context.get("ApartmentNumberCalc", "")),
                ((23, 15), str(issue_date.day)),
                ((23, 19), issue_date.strftime("%m")),
                ((23, 23), str(issue_date.year)),
                ((23, 41), str(issue_date.day)),
                ((23, 45), issue_date.strftime("%m")),
                ((23, 49), str(issue_date.year)),
                ((28, 12), driver_lines[0]),
                ((28, 39), driver_lines[0]),
                ((30, 12), driver_lines[1]),
                ((30, 39), driver_lines[1]),
                ((35, 12), driver_lines[2]),
                ((35, 39), driver_lines[2]),
                ((37, 12), driver_lines[3]),
                ((37, 39), driver_lines[3]),
                ((39, 12), driver_lines[4]),
                ((39, 39), driver_lines[4]),
                ((41, 12), driver_lines[5]),
                ((41, 39), driver_lines[5]),
            ],
        )
        for target_coord, style_coord in [
            ((28, 12), (28, 39)),
            ((30, 12), (30, 39)),
            ((35, 12), (35, 39)),
            ((37, 12), (37, 39)),
            ((39, 12), (39, 39)),
            ((41, 12), (41, 39)),
        ]:
            _copy_xls_target_cell_style(front_target, *target_coord, *style_coord)
    back_source, back_target, _ = _sheet_pair_any(source_book, target_book, DRIVER_XLS_BACK_SHEET_NAMES)
    if back_source and back_target:
        category_marks = _driver_category_marks(context, client, exams_by_role)
        for category_cells in (DRIVER_XLS_CATEGORY_CELLS_LEFT, DRIVER_XLS_CATEGORY_CELLS_RIGHT):
            _write_driver_marker_cells(source_book, back_source, back_target, category_cells, category_marks)
        back_cells = [
            ((36, 8), driver_lines[6]),
            ((36, 41), driver_lines[6]),
        ]
        for row_index, context_key in DRIVER_XLS_BACK_STATUS_ROWS:
            status_value = _restriction_text(context.get(context_key))
            for col_index in DRIVER_XLS_BACK_STATUS_COLS:
                back_cells.append(((row_index, col_index), status_value))
        _write_xls_pairs(back_target, back_source, back_cells)


def _fill_tractor_xls_sheets(source_book, target_book, exams_by_role: dict[str, DoctorExam], client: Client) -> None:
    tractor_lines = _driver_certificate_lines(client, exams_by_role, tractor=True)
    front_source, front_target, _ = _sheet_pair(source_book, target_book, "Тракторная Лицевая")
    if front_source and front_target:
        _write_xls_pairs(
            front_target,
            front_source,
            [
                ((29, 12), tractor_lines[0]),
                ((29, 39), tractor_lines[0]),
                ((31, 12), tractor_lines[1]),
                ((31, 39), tractor_lines[1]),
                ((35, 12), tractor_lines[2]),
                ((35, 39), tractor_lines[2]),
                ((37, 12), tractor_lines[3]),
                ((37, 39), tractor_lines[3]),
                ((39, 12), tractor_lines[4]),
                ((39, 39), tractor_lines[4]),
                ((41, 12), tractor_lines[5]),
                ((41, 39), tractor_lines[5]),
            ],
        )
    back_source, back_target, _ = _sheet_pair(source_book, target_book, "Тракторная оборотная")
    if back_source and back_target:
        signer = _first_non_empty(_build_exam_export(exams_by_role.get("chairman")).get("doctor"), _build_exam_export(exams_by_role.get("therapist")).get("doctor"))
        _write_xls_pairs(
            back_target,
            back_source,
            [
                ((36, 5), signer),
                ((36, 25), signer),
            ],
        )


def _new_xls_context_value(context: dict[str, str], key: str) -> str:
    value = str(context.get(key, "") or "").strip()
    if value.casefold() in {"не указано", "здоров", "врач", "администратор системы"}:
        return ""
    return value


def _new_xls_exam_value(exam: DoctorExam | None, *field_names: str) -> str:
    if exam is None:
        return ""
    fields = exam.fields_json or {}
    field_value = _exam_field(fields, *field_names)
    if field_value:
        return field_value
    return _first_non_empty(exam.result_text, exam.diagnosis)


def _new_xls_exam_doctor(exam: DoctorExam | None) -> str:
    return _exam_doctor_name(exam)


def _new_xls_gsu_secondary_page_text(value: str) -> str:
    # The source form centers these fields across a selection whose printable
    # area starts very close to the first glyph. Keep a small internal indent
    # so desktop Excel does not clip the first letters at the page edge.
    return f"        {value}" if value else ""


def _new_xls_date_text(value: date | datetime | str | None) -> str:
    if value in (None, ""):
        return ""
    if isinstance(value, datetime):
        value = value.date()
    if isinstance(value, date):
        return value.strftime("%d.%m.%Y")
    return str(value).strip()


def _new_xls_exam_date(exam: DoctorExam | None, encounter: Encounter | None) -> object:
    if exam is not None and exam.completed_at:
        return _new_xls_date_text(exam.completed_at)
    return _new_xls_date_text(encounter.encounter_date if encounter else None)


def _new_xls_signer(
    context: dict[str, str],
    exams_by_role: dict[str, DoctorExam],
) -> str:
    return _first_non_empty(
        _new_xls_exam_doctor(exams_by_role.get("chairman")),
        _new_xls_exam_doctor(exams_by_role.get("therapist")),
        _new_xls_context_value(context, "Doctor"),
    )


def _write_xls_characters(
    target_sheet,
    source_sheet,
    coordinates: tuple[tuple[int, int], ...],
    value: object,
    *,
    digits_only: bool = False,
) -> None:
    text = str(value or "").strip()
    if digits_only:
        text = re.sub(r"\D", "", text)
    for index, (row_index, col_index) in enumerate(coordinates):
        character = text[index] if index < len(text) else ""
        _write_xls_cell(target_sheet, source_sheet, row_index, col_index, character)


def _new_xls_medical_values(
    context: dict[str, str],
    exams_by_role: dict[str, DoctorExam],
) -> dict[str, str]:
    chairman = exams_by_role.get("chairman")
    therapist = exams_by_role.get("therapist")
    source_exam = chairman or therapist
    fields = source_exam.fields_json if source_exam is not None else {}
    diagnosis = _first_non_empty(
        str(getattr(source_exam, "diagnosis", "") or "").strip(),
        _exam_field(fields or {}, "diagnosis", "diagnosisShort", "diagnosisText", "diagnoz"),
        _new_xls_context_value(context, "Diagnosis"),
    )
    mkb10 = _first_non_empty(
        _exam_field(fields or {}, "mkb10", "MKB10", "icd10", "diagnosisCode"),
        _new_xls_context_value(context, "MKB10"),
    )
    diagnosis_with_code = diagnosis
    if mkb10 and mkb10.casefold() not in diagnosis.casefold():
        diagnosis_with_code = " ".join(part for part in [diagnosis, f"МКБ-10: {mkb10}"] if part)
    return {
        "diagnosis": diagnosis,
        "mkb10": mkb10,
        "diagnosis_with_code": diagnosis_with_code,
        "complaints": _exam_field(fields or {}, "complaints", "complaint", "complaintsText"),
        "anamnesis": _exam_field(
            fields or {},
            "anamnesis",
            "anamnesisText",
            "history",
            "anamnesisVitae",
        ),
        "results": _first_non_empty(
            _exam_field(
                fields or {},
                "objective",
                "objectiveData",
                "objectiveText",
                "research",
                "researchResults",
            ),
            str(getattr(source_exam, "result_text", "") or "").strip(),
        ),
        "conclusion": _first_non_empty(
            _exam_field(fields or {}, "conclusionText", "issuedConclusion", "conclusion", "result"),
            str(getattr(source_exam, "result_text", "") or "").strip(),
            str(getattr(source_exam, "diagnosis", "") or "").strip(),
            _new_xls_context_value(context, "Conclusion"),
        ),
    }


def _fill_new_gsu_xls_sheet(
    source_sheet,
    target_sheet,
    context: dict[str, str],
    client: Client,
    encounter: Encounter | None,
    exams_by_role: dict[str, DoctorExam],
) -> None:
    psychiatrist = exams_by_role.get("psychiatrist")
    narcologist = exams_by_role.get("psychiatrist-narcologist")
    _write_xls_pairs(
        target_sheet,
        source_sheet,
        [
            (
                (4, 38),
                _new_xls_gsu_secondary_page_text(
                    _new_xls_exam_value(narcologist, "conclusion", "result")
                ),
            ),
            ((6, 39), "Врач: психиатр-нарколог" if _new_xls_exam_doctor(narcologist) else ""),
            ((6, 52), _new_xls_exam_doctor(narcologist)),
            ((7, 47), _new_xls_exam_value(narcologist, "objective", "researchResults")),
            ((18, 9), _new_xls_date_text(encounter.encounter_date if encounter else None)),
            (
                (18, 19),
                _first_non_empty(
                    context.get("BlankFullNumber"),
                    context.get("BlankNumber"),
                    context.get("ReferenceNumber"),
                ),
            ),
            (
                (19, 38),
                _new_xls_gsu_secondary_page_text(
                    _new_xls_exam_value(psychiatrist, "conclusion", "result")
                ),
            ),
            ((21, 39), "Врач: психиатр" if _new_xls_exam_doctor(psychiatrist) else ""),
            ((21, 52), _new_xls_exam_doctor(psychiatrist)),
            ((22, 47), _new_xls_exam_value(psychiatrist, "objective", "researchResults")),
            ((27, 11), context.get("ClientCalc", "")),
            ((30, 14), context.get("SexFull") or context.get("SexCalc", "")),
            ((31, 10), _new_xls_date_text(client.birth_date)),
            ((33, 2), context.get("AddressCalc", "")),
            ((38, 26), _new_xls_exam_doctor(exams_by_role.get("therapist"))),
            ((41, 26), _new_xls_signer(context, exams_by_role)),
        ],
    )


def _fill_new_070_xls_sheet(
    source_sheet,
    target_sheet,
    context: dict[str, str],
    client: Client,
    encounter: Encounter | None,
    exams_by_role: dict[str, DoctorExam],
) -> None:
    medical = _new_xls_medical_values(context, exams_by_role)
    source_exam = exams_by_role.get("chairman") or exams_by_role.get("therapist")
    fields = source_exam.fields_json if source_exam is not None else {}
    sanatorium = _first_non_empty(
        _exam_field(fields or {}, "sanatorium", "sanatoriumName", "treatmentOrganization"),
        _new_xls_context_value(context, "Sanatorium"),
    )
    preferred = _first_non_empty(
        _exam_field(fields or {}, "preferredTreatmentPlace", "preferredPlace"),
        sanatorium,
    )
    _write_xls_pairs(
        target_sheet,
        source_sheet,
        [
            (
                (12, 20),
                _first_non_empty(
                    context.get("BlankFullNumber"),
                    context.get("BlankNumber"),
                    context.get("ReferenceNumber"),
                ),
            ),
            ((14, 12), _new_xls_date_text(encounter.encounter_date if encounter else None)),
            ((18, 15), context.get("ClientCalc", "")),
            ((19, 7), _new_xls_date_text(client.birth_date)),
            ((19, 27), context.get("SexFull") or context.get("SexCalc", "")),
            ((21, 1), context.get("AddressCalc", "")),
            ((29, 20), _new_xls_context_value(context, "DisabilityCategoryCode")),
            ((29, 21), _new_xls_context_value(context, "BenefitCategoryCode")),
            ((33, 20), _new_xls_context_value(context, "InsuranceKind")),
            ((36, 3), context.get("DocumentSeries", "")),
            ((36, 8), context.get("DocumentNumber", "")),
            ((36, 20), context.get("DocumentDate", "")),
            ((36, 33), context.get("Phone", "")),
            ((39, 11), sanatorium),
            ((42, 1), medical["diagnosis_with_code"]),
            ((50, 10), _exam_field(fields or {}, "treatmentType", "treatmentMode")),
            ((52, 7), preferred),
            ((56, 22), _new_xls_exam_doctor(exams_by_role.get("therapist"))),
            ((57, 22), _new_xls_signer(context, exams_by_role)),
        ],
    )
    _write_xls_characters(
        target_sheet,
        source_sheet,
        tuple((25, col_index) for col_index in range(15, 31)),
        context.get("PolisOMS", ""),
        digits_only=True,
    )
    _write_xls_characters(
        target_sheet,
        source_sheet,
        tuple((37, col_index) for col_index in range(16, 30)),
        context.get("SNILS", ""),
    )


def _fill_new_072_xls_sheet(
    source_sheet,
    target_sheet,
    context: dict[str, str],
    client: Client,
    encounter: Encounter | None,
    exams_by_role: dict[str, DoctorExam],
) -> None:
    medical = _new_xls_medical_values(context, exams_by_role)
    source_exam = exams_by_role.get("chairman") or exams_by_role.get("therapist")
    fields = source_exam.fields_json if source_exam is not None else {}
    sanatorium = _first_non_empty(
        _exam_field(fields or {}, "sanatorium", "sanatoriumName", "treatmentOrganization"),
        _new_xls_context_value(context, "Sanatorium"),
    )
    _write_xls_pairs(
        target_sheet,
        source_sheet,
        [
            (
                (12, 24),
                _first_non_empty(
                    context.get("BlankFullNumber"),
                    context.get("BlankNumber"),
                    context.get("ReferenceNumber"),
                ),
            ),
            ((13, 12), _new_xls_date_text(encounter.encounter_date if encounter else None)),
            ((15, 14), context.get("ClientCalc", "")),
            ((16, 7), _new_xls_date_text(client.birth_date)),
            ((16, 24), context.get("SexFull") or context.get("SexCalc", "")),
            ((18, 1), context.get("AddressCalc", "")),
            ((25, 20), _new_xls_context_value(context, "BenefitCategoryCode")),
            ((29, 20), _new_xls_context_value(context, "InsuranceKind")),
            ((32, 3), context.get("DocumentSeries", "")),
            ((32, 8), context.get("DocumentNumber", "")),
            ((32, 20), context.get("DocumentDate", "")),
            ((32, 33), context.get("Phone", "")),
            ((39, 14), sanatorium),
            ((42, 14), context.get("ClientCalc", "")),
            ((45, 1), medical["diagnosis_with_code"]),
            ((56, 1), medical["complaints"]),
            ((58, 1), medical["anamnesis"]),
            ((62, 1), medical["results"]),
            ((68, 1), medical["diagnosis_with_code"]),
            ((75, 1), _exam_field(fields or {}, "additionalInformation", "additionalInfo")),
            ((78, 1), _exam_field(fields or {}, "disabilityCause", "disabilityDiagnosis")),
            ((83, 17), sanatorium),
            ((84, 28), _exam_field(fields or {}, "treatmentType", "treatmentMode")),
            ((87, 16), _exam_field(fields or {}, "voucherNumber", "permitNumber")),
            ((89, 1), _new_xls_exam_doctor(source_exam)),
            ((90, 28), _new_xls_signer(context, exams_by_role)),
        ],
    )
    _write_xls_characters(
        target_sheet,
        source_sheet,
        tuple((21, col_index) for col_index in range(22, 38)),
        context.get("PolisOMS", ""),
        digits_only=True,
    )
    _write_xls_characters(
        target_sheet,
        source_sheet,
        tuple((33, col_index) for col_index in range(14, 28)),
        context.get("SNILS", ""),
    )


def _fill_new_sport_xls_sheet(
    source_sheet,
    target_sheet,
    context: dict[str, str],
    client: Client,
    encounter: Encounter | None,
    exams_by_role: dict[str, DoctorExam],
) -> None:
    chairman = exams_by_role.get("chairman")
    therapist = exams_by_role.get("therapist")
    source_exam = chairman or therapist
    fields = source_exam.fields_json if source_exam is not None else {}
    issue_date = encounter.encounter_date if encounter else None
    sport_type = _first_non_empty(
        _exam_field(fields or {}, "sportType", "sport", "sports", "discipline"),
        _new_xls_context_value(context, "SportType"),
    )
    # Строка ЭКГ — заключение ЭКГ; пустое печатаем стандартным текстом, как в ЭКГ-бланке.
    ekg = _ekg_print_conclusion(
        _first_non_empty(
            _exam_field(fields or {}, "ekgConclusion", "EKGConclusion", "ecgConclusion"),
            _new_xls_context_value(context, "SportEkgConclusion"),
        )
    )
    conclusion = _first_non_empty(
        _exam_field(fields or {}, "conclusionText", "sportConclusionText", "issuedConclusion", "conclusion", "result"),
        str(getattr(source_exam, "result_text", "") or "").strip(),
        _new_xls_context_value(context, "SportConclusion"),
    )
    valid_until = _first_non_empty(
        _exam_field(fields or {}, "validUntil", "validThrough", "sportValidUntil"),
        context.get("PoolValidUntil"),
    )
    _write_xls_pairs(
        target_sheet,
        source_sheet,
        [
            (
                (1, 15),
                _first_non_empty(
                    context.get("BlankFullNumber"),
                    context.get("BlankNumber"),
                    context.get("ReferenceNumber"),
                ),
            ),
            ((12, 8), _new_xls_date_text(issue_date)),
            ((13, 3), context.get("ClientCalc", "")),
            ((13, 13), _new_xls_date_text(client.birth_date)),
            ((15, 5), _new_xls_date_text(issue_date)),
            ((19, 7), sport_type),
            ((22, 2), ekg),
            ((23, 3), conclusion),
            ((27, 11), _new_xls_signer(context, exams_by_role)),
            ((29, 7), valid_until),
        ],
    )


def _fill_new_gostaina_xls_sheet(
    source_sheet,
    target_sheet,
    context: dict[str, str],
    client: Client,
    encounter: Encounter | None,
    exams_by_role: dict[str, DoctorExam],
) -> None:
    narcologist = exams_by_role.get("psychiatrist-narcologist")
    psychiatrist = exams_by_role.get("psychiatrist")
    neurologist = exams_by_role.get("neurologist")
    _write_xls_pairs(
        target_sheet,
        source_sheet,
        [
            ((16, 6), _new_xls_date_text(encounter.encounter_date if encounter else None)),
            (
                (16, 11),
                _first_non_empty(
                    context.get("BlankFullNumber"),
                    context.get("BlankNumber"),
                    context.get("ReferenceNumber"),
                ),
            ),
            ((22, 2), context.get("ClientCalc", "")),
            ((24, 4), _new_xls_date_text(client.birth_date)),
            ((26, 4), context.get("SexFull") or context.get("SexCalc", "")),
            ((29, 0), context.get("AddressCalc", "")),
            ((36, 9), _new_xls_exam_date(narcologist, encounter)),
            ((36, 15), _new_xls_exam_doctor(narcologist)),
            ((38, 9), _new_xls_exam_date(psychiatrist, encounter)),
            ((38, 15), _new_xls_exam_doctor(psychiatrist)),
            ((40, 9), _new_xls_exam_date(neurologist, encounter)),
            ((40, 15), _new_xls_exam_doctor(neurologist)),
            ((47, 11), _new_xls_signer(context, exams_by_role)),
            ((51, 15), _new_xls_exam_doctor(neurologist)),
            ((53, 15), _new_xls_exam_doctor(narcologist)),
            ((55, 15), _new_xls_exam_doctor(psychiatrist)),
        ],
    )


# Медицинские ограничения 071у: в строке каждой категории тракториста «не
# установлено» — с переносом, как в бланке заказчика. Обе половины листа
# печатаются одинаково.
TRACTOR_BACK_RESTRICTION_NOT_SET = "не\nустановлено"


def _fill_new_tractor_back_xls_sheet(
    source_sheet,
    target_sheet,
    context: dict[str, str],
    exams_by_role: dict[str, DoctorExam],
) -> None:
    pairs: list[tuple[tuple[int, int], object]] = [
        (cell, TRACTOR_BACK_RESTRICTION_NOT_SET)
        for cells in TRACTOR_BACK_RESTRICTION_CELLS.values()
        for cell in cells
    ]
    signer = _new_xls_signer(context, exams_by_role)
    pairs.extend([((36, 5), signer), ((36, 25), signer)])
    _write_xls_pairs(target_sheet, source_sheet, pairs)


def _fill_new_tractor_front_xls_sheet(
    source_sheet,
    target_sheet,
    context: dict[str, str],
    client: Client,
    encounter: Encounter | None,
    exams_by_role: dict[str, DoctorExam],
) -> None:
    issue_date = encounter.encounter_date if encounter else None
    address = {
        "subject": context.get("SubjectCalc", ""),
        "district": context.get("DistrictCalc", ""),
        "city": context.get("CityCalc", ""),
        "street": context.get("StreetCalc", ""),
        "house": context.get("HouseNumberCalc", ""),
        "body": context.get("HouseBodyCalc", ""),
        "apartment": context.get("ApartmentNumberCalc", ""),
    }
    if not any(address.values()) and context.get("AddressCalc"):
        parsed_address = _split_address(context.get("AddressCalc", ""))
        address = {
            "subject": parsed_address.get("subject", ""),
            "district": parsed_address.get("district", ""),
            "city": parsed_address.get("city", ""),
            "street": parsed_address.get("street", ""),
            "house": parsed_address.get("house", ""),
            "body": parsed_address.get("body", ""),
            "apartment": parsed_address.get("apartment", ""),
        }
    has_address = any(address.values())
    exam_lines = (
        _driver_certificate_lines(client, exams_by_role, tractor=True)
        if context.get("ClientCalc") or exams_by_role
        else [""] * 6
    )

    values = [
        ((14, 2), context.get("ClientCalc", "")),
        ((14, 28), context.get("ClientCalc", "")),
        ((15, 8), context.get("BirthDateCalc_DAY", "")),
        ((15, 15), context.get("BirthDateCalc_DATEMONTH", "")),
        ((15, 22), context.get("BirthDateCalc_YEAR", "")),
        ((15, 35), context.get("BirthDateCalc_DAY", "")),
        ((15, 41), context.get("BirthDateCalc_DATEMONTH", "")),
        ((15, 48), context.get("BirthDateCalc_YEAR", "")),
        ((17, 12), address["subject"]),
        ((17, 38), address["subject"]),
        ((18, 4), _xls_blank_or_dash(address["district"]) if has_address else ""),
        ((18, 31), _xls_blank_or_dash(address["district"]) if has_address else ""),
        ((19, 6), address["city"]),
        ((19, 32), address["city"]),
        ((20, 2), address["street"]),
        ((20, 30), address["street"]),
        ((21, 2), address["house"]),
        ((21, 29), address["house"]),
        ((22, 2), _xls_blank_or_dash(address["body"]) if has_address else ""),
        ((22, 9), address["apartment"]),
        ((22, 29), _xls_blank_or_dash(address["body"]) if has_address else ""),
        ((22, 36), address["apartment"]),
        ((23, 12), context.get("SNILS", "")),
        ((23, 39), context.get("SNILS", "")),
        ((26, 2), str(issue_date.day) if issue_date else ""),
        ((26, 11), MONTH_NAMES.get(issue_date.month, "") if issue_date else ""),
        ((26, 21), str(issue_date.year) if issue_date else ""),
        ((26, 29), str(issue_date.day) if issue_date else ""),
        ((26, 38), MONTH_NAMES.get(issue_date.month, "") if issue_date else ""),
        ((26, 47), str(issue_date.year) if issue_date else ""),
        ((29, 12), exam_lines[0]),
        ((29, 39), exam_lines[0]),
        ((31, 12), exam_lines[1]),
        ((31, 39), exam_lines[1]),
        ((35, 12), exam_lines[2]),
        ((35, 39), exam_lines[2]),
        ((37, 12), exam_lines[3]),
        ((37, 39), exam_lines[3]),
        ((39, 12), exam_lines[4]),
        ((39, 39), exam_lines[4]),
        ((41, 12), exam_lines[5]),
        ((41, 39), exam_lines[5]),
    ]
    _write_xls_pairs(target_sheet, source_sheet, values)


def _fill_new_gims_xls_sheet(
    source_sheet,
    target_sheet,
    context: dict[str, str],
    encounter: Encounter | None,
    exams_by_role: dict[str, DoctorExam],
) -> None:
    issue_date = encounter.encounter_date if encounter else None
    address = {
        "city": context.get("CityCalc", ""),
        "district": context.get("DistrictCalc", ""),
        "street": context.get("StreetCalc", ""),
        "house": context.get("HouseNumberCalc", ""),
        "body": context.get("HouseBodyCalc", ""),
        "apartment": context.get("ApartmentNumberCalc", ""),
    }
    if not any(address.values()) and context.get("AddressCalc"):
        address = _split_address(context.get("AddressCalc", ""))
    signer = _new_xls_signer(context, exams_by_role)
    values = [
        # Номер бланка сверху не печатается: его поля убраны из бланка (retired_cells).
        ((14, 2), context.get("ClientCalc", "")),
        ((14, 28), context.get("ClientCalc", "")),
        ((15, 14), context.get("BirthDateCalc_DAY", "")),
        ((15, 17), context.get("BirthDateCalc_DATEMONTH", "")),
        ((15, 21), context.get("BirthDateCalc_YEAR", "")),
        ((15, 39), context.get("BirthDateCalc_DAY", "")),
        ((15, 42), context.get("BirthDateCalc_DATEMONTH", "")),
        ((15, 46), context.get("BirthDateCalc_YEAR", "")),
        ((17, 3), context.get("SNILS", "")),
        ((17, 29), context.get("SNILS", "")),
        ((18, 17), address.get("city", "")),
        ((18, 43), address.get("city", "")),
        ((19, 4), address.get("district", "")),
        ((19, 32), address.get("district", "")),
        ((20, 7), address.get("city", "")),
        ((20, 35), address.get("city", "")),
        ((21, 4), address.get("street", "")),
        ((21, 20), address.get("house", "")),
        ((21, 31), address.get("street", "")),
        ((21, 47), address.get("house", "")),
        ((22, 8), address.get("body", "")),
        ((22, 17), address.get("apartment", "")),
        ((22, 34), address.get("body", "")),
        ((22, 41), address.get("apartment", "")),
        ((34, 15), issue_date.day if issue_date else ""),
        ((34, 19), issue_date.strftime("%m") if issue_date else ""),
        ((34, 23), issue_date.year if issue_date else ""),
        ((34, 39), issue_date.day if issue_date else ""),
        ((34, 44), issue_date.strftime("%m") if issue_date else ""),
        ((34, 48), issue_date.year if issue_date else ""),
        ((36, 9), signer),
        ((36, 31), signer),
    ]
    _write_xls_pairs(target_sheet, source_sheet, values)


_LMK_COUNTRY_NAMES = {"россия", "рф", "российская федерация"}


def _lmk_locality_key(part: str) -> str:
    """«г. Санкт-Петербург», «Санкт-Петербург г» → «санкт-петербург»."""
    text = re.sub(r"\s+", " ", (part or "").replace(".", " ")).strip().casefold()
    text = re.sub(r"^(?:город|г)\s+", "", text)
    text = re.sub(r"\s+(?:город|г)$", "", text)
    return text.strip()


def _lmk_address_without_city(address_line: str, city: str) -> str:
    """Адрес для строки ЛМК без города: город печатается в своей строке выше.

    Адрес карточки часто начинается с региона и города, а у городов
    федерального значения они совпадают: «Санкт-Петербург, Санкт-Петербург,
    ш. Петергофское, …». Убираются все такие начальные части, а не только
    первая, иначе город печатается в справке дважды.
    """
    address_line = (address_line or "").strip()
    city = (city or "").strip()
    if not city or not address_line:
        return address_line
    city_match = re.search(
        rf"(?:^|,)\s*(?:г(?:ород)?\.?\s*)?{re.escape(city)}\s*,?\s*",
        address_line,
        flags=re.IGNORECASE,
    )
    if city_match and address_line[city_match.end() :].strip():
        address_line = address_line[city_match.end() :].strip()
    city_key = _lmk_locality_key(city)
    parts = [part.strip() for part in address_line.split(",")]
    while len(parts) > 1 and _lmk_locality_key(parts[0]) in {city_key, *_LMK_COUNTRY_NAMES}:
        parts.pop(0)
    return ", ".join(part for part in parts if part)


def _fill_new_lmk_xls_sheet(
    source_sheet,
    target_sheet,
    context: dict[str, str],
    client: Client,
) -> None:
    first_middle = " ".join(
        part
        for part in [context.get("FirstName", ""), context.get("MiddleName", "")]
        if part
    )
    city = context.get("CityCalc", "").strip()
    address_line = _lmk_address_without_city(_lmk_address(context.get("AddressCalc", "")), city)
    _write_xls_pairs(
        target_sheet,
        source_sheet,
        [
            ((10, 5), context.get("LastName") or getattr(client, "last_name", "") or ""),
            ((12, 5), context.get("FirstMiddleCalc") or first_middle),
            ((15, 5), _new_xls_date_text(client.birth_date)),
            ((17, 5), context.get("CityCalc", "")),
            ((21, 1), address_line),
            ((25, 4), context.get("Post") or context.get("PositionApplied", "")),
            ((28, 0), context.get("CompanyName") or context.get("WorkPlace", "")),
        ],
    )


def _fill_new_xls_sheets(
    source_book,
    target_book,
    context: dict[str, str],
    client: Client,
    encounter: Encounter | None,
    exams_by_role: dict[str, DoctorExam],
) -> None:
    for sheet_name, spec in NEW_XLS_TEMPLATE_BY_SHEET.items():
        source_sheet, target_sheet, _ = _sheet_pair(source_book, target_book, sheet_name)
        if source_sheet is None or target_sheet is None:
            continue
        _clear_xls_cells(target_sheet, source_sheet, list(spec.dynamic_cells))
        if sheet_name == "ГС":
            _fill_new_gsu_xls_sheet(source_sheet, target_sheet, context, client, encounter, exams_by_role)
        elif sheet_name == "CKK":
            _fill_new_070_xls_sheet(source_sheet, target_sheet, context, client, encounter, exams_by_role)
        elif sheet_name == "CKK72":
            _fill_new_072_xls_sheet(source_sheet, target_sheet, context, client, encounter, exams_by_role)
        elif sheet_name == "Спорт":
            _fill_new_sport_xls_sheet(source_sheet, target_sheet, context, client, encounter, exams_by_role)
        elif sheet_name == "ГТ":
            _fill_new_gostaina_xls_sheet(source_sheet, target_sheet, context, client, encounter, exams_by_role)
        elif sheet_name == "Тр.Лиц":
            _fill_new_tractor_front_xls_sheet(source_sheet, target_sheet, context, client, encounter, exams_by_role)
        elif sheet_name == "Тр.Об":
            _fill_new_tractor_back_xls_sheet(source_sheet, target_sheet, context, exams_by_role)
        elif sheet_name == "Суда":
            _fill_new_gims_xls_sheet(source_sheet, target_sheet, context, encounter, exams_by_role)
        elif sheet_name == " ЛМК!":
            _fill_new_lmk_xls_sheet(source_sheet, target_sheet, context, client)


def _fill_amb_opo_xls_sheet(
    source_sheet,
    target_sheet,
    context: dict[str, str],
    client: Client,
    encounter: Encounter | None,
    exams_by_role: dict[str, DoctorExam],
) -> None:
    issue_date = encounter.encounter_date if encounter else date.today()
    work_place = ", ".join(part for part in [context.get("CompanyName", ""), context.get("Post", "")] if part and part != "не указано")
    _write_xls_pairs(
        target_sheet,
        source_sheet,
        [
            ((2, 35), context.get("ReferenceNumber", "")),
            ((16, 54), _xls_excel_date(issue_date)),
            ((17, 43), context.get("ClientCalc", "")),
            ((18, 35), context.get("SexCalc", "")),
            ((18, 48), _xls_excel_date(client.birth_date)),
            ((19, 54), context.get("CityCalc", "")),
            ((20, 35), context.get("DistrictCalc", "")),
            ((20, 49), context.get("CityCalc", "")),
            ((21, 40), context.get("StreetCalc", "")),
            ((22, 35), context.get("AddressCalc", "")),
            ((22, 56), context.get("Phone", "")),
            ((24, 55), context.get("SNILS", "")),
            ((26, 48), client.document_type or "Паспорт РФ"),
            ((26, 56), context.get("DocumentSeries", "")),
            ((26, 59), context.get("DocumentNumber", "")),
            ((38, 44), work_place),
            ((72, 11), _exam_export_with_client_doctor(exams_by_role.get("therapist"), client, "therapist").get("doctor", "")),
            ((72, 42), _exam_export_with_client_doctor(exams_by_role.get("psychiatrist"), client, "psychiatrist").get("doctor", "")),
            ((94, 11), _exam_export_with_client_doctor(exams_by_role.get("neurologist"), client, "neurologist").get("doctor", "")),
            ((94, 42), _exam_export_with_client_doctor(exams_by_role.get("otolaryngologist"), client, "otolaryngologist").get("doctor", "")),
        ],
    )


def _fill_journal_344_sheet(
    source_sheet,
    target_sheet,
    context: dict[str, str],
    client: Client,
    encounter: Encounter | None,
) -> None:
    issue_date = encounter.encounter_date if encounter else date.today()
    _write_xls_pairs(
        target_sheet,
        source_sheet,
        [
            ((7, 0), 1),
            ((7, 1), _xls_excel_date(issue_date)),
            ((7, 2), context.get("BlankNumber", "") or context.get("ReferenceNumber", "")),
            ((7, 3), context.get("ClientCalc", "")),
            ((7, 4), _xls_excel_date(client.birth_date)),
            ((7, 5), context.get("Conclusion", "")),
            ((7, 6), ""),
            ((7, 7), ""),
        ],
    )


def _fill_prof_extract_doctor_rows(
    source_book,
    source_sheet,
    target_sheet,
    exams_by_role: dict[str, DoctorExam],
    encounter: Encounter | None,
    client: Client | None,
    required_doctors: dict[str, str] | None = None,
) -> None:
    pairs: list[tuple[tuple[int, int], object]] = []
    for _, _, row_index in PROF_EXTRACT_DOCTOR_ROWS:
        pairs.extend(
            [
                ((row_index, PROF_EXTRACT_SEQUENCE_COL), ""),
                ((row_index, PROF_EXTRACT_DOCTOR_COL), ""),
                ((row_index, PROF_EXTRACT_DATE_COL), ""),
                ((row_index, PROF_EXTRACT_CONCLUSION_COL), ""),
            ]
        )
    row_values = _prof_extract_doctor_row_values(exams_by_role, encounter, client, required_doctors)
    doctor_style_by_row = {
        row_index: _xls_shrink_to_fit_style(source_book, source_sheet, row_index, PROF_EXTRACT_DOCTOR_COL)
        for row_index in {row_index for row_index, _, _, _ in row_values}
    }
    for sequence_number, (row_index, doctor_line, completed_date, conclusion) in enumerate(row_values, start=1):
        pairs.extend(
            [
                ((row_index, PROF_EXTRACT_SEQUENCE_COL), sequence_number),
                ((row_index, PROF_EXTRACT_DATE_COL), _prof_xls_display_date(completed_date)),
                ((row_index, PROF_EXTRACT_CONCLUSION_COL), conclusion),
            ]
        )
    _write_xls_pairs(target_sheet, source_sheet, pairs)
    for row_index, doctor_line, _, _ in row_values:
        _write_xls_cell(
            target_sheet,
            source_sheet,
            row_index,
            PROF_EXTRACT_DOCTOR_COL,
            doctor_line,
            doctor_style_by_row[row_index],
        )


# Строки таблицы «Лабораторные и инструментальные исследования» выписки из амб.
# карты профа (лист ПЗ2, строки 59–81 бланка) по порядку бланка: ключ полей
# карточки председателя профосмотра (<ключ>Date, <ключ>Result) и заготовка,
# которую бланк печатал в столбце «Результат». Пока председатель строку не
# сохранял, печатается заготовка; карточка показывает её же
# (PROF_LAB_ROWS в frontend/public/demo/doctor-exam-modal.js).
PROF_EXTRACT_LAB_ROWS: tuple[tuple[str, str], ...] = (
    ("labOak", ""),
    ("labOam", "УВ -        Белок -        Лейкоциты -"),
    ("labEkg", ""),
    ("labBxSugar", "Хол-ин:        ммоль/л; Гл-за:        ммоль/л"),
    ("labBxLiver", "АЛТ -        ед/л; АСТ -        ед/л"),
    ("labSpirometry", "ЖЕЛ -        %"),
    ("labPerimetry", "Поля зрения соответствуют норме"),
    ("labTonometry", "OD:        мм.рт.ст.; OS:        мм.рт.ст."),
    ("labDynamometry", "Правая кисть:        Левая кисть:"),
    ("labRw", "RW от:"),
    ("labHiv", "Форма 50 от:"),
    ("labHepatitis", "HBsAg -        HCV -"),
    ("labTyphoid", "не обнаружено"),
    ("labStaphylococcus", "S. aureus - не обнаружено"),
    ("labCytology", ""),
    ("labFluorography", ""),
    ("labStoolBacteria", ""),
    ("labStoolHelminths", ""),
    ("labEnterobiasis", ""),
    ("labAudiometry", "AD:        Дц; AS:        Дц."),
    ("labUltrasound", "Без патологии/"),
    ("labFgds", "Без патологии/"),
    ("labOther", ""),
)
# Первый столбец таблицы «Годы» выписки: ключ поля бланка и поле карточки.
PROF_EXTRACT_ANTHROPOMETRY_FIELDS: dict[str, str] = {
    "year": "profIndicatorsYear",
    "height": "profHeight",
    "weight": "profWeight",
    "pulse": "profPulse",
    "pressure": "profBloodPressure",
    "other": "profOtherIndicators",
}
_RU_DATE_PATTERN = re.compile(r"\b\d{2}\.\d{2}\.\d{4}\b")


def _prof_chairman_fields(exams_by_role: dict[str, DoctorExam]) -> dict:
    chairman = exams_by_role.get("chairman")
    return dict(chairman.fields_json or {}) if chairman else {}


def _prof_workshop(context: dict[str, str], exams_by_role: dict[str, DoctorExam]) -> str:
    """«Цех/участок» из карточки председателя, иначе подразделение клиента."""
    return _first_non_empty(
        _first_field_value(_prof_chairman_fields(exams_by_role), "workshop"),
        context.get("Department"),
        context.get("Subdivision"),
    )


def _prof_health_group(context: dict[str, str], exams_by_role: dict[str, DoctorExam]) -> str:
    """Группа здоровья из карточки председателя, иначе из медкарты клиента."""
    return _health_group_mark(
        _first_non_empty(
            _first_field_value(_prof_chairman_fields(exams_by_role), "healthGroup"),
            context.get("HealthGroup"),
        )
    )


def _prof_extract_lab_values(exams_by_role: dict[str, DoctorExam]) -> list[tuple[str, str]]:
    """(дата, результат) каждой строки таблицы исследований выписки."""
    fields = _prof_chairman_fields(exams_by_role)
    ekg_conclusion = _first_field_value(fields, "ekgConclusion")
    fluorography = _first_field_value(fields, "fluorography")
    # Строки ЭКГ и ФЛГ без своего результата берут поля «Заключение ЭКГ» и
    # «Флюорография» той же карточки, а дату — из их текста.
    fallbacks = {
        "labEkg": (ekg_conclusion, (_first_field_value(fields, "ekg"), ekg_conclusion)),
        "labFluorography": (fluorography, (fluorography,)),
    }
    values: list[tuple[str, str]] = []
    for key, hint in PROF_EXTRACT_LAB_ROWS:
        result_key = f"{key}Result"
        result = str(fields.get(result_key) or "").strip() if result_key in fields else hint
        date_text = _first_field_value(fields, f"{key}Date")
        if key in fallbacks:
            fallback_result, date_sources = fallbacks[key]
            result = result or fallback_result
            if not date_text:
                match = next(
                    (found for found in (_RU_DATE_PATTERN.search(text) for text in date_sources) if found),
                    None,
                )
                date_text = match.group(0) if match else ""
        values.append((date_text, result))
    return values


def _prof_extract_anthropometry(
    exams_by_role: dict[str, DoctorExam],
    issue_date: date,
) -> dict[str, str]:
    """Первый столбец таблицы «Годы»: рост, вес, ЧСС, АД. Пустое поле
    председателя берёт значение из карточки терапевта."""
    fields = _prof_chairman_fields(exams_by_role)
    therapist = exams_by_role.get("therapist")
    therapist_fields = dict(therapist.fields_json or {}) if therapist else {}
    pulse_match = re.match(r"\s*(\d+)", _first_field_value(therapist_fields, "pulse"))
    therapist_values = {
        "height": _first_field_value(therapist_fields, "height"),
        "weight": _first_field_value(therapist_fields, "weight"),
        "pulse": pulse_match.group(1) if pulse_match else "",
        "pressure": _first_field_value(therapist_fields, "bloodPressure"),
    }
    values = {
        key: _first_non_empty(_first_field_value(fields, field_key), therapist_values.get(key, ""))
        for key, field_key in PROF_EXTRACT_ANTHROPOMETRY_FIELDS.items()
    }
    if not values["year"] and any(value for key, value in values.items() if key != "year"):
        values["year"] = str(issue_date.year)
    return values


def _fill_prof_extract_chairman_fields(
    source_sheet,
    target_sheet,
    context: dict[str, str],
    encounter: Encounter | None,
    exams_by_role: dict[str, DoctorExam],
) -> None:
    """Исследования, показатели, группа здоровья и МКБ из карточки председателя."""
    issue_date = encounter.encounter_date if encounter else date.today()
    pairs: list[tuple[tuple[int, int], object]] = []
    for index, (date_text, result) in enumerate(_prof_extract_lab_values(exams_by_role)):
        row_index = PZ2_LAB_FIRST_ROW + index
        pairs += [((row_index, 13), date_text), ((row_index, 22), result)]
    anthropometry = _prof_extract_anthropometry(exams_by_role, issue_date)
    for offset, key in enumerate(PZ2_ANTHROPOMETRY_KEYS):
        pairs.append(((57 + offset, 54), anthropometry.get(key, "")))
    # Бланк перечисляет пять групп: выбранную отмечаем галочкой.
    health_group = _prof_health_group(context, exams_by_role)
    for group, col_index in zip(PZ2_HEALTH_GROUPS, (10, 16, 22, 28, 34)):
        pairs.append(((81, col_index), f"✓ {group} группа" if group == health_group else f"{group} группа"))
    mkb_code = _first_field_value(_prof_chairman_fields(exams_by_role), "mkb10")
    pairs.append(((82, 1), f"Код по МКБ - Х {mkb_code}".strip()))
    _write_xls_pairs(target_sheet, source_sheet, pairs)


def _fill_prof_extract_fields(
    source_sheet,
    target_sheet,
    context: dict[str, str],
    encounter: Encounter | None,
    client: Client,
    exams_by_role: dict[str, DoctorExam],
) -> None:
    issue_date = encounter.encounter_date if encounter else date.today()
    service_text = str(context.get("Services") or "").casefold()
    is_preliminary = "предвар" in service_text
    # Клетки дат осмотра в шаблоне с форматом «Общий»: серийное число даты печаталось
    # в них как «46297». Дата идёт текстом, как в таблице врачей («02.10.26»).
    preliminary_date = _prof_xls_display_date(issue_date) if is_preliminary else ""
    periodic_date = "" if is_preliminary else _prof_xls_display_date(issue_date)
    blank_number = _first_non_empty(context.get("BlankNumber"), context.get("ReferenceNumber"))
    company_name = _first_non_empty(context.get("CompanyName"), context.get("WorkPlace"))
    position = _first_non_empty(context.get("Post"), context.get("PositionApplied"))
    if position == "не указано":
        position = ""
    harmfulness = _prof_harmful_factors(context, exams_by_role)
    therapist = _exam_export_with_client_doctor(exams_by_role.get("therapist"), client, "therapist")
    chairman = _build_exam_export(exams_by_role.get("chairman"))
    signer = _first_non_empty(chairman.get("doctor"), therapist.get("doctor"), context.get("Doctor"))
    _write_xls_pairs(
        target_sheet,
        source_sheet,
        [
            ((10, 39), blank_number),
            ((10, 42), preliminary_date),
            ((17, 31), blank_number),
            ((17, 42), periodic_date),
            ((18, 14), _xls_excel_date(issue_date)),
            ((20, 8), context.get("LastNameCalc", "")),
            ((21, 4), context.get("FirstNameCalc", "")),
            ((21, 23), context.get("PatronymicCalc", "")),
            ((22, 6), _first_non_empty(context.get("SexFull"), context.get("SexCalc"))),
            ((22, 24), _xls_excel_date(client.birth_date)),
            ((28, 1), context.get("AddressCalc", "")),
            ((31, 30), context.get("Phone", "")),
            ((35, 11), company_name),
            ((38, 26), company_name),
            ((41, 17), _prof_workshop(context, exams_by_role)),
            ((44, 2), position),
            ((49, 1), harmfulness),
            ((71, 42), position),
            ((74, 42), harmfulness),
            ((78, 73), signer),
        ],
    )
    _write_xls_characters(
        target_sheet,
        source_sheet,
        tuple((33, col_index) for col_index in range(15, 31)),
        context.get("PolisOMS", ""),
        digits_only=True,
    )
    _fill_prof_extract_chairman_fields(source_sheet, target_sheet, context, encounter, exams_by_role)


def _find_prof_amb_sheet_index(source_book) -> int | None:
    for index, sheet_name in enumerate(source_book.sheet_names()):
        normalized = str(sheet_name or "").strip().lower().replace("!", "").strip()
        if normalized in {"амб", "àìá"}:
            return index
    return None


def _generate_prof_amb_xls(
    template_path: Path,
    output_path: Path,
    context: dict[str, str],
    client: Client,
    encounter: Encounter | None,
    exams: list[DoctorExam],
    print_variant: str | None = None,
) -> None:
    source_book = xlrd.open_workbook(file_contents=template_path.read_bytes(), formatting_info=True)
    amb_index = _find_prof_amb_sheet_index(source_book)
    if amb_index is None:
        pz2_index = next((index for index, name in enumerate(source_book.sheet_names()) if name == "ПЗ2"), None)
        if pz2_index is None:
            raise ValueError("В шаблоне не найден лист амбулаторной карты")
        target_book = copy_xls_workbook(source_book)
        source_sheet = source_book.sheet_by_index(pz2_index)
        target_sheet = target_book.get_sheet(pz2_index)
        exams_by_role = _exam_map(exams)
        _fill_prof_extract_fields(source_sheet, target_sheet, context, encounter, client, exams_by_role)
        _fill_prof_extract_doctor_rows(source_book, source_sheet, target_sheet, exams_by_role, encounter, client)
        _apply_xls_auto_markers(source_book, target_book, context, client, encounter, exams_by_role)
        _apply_print_variant_to_xls_workbook(target_book, print_variant)
        target_book.save(str(output_path))
        return
    source_sheet = source_book.sheet_by_index(amb_index)
    target_book = copy_xls_workbook(source_book)
    target_sheet = target_book.get_sheet(amb_index)
    target_book._Workbook__active_sheet = amb_index

    exams_by_role = _exam_map(exams)
    _fill_driver_xls_sheets(source_book, target_book, context, client, encounter, exams_by_role)

    address = context.get("AddressCalc", "")
    city = context.get("CityCalc", "")
    district = context.get("DistrictCalc", "")
    street = _amb_street_line(context, address)
    oms_series, oms_number = _split_policy(context.get("PolisOMS", ""))
    passport_series, passport_number = _split_document(context.get("DocumentSeries", ""), context.get("DocumentNumber", ""))
    visit_date = encounter.encounter_date if encounter else None
    work_place = ", ".join(part for part in [context.get("CompanyName", ""), context.get("Post", "")] if part and part != "не указано")

    header_values: list[tuple[tuple[int, int], object]] = [
        ((15, 54), _first_non_empty(context.get("BlankNumber"), context.get("ReferenceNumber"))),
        ((16, 47), _amb_text_date(visit_date)),
        ((17, 43), context.get("ClientCalc", "")),
        ((18, 35), context.get("SexCalc", "")),
        ((18, 48), _amb_text_date(client.birth_date)),
        ((19, 54), context.get("SubjectCalc", "")),
        ((20, 35), district),
        ((20, 49), city),
        ((21, 40), city),
        ((22, 35), street),
        ((22, 56), context.get("Phone", "")),
        ((23, 48), 2 if _is_rural_address(address, city, district) else 1),
        ((24, 35), oms_series),
        ((24, 46), oms_number),
        ((24, 55), context.get("SNILS", "")),
        ((26, 48), "Паспорт РФ" if passport_series or passport_number else ""),
        ((26, 56), passport_series),
        ((26, 59), passport_number),
        ((38, 44), work_place),
        ((47, 40), context.get("BloodGroup", "")),
        ((47, 54), context.get("RhFactor", "") or context.get("RhesusFactor", "")),
        ((48, 44), context.get("Allergies", "")),
    ]
    for (row_index, col_index), value in header_values:
        _write_xls_cell(target_sheet, source_sheet, row_index, col_index, value)

    _clear_xls_cells(
        target_sheet,
        source_sheet,
        [
            (30, 1),
            (31, 14),
            (33, 1),
            (40, 1),
            (43, 1),
            (45, 18),
            (45, 26),
            (47, 18),
            (47, 26),
            (49, 18),
            (49, 26),
        ],
    )

    empty_exam_block = {
        "date": "",
        "title": "",
        "complaints": "",
        "anamnesis": "",
        "objective": "",
        "diagnosis": "",
        "doctor": "",
    }
    for block in PROF_AMB_EXAM_BLOCKS:
        _fill_exam_block(target_sheet, source_sheet, empty_exam_block, source_book=source_book, **block)
    exam_block_values = _prof_amb_exam_block_values(exams_by_role, encounter, client)
    for block in PROF_AMB_EXAM_BLOCKS[len(exam_block_values) :]:
        _clear_prof_amb_exam_block(target_sheet, source_sheet, block)
    for block, (_, exam_data) in zip(PROF_AMB_EXAM_BLOCKS, exam_block_values):
        _fill_exam_block(target_sheet, source_sheet, exam_data, source_book=source_book, **block)
    _hide_prof_amb_unused_trailing_rows(target_sheet, source_sheet, source_book, len(exam_block_values))

    pz2_source, pz2_target, _ = _sheet_pair(source_book, target_book, "ПЗ2")
    if pz2_source and pz2_target:
        _fill_prof_extract_fields(pz2_source, pz2_target, context, encounter, client, exams_by_role)
        _fill_prof_extract_doctor_rows(source_book, pz2_source, pz2_target, exams_by_role, encounter, client)

    chod_source, chod_target, _ = _sheet_pair(source_book, target_book, "ЧОД")
    if chod_source and chod_target:
        _fill_chod_xls_sheet(chod_source, chod_target, context, encounter)

    _apply_xls_auto_markers(source_book, target_book, context, client, encounter, exams_by_role)
    _apply_print_variant_to_xls_workbook(target_book, print_variant)
    target_book.save(str(output_path))


def _generate_prof_amb_xlsx(
    template_path: Path,
    output_path: Path,
    context: dict[str, str],
    client: Client,
    encounter: Encounter | None,
    exams: list[DoctorExam],
    print_variant: str | None = None,
) -> None:
    source_book = _XlsxBookAdapter(load_workbook(template_path, data_only=False))
    amb_index = _find_prof_amb_sheet_index(source_book)
    if amb_index is None:
        raise ValueError("В шаблоне не найден лист амбулаторной карты")

    target_book = _XlsxBookAdapter(load_workbook(template_path, data_only=False))
    source_sheet = source_book.sheet_by_index(amb_index)
    target_sheet = target_book.get_sheet(amb_index)

    exams_by_role = _exam_map(exams)
    _fill_driver_xls_sheets(source_book, target_book, context, client, encounter, exams_by_role)

    address = context.get("AddressCalc", "")
    city = context.get("CityCalc", "")
    district = context.get("DistrictCalc", "")
    street = _amb_street_line(context, address)
    oms_series, oms_number = _split_policy(context.get("PolisOMS", ""))
    passport_series, passport_number = _split_document(context.get("DocumentSeries", ""), context.get("DocumentNumber", ""))
    visit_date = encounter.encounter_date if encounter else None
    work_place = ", ".join(part for part in [context.get("CompanyName", ""), context.get("Post", "")] if part and part != "не указано")

    header_values: list[tuple[tuple[int, int], object]] = [
        ((15, 54), _first_non_empty(context.get("BlankNumber"), context.get("ReferenceNumber"))),
        ((16, 47), _amb_text_date(visit_date)),
        ((17, 43), context.get("ClientCalc", "")),
        ((18, 35), context.get("SexCalc", "")),
        ((18, 48), _amb_text_date(client.birth_date)),
        ((19, 54), context.get("SubjectCalc", "")),
        ((20, 35), district),
        ((20, 49), city),
        ((21, 40), city),
        ((22, 35), street),
        ((22, 56), context.get("Phone", "")),
        ((23, 48), 2 if _is_rural_address(address, city, district) else 1),
        ((24, 35), oms_series),
        ((24, 46), oms_number),
        ((24, 55), context.get("SNILS", "")),
        ((26, 48), "Паспорт РФ" if passport_series or passport_number else ""),
        ((26, 56), passport_series),
        ((26, 59), passport_number),
        ((38, 44), work_place),
        ((47, 40), context.get("BloodGroup", "")),
        ((47, 54), context.get("RhFactor", "") or context.get("RhesusFactor", "")),
        ((48, 44), context.get("Allergies", "")),
    ]
    for (row_index, col_index), value in header_values:
        _write_xls_cell(target_sheet, source_sheet, row_index, col_index, value)

    _clear_xls_cells(
        target_sheet,
        source_sheet,
        [
            (30, 1),
            (31, 14),
            (33, 1),
            (40, 1),
            (43, 1),
            (45, 18),
            (45, 26),
            (47, 18),
            (47, 26),
            (49, 18),
            (49, 26),
        ],
    )

    empty_exam_block = {
        "date": "",
        "title": "",
        "complaints": "",
        "anamnesis": "",
        "objective": "",
        "diagnosis": "",
        "doctor": "",
    }
    for block in PROF_AMB_EXAM_BLOCKS:
        _fill_exam_block(target_sheet, source_sheet, empty_exam_block, source_book=source_book, **block)
    exam_block_values = _prof_amb_exam_block_values(exams_by_role, encounter, client)
    for block in PROF_AMB_EXAM_BLOCKS[len(exam_block_values) :]:
        _clear_prof_amb_exam_block(target_sheet, source_sheet, block)
    for block, (_, exam_data) in zip(PROF_AMB_EXAM_BLOCKS, exam_block_values):
        _fill_exam_block(target_sheet, source_sheet, exam_data, source_book=source_book, **block)
    _hide_prof_amb_unused_trailing_rows(target_sheet, source_sheet, source_book, len(exam_block_values))

    pz2_source, pz2_target, _ = _sheet_pair(source_book, target_book, "ПЗ2")
    if pz2_source and pz2_target:
        _fill_prof_extract_fields(pz2_source, pz2_target, context, encounter, client, exams_by_role)
        _fill_prof_extract_doctor_rows(source_book, pz2_source, pz2_target, exams_by_role, encounter, client)

    chod_source, chod_target, _ = _sheet_pair(source_book, target_book, "ЧОД")
    if chod_source and chod_target:
        _fill_chod_xls_sheet(chod_source, chod_target, context, encounter)

    _apply_xls_auto_markers(source_book, target_book, context, client, encounter, exams_by_role)
    _apply_print_variant_to_xls_workbook(target_book, print_variant)
    target_book.save(output_path)


XLS_PRINT_VARIANT_SHEET_NAMES: dict[str, tuple[str, ...]] = {
    "driver_front": DRIVER_XLS_FRONT_SHEET_NAMES,
    "driver_back": DRIVER_XLS_BACK_SHEET_NAMES,
    "tractor_front": ("Тр.Лиц", "Тракторная Лицевая"),
    "tractor_back": ("Тр.Об", "Тракторная оборотная"),
    "ambulatory_extract": ("ПЗ2",),
    "prof_ambulatory_extract": ("ПЗ2",),
    "prof_ambulatory": ("Амб", "Амб !"),
    "070": ("CKK",),
    "072": ("CKK72",),
    "086": ("086",),
    "certificate_086": ("086",),
    "pool": ("Бас",),
    "sport": ("Спорт",),
    "gto": ("ГТО",),
    "gsu": ("ГС",),
    "gostaina": ("ГТ",),
    "gims": ("Суда",),
    "lmk": (" ЛМК!",),
    "guard": ("ЧОД",),
    "chod": ("ЧОД",),
    "ekg": ("ЭЭГ",),
    "journal_344": ("Журн344",),
    "journal344": ("Журн344",),
    "spoiled": ("Испорч",),
}


def _print_variant_sheet_names(print_variant: str | None) -> tuple[str, ...]:
    """Листы, которые печатает вариант; пустой кортеж — вариант не задан."""
    variant = str(print_variant or "").strip().lower()
    if not variant:
        return ()
    target_sheet_names = XLS_PRINT_VARIANT_SHEET_NAMES.get(variant)
    if not target_sheet_names:
        raise ValueError(f"Неизвестный вариант печати: {print_variant}")
    return target_sheet_names


def _require_print_variant_sheet(book, print_variant: str | None) -> None:
    """Убедиться, что весь шаблон — печатный лист варианта, не пересохраняя его.

    Бланк со свободным макетом состоит из одного печатного листа. Раньше лишние
    листы отрезали, пересохраняя готовый файл через xlwt, а xlwt сбрасывает
    область печати, ориентацию, поля и масштаб: в услуге печатался не тот
    бланк, что заказчик настроил на странице «Шаблоны».
    """
    target_sheet_names = _print_variant_sheet_names(print_variant)
    if not target_sheet_names:
        return
    sheet_names = book.sheet_names()
    if not any(sheet_name in target_sheet_names for sheet_name in sheet_names):
        raise ValueError(f"В шаблоне не найден лист для печати: {target_sheet_names[0]}")
    extra_sheet_names = [sheet_name for sheet_name in sheet_names if sheet_name not in target_sheet_names]
    if extra_sheet_names:
        raise ValueError(
            f"Шаблон должен содержать только печатный лист «{target_sheet_names[0]}», "
            f"лишние листы: {', '.join(extra_sheet_names)}"
        )


def _apply_print_variant_to_xls_workbook(target_book, print_variant: str | None) -> None:
    target_sheet_names = _print_variant_sheet_names(print_variant)
    if not target_sheet_names:
        return

    if hasattr(target_book, "keep_only_sheets"):
        target_book.keep_only_sheets(target_sheet_names)
        return

    worksheets = list(getattr(target_book, "_Workbook__worksheets", []) or [])
    if not worksheets:
        return

    kept_sheet = next(
        (
            sheet
            for target_sheet_name in target_sheet_names
            for sheet in worksheets
            if getattr(sheet, "name", "") == target_sheet_name
        ),
        None,
    )
    if kept_sheet is None:
        raise ValueError(f"В шаблоне не найден лист для печати: {target_sheet_names[0]}")

    target_book._Workbook__worksheets = [kept_sheet]
    target_book._Workbook__worksheet_idx_from_name = {getattr(kept_sheet, "name", target_sheet_names[0]): 0}
    target_book._Workbook__active_sheet = 0


def _generate_xls(
    template_path: Path,
    output_path: Path,
    context: dict[str, str],
    client: Client,
    encounter: Encounter | None,
    exams: list[DoctorExam],
) -> None:
    source_book = xlrd.open_workbook(file_contents=template_path.read_bytes(), formatting_info=True)
    if _find_prof_amb_sheet_index(source_book) is not None:
        _generate_prof_amb_xls(template_path, output_path, context, client, encounter, exams)
        return
    shutil.copy2(template_path, output_path)


def _new_xls_display_value(book, sheet, row_index: int, col_index: int) -> str:
    if row_index >= sheet.nrows or col_index >= sheet.ncols:
        return ""
    cell = sheet.cell(row_index, col_index)
    if cell.ctype == xlrd.XL_CELL_EMPTY:
        return ""
    if cell.ctype == xlrd.XL_CELL_DATE:
        value = xldate.xldate_as_datetime(cell.value, book.datemode)
        return value.strftime("%d.%m.%Y")
    if cell.ctype == xlrd.XL_CELL_NUMBER:
        number = float(cell.value)
        return str(int(number)) if number.is_integer() else str(number)
    return str(cell.value or "")


def _new_xls_generated_value(value: str, markers: frozenset[str]) -> str:
    """Drop a placeholder the generator never overwrote.

    A readable «[Метка]» left in the intermediate workbook means the field had
    no value, so the printed document must show an empty cell instead of the
    label itself.
    """

    return "" if strip_new_xls_placeholder_padding(value) in markers else value


def _new_xls_workbook_stream(
    file_bytes: bytes,
) -> tuple[bytes, list[tuple[int, int, int]]]:
    compound_document = CompDoc(file_bytes)
    for stream_name in ("Workbook", "Book"):
        stream_bytes, stream_offset, stream_length = compound_document.locate_named_stream(stream_name)
        if stream_bytes is None or stream_length <= 0:
            continue
        directory_entry = compound_document._dir_search(stream_name.split("/"))
        if directory_entry is None or directory_entry.tot_size < compound_document.min_size_std_stream:
            raise ValueError(
                "Новый XLS-шаблон использует неподдерживаемый короткий Workbook stream"
            )
        logical_offset = 0
        sector_id = directory_entry.first_SID
        sectors: list[tuple[int, int, int]] = []
        while sector_id >= 0 and logical_offset < stream_length:
            sector_length = min(compound_document.sec_size, stream_length - logical_offset)
            physical_offset = (sector_id + 1) * compound_document.sec_size
            sectors.append(
                (
                    logical_offset,
                    logical_offset + sector_length,
                    physical_offset,
                )
            )
            logical_offset += sector_length
            sector_id = compound_document.SAT[sector_id]
        if logical_offset != stream_length:
            raise ValueError("Не удалось восстановить цепочку секторов Workbook stream")
        workbook_stream = bytes(stream_bytes[stream_offset : stream_offset + stream_length])
        return workbook_stream, sectors
    raise ValueError("В XLS-шаблоне не найден Workbook stream")


def _new_xls_sst_payload_spans(workbook_stream: bytes) -> list[tuple[int, int]]:
    spans: list[tuple[int, int]] = []
    offset = 0
    in_sst = False
    while offset + 4 <= len(workbook_stream):
        record_id, payload_length = struct.unpack_from("<HH", workbook_stream, offset)
        payload_start = offset + 4
        payload_end = payload_start + payload_length
        if payload_end > len(workbook_stream):
            break
        if record_id == 0x00FC:
            in_sst = True
            if payload_length >= 8:
                spans.append((payload_start + 8, payload_end))
        elif in_sst and record_id == 0x003C:
            spans.append((payload_start, payload_end))
        elif in_sst:
            break
        offset = payload_end
    if not spans:
        raise ValueError("В XLS-шаблоне не найдена таблица строк SST")
    return spans


def _new_xls_utf16_value(value: object) -> bytes:
    text = str(value or "").replace("\u200b", "").rstrip()
    while len(text.encode("utf-16le")) > PLACEHOLDER_LENGTH * 2:
        text = text[:-1]
    return text.encode("utf-16le")


def _new_xls_fixed_utf16_value(value: object) -> bytes:
    """Encode a generated value without changing the BIFF shared-string size.

    Editable XLS templates keep a fixed-width invisible placeholder in every
    dynamic cell. Replacing the character bytes in place preserves drawings,
    print settings, merged ranges, and every record offset in the workbook.
    """

    encoded = _new_xls_utf16_value(value)
    padding_characters = (PLACEHOLDER_LENGTH * 2 - len(encoded)) // 2
    return encoded + PLACEHOLDER_FILL.encode("utf-16le") * padding_characters


def _new_xls_marker_offsets(
    workbook_stream: bytes,
    spans: list[tuple[int, int]],
    marker: bytes,
) -> list[int]:
    offsets: list[int] = []
    for span_start, span_end in spans:
        cursor = span_start
        while True:
            offset = workbook_stream.find(marker, cursor, span_end)
            if offset < 0:
                break
            offsets.append(offset)
            cursor = offset + 1

    # Excel may split a Unicode string between two SST/CONTINUE records.
    # The next record then starts with a one-byte compression flag, so the
    # marker bytes are not contiguous in the raw Workbook stream.
    for span_index in range(len(spans) - 1):
        previous_start, previous_end = spans[span_index]
        next_start, next_end = spans[span_index + 1]
        if next_start >= next_end or workbook_stream[next_start] != 0x01:
            continue
        for split_at in range(2, len(marker), 2):
            marker_start = previous_end - split_at
            remaining = marker[split_at:]
            if marker_start < previous_start or next_start + 1 + len(remaining) > next_end:
                continue
            if (
                workbook_stream[marker_start:previous_end] == marker[:split_at]
                and workbook_stream[next_start + 1 : next_start + 1 + len(remaining)] == remaining
            ):
                offsets.append(marker_start)
    return sorted(set(offsets))


def _write_new_xls_stream_bytes(
    file_bytes: bytearray,
    sectors: list[tuple[int, int, int]],
    logical_offset: int,
    value: bytes,
) -> None:
    remaining = value
    current_offset = logical_offset
    while remaining:
        sector = next(
            (
                item
                for item in sectors
                if item[0] <= current_offset < item[1]
            ),
            None,
        )
        if sector is None:
            raise ValueError("Запись вышла за пределы Workbook stream")
        logical_start, logical_end, physical_start = sector
        writable_length = min(len(remaining), logical_end - current_offset)
        target_start = physical_start + (current_offset - logical_start)
        file_bytes[target_start : target_start + writable_length] = remaining[:writable_length]
        remaining = remaining[writable_length:]
        current_offset += writable_length


def _new_xls_compact_sst_tail(
    encoded_values: list[bytes],
    *,
    first_capacity: int,
) -> tuple[bytes, int]:
    max_payload_length = 8224
    payloads: list[bytearray] = [bytearray()]
    capacities = [first_capacity]

    def start_payload(continuing_unicode_string: bool = False) -> None:
        payloads.append(bytearray(b"\x01" if continuing_unicode_string else b""))
        capacities.append(max_payload_length)

    for encoded_value in encoded_values:
        if capacities[-1] - len(payloads[-1]) < 3:
            start_payload()
        payloads[-1].extend(struct.pack("<HB", len(encoded_value) // 2, 0x01))
        character_offset = 0
        while character_offset < len(encoded_value):
            room = capacities[-1] - len(payloads[-1])
            writable = min(len(encoded_value) - character_offset, room)
            writable -= writable % 2
            if writable:
                payloads[-1].extend(
                    encoded_value[character_offset : character_offset + writable]
                )
                character_offset += writable
            if character_offset < len(encoded_value):
                start_payload(continuing_unicode_string=True)

    compacted = bytearray(payloads[0])
    for payload in payloads[1:]:
        compacted.extend(struct.pack("<HH", 0x003C, len(payload)))
        compacted.extend(payload)
    return bytes(compacted), len(payloads[0])


def _new_xls_patch_shifted_stream_offsets(
    workbook_stream: bytearray,
    *,
    effective_length: int,
    removed_start: int,
    removed_length: int,
) -> None:
    offset = 0
    while offset + 4 <= effective_length:
        record_id, payload_length = struct.unpack_from("<HH", workbook_stream, offset)
        payload_start = offset + 4
        payload_end = payload_start + payload_length
        if payload_end > effective_length:
            raise ValueError("Повреждена структура Workbook stream после уплотнения SST")
        if record_id == 0x0085 and payload_length >= 4:
            sheet_offset = struct.unpack_from("<I", workbook_stream, payload_start)[0]
            if sheet_offset >= removed_start:
                struct.pack_into(
                    "<I",
                    workbook_stream,
                    payload_start,
                    sheet_offset - removed_length,
                )
        elif record_id == 0x020B and payload_length >= 16:
            for pointer_offset in range(payload_start + 12, payload_end, 4):
                if pointer_offset + 4 > payload_end:
                    break
                dbcell_offset = struct.unpack_from("<I", workbook_stream, pointer_offset)[0]
                if dbcell_offset >= removed_start:
                    struct.pack_into(
                        "<I",
                        workbook_stream,
                        pointer_offset,
                        dbcell_offset - removed_length,
                    )
        elif record_id == 0x00FF:
            struct.pack_into("<H", workbook_stream, offset, 0x0000)
        offset = payload_end


def _patch_new_xls_placeholders(
    output_path: Path,
    spec: NewXlsTemplateSpec,
    values: dict[tuple[int, int], str],
) -> None:
    original_bytes = output_path.read_bytes()
    file_bytes = bytearray(original_bytes)
    workbook_stream, sectors = _new_xls_workbook_stream(original_bytes)
    spans = _new_xls_sst_payload_spans(workbook_stream)
    replacements: list[tuple[int, bytes]] = []
    for coordinate in spec.dynamic_cells:
        marker_offsets = [
            offset
            for marker in new_xls_markers(spec, coordinate)
            for offset in _new_xls_marker_offsets(workbook_stream, spans, marker.encode("utf-16le"))
        ]
        if not marker_offsets:
            if coordinate in spec.retired_cells:
                # Убранное поле: в копии заказчика его метки может уже не быть.
                continue
            raise ValueError(
                f"В {spec.file_name} не найдена метка поля "
                f"«{new_xls_marker(spec, coordinate)}»"
            )
        if len(marker_offsets) != 1:
            raise ValueError(
                f"В {spec.file_name} метка поля "
                f"«{new_xls_marker(spec, coordinate)}» не уникальна"
            )

        marker_offset = marker_offsets[0]
        span_index = next(
            (
                index
                for index, (span_start, span_end) in enumerate(spans)
                if span_start <= marker_offset < span_end
            ),
            None,
        )
        if span_index is None:
            raise ValueError("Метка поля XLS находится вне SST payload")
        replacements.append(
            (marker_offset, _new_xls_fixed_utf16_value(values.get(coordinate, "")))
        )

    # Markers may be moved to any row/column and Excel may reorder the SST on
    # save. Patch every fixed-width string independently instead of compacting
    # an assumed ordered tail of the shared-string table.
    for marker_offset, replacement in replacements:
        span_index = next(
            index
            for index, (span_start, span_end) in enumerate(spans)
            if span_start <= marker_offset < span_end
        )
        logical_offset = marker_offset
        replacement_offset = 0
        while replacement_offset < len(replacement):
            span_start, span_end = spans[span_index]
            if logical_offset < span_start or logical_offset >= span_end:
                raise ValueError("Метка поля XLS повреждена")
            writable = min(len(replacement) - replacement_offset, span_end - logical_offset)
            writable -= writable % 2
            if writable:
                _write_new_xls_stream_bytes(
                    file_bytes,
                    sectors,
                    logical_offset,
                    replacement[replacement_offset : replacement_offset + writable],
                )
                logical_offset += writable
                replacement_offset += writable
            if replacement_offset >= len(replacement):
                break
            span_index += 1
            if span_index >= len(spans):
                raise ValueError("Метка поля XLS обрывается в таблице строк")
            logical_offset = spans[span_index][0]
            # A CONTINUE record that splits a Unicode character array starts
            # with the compression flag. Marker strings always remain Unicode.
            if workbook_stream[logical_offset] not in (0x00, 0x01):
                raise ValueError("Метка поля XLS имеет неверное продолжение")
            if workbook_stream[logical_offset] != 0x01:
                raise ValueError("Метка поля XLS неожиданно сжата")
            logical_offset += 1

    output_path.write_bytes(file_bytes)


def _patch_legacy_xls_placeholders(
    output_path: Path,
    spec: LegacyXlsTemplateSpec,
    values: dict[str, str],
) -> None:
    original_bytes = output_path.read_bytes()
    file_bytes = bytearray(original_bytes)
    workbook_stream, sectors = _new_xls_workbook_stream(original_bytes)
    spans = _new_xls_sst_payload_spans(workbook_stream)
    replacements: list[tuple[int, bytes]] = []
    for field in spec.fields:
        marker_offsets = [
            offset
            for marker in legacy_xls_markers(spec, field)
            for offset in _new_xls_marker_offsets(workbook_stream, spans, marker.encode("utf-16le"))
        ]
        if not marker_offsets:
            raise ValueError(f"В {spec.file_name} не найдена метка поля «{legacy_xls_markers(spec, field)[0]}»")
        if len(marker_offsets) != 1:
            raise ValueError(f"В {spec.file_name} метка поля «{legacy_xls_markers(spec, field)[0]}» не уникальна")
        marker_offset = marker_offsets[0]
        if not any(start <= marker_offset < end for start, end in spans):
            raise ValueError("Метка поля XLS находится вне SST payload")
        replacements.append((marker_offset, _new_xls_fixed_utf16_value(values.get(field.field_id, ""))))

    for marker_offset, replacement in replacements:
        span_index = next(
            index for index, (span_start, span_end) in enumerate(spans)
            if span_start <= marker_offset < span_end
        )
        logical_offset = marker_offset
        replacement_offset = 0
        while replacement_offset < len(replacement):
            span_start, span_end = spans[span_index]
            if logical_offset < span_start or logical_offset >= span_end:
                raise ValueError("Метка поля XLS повреждена")
            writable = min(len(replacement) - replacement_offset, span_end - logical_offset)
            writable -= writable % 2
            if writable:
                _write_new_xls_stream_bytes(
                    file_bytes,
                    sectors,
                    logical_offset,
                    replacement[replacement_offset : replacement_offset + writable],
                )
                logical_offset += writable
                replacement_offset += writable
            if replacement_offset >= len(replacement):
                break
            span_index += 1
            if span_index >= len(spans):
                raise ValueError("Метка поля XLS обрывается в таблице строк")
            logical_offset = spans[span_index][0]
            if workbook_stream[logical_offset] != 0x01:
                raise ValueError("Метка поля XLS неожиданно сжата")
            logical_offset += 1
    output_path.write_bytes(file_bytes)


def _patch_xls_hidden_rows(
    output_path: Path,
    *,
    sheet_index: int,
    managed_rows: set[int],
    hidden_rows: set[int],
) -> None:
    if not managed_rows:
        return
    original_bytes = output_path.read_bytes()
    file_bytes = bytearray(original_bytes)
    workbook_stream, sectors = _new_xls_workbook_stream(original_bytes)
    sheet_offsets: list[int] = []
    offset = 0
    while offset + 4 <= len(workbook_stream):
        record_id, payload_length = struct.unpack_from("<HH", workbook_stream, offset)
        payload_start = offset + 4
        payload_end = payload_start + payload_length
        if payload_end > len(workbook_stream):
            break
        if record_id == 0x0085 and payload_length >= 4:
            sheet_offsets.append(struct.unpack_from("<I", workbook_stream, payload_start)[0])
        offset = payload_end
    if sheet_index >= len(sheet_offsets):
        raise ValueError("В XLS не найден печатный лист для управления врачебными блоками")

    offset = sheet_offsets[sheet_index]
    patched_rows: set[int] = set()
    while offset + 4 <= len(workbook_stream):
        record_id, payload_length = struct.unpack_from("<HH", workbook_stream, offset)
        payload_start = offset + 4
        payload_end = payload_start + payload_length
        if payload_end > len(workbook_stream):
            break
        if record_id == 0x0208 and payload_length >= 16:
            row_index = struct.unpack_from("<H", workbook_stream, payload_start)[0]
            if row_index in managed_rows:
                options = struct.unpack_from("<H", workbook_stream, payload_start + 12)[0]
                options = options | 0x20 if row_index in hidden_rows else options & ~0x20
                _write_new_xls_stream_bytes(
                    file_bytes,
                    sectors,
                    payload_start + 12,
                    struct.pack("<H", options),
                )
                patched_rows.add(row_index)
        if record_id == 0x000A:
            break
        offset = payload_end
    missing_rows = managed_rows - patched_rows
    if missing_rows:
        raise ValueError(
            "В XLS отсутствуют строки врачебного блока: "
            + ", ".join(str(row + 1) for row in sorted(missing_rows))
        )
    output_path.write_bytes(file_bytes)


def _xls_sheet_offsets(workbook_stream: bytes) -> list[int]:
    sheet_offsets: list[int] = []
    offset = 0
    while offset + 4 <= len(workbook_stream):
        record_id, payload_length = struct.unpack_from("<HH", workbook_stream, offset)
        payload_start = offset + 4
        payload_end = payload_start + payload_length
        if payload_end > len(workbook_stream):
            break
        if record_id == 0x0085 and payload_length >= 4:
            sheet_offsets.append(struct.unpack_from("<I", workbook_stream, payload_start)[0])
        offset = payload_end
    return sheet_offsets


_XLS_PRINT_AREA_BUILTIN_NAME = 0x06
_XLS_AREA_3D_TOKENS = (0x3B, 0x5B, 0x7B)


def _extend_xls_print_area_to_column(output_path: Path, *, sheet_index: int, last_col: int) -> None:
    """Дотянуть правую границу области печати листа до last_col, не пересохраняя файл.

    Более широкую область не трогаем. Трогаем только область из одного
    прямоугольника: так её задаёт Excel, и её граница лежит в формуле имени
    Print_Area на постоянном месте.
    """
    original_bytes = output_path.read_bytes()
    file_bytes = bytearray(original_bytes)
    workbook_stream, sectors = _new_xls_workbook_stream(original_bytes)
    patched = False
    offset = 0
    while offset + 4 <= len(workbook_stream):
        record_id, payload_length = struct.unpack_from("<HH", workbook_stream, offset)
        payload_start = offset + 4
        payload_end = payload_start + payload_length
        if payload_end > len(workbook_stream) or record_id == 0x000A:
            break
        offset = payload_end
        if record_id != 0x0018 or payload_length < 16:
            continue
        options, _, name_length, formula_length, _, sheet_number = struct.unpack_from(
            "<HBBHHH", workbook_stream, payload_start
        )
        name_start = payload_start + 15
        formula_start = name_start + name_length * (2 if workbook_stream[payload_start + 14] & 0x01 else 1)
        if (
            not options & 0x0020
            or name_length != 1
            or workbook_stream[name_start] != _XLS_PRINT_AREA_BUILTIN_NAME
            or sheet_number != sheet_index + 1
            or formula_length != 11
            or formula_start + formula_length > payload_end
            or workbook_stream[formula_start] not in _XLS_AREA_3D_TOKENS
        ):
            continue
        first_col, area_last_col = struct.unpack_from("<HH", workbook_stream, formula_start + 7)
        if (first_col & 0x3FFF) > last_col or (area_last_col & 0x3FFF) >= last_col:
            continue
        _write_new_xls_stream_bytes(
            file_bytes,
            sectors,
            formula_start + 9,
            struct.pack("<H", (area_last_col & 0xC000) | last_col),
        )
        patched = True

    if patched:
        output_path.write_bytes(file_bytes)


_XLS_FONT_RECORD = 0x0031
_XLS_XF_RECORD = 0x00E0
_XLS_STYLE_RECORD = 0x0293
_XLS_XFEXT_RECORD = 0x087D
_XLS_XFEXT_FONT_SCHEME = 0x000E
_XLS_THEME_RECORD = 0x0896
_XLS_DEFAULT_THEME_VERSION = 124226
# Шрифт книги в шаблонах заказчика — Arial Cyr 10. В ЛМК такой записи нет, там
# Arial 10: тот же шрифт под своим именем. Высота в двадцатых долях пункта.
CUSTOMER_XLS_DEFAULT_FONT_NAMES = ("arial cyr", "arial")
CUSTOMER_XLS_DEFAULT_FONT_HEIGHT = 200


def _xls_font_index(position: int) -> int:
    """Номер шрифта в XF по порядку записи FONT: номера 4 в BIFF нет."""
    return position if position < 4 else position + 1


def _xls_sst_run_font_offsets(workbook_stream: bytes) -> list[tuple[int, int]]:
    """Где в SST лежат номера шрифтов разметки строк: смещения младшего и старшего байта.

    Разметка ссылается на шрифты по номеру, и при перестановке записей FONT
    её номера меняются вместе с XF. Таблицу, которую не удалось разобрать,
    функция не угадывает: ValueError.
    """
    try:
        spans = _new_xls_sst_payload_spans(workbook_stream)
    except ValueError:
        return []
    span_index, position = 0, spans[0][0]

    def take(length: int) -> list[int]:
        nonlocal span_index, position
        offsets: list[int] = []
        while len(offsets) < length:
            if position >= spans[span_index][1]:
                span_index += 1
                position = spans[span_index][0]
                continue
            offsets.append(position)
            position += 1
        return offsets

    def read(fmt: str) -> tuple:
        return struct.unpack(fmt, bytes(workbook_stream[offset] for offset in take(struct.calcsize(fmt))))

    run_offsets: list[tuple[int, int]] = []
    try:
        string_count = struct.unpack_from("<I", workbook_stream, spans[0][0] - 4)[0]
        for _ in range(string_count):
            char_count, flags = read("<HB")
            run_count = read("<H")[0] if flags & 0x08 else 0
            ext_length = read("<I")[0] if flags & 0x04 else 0
            width = 2 if flags & 0x01 else 1
            while char_count:
                if position >= spans[span_index][1]:
                    # Символы строки продолжаются в CONTINUE с новым байтом ширины.
                    span_index += 1
                    position = spans[span_index][0]
                    width = 2 if workbook_stream[position] & 0x01 else 1
                    position += 1
                    continue
                size = min(char_count, (spans[span_index][1] - position) // width)
                if size <= 0:
                    raise ValueError("Символ строки SST разорван между записями")
                position += size * width
                char_count -= size
            for _ in range(run_count):
                run = take(4)
                run_offsets.append((run[2], run[3]))
            take(ext_length)
    except (IndexError, struct.error) as exc:
        raise ValueError("Не удалось разобрать таблицу строк SST") from exc
    return run_offsets


def _move_xls_font_first(output_path: Path, names: tuple[str, ...], height: int) -> bool:
    """Сделать первой записью FONT обычный шрифт из names размера height, не пересохраняя файл.

    Имена в names идут по старшинству. Запись меняется местами с первой:
    длина блока шрифтов та же, и смещения дальше не сдвигаются. Номера
    шрифтов в XF и в разметке строк SST переставляются так, что клетки
    печатаются прежними шрифтами. False — такой записи нет или разметку
    строк не удалось разобрать.
    """
    original_bytes = output_path.read_bytes()
    workbook_stream, sectors = _new_xls_workbook_stream(original_bytes)
    fonts: list[tuple[int, int, int | None]] = []
    xf_offsets: list[int] = []
    offset = 0
    while offset + 4 <= len(workbook_stream):
        record_id, payload_length = struct.unpack_from("<HH", workbook_stream, offset)
        payload_start = offset + 4
        payload_end = payload_start + payload_length
        if payload_end > len(workbook_stream) or record_id == 0x000A:
            break
        if record_id == _XLS_FONT_RECORD and payload_length >= 16:
            font_height, flags, _, weight = struct.unpack_from("<HHHH", workbook_stream, payload_start)
            underline = workbook_stream[payload_start + 10]
            name_length = workbook_stream[payload_start + 14]
            wide = workbook_stream[payload_start + 15] & 0x01
            raw_name = workbook_stream[payload_start + 16 : payload_start + 16 + name_length * (2 if wide else 1)]
            name = raw_name.decode("utf-16le" if wide else "latin-1").casefold()
            plain = font_height == height and weight == 400 and not flags & 0x003E and not underline
            fonts.append((offset, payload_end - offset, names.index(name) if plain and name in names else None))
        elif record_id == _XLS_XF_RECORD and payload_length >= 2:
            xf_offsets.append(payload_start)
        offset = payload_end
    if not fonts:
        return False
    candidates = [(rank, position) for position, (_, _, rank) in enumerate(fonts) if position and rank is not None]
    first_rank = fonts[0][2]
    if first_rank is not None and (not candidates or min(candidates)[0] >= first_rank):
        return True
    if not candidates:
        return False
    try:
        run_offsets = _xls_sst_run_font_offsets(workbook_stream)
    except ValueError:
        return False

    target = min(candidates)[1]
    first_offset, first_length, _ = fonts[0]
    target_offset, target_length, _ = fonts[target]
    file_bytes = bytearray(original_bytes)
    _write_new_xls_stream_bytes(
        file_bytes,
        sectors,
        first_offset,
        workbook_stream[target_offset : target_offset + target_length]
        + workbook_stream[first_offset + first_length : target_offset]
        + workbook_stream[first_offset : first_offset + first_length],
    )
    target_index = _xls_font_index(target)
    font_swap = {0: target_index, target_index: 0}
    for xf_offset in xf_offsets:
        font_index = struct.unpack_from("<H", workbook_stream, xf_offset)[0]
        if font_index in font_swap:
            _write_new_xls_stream_bytes(file_bytes, sectors, xf_offset, struct.pack("<H", font_swap[font_index]))
    for low_offset, high_offset in run_offsets:
        font_index = workbook_stream[low_offset] | workbook_stream[high_offset] << 8
        if font_index in font_swap:
            swapped = font_swap[font_index]
            _write_new_xls_stream_bytes(file_bytes, sectors, low_offset, bytes([swapped & 0xFF]))
            _write_new_xls_stream_bytes(file_bytes, sectors, high_offset, bytes([swapped >> 8]))
    output_path.write_bytes(file_bytes)
    return True


_XLS_FONT_NAME_MAX_LENGTH = 31
# Шрифты темы Office 2023, которые шаблоны унесли вместо шрифтов стандартной
# темы Office в книгах заказчика.
CUSTOMER_XLS_THEME_FONT_NAMES = {"aptos narrow": "Calibri", "aptos": "Calibri", "aptos display": "Calibri Light"}


def _rename_xls_fonts(output_path: Path, new_names: dict[str, str]) -> bool:
    """Переименовать шрифты клеток в более короткие имена, не пересохраняя файл.

    new_names — старое имя в нижнем регистре -> новое. Переименовываются
    шрифты, которыми печатаются клетки листов и разметка строк; шрифты
    встроенных стилей, которыми не оформлена ни одна клетка, остаются как
    есть. Длина блока шрифтов должна остаться прежней, иначе сдвинутся
    смещения дальше по файлу. Разницу забирают записи FONT, на которые не
    ссылается ни XF, ни разметка строк: к их имени дописываются пробелы.
    False — таких записей не хватает, новое имя длиннее старого или файл не
    удалось разобрать; тогда он не меняется.
    """
    original_bytes = output_path.read_bytes()
    workbook_stream, sectors = _new_xls_workbook_stream(original_bytes)
    fonts: list[tuple[int, int, str, int]] = []
    xf_fonts: list[int] = []
    offset = 0
    while offset + 4 <= len(workbook_stream):
        record_id, payload_length = struct.unpack_from("<HH", workbook_stream, offset)
        payload_start = offset + 4
        payload_end = payload_start + payload_length
        if payload_end > len(workbook_stream) or record_id == 0x000A:
            break
        if record_id == _XLS_FONT_RECORD and payload_length >= 16:
            name_length = workbook_stream[payload_start + 14]
            width = 2 if workbook_stream[payload_start + 15] & 0x01 else 1
            raw_name = workbook_stream[payload_start + 16 : payload_start + 16 + name_length * width]
            fonts.append((offset, payload_end, raw_name.decode("utf-16le" if width == 2 else "latin-1"), width))
        elif record_id == _XLS_XF_RECORD and payload_length >= 2:
            xf_fonts.append(struct.unpack_from("<H", workbook_stream, payload_start)[0])
        offset = payload_end
    if not fonts:
        return False
    try:
        run_offsets = _xls_sst_run_font_offsets(workbook_stream)
        book = xlrd.open_workbook(file_contents=original_bytes, formatting_info=True)
    except Exception:
        return False
    run_fonts = {workbook_stream[low] | workbook_stream[high] << 8 for low, high in run_offsets}
    printed_xfs = {
        sheet.cell_xf_index(row_index, col_index)
        for sheet in book.sheets()
        for row_index in range(sheet.nrows)
        for col_index in range(sheet.ncols)
    }
    printed = {0} | run_fonts | {xf_fonts[xf] for xf in printed_xfs if xf < len(xf_fonts)}
    referenced = {0} | run_fonts | set(xf_fonts)

    names = [name for _, _, name, _ in fonts]
    freed = 0
    for position, (_, _, name, width) in enumerate(fonts):
        new_name = new_names.get(name.casefold())
        if new_name is None or _xls_font_index(position) not in printed:
            continue
        if len(new_name) > len(name):
            return False
        names[position] = new_name
        freed += (len(name) - len(new_name)) * width
    if not freed:
        return True
    for position, (_, _, name, width) in enumerate(fonts):
        if not freed:
            break
        if not position or _xls_font_index(position) in referenced:
            continue
        chars = min(freed // width, _XLS_FONT_NAME_MAX_LENGTH - len(name))
        names[position] = name + " " * chars
        freed -= chars * width
    if freed:
        return False

    block_start, block_end = fonts[0][0], fonts[-1][1]
    block = bytearray()
    cursor = block_start
    for position, (record_offset, record_end, _, width) in enumerate(fonts):
        block += workbook_stream[cursor:record_offset]
        payload = (
            workbook_stream[record_offset + 4 : record_offset + 18]
            + bytes([len(names[position]), workbook_stream[record_offset + 19]])
            + names[position].encode("utf-16le" if width == 2 else "latin-1")
        )
        block += struct.pack("<HH", _XLS_FONT_RECORD, len(payload)) + payload
        cursor = record_end
    if len(block) != block_end - block_start:
        return False
    file_bytes = bytearray(original_bytes)
    _write_new_xls_stream_bytes(file_bytes, sectors, block_start, bytes(block))
    output_path.write_bytes(file_bytes)
    return True


def _use_customer_xls_fonts(output_path: Path) -> None:
    """Вернуть бланку шрифты книги заказчика: Arial Cyr 10 и Calibri вместо Aptos.

    Excel раскладывает столбцы и строки на бумаге по шрифту книги: по первой
    записи FONT, а если стиль «Обычный» ссылается на тему, по шрифту темы. Во
    всех книгах старой программы заказчика это Arial Cyr 10 и стандартная тема
    Office. Шаблоны вырезаны из них в Excel из Microsoft 365 и унесли его тему
    2023 года с Aptos Narrow. С ним бланк выходит на 2 % шире и на 8 % выше. У
    заказчика везде Excel 2021, где Aptos нет: Excel подставляет Arial, бланк
    расползается ещё на 10 % и уходит на второй лист. Клетки, оформленные
    шрифтом темы, у заказчика были в Calibri, а при вырезании стали Aptos
    Narrow — Excel печатает их по имени в записи FONT, поэтому эти записи
    переименовываются обратно в Calibri. Цвета темы в клетках — чёрный текст и
    белая заливка, в обеих темах они одинаковые.

    Файл не пересохраняем: записи шрифтов переставляют и переименовывают
    _move_xls_font_first и _rename_xls_fonts, а тему Excel берёт стандартной по
    номеру версии 124226 и байты прежней темы в записи пропускает. Если записи
    Arial Cyr 10 (или Arial 10) в файле нет, стиль «Обычный» остаётся на
    шрифте темы — теперь это Calibri 11, он есть в любом Excel.
    """
    has_customer_font = _move_xls_font_first(
        output_path, CUSTOMER_XLS_DEFAULT_FONT_NAMES, CUSTOMER_XLS_DEFAULT_FONT_HEIGHT
    )
    _rename_xls_fonts(output_path, CUSTOMER_XLS_THEME_FONT_NAMES)
    original_bytes = output_path.read_bytes()
    workbook_stream, sectors = _new_xls_workbook_stream(original_bytes)
    xf_offsets: list[int] = []
    normal_xf = 0
    xfext_scheme_offsets: dict[int, int] = {}
    theme_version_offset: int | None = None
    offset = 0
    while offset + 4 <= len(workbook_stream):
        record_id, payload_length = struct.unpack_from("<HH", workbook_stream, offset)
        payload_start = offset + 4
        payload_end = payload_start + payload_length
        if payload_end > len(workbook_stream) or record_id == 0x000A:
            break
        if record_id == _XLS_XF_RECORD and payload_length >= 2:
            xf_offsets.append(payload_start)
        elif record_id == _XLS_STYLE_RECORD and payload_length >= 4:
            xf_reference = struct.unpack_from("<H", workbook_stream, payload_start)[0]
            if xf_reference & 0x8000 and workbook_stream[payload_start + 2] == 0:
                normal_xf = xf_reference & 0x0FFF
        elif record_id == _XLS_XFEXT_RECORD and payload_length >= 20:
            xf_index, _, ext_count = struct.unpack_from("<HHH", workbook_stream, payload_start + 14)
            ext_offset = payload_start + 20
            for _ in range(ext_count):
                if ext_offset + 4 > payload_end:
                    break
                ext_type, ext_length = struct.unpack_from("<HH", workbook_stream, ext_offset)
                if ext_type == _XLS_XFEXT_FONT_SCHEME and ext_length >= 5:
                    xfext_scheme_offsets[xf_index] = ext_offset + 4
                ext_offset += max(ext_length, 4)
        elif record_id == _XLS_THEME_RECORD and payload_length >= 16:
            theme_version_offset = payload_start + 12
        offset = payload_end

    file_bytes = bytearray(original_bytes)
    changed = False
    if has_customer_font and normal_xf < len(xf_offsets):
        normal_xf_offset = xf_offsets[normal_xf]
        if struct.unpack_from("<H", workbook_stream, normal_xf_offset)[0] != 0:
            _write_new_xls_stream_bytes(file_bytes, sectors, normal_xf_offset, struct.pack("<H", 0))
            changed = True
        scheme_offset = xfext_scheme_offsets.get(normal_xf)
        if scheme_offset is not None and workbook_stream[scheme_offset] != 0:
            # Иначе стиль «Обычный» возьмёт шрифт из темы, а не из записи FONT.
            _write_new_xls_stream_bytes(file_bytes, sectors, scheme_offset, b"\x00")
            changed = True
    if (
        theme_version_offset is not None
        and struct.unpack_from("<I", workbook_stream, theme_version_offset)[0] != _XLS_DEFAULT_THEME_VERSION
    ):
        _write_new_xls_stream_bytes(
            file_bytes, sectors, theme_version_offset, struct.pack("<I", _XLS_DEFAULT_THEME_VERSION)
        )
        changed = True
    if changed:
        output_path.write_bytes(file_bytes)


def _xls_borderless_xf_index(book, source_xf_index: int) -> int | None:
    """Стиль той же клетки, но без рамок и перечёркивания."""

    def is_borderless(xf) -> bool:
        border = xf.border
        return not any(
            (
                border.top_line_style,
                border.bottom_line_style,
                border.left_line_style,
                border.right_line_style,
                border.diag_line_style,
            )
        )

    if source_xf_index >= len(book.xf_list):
        return None
    source = book.xf_list[source_xf_index]
    if is_borderless(source):
        return None
    candidates = [
        index
        for index, xf in enumerate(book.xf_list)
        if xf.font_index == source.font_index
        and not xf.background.fill_pattern
        and is_borderless(xf)
    ]
    if not candidates:
        return None

    def rank(index: int) -> tuple[bool, ...]:
        # Галочка должна стоять в середине клетки, а не уехать в угол
        # и не сжаться из-за переноса по словам.
        alignment = book.xf_list[index].alignment
        return (
            alignment.hor_align == 2,
            not alignment.text_wrapped,
            not alignment.shrink_to_fit,
            alignment.vert_align == source.alignment.vert_align,
            book.xf_list[index].format_key == source.format_key,
        )

    return max(candidates, key=rank)


def _patch_xls_cell_styles(output_path: Path, *, sheet_index: int, styles: dict[tuple[int, int], int]) -> None:
    original_bytes = output_path.read_bytes()
    file_bytes = bytearray(original_bytes)
    workbook_stream, sectors = _new_xls_workbook_stream(original_bytes)
    sheet_offsets = _xls_sheet_offsets(workbook_stream)
    if sheet_index >= len(sheet_offsets):
        return

    patched = False
    offset = sheet_offsets[sheet_index]
    while offset + 4 <= len(workbook_stream):
        record_id, payload_length = struct.unpack_from("<HH", workbook_stream, offset)
        payload_start = offset + 4
        payload_end = payload_start + payload_length
        if payload_end > len(workbook_stream):
            break
        # LABELSST, BLANK, LABEL и RSTRING держат индекс стиля на одном месте.
        if record_id in {0x00FD, 0x0201, 0x0204, 0x00D6} and payload_length >= 6:
            row_index, col_index = struct.unpack_from("<HH", workbook_stream, payload_start)
            xf_index = styles.get((row_index, col_index))
            if xf_index is not None:
                _write_new_xls_stream_bytes(
                    file_bytes,
                    sectors,
                    payload_start + 4,
                    struct.pack("<H", xf_index),
                )
                patched = True
        # MULBLANK — ряд пустых клеток: строка, первый столбец, по индексу
        # стиля на каждую клетку и последний столбец.
        if record_id == 0x00BE and payload_length >= 10:
            row_index, first_col = struct.unpack_from("<HH", workbook_stream, payload_start)
            for position in range((payload_length - 6) // 2):
                xf_index = styles.get((row_index, first_col + position))
                if xf_index is not None:
                    _write_new_xls_stream_bytes(
                        file_bytes,
                        sectors,
                        payload_start + 4 + position * 2,
                        struct.pack("<H", xf_index),
                    )
                    patched = True
        if record_id == 0x000A:
            break
        offset = payload_end

    if patched:
        output_path.write_bytes(file_bytes)


def _driver_category_border_xf_index(
    book,
    source_xf_index: int,
    *,
    ticked: bool,
    any_font: bool = False,
) -> int | None:
    """Стиль клетки категории: галочка из границ или Z-образный прочерк.

    В шаблоне заказчика отметку рисуют границами клетки, а не текстом: у
    закрытой категории клетка перечёркнута сверху вниз (Z), у открытой
    остаются левая грань и диагональ — во всю клетку выходит галочка.
    Шрифт пустой клетки ничего не рисует; any_font разрешает взять стиль с
    другим шрифтом, если с тем же в книге нет (на обороте 071у у части клеток
    категорий шрифт 0, а Z-прочерк есть только со шрифтом 6).
    """

    if source_xf_index >= len(book.xf_list):
        return None
    source = book.xf_list[source_xf_index]

    def matches(xf) -> bool:
        border = xf.border
        if not border.diag_line_style or not border.diag_up:
            return False
        crossed = bool(border.top_line_style and border.bottom_line_style)
        if ticked:
            return not crossed and bool(border.left_line_style)
        return crossed

    candidates = [
        index
        for index, xf in enumerate(book.xf_list)
        if (any_font or xf.font_index == source.font_index) and matches(xf)
    ]
    if not candidates:
        return None

    def rank(index: int) -> tuple[bool, ...]:
        xf = book.xf_list[index]
        return (
            xf.font_index == source.font_index,
            xf.alignment.vert_align == source.alignment.vert_align,
            xf.alignment.hor_align == source.alignment.hor_align,
            xf.format_key == source.format_key,
        )

    return max(candidates, key=rank)


def _driver_category_mark_plan(
    book,
    marker_locations: dict[str, tuple[str, int, int]],
    values: dict[str, str],
) -> dict[str, bool]:
    """Какие клетки категорий рисуются границами: поле -> категория открыта.

    Пустой план означает, что шаблон не несёт обеих заготовок стиля — тогда
    отметка остаётся текстовой галочкой.
    """

    plan: dict[str, bool] = {}
    for field_id, (sheet_name, row_index, col_index) in marker_locations.items():
        if not field_id.startswith("category_"):
            continue
        try:
            sheet = book.sheet_by_name(sheet_name)
        except Exception:
            return {}
        if row_index >= sheet.nrows or col_index >= sheet.ncols:
            return {}
        ticked = bool(str(values.get(field_id) or "").strip())
        source_xf_index = sheet.cell_xf_index(row_index, col_index)
        if _driver_category_border_xf_index(book, source_xf_index, ticked=ticked) is None:
            return {}
        plan[field_id] = ticked
    return plan


def _patch_driver_saved_xls_category_marks(
    output_path: Path,
    marker_locations: dict[str, tuple[str, int, int]],
    values: dict[str, str],
    plan: dict[str, bool],
) -> None:
    """Проставляет отметки категорий в уже сохранённом файле.

    С планом клетка перерисовывается границами: открытая категория получает
    галочку, закрытая — прочерк, и в шаблоне не остаётся чужих отметок.
    Без плана у отмеченных клеток только снимается прочерк, а саму галочку
    печатает текст.
    """

    targets: list[tuple[str, int, int, bool]] = []
    for field_id, (sheet_name, row_index, col_index) in marker_locations.items():
        if not field_id.startswith("category_"):
            continue
        if plan:
            targets.append((sheet_name, row_index, col_index, plan[field_id]))
        elif str(values.get(field_id) or "").strip():
            targets.append((sheet_name, row_index, col_index, True))
    if not targets:
        return
    try:
        workbook = xlrd.open_workbook(file_contents=output_path.read_bytes(), formatting_info=True)
    except Exception:
        return
    for sheet_index, sheet_name in enumerate(workbook.sheet_names()):
        sheet = workbook.sheet_by_index(sheet_index)
        styles: dict[tuple[int, int], int] = {}
        for target_sheet, row_index, col_index, ticked in targets:
            if target_sheet != sheet_name or row_index >= sheet.nrows or col_index >= sheet.ncols:
                continue
            source_xf_index = sheet.cell_xf_index(row_index, col_index)
            mark_xf = (
                _driver_category_border_xf_index(workbook, source_xf_index, ticked=ticked)
                if plan
                else _xls_borderless_xf_index(workbook, source_xf_index)
            )
            if mark_xf is not None and mark_xf != source_xf_index:
                styles[(row_index, col_index)] = mark_xf
        if styles:
            _patch_xls_cell_styles(output_path, sheet_index=sheet_index, styles=styles)


# Медицинские показания 071у председатель отмечает в той же колонке
# «Показания», что и для ВУ: с ручн.управлением, с автоматом, с акустикой,
# очки/линзы, слуховой аппарат. На обороте они идут сверху вниз так же.
TRACTOR_BACK_INDICATION_TOKENS = (
    "ManualControlCalc",
    "AutomaticTransmissionCalc",
    "ParkingSystemCalc",
    "VisionTCCalc",
    "HearingTCCalc",
)


def _patch_tractor_back_marks(
    output_path: Path,
    sheet_name: str,
    context: dict[str, str],
    exams: list[DoctorExam],
) -> None:
    """Галочка или Z-прочерк у каждой категории и у каждого показания на обороте 071у.

    Отметку рисуют рамки клетки. В шаблоне у категорий вверху оборота галочка, а
    у всех пяти медицинских показаний — Z-прочерк. Категория, не отмеченная
    председателем, получает стиль Z-прочерка, отмеченное показание — стиль
    галочки. Клетку, у которой отметка уже нужная, печать не трогает.
    """
    workbook = xlrd.open_workbook(file_contents=output_path.read_bytes(), formatting_info=True)
    sheet_index = workbook.sheet_names().index(sheet_name)
    sheet = workbook.sheet_by_index(sheet_index)
    styles: dict[tuple[int, int], int] = {}
    marks: list[tuple[bool, tuple[tuple[int, int], ...]]] = []
    chairman = _driver_completed_chairman(exams)
    chosen_categories = _tractor_categories_from_chairman(chairman.fields_json or {}) if chairman else None
    for category, cells in TRACTOR_BACK_CATEGORY_CELLS.items():
        # Карточка председателя без тракторных категорий — как до них: все с галочкой.
        marks.append((chosen_categories is None or category in chosen_categories, cells))
    for token, cells in zip(TRACTOR_BACK_INDICATION_TOKENS, TRACTOR_BACK_INDICATION_CELLS):
        marks.append((_truthy_driver_value(context.get(token)), cells))
    for ticked, cells in marks:
        for row_index, col_index in cells:
            if row_index >= sheet.nrows or col_index >= sheet.ncols:
                continue
            source_xf_index = sheet.cell_xf_index(row_index, col_index)
            if not workbook.xf_list[source_xf_index].border.diag_line_style:
                continue
            mark_xf = _driver_category_border_xf_index(workbook, source_xf_index, ticked=ticked, any_font=True)
            if mark_xf is not None and mark_xf != source_xf_index:
                styles[(row_index, col_index)] = mark_xf
    if styles:
        _patch_xls_cell_styles(output_path, sheet_index=sheet_index, styles=styles)


def _driver_form_last_columns(
    marker_book,
    marker_locations: dict[str, tuple[str, int, int]],
) -> dict[int, int]:
    """Правый край бланка ВУ на каждом его листе: номер листа -> последний столбец.

    Край — последняя клетка полей правой половины вместе с объединением, в
    котором поле стоит. На встроенной лицевой это «Регион (прав)», объединённый
    до AZ: ровно так в шаблоне заказчика задана область печати.
    """
    sheet_names = marker_book.sheet_names()
    last_columns: dict[int, int] = {}
    for sheet_name, row_index, col_index in marker_locations.values():
        if sheet_name not in DRIVER_XLS_FRONT_SHEET_NAMES + DRIVER_XLS_BACK_SHEET_NAMES:
            continue
        sheet = marker_book.sheet_by_name(sheet_name)
        last_col = col_index
        for row_low, _, col_low, col_high in sheet.merged_cells:
            if (row_low, col_low) == (row_index, col_index):
                last_col = max(last_col, col_high - 1)
        sheet_index = sheet_names.index(sheet_name)
        last_columns[sheet_index] = max(last_columns.get(sheet_index, 0), last_col)
    return last_columns


def _extend_driver_saved_xls_print_area(
    output_path: Path,
    marker_book,
    marker_locations: dict[str, tuple[str, int, int]],
) -> None:
    """Область печати ВУ должна накрывать обе половины бланка.

    С 21.09 у встроенной лицевой она была сужена до A:AA, и такую область
    унаследовали копии, скачанные тогда со страницы «Шаблоны». Готовый файл —
    побайтовая копия шаблона, номера листов те же.
    """
    for sheet_index, last_col in _driver_form_last_columns(marker_book, marker_locations).items():
        _extend_xls_print_area_to_column(output_path, sheet_index=sheet_index, last_col=last_col)


def _generate_preserved_new_xls(
    template_path: Path,
    output_path: Path,
    source_book,
    spec: NewXlsTemplateSpec,
    context: dict[str, str],
    client: Client,
    encounter: Encounter | None,
    runtime_values: dict[str, object],
    print_variant: str | None,
) -> None:
    target_book = copy_xls_workbook(source_book)
    exams_by_role = _exam_map(list(runtime_values.get("exams", [])))
    _fill_new_xls_sheets(
        source_book,
        target_book,
        context,
        client,
        encounter,
        exams_by_role,
    )
    _apply_print_variant_to_xls_workbook(target_book, print_variant or spec.print_variant)

    temporary_file = tempfile.NamedTemporaryFile(
        prefix=".new_xls_values_",
        suffix=".xls",
        dir=output_path.parent,
        delete=False,
    )
    temporary_path = Path(temporary_file.name)
    temporary_file.close()
    try:
        target_book.save(str(temporary_path))
        values_book = xlrd.open_workbook(
            file_contents=temporary_path.read_bytes(),
            formatting_info=True,
        )
        values_sheet = values_book.sheet_by_name(spec.sheet_name)
        labels = frozenset(new_xls_marker(spec, cell) for cell in spec.dynamic_cells)
        values = {
            coordinate: _new_xls_generated_value(
                _new_xls_display_value(
                    values_book,
                    values_sheet,
                    coordinate[0],
                    coordinate[1],
                ),
                labels,
            )
            for coordinate in spec.dynamic_cells
        }
        shutil.copy2(template_path, output_path)
        _patch_new_xls_placeholders(output_path, spec, values)
        if spec.print_variant == "tractor_back":
            _patch_tractor_back_marks(output_path, spec.sheet_name, context, list(runtime_values.get("exams", [])))
        _use_customer_xls_fonts(output_path)
    finally:
        temporary_path.unlink(missing_ok=True)


def _generate_unpreserved_runtime_xls(
    template_path: Path,
    output_path: Path,
    context: dict[str, str],
    client: Client,
    encounter: Encounter | None,
    runtime_values: dict[str, object],
    print_variant: str | None = None,
) -> None:
    source_book = xlrd.open_workbook(file_contents=template_path.read_bytes(), formatting_info=True)
    exams = list(runtime_values.get("exams", []))
    if _find_prof_amb_sheet_index(source_book) is not None:
        _generate_prof_amb_xls(template_path, output_path, context, client, encounter, exams, print_variant=print_variant)
        return

    target_book = copy_xls_workbook(source_book)
    exams_by_role = _exam_map(exams)

    contract_source, contract_target, _ = _sheet_pair(source_book, target_book, "Договор !")
    if contract_source and contract_target:
        _fill_contract_xls_sheet(contract_source, contract_target, context, client, encounter, runtime_values)

    source_sheet, target_sheet, _ = _sheet_pair(source_book, target_book, "086")
    if source_sheet and target_sheet:
        _fill_086_xls_sheet(source_sheet, target_sheet, context, client, encounter, exams_by_role)

    source_sheet, target_sheet, _ = _sheet_pair(source_book, target_book, "ЭЭГ")
    if source_sheet and target_sheet:
        _fill_eeg_xls_sheet(source_sheet, target_sheet, context, client, encounter, exams)

    source_sheet, target_sheet, _ = _sheet_pair(source_book, target_book, "ЧОД")
    if source_sheet and target_sheet:
        _fill_chod_xls_sheet(source_sheet, target_sheet, context, encounter)

    _fill_driver_xls_sheets(source_book, target_book, context, client, encounter, exams_by_role)
    _fill_tractor_xls_sheets(source_book, target_book, exams_by_role, client)
    _fill_new_xls_sheets(source_book, target_book, context, client, encounter, exams_by_role)

    source_sheet, target_sheet, _ = _sheet_pair(source_book, target_book, "АмбОПО !")
    if source_sheet and target_sheet:
        _fill_amb_opo_xls_sheet(source_sheet, target_sheet, context, client, encounter, exams_by_role)

    source_sheet, target_sheet, _ = _sheet_pair(source_book, target_book, "Журн344")
    if source_sheet and target_sheet:
        _fill_journal_344_sheet(source_sheet, target_sheet, context, client, encounter)

    source_sheet, target_sheet, _ = _sheet_pair(source_book, target_book, "Проф2")
    if source_sheet and target_sheet:
        _fill_prof2_xls_sheet(source_sheet, target_sheet, context, client, encounter, exams_by_role)

    source_sheet, target_sheet, _ = _sheet_pair(source_book, target_book, "ПРОФОСМОТР")
    if source_sheet and target_sheet:
        _fill_prof_conclusion_29n_sheet(
            source_sheet, target_sheet, context, client, encounter, exams_by_role
        )

    source_sheet, target_sheet, _ = _sheet_pair(source_book, target_book, "ПЗ2")
    if source_sheet and target_sheet:
        _fill_prof_extract_fields(source_sheet, target_sheet, context, encounter, client, exams_by_role)
        _fill_prof_extract_doctor_rows(
            source_book,
            source_sheet,
            target_sheet,
            exams_by_role,
            encounter,
            client,
            required_doctors=runtime_values.get("extract_required_doctors"),
        )

    _apply_xls_auto_markers(source_book, target_book, context, client, encounter, exams_by_role)
    _apply_print_variant_to_xls_workbook(target_book, print_variant)
    target_book.save(str(output_path))


def _legacy_xls_values_template(template_path: Path, spec: LegacyXlsTemplateSpec) -> Path:
    """Файл, на котором старый код заполнения считает значения полей.

    Он пишет по клеткам встроенного шаблона (``source_cell``). В копии
    заказчика, где он переложил поля, на этих клетках бывает середина
    объединения (xlutils её не копирует, и промежуточная книга ломается),
    формат General (дата выходит серийным числом) или его собственный текст.
    Поэтому значения считаем на встроенном шаблоне, а в копию заказчика
    переносим по меткам.
    """
    bundled_path = get_templates_root() / spec.file_name
    return bundled_path if bundled_path.is_file() else template_path


def _generate_preserved_legacy_xls(
    template_path: Path,
    output_path: Path,
    spec: LegacyXlsTemplateSpec,
    context: dict[str, str],
    client: Client,
    encounter: Encounter | None,
    runtime_values: dict[str, object],
    print_variant: str | None = None,
) -> None:
    temporary_file = tempfile.NamedTemporaryFile(
        prefix=".legacy_xls_values_",
        suffix=".xls",
        dir=output_path.parent,
        delete=False,
    )
    temporary_path = Path(temporary_file.name)
    temporary_file.close()
    try:
        marker_book = xlrd.open_workbook(
            file_contents=template_path.read_bytes(),
            formatting_info=True,
        )
        marker_locations = legacy_xls_marker_locations(marker_book, spec)
        _require_print_variant_sheet(marker_book, print_variant)
        # Generate all printable sheets so a two-sided VU template retains
        # values on both sides. The caller/user chooses the sheet when printing.
        _generate_unpreserved_runtime_xls(
            _legacy_xls_values_template(template_path, spec),
            temporary_path,
            context,
            client,
            encounter,
            runtime_values,
            print_variant=None,
        )
        values_book = xlrd.open_workbook(
            file_contents=temporary_path.read_bytes(),
            formatting_info=True,
        )
        labels = frozenset(legacy_xls_markers(spec, item)[0] for item in spec.fields)
        values = {
            field.field_id: _new_xls_generated_value(
                _new_xls_display_value(
                    values_book,
                    values_book.sheet_by_name(field.sheet_name),
                    field.source_cell[0],
                    field.source_cell[1],
                ),
                labels,
            )
            for field in spec.fields
        }
        category_mark_plan = _driver_category_mark_plan(marker_book, marker_locations, values)
        if category_mark_plan:
            values = {**values, **{field_id: "" for field_id in category_mark_plan}}
        shutil.copy2(template_path, output_path)
        _patch_legacy_xls_placeholders(output_path, spec, values)
        _use_customer_xls_fonts(output_path)
        if spec.file_name == "АМБ_карты_профосмотр_шаблон.xls":
            exams_by_role = _exam_map(list(runtime_values.get("exams", [])))
            used_block_count = len(_prof_amb_exam_block_values(exams_by_role, encounter, client))
            visible_group_count = (max(0, used_block_count - 2) + 1) // 2
            managed_rows: set[int] = set()
            hidden_rows: set[int] = set()
            for group_index, slots in enumerate(((3, 4), (5, 6), (7, 8), (9, 10))):
                group_marker_rows = [
                    marker_locations[field.field_id][1]
                    for slot in slots
                    for field in spec.fields
                    if field.field_id.startswith(f"exam_{slot}_")
                ]
                if not group_marker_rows:
                    continue
                group_rows = set(range(min(group_marker_rows), max(group_marker_rows) + 1))
                managed_rows.update(group_rows)
                if group_index >= visible_group_count:
                    hidden_rows.update(group_rows)
            _patch_xls_hidden_rows(
                output_path,
                sheet_index=spec.sheet_names.index("Амб"),
                managed_rows=managed_rows,
                hidden_rows=hidden_rows,
            )
        _extend_driver_saved_xls_print_area(output_path, marker_book, marker_locations)
        _patch_driver_saved_xls_category_marks(output_path, marker_locations, values, category_mark_plan)
    finally:
        temporary_path.unlink(missing_ok=True)


def _generate_runtime_xls(
    template_path: Path,
    output_path: Path,
    context: dict[str, str],
    client: Client,
    encounter: Encounter | None,
    runtime_values: dict[str, object],
    print_variant: str | None = None,
) -> None:
    source_book = xlrd.open_workbook(file_contents=template_path.read_bytes(), formatting_info=True)
    new_template_spec = NEW_XLS_TEMPLATE_BY_FILE.get(template_path.name.casefold())
    if new_template_spec is not None:
        _generate_preserved_new_xls(
            template_path,
            output_path,
            source_book,
            new_template_spec,
            context,
            client,
            encounter,
            runtime_values,
            print_variant,
        )
        return
    legacy_spec = LEGACY_XLS_TEMPLATE_BY_FILE.get(template_path.name.casefold())
    if legacy_spec is not None:
        legacy_xls_marker_locations(source_book, legacy_spec)
        _generate_preserved_legacy_xls(
            template_path,
            output_path,
            legacy_spec,
            context,
            client,
            encounter,
            runtime_values,
            print_variant,
        )
        return
    _generate_unpreserved_runtime_xls(
        template_path,
        output_path,
        context,
        client,
        encounter,
        runtime_values,
        print_variant,
    )


def _generate_runtime_xlsx(
    template_path: Path,
    output_path: Path,
    context: dict[str, str],
    client: Client,
    encounter: Encounter | None,
    runtime_values: dict[str, object],
    print_variant: str | None = None,
) -> None:
    source_book = _XlsxBookAdapter(load_workbook(template_path, data_only=False))
    exams = list(runtime_values.get("exams", []))
    if _find_prof_amb_sheet_index(source_book) is not None:
        _generate_prof_amb_xlsx(template_path, output_path, context, client, encounter, exams, print_variant=print_variant)
        return

    target_book = _XlsxBookAdapter(load_workbook(template_path, data_only=False))
    exams_by_role = _exam_map(exams)

    contract_source, contract_target, _ = _sheet_pair(source_book, target_book, "Договор !")
    if contract_source and contract_target:
        _fill_contract_xls_sheet(contract_source, contract_target, context, client, encounter, runtime_values)

    source_sheet, target_sheet, _ = _sheet_pair(source_book, target_book, "086")
    if source_sheet and target_sheet:
        _fill_086_xls_sheet(source_sheet, target_sheet, context, client, encounter, exams_by_role)

    source_sheet, target_sheet, _ = _sheet_pair(source_book, target_book, "ЭЭГ")
    if source_sheet and target_sheet:
        _fill_eeg_xls_sheet(source_sheet, target_sheet, context, client, encounter, exams)

    source_sheet, target_sheet, _ = _sheet_pair(source_book, target_book, "ЧОД")
    if source_sheet and target_sheet:
        _fill_chod_xls_sheet(source_sheet, target_sheet, context, encounter)

    _fill_driver_xls_sheets(source_book, target_book, context, client, encounter, exams_by_role)
    _fill_tractor_xls_sheets(source_book, target_book, exams_by_role, client)
    _fill_new_xls_sheets(source_book, target_book, context, client, encounter, exams_by_role)

    source_sheet, target_sheet, _ = _sheet_pair(source_book, target_book, "АмбОПО !")
    if source_sheet and target_sheet:
        _fill_amb_opo_xls_sheet(source_sheet, target_sheet, context, client, encounter, exams_by_role)

    source_sheet, target_sheet, _ = _sheet_pair(source_book, target_book, "Журн344")
    if source_sheet and target_sheet:
        _fill_journal_344_sheet(source_sheet, target_sheet, context, client, encounter)

    _apply_xls_auto_markers(source_book, target_book, context, client, encounter, exams_by_role)
    _apply_print_variant_to_xls_workbook(target_book, print_variant)
    target_book.save(output_path)


def _first_field_value(fields: dict, *keys: str) -> str:
    lowered = {str(key).lower(): value for key, value in fields.items()}
    for key in keys:
        value = fields.get(key)
        if value in (None, ""):
            value = lowered.get(key.lower())
        if value not in (None, ""):
            return str(value).strip()
    return ""


def _parse_chairman_exam_date(value: object) -> date | None:
    text = str(value or "").strip()
    if not text:
        return None

    ru_match = re.search(r"(?<!\d)(\d{1,2})[./](\d{1,2})[./](\d{2}|\d{4})(?!\d)", text)
    if ru_match:
        raw_date = ".".join(ru_match.groups())
        date_format = "%d.%m.%Y" if len(ru_match.group(3)) == 4 else "%d.%m.%y"
        try:
            return datetime.strptime(raw_date, date_format).date()
        except ValueError:
            return None

    iso_match = re.search(r"(?<!\d)(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)", text)
    if iso_match:
        try:
            return date(*(int(part) for part in iso_match.groups()))
        except ValueError:
            return None

    return None


def _chairman_exam_date_context_overrides(exams: list[DoctorExam]) -> dict[str, str]:
    chairman = _exam_map(exams).get("chairman")
    if chairman is None:
        return {}

    exam_date = _parse_chairman_exam_date(
        _first_field_value(chairman.fields_json or {}, "examDate", "exam_date")
    )
    if exam_date is None:
        return {}

    formatted_date = exam_date.strftime("%d.%m.%y")
    day = exam_date.strftime("%d")
    month = exam_date.strftime("%m")
    month_name = MONTH_NAMES.get(exam_date.month, "")
    year = str(exam_date.year)
    valid_until = _add_calendar_months(exam_date, 6)
    return {
        "VisitDate": formatted_date,
        "VisitDate_DATEFULL": formatted_date,
        "DateCalc": formatted_date,
        "ServiceDateCalc": formatted_date,
        "ServiceDateCalc1": formatted_date,
        "VisitDate_DAY": day,
        "MonthCalc": month,
        "VisitDate_MONTH": month,
        "VisitDate_DATEMONTH": month_name,
        "VisitDate_YEAR": year,
        "VisitDate_DAY1": day,
        "MonthCalc1": month,
        "VisitDate_MONTH1": month,
        "VisitDate_DATEMONTH1": month_name,
        "VisitDate_YEAR1": year,
        "PoolValidUntil": valid_until.strftime("%d.%m.%Y"),
    }


def _template_file_names(template: DocumentTemplate) -> set[str]:
    candidates = [getattr(template, "file_name", None), getattr(template, "file_path", None)]
    return {
        Path(str(candidate)).name.casefold()
        for candidate in candidates
        if str(candidate or "").strip()
    }


# В шаблонах ЛМК корпус пишется одной буквой: «24 корпус 2» → «24 к. 2».
_LMK_BUILDING_WORD = re.compile(r"(?<![\w])(?:корпус|корп)(?![\w])\.?", re.IGNORECASE)
LMK_ADDRESS_CONTEXT_KEYS = ("AddressCalc", "AddressEndCalc")


def _lmk_address(address: str) -> str:
    """Адрес для ЛМК: слово «корпус» («корп.») заменено буквой «к.»."""
    return _LMK_BUILDING_WORD.sub("к.", address or "")


def _is_lmk_template(template: DocumentTemplate) -> bool:
    return any("лмк" in name for name in _template_file_names(template))


def _lmk_context_overrides(template: DocumentTemplate, context: dict[str, str]) -> dict[str, str]:
    if not _is_lmk_template(template):
        return {}
    return {key: _lmk_address(context[key]) for key in LMK_ADDRESS_CONTEXT_KEYS if context.get(key)}


def _chairman_certificate_date_context_overrides(
    template: DocumentTemplate,
    exams: list[DoctorExam],
) -> dict[str, str]:
    if not _template_file_names(template).intersection(CHAIRMAN_EXAM_DATE_TEMPLATE_FILES):
        return {}
    return _chairman_exam_date_context_overrides(exams)


# Стандартное заключение ЭКГ; то же значение по умолчанию в карточке ЭКГ (service-cards.js).
EKG_STANDARD_CONCLUSION = (
    "Синусовый водитель ритма. Нормосистолия, ритм регулярный, ЧСС = 79уд/мин, RR: 640мс - 844мс. "
    "Форма PQRST - практически нормальная. Левая ножка пучка Гиса. "
    "Нормальное положение электрической оси сердца."
)
# Прежнее автозаключение с датой: такое значение печатаем стандартным текстом.
EKG_LEGACY_AUTO_CONCLUSION_PREFIX = "Ритм синусовый, ЧСС , нормальная электрическая позиция сердца, ЭКГ-комплексы без особенностей"


def _ekg_print_conclusion(raw: object) -> str:
    """Заключение ЭКГ для бланка: пустое и прежнее автозаключение печатаются стандартным текстом."""
    conclusion = " ".join(str(raw or "").split())
    if not conclusion or conclusion.startswith(EKG_LEGACY_AUTO_CONCLUSION_PREFIX):
        return EKG_STANDARD_CONCLUSION
    return conclusion


def _doctor_short_name(raw: object) -> str:
    """«Фамилия Имя Отчество» → «Фамилия И.О.»; уже сокращённое имя не меняется."""
    return _ekg_doctor_short_name(raw)


def _ekg_doctor_short_name(raw: object) -> str:
    """Врач в строке «М.П … Врач:» бланка ЭКГ — «Фамилия И.О.», как в бланке заказчика.

    Полное ФИО в эту строку не помещается: «Сибирцев Вячеслав Александрович» уходит
    на вторую строку (шрифт Calibri 14 pt, строка 467,75 pt), поэтому печатаем инициалы.
    """
    words = str(raw or "").split()
    if not words:
        return ""
    surname, given_names = words[0], words[1:]
    initials: list[str] = []
    for word in given_names:
        letters = [char for char in word if char.isalpha()]
        if "." in word:
            initials.extend(letters)  # уже инициалы: «Т.Т.»
        elif letters:
            initials.append(letters[0])  # имя или отчество целиком
    if not initials:
        return surname
    joined = ".".join(initials)
    return f"{surname} {joined}."


def _ekg_context_overrides(
    template: DocumentTemplate,
    exams: list[DoctorExam],
    context: dict[str, str],
) -> dict[str, str]:
    """Метки ЭКГ-бланка: дата исследования, заключение и врач.

    Дата и заключение — из карточки ЭКГ председателя (поля «ЭКГ» и «Заключение ЭКГ»),
    без даты ЭКГ — дата осмотра, без неё — дата обращения. Пустое заключение и прежнее
    автозаключение печатаются стандартным текстом. Врач — терапевт обращения,
    без осмотра терапевта — врач карточки; печатается фамилия с инициалами.
    """
    if "экг_шаблон.docx" not in _template_file_names(template):
        return {}
    exam_map = _exam_map(exams)
    chairman = exam_map.get("chairman")
    fields = (chairman.fields_json or {}) if chairman is not None else {}
    ekg_date = (
        _parse_chairman_exam_date(_first_field_value(fields, "ekg"))
        or _parse_chairman_exam_date(_first_field_value(fields, "examDate", "exam_date"))
        or _parse_chairman_exam_date(context.get("VisitDate"))
    )
    return {
        "EkgDate": ekg_date.strftime("%d.%m.%Y") if ekg_date else "",
        "EkgConclusion": _ekg_print_conclusion(_first_field_value(fields, "ekgConclusion", "EKGConclusion", "ecgConclusion")),
        "EkgTherapistDoctor": _ekg_doctor_short_name(
            _first_non_empty(
                _exam_doctor_name(exam_map.get("therapist")),
                _exam_doctor_name(chairman),
            )
        ),
    }


def _gto_context_overrides(
    template: DocumentTemplate,
    exams: list[DoctorExam],
    context: dict[str, str],
) -> dict[str, str]:
    if "гто_шаблон.docx" not in _template_file_names(template):
        return {}
    issue_date = _parse_chairman_exam_date(context.get("VisitDate"))
    exam_map = _exam_map(exams)
    chairman = exam_map.get("chairman")
    fields = (chairman.fields_json or {}) if chairman is not None else {}
    has_restrictions = _first_field_value(fields, "gtoRestrictions").casefold() == "да"
    overrides = {
        "GtoValidUntil": _add_calendar_months(issue_date, 12).strftime("%d.%m.%Y") if issue_date else "",
        "GtoTherapistDoctor": _exam_doctor_name(exam_map.get("therapist")),
        # Как в карточке председателя: без отметки ограничений нет, и вписанный
        # прежде текст ограничений в справку не попадает.
        "GtoRestrictions": "ДА" if has_restrictions else "НЕТ",
        "GtoRestrictionsText": _gto_text(fields, "gtoRestrictionsText") if has_restrictions else "",
    }
    for token, field_key in GTO_ATHLETE_FIELDS:
        overrides[token] = _gto_text(fields, field_key)
    for token, field_key in GTO_ADMISSION_LINES:
        overrides[token] = ""
        overrides[f"{token}{GTO_ADMISSION_STRIKE_SUFFIX}"] = "" if _gto_checked(fields, field_key) else "1"
    return overrides


def _gto_text(fields: dict, key: str) -> str:
    # В Word перевод строки внутри текста печатается пробелом, а не переносом.
    return " ".join(_first_field_value(fields, key).split())


def _gto_checked(fields: dict, key: str) -> bool:
    """Галочка «допущен к…». В карточке без такого поля отмечены все, как в новой."""

    value = fields.get(key)
    if value in (None, ""):
        return True
    return _truthy_driver_value(value)


# Справка СЭМД-196 (бумажная копия, бланки 086у для мужчин и женщин). Всё, что
# в бланке стояло текстом (перенесённые заболевания, заключения врачей и их ФИО,
# исследования, заключение о пригодности), председатель заполняет в своей
# карточке; у каждого поля свой атрибут шаблона: поле semd196X → [Semd196X].
SEMD196_TEMPLATE_FILES = {"сэмд-196.жен_шаблон.docx", "сэмд-196.муж_шаблон.docx"}
# (код специальности, часть ключа поля, заключение по умолчанию: муж., жен.)
SEMD196_DOCTORS: tuple[tuple[str, str, tuple[str, str]], ...] = (
    ("therapist", "Therapist", ("Пр здоров", "Пр здорова")),
    ("surgeon", "Surgeon", ("хирургической патологии не выявлено",) * 2),
    ("neurologist", "Neurologist", ("очаговой неврологической симптоматики не выявлено",) * 2),
    ("ophthalmologist", "Ophthalmologist", ("патологии органа зрения не выявлено",) * 2),
    ("otolaryngologist", "Otolaryngologist", ("патологии ЛОР-органов не выявлено",) * 2),
    ("gynecologist", "Gynecologist", ("практически здорова",) * 2),
)
# Поля со значением из бланка: оно печатается, пока председатель поле не менял.
SEMD196_TEXT_DEFAULTS = {
    "semd196PastDiseases": "ОРВИ",
    "semd196Vaccinations": "по возрасту",
    "semd196EkgRhythm": "синусовый",
    "semd196EkgAxis": "нормальная",
    "semd196EkgComplexes": "без особенностей",
    "semd196CytologyResult": "без патологии.",
    "semd196BacterioscopyResult": "без патологии.",
    "semd196Contraindications": "Медицинские противопоказания для обучения отсутствуют.",
    "semd196HealthGroup": "1 (основная)",
}
SEMD196_SUITABILITY_DEFAULTS = (
    "Годен к поступлению (на работу) в вышеуказанное заведение",
    "Годна к поступлению (на работу) в вышеуказанное заведение",
)
# Даты и значения анализов: пустое поле оставляет в строке место, чтобы
# вписать результат от руки, как в прежнем бланке.
SEMD196_BLANK_FIELDS = (
    "semd196FluorographyDate", "semd196FluorographyResult",
    "semd196EkgHeartRate",
    "semd196OakDate", "semd196OakHemoglobin", "semd196OakErythrocytes",
    "semd196OakLeukocytes", "semd196OakColorIndex", "semd196OakEsr",
    "semd196OamDate", "semd196OamProtein", "semd196OamGlucose",
    "semd196OamLeukocytes", "semd196OamErythrocytes",
    "semd196BiochemistryDate", "semd196BiochemistryCholesterol", "semd196BiochemistryGlucose",
    "semd196CytologyDate", "semd196BacterioscopyDate",
)
SEMD196_BLANK_WIDTH = 10


def _semd196_is_female(client: Client | None) -> bool:
    sex = str(getattr(client, "sex", "") or "").strip().casefold()
    return sex.startswith(("f", "ж", "w"))


def _semd196_token(field_key: str) -> str:
    return "S" + field_key[1:]


def semd196_default_fields(female: bool) -> dict[str, str]:
    """Значения полей карточки СЭМД-196 по умолчанию — текст бланка заказчика."""

    defaults = dict(SEMD196_TEXT_DEFAULTS)
    for role_id, key, conclusions in SEMD196_DOCTORS:
        if role_id == "gynecologist" and not female:
            continue
        defaults[f"semd196{key}Conclusion"] = conclusions[1 if female else 0]
    defaults["semd196Suitability"] = SEMD196_SUITABILITY_DEFAULTS[1 if female else 0]
    return defaults


def _semd196_context_overrides(
    template: DocumentTemplate,
    client: Client,
    exams: list[DoctorExam],
    context: dict[str, str],
) -> dict[str, str]:
    if not _template_file_names(template).intersection(SEMD196_TEMPLATE_FILES):
        return {}
    exam_map = _exam_map(exams)
    chairman = exam_map.get("chairman")
    fields = dict(chairman.fields_json or {}) if chairman is not None else {}
    female = _semd196_is_female(client)

    def value(field_key: str, default: str = "") -> str:
        raw = fields.get(field_key)
        # Поля нет (карточка до этой формы) — текст бланка; стёртое — пусто.
        return default if raw is None else " ".join(str(raw).split())

    overrides: dict[str, str] = {}
    for field_key, default in semd196_default_fields(female).items():
        overrides[_semd196_token(field_key)] = value(field_key, default)
    for field_key in SEMD196_BLANK_FIELDS:
        overrides[_semd196_token(field_key)] = value(field_key) or "\u00a0" * SEMD196_BLANK_WIDTH
    heart_rate = value("semd196EkgHeartRate")
    if heart_rate.isdigit():
        overrides["Semd196EkgHeartRate"] = f"{heart_rate} уд/мин"
    visit_date = _parse_chairman_exam_date(context.get("VisitDate"))
    overrides["Semd196EkgDate"] = value(
        "semd196EkgDate", visit_date.strftime("%d.%m.%Y") if visit_date else ""
    ) or "\u00a0" * SEMD196_BLANK_WIDTH

    # ФИО врачей печатаются фамилией с инициалами. Пустое поле — врач осмотра
    # (или врач из карточки клиента). Строки врачей и «Ф.И.О. врача выдавшего»
    # в бланке ещё правит замена ФИО бланка 086у по ключам Certificate086*,
    # поэтому они получают те же короткие ФИО.
    for role_id, key, _ in SEMD196_DOCTORS:
        exam_doctor = str(_exam_export_with_client_doctor(exam_map.get(role_id), client, role_id).get("doctor") or "")
        doctor = _ekg_doctor_short_name(_first_non_empty(value(f"semd196{key}Doctor"), exam_doctor))
        overrides[f"Semd196{key}Doctor"] = doctor
        overrides[f"Certificate086{key}Doctor"] = doctor
    overrides["Certificate086IssuerDoctor"] = _ekg_doctor_short_name(context.get("Certificate086IssuerDoctor"))
    return overrides


def _pool_doctor_context_overrides(
    template: DocumentTemplate,
    exams: list[DoctorExam],
    context: dict[str, str],
) -> dict[str, str]:
    if not _template_file_names(template).intersection(POOL_CERTIFICATE_TEMPLATE_FILES):
        return {}

    exam_map = _exam_map(exams)
    dermatologist = _exam_doctor_name(exam_map.get("dermatologist"))
    therapist = _exam_doctor_name(exam_map.get("therapist"))
    chairman = _exam_doctor_name(exam_map.get("chairman"))
    issuer = _first_non_empty(chairman, therapist, context.get("Doctor"))
    return {
        "PoolDermatologistDoctor": _first_non_empty(dermatologist, issuer),
        "PoolTherapistDoctor": _first_non_empty(therapist, issuer),
        "PoolIssuerDoctor": issuer,
    }


def _chairman_082_context_overrides(
    template: DocumentTemplate,
    exams: list[DoctorExam],
    blank_form: BlankForm | None,
    context: dict[str, str] | None = None,
) -> dict[str, str]:
    if not _template_file_names(template).intersection(CHAIRMAN_CERTIFICATE_082_TEMPLATE_FILES):
        return {}

    exam_map = _exam_map(exams)
    chairman = exam_map.get("chairman")
    fields = (chairman.fields_json or {}) if chairman is not None else {}
    findings = fields.get("certificate082Findings")
    term = fields.get("certificate082Term")
    chairman_doctor = _doctor_short_name(
        _first_non_empty(_exam_doctor_name(chairman), (context or {}).get("Doctor"))
    )
    therapist_doctor = _doctor_short_name(_exam_doctor_name(exam_map.get("therapist")))
    overrides = {
        "Country": _first_field_value(fields, "country", "destinationCountry", "destination_country"),
        # Пустое поле в карточке оставляем пустым; текст по умолчанию — только если поля ещё нет.
        "Certificate082Findings": CERTIFICATE_082_DEFAULT_FINDINGS if findings is None else str(findings).strip(),
        "Certificate082Term": CERTIFICATE_082_DEFAULT_TERM if term is None else str(term).strip(),
        "Certificate082ChairmanDoctor": chairman_doctor,
        "Certificate082TherapistDoctor": _first_non_empty(therapist_doctor, chairman_doctor),
    }
    if blank_form is not None:
        full_number = str(blank_form.full_number or "").strip()
        series = str(blank_form.series or "").strip()
        if series and full_number.casefold().startswith(series.casefold()):
            sequence_number = full_number[len(series) :].strip()
        else:
            sequence_number = str(blank_form.number_value or "").strip()
        overrides["ReferenceNumber"] = sequence_number
        overrides["SeriesNumberCalc"] = sequence_number
    return overrides


def _sport_context_overrides(exams: list[DoctorExam]) -> dict[str, str]:
    empty_overrides = {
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
    }
    chairman = _exam_map(exams).get("chairman")
    if chairman is None:
        return empty_overrides

    fields = chairman.fields_json or {}
    diagnosis = _first_field_value(fields, "diagnosis", "diagnosisShort", "diagnosisText", "diagnoz")
    conclusion = _first_field_value(fields, "conclusion", "result")
    conclusion_text = _first_field_value(fields, "conclusionText", "sportConclusionText", "issuedConclusion")
    ekg = _first_field_value(fields, "ekg", "EKG", "ecg")
    ekg_conclusion = _first_field_value(fields, "ekgConclusion", "EKGConclusion", "ecgConclusion")
    medical_requirements = _first_field_value(fields, "medicalRequirements", "requirements")
    fluorography = _first_field_value(fields, "fluorography", "fluoro")
    chairman_doctor = str(chairman.doctor_name or "").strip()

    contraindications = ""
    if conclusion:
        contraindications = "выявлены" if conclusion.lower().startswith("не") else "не выявлены"

    return {
        **empty_overrides,
        "SportDiagnosis": diagnosis,
        "SportMedicalRequirements": medical_requirements,
        "SportContraindications": contraindications,
        "SportEkg": ekg,
        "SportEkgConclusion": ekg_conclusion,
        "SportFluorography": fluorography,
        "SportConclusionText": conclusion_text,
        "SportConclusion": _first_non_empty(conclusion_text, conclusion),
        "ChairmanDoctor": chairman_doctor,
        "SportDoctor": chairman_doctor,
    }


def _is_lmk_certificate_template(template: DocumentTemplate) -> bool:
    file_name = str(template.file_name or Path(template.file_path or "").name)
    return file_name.casefold() == LMK_CERTIFICATE_TEMPLATE.casefold()


def _is_prof2_certificate_template(template: DocumentTemplate) -> bool:
    file_name = str(template.file_name or Path(template.file_path or "").name)
    return file_name.casefold() == PROF2_CERTIFICATE_TEMPLATE.casefold()


# Пространство advisory-блокировок для выдачи порядковых номеров ("LMK").
SEQUENTIAL_NUMBER_LOCK_NAMESPACE = 0x4C4D4B


def _lock_sequential_document_numbers(db: Session, template_id: int) -> None:
    """Сериализует выдачу порядкового номера между параллельными печатями.

    Номер вычисляется как max+1 задолго до вставки строки generated_documents
    (сначала формируется сам файл), поэтому без блокировки две одновременные
    печати получили бы одинаковый номер. Блокировка держится до конца
    транзакции; на SQLite (тесты) она не нужна и не поддерживается.
    """

    bind = db.get_bind()
    if bind is None or bind.dialect.name != "postgresql":
        return
    db.execute(
        text("SELECT pg_advisory_xact_lock(:namespace, :template_id)"),
        {"namespace": SEQUENTIAL_NUMBER_LOCK_NAMESPACE, "template_id": template_id},
    )


def _center_paper_journal_last_number(db: Session, center_id: int | None) -> int:
    """Последний номер справки ЛМК, выданный в медцентре до перехода на программу."""

    if center_id is None:
        return 0
    center = db.get(Center, center_id)
    return max(0, int(getattr(center, "lmk_certificate_last_number", None) or 0))


def _issued_sequential_numbers(db: Session, *, template_id: int, center_id: int | None) -> list[int]:
    """Номера, уже выданные в этом медцентре по шаблону без номерного бланка.

    Справка, напечатанная вне обращения, не привязана ни к какому медцентру.
    Такие номера попадают в выборку любого медцентра, иначе они выпали бы из
    учёта и следующая справка получила бы номер, который уже отдан клиенту.
    """

    query = select(GeneratedDocument.document_number).where(
        GeneratedDocument.template_id == template_id
    )
    if center_id is not None:
        query = query.where(
            or_(
                GeneratedDocument.encounter_id.is_(None),
                GeneratedDocument.encounter_id.in_(
                    select(Encounter.id).where(Encounter.center_id == center_id)
                ),
            )
        )
    return [
        int(str(value).strip())
        for value in db.execute(query).scalars()
        if value and str(value).strip().isdigit()
    ]


def _next_sequential_document_number(
    db: Session,
    *,
    template_id: int,
    client_id: int,
    encounter_id: int | None,
    center_id: int | None = None,
    start_after: int = 0,
) -> str:
    """Порядковый номер для справки, которая печатается без номерного бланка.

    У каждого медцентра свой ряд номеров, поэтому чужие справки в расчёт не
    берутся. Нумерация продолжает бумажный журнал: `start_after` — последний
    номер, выданный до перехода на программу, поэтому первая справка получает
    `start_after + 1`. Повторная печать того же обращения переиспользует уже
    выданный номер, но номер из бумажного диапазона (например единица, выданная
    до того, как в медцентре задали последний номер) считается ошибочным и
    заменяется новым.
    """

    _lock_sequential_document_numbers(db, template_id)

    floor = max(0, int(start_after or 0))

    reuse_query = select(GeneratedDocument.document_number).where(
        GeneratedDocument.template_id == template_id,
        GeneratedDocument.client_id == client_id,
    )
    if encounter_id is None:
        reuse_query = reuse_query.where(GeneratedDocument.encounter_id.is_(None))
    else:
        reuse_query = reuse_query.where(GeneratedDocument.encounter_id == encounter_id)
    for value in db.execute(reuse_query.order_by(GeneratedDocument.id.desc())).scalars():
        if value and str(value).strip().isdigit() and int(str(value).strip()) > floor:
            return str(value).strip()

    issued = _issued_sequential_numbers(db, template_id=template_id, center_id=center_id)
    return str(max([floor, *issued]) + 1)


def lmk_certificate_next_number(db: Session, center_id: int | None) -> int:
    """Номер, который получит следующая справка ЛМК в этом медцентре.

    Нужен, чтобы страница «Бланки» показывала настоящий следующий номер, а не
    только продолжение бумажного журнала: после первой же печати счёт ведут уже
    выданные справки.
    """

    floor = _center_paper_journal_last_number(db, center_id)
    template = next(
        (
            item
            for item in db.execute(select(DocumentTemplate)).scalars()
            if _is_lmk_certificate_template(item)
        ),
        None,
    )
    if template is None:
        return floor + 1
    issued = _issued_sequential_numbers(db, template_id=template.id, center_id=center_id)
    return max([floor, *issued]) + 1


def _get_journal_info(template: DocumentTemplate) -> tuple[str, str] | None:
    name = f"{template.name} {template.file_name}".lower()
    if "вод" in name or "driver" in name or re.search(r"(?:^|\W)ву(?:$|\W)", name):
        return ("journal_344", "Журнал 344 водительских заключений")
    if "оруж" in name or "002" in name:
        return ("journal_441", "Журнал 441 оружейных заключений")
    if "лмк" in name:
        return ("lmk", "Журнал ЛМК")
    if "086" in name:
        return ("086", "Журнал справок 086у")
    return None


def _medical_record_context_overrides(medical_record: MedicalRecord | None) -> dict[str, str]:
    overrides: dict[str, str] = {
        "HealthGroup": "",
        "BloodGroup": "",
        "BloodType": "",
        "RhFactor": "",
        "RhesusFactor": "",
        "Allergies": "",
        "qdfMain.BloodGroup": "",
        "qdfMain.BloodType": "",
        "qdfMain.RhFactor": "",
        "qdfMain.Allergies": "",
        "gdfMain.BloodGroup": "",
        "gdfMain.BloodType": "",
        "gdfMain.RhFactor": "",
        "gdfMain.Allergies": "",
    }
    if medical_record is None:
        return overrides

    if medical_record.marital_status:
        overrides["MaritalStatus"] = medical_record.marital_status
    if medical_record.work_place:
        overrides["CompanyName"] = medical_record.work_place
        overrides["WorkPlace"] = medical_record.work_place
        overrides["qdfMain.WorkPlace"] = medical_record.work_place
    if medical_record.position:
        overrides["Post"] = medical_record.position
        overrides["PositionApplied"] = medical_record.position
        overrides["qdfMain.Post"] = medical_record.position
    blood_group = getattr(medical_record, "blood_group", None)
    rh_factor = getattr(medical_record, "rh_factor", None)
    allergies = getattr(medical_record, "allergies", None)
    if blood_group:
        overrides["BloodGroup"] = blood_group
        overrides["qdfMain.BloodGroup"] = blood_group
        overrides["gdfMain.BloodGroup"] = blood_group
    if rh_factor:
        overrides["RhFactor"] = rh_factor
        overrides["RhesusFactor"] = rh_factor
        overrides["qdfMain.RhFactor"] = rh_factor
        overrides["gdfMain.RhFactor"] = rh_factor
    if allergies:
        overrides["Allergies"] = allergies
        overrides["qdfMain.Allergies"] = allergies
        overrides["gdfMain.Allergies"] = allergies
    if medical_record.health_group:
        overrides["HealthGroup"] = medical_record.health_group
        overrides["BloodType"] = medical_record.health_group
        overrides["qdfMain.BloodType"] = medical_record.health_group
        overrides["gdfMain.BloodType"] = medical_record.health_group
    return overrides


def _apply_context_overrides(context: dict[str, str], overrides: dict[str, object] | None) -> None:
    context.update(
        {
            key: str(value).strip()
            for key, value in (overrides or {}).items()
            if value is not None
        }
    )


def _prof_29n_doctor_context_overrides(client: Client, exams: list[DoctorExam]) -> dict[str, str]:
    exams_by_role = _exam_map(exams)
    therapist = _exam_export_with_client_doctor(exams_by_role.get("therapist"), client, "therapist")
    chairman = _build_exam_export(exams_by_role.get("chairman"))
    psychiatrist = _exam_export_with_client_doctor(exams_by_role.get("psychiatrist"), client, "psychiatrist")
    psychiatrist_narcologist = _exam_export_with_client_doctor(
        exams_by_role.get("psychiatrist-narcologist"),
        client,
        "psychiatrist-narcologist",
    )
    commission_doctor = _first_non_empty(
        therapist.get("doctor"),
        psychiatrist.get("doctor"),
        psychiatrist_narcologist.get("doctor"),
        chairman.get("doctor"),
    )
    return {
        "Prof29ChairmanDoctor": commission_doctor,
        "Prof29PathologistDoctor": commission_doctor,
        "Prof29PsychiatristDoctor": str(psychiatrist.get("doctor") or "").strip(),
        "Prof29PsychiatristNarcologistDoctor": str(psychiatrist_narcologist.get("doctor") or "").strip(),
    }


def _certificate_086_doctor_context_overrides(client: Client, exams: list[DoctorExam]) -> dict[str, str]:
    exams_by_role = _exam_map(exams)

    def role_doctor(role_id: str) -> str:
        data = _exam_export_with_client_doctor(exams_by_role.get(role_id), client, role_id)
        return str(data.get("doctor") or "").strip()

    therapist_doctor = role_doctor("therapist")
    chairman_doctor = str(_build_exam_export(exams_by_role.get("chairman")).get("doctor") or "").strip()
    return {
        "Certificate086TherapistDoctor": therapist_doctor,
        "Certificate086SurgeonDoctor": role_doctor("surgeon"),
        "Certificate086NeurologistDoctor": role_doctor("neurologist"),
        "Certificate086OphthalmologistDoctor": role_doctor("ophthalmologist"),
        "Certificate086OtolaryngologistDoctor": role_doctor("otolaryngologist"),
        "Certificate086GynecologistDoctor": role_doctor("gynecologist"),
        "Certificate086IssuerDoctor": _first_non_empty(chairman_doctor, therapist_doctor),
    }


def _certificate_095_context_overrides(exams: list[DoctorExam]) -> dict[str, str]:
    """Строки справки 095/у, которые председатель заполняет в своей карточке."""

    chairman = _exam_map(exams).get("chairman")
    fields = dict(chairman.fields_json or {}) if chairman is not None else {}
    contact_marked = _first_field_value(fields, "certificate095InfectiousContact").casefold() == "да"
    contact_who = _gto_text(fields, "certificate095InfectiousContactWho") if contact_marked else ""
    student_status = _certificate_095_marked_options(chairman, fields, CERTIFICATE_095_STUDENT_STATUSES)
    return {
        "Certificate095InstitutionKind": _certificate_095_marked_options(
            chairman, fields, CERTIFICATE_095_INSTITUTION_KINDS
        ),
        # Строка начинает предложение: «Студенту», «Учащемуся».
        "Certificate095StudentStatus": student_status[:1].upper() + student_status[1:],
        "Certificate095EducationInstitution": _first_field_value(fields, "educationInstitution"),
        "Certificate095Diagnosis": _first_field_value(fields, "illnessDiagnosis"),
        # Как в карточке: без отметки «ДА» контакта нет, и вписанное прежде
        # «какими» в справку не попадает. Без карточки председателя строка пуста.
        "Certificate095InfectiousContact": "" if chairman is None else ("да" if contact_marked else "нет"),
        "Certificate095InfectiousContactWho": f"какими: {contact_who}" if contact_who else "",
        "Certificate095SickLeaveEnd": _certificate_095_date(fields, "sickLeaveEndDate"),
        "Certificate095ExtensionStart": _certificate_095_date(fields, "sickLeaveExtensionStartDate"),
        "Certificate095ExtensionEnd": _certificate_095_date(fields, "sickLeaveExtensionEndDate"),
    }


def _certificate_095_date(fields: dict, key: str) -> str:
    """Дата из карточки в том же виде, что «Дата выдачи» и «с …» рядом с ней: дд.мм.гг."""

    text = _first_field_value(fields, key)
    if re.fullmatch(r"\d{1,2}[./]\d{1,2}[./](\d{2}|\d{4})", text):
        parsed = _parse_chairman_exam_date(text)
        if parsed is not None:
            return parsed.strftime("%d.%m.%y")
    return text


def _certificate_095_marked_options(
    chairman: DoctorExam | None,
    fields: dict,
    options: tuple[tuple[str, str, bool], ...],
) -> str:
    """Отмеченные в карточке варианты справки 095/у через запятую, в порядке бланка."""

    if chairman is None:
        return ""
    marked: list[str] = []
    for field_key, text, default in options:
        value = fields.get(field_key)
        if (default if value in (None, "") else _truthy_driver_value(value)):
            marked.append(text)
    return ", ".join(marked)


def _certificate_095_doctor_context_overrides(client: Client, exams: list[DoctorExam]) -> dict[str, str]:
    """Врач-терапевт, которого справка 095/у печатает под подписью врача."""

    therapist = _exam_export_with_client_doctor(_exam_map(exams).get("therapist"), client, "therapist")
    return {"Certificate095TherapistDoctor": str(therapist.get("doctor") or "").strip()}


def _document_doctor_name_for_context(exams: list[DoctorExam]) -> str:
    doctor_names: list[str] = []
    chairman_doctor = ""
    for exam in exams:
        doctor_name = str(exam.doctor_name or "").strip()
        if not doctor_name:
            continue
        if doctor_name not in doctor_names:
            doctor_names.append(doctor_name)
        if str(exam.doctor_role_id or "") == "chairman" and not chairman_doctor:
            chairman_doctor = doctor_name
    return chairman_doctor or ", ".join(doctor_names)


def _encounter_service_values(
    db: Session, encounters: list[Encounter]
) -> tuple[list[str], list[dict[str, str]]]:
    """Названия услуг и строки таблицы услуг в порядке обращений."""

    encounter_by_id = {encounter.id: encounter for encounter in encounters}
    service_items = (
        db.execute(
            select(EncounterService, Service.name)
            .join(Service, EncounterService.service_id == Service.id)
            .where(EncounterService.encounter_id.in_(list(encounter_by_id)))
            .order_by(EncounterService.encounter_id.asc(), EncounterService.id.asc())
        )
        .all()
    )
    service_names = [name for _, name in service_items]
    service_rows = [
        {
            "ordinal": str(index),
            "service": name,
            "quantity": str(item.quantity or 1),
            "date": encounter_by_id[item.encounter_id].encounter_date.strftime("%d.%m.%y"),
            "unit_price": str(item.unit_price or ""),
            "line_total": str(item.line_total or ""),
        }
        for index, (item, name) in enumerate(service_items, start=1)
    ]
    return service_names, service_rows


def _contract_encounter_group(db: Session, encounter: Encounter) -> list[Encounter]:
    """Обращения, услуги которых входят в один договор.

    Каждая услуга клиента заводится отдельным обращением: у неё своя строка
    журнала, свои врачи и свой бланк. Договор же клиент подписывает один на всё,
    что оформил за день в этом медцентре, — и при ручном добавлении, и при
    загрузке списка из Excel. Иначе на десять услуг печатается десять договоров.
    """

    group = (
        db.execute(
            select(Encounter)
            .where(
                Encounter.client_id == encounter.client_id,
                Encounter.center_id == encounter.center_id,
                Encounter.encounter_date == encounter.encounter_date,
                Encounter.deleted_at.is_(None),
            )
            .order_by(Encounter.id.asc())
        )
        .scalars()
        .all()
    )
    return group or [encounter]


def _load_encounter_document_values(db: Session, client: Client, encounter: Encounter | None) -> dict[str, object]:
    if encounter is None:
        fallback_services = client.legacy_payload_json.get("services", []) if isinstance(client.legacy_payload_json, dict) else []
        service_names = [str(item).strip() for item in fallback_services if str(item).strip()]
        service_rows = [
            {
                "ordinal": str(index),
                "service": name,
                "quantity": "1",
                "date": date.today().strftime("%d.%m.%y"),
                "unit_price": "",
                "line_total": "",
            }
            for index, name in enumerate(service_names, start=1)
        ]
        medical_record = db.execute(
            select(MedicalRecord)
            .where(MedicalRecord.client_id == client.id, MedicalRecord.deleted_at.is_(None))
            .order_by(MedicalRecord.updated_at.desc(), MedicalRecord.id.desc())
        ).scalars().first()
        context_overrides = _medical_record_context_overrides(medical_record)
        context_overrides.update(_prof_29n_doctor_context_overrides(client, []))
        context_overrides.update(_certificate_086_doctor_context_overrides(client, []))
        context_overrides.update(_certificate_095_context_overrides([]))
        context_overrides.update(_certificate_095_doctor_context_overrides(client, []))
        return {
            "service_names": service_names,
            "service_rows": service_rows,
            "doctor_name": "",
            "diagnosis": "",
            "mkb10": "",
            "exams": [],
            "context_overrides": context_overrides,
        }

    service_names, service_rows = _encounter_service_values(db, [encounter])
    if not service_rows:
        fallback_services = client.legacy_payload_json.get("services", []) if isinstance(client.legacy_payload_json, dict) else []
        service_names = [str(item).strip() for item in fallback_services if str(item).strip()]
        service_rows = [
            {
                "ordinal": str(index),
                "service": name,
                "quantity": "1",
                "date": encounter.encounter_date.strftime("%d.%m.%y"),
                "unit_price": "",
                "line_total": "",
            }
            for index, name in enumerate(service_names, start=1)
        ]

    exams = (
        db.execute(
            select(DoctorExam)
            .where(DoctorExam.encounter_id == encounter.id, DoctorExam.deleted_at.is_(None))
            .order_by(DoctorExam.updated_at.desc(), DoctorExam.id.desc())
        )
        .scalars()
        .all()
    )
    # Справочник врачей берём у медцентра обращения: в соседнем центре ту же
    # специальность ведёт другой человек, и подписывать документ его ФИО нельзя.
    role_names = get_center_doctor_names(db, encounter.center_id)
    for exam in exams:
        current_name = role_names.get(str(exam.doctor_role_id or "").strip())
        if current_name:
            # Generated files must always use the current server-side directory.
            # The role update endpoint also refreshes stored exams; this assignment
            # protects generation invoked while older data is still being migrated.
            exam.doctor_name = current_name
    chairman_name = role_names.get("chairman", "")
    required_doctors = {
        role.code: role_names.get(role.code, "") for role in required_doctor_roles_for_encounter(db, encounter)
    }
    diagnosis = ""
    mkb10 = ""
    medical_record = db.execute(
        select(MedicalRecord)
        .where(MedicalRecord.client_id == client.id, MedicalRecord.deleted_at.is_(None))
        .order_by(MedicalRecord.updated_at.desc(), MedicalRecord.id.desc())
    ).scalars().first()
    context_overrides = _medical_record_context_overrides(medical_record)
    context_overrides.update(
        {
            "Weight": "",
            "Height": "",
            "HairColor": "",
            "EyeColor": "",
            "DistinguishingMark": "",
        }
    )
    if chairman_name:
        context_overrides["MainDoctorCalc"] = chairman_name
    for exam in exams:
        fields = exam.fields_json or {}
        diagnosis = diagnosis or _first_field_value(
            fields,
            "diagnosis",
            "diagnosisShort",
            "diagnosisText",
            "diagnose",
            "diagnoz",
            "conclusion",
        )
        mkb10 = mkb10 or _first_field_value(fields, "mkb10", "mkb", "icd10")
        context_overrides["Weight"] = context_overrides["Weight"] or _first_field_value(fields, "weight", "Weight")
        context_overrides["Height"] = context_overrides["Height"] or _first_field_value(fields, "height", "Height")
        context_overrides["HairColor"] = context_overrides["HairColor"] or _first_field_value(
            fields, "hairColor", "hair", "hair_color"
        )
        context_overrides["EyeColor"] = context_overrides["EyeColor"] or _first_field_value(
            fields, "eyeColor", "eyesColor", "eye_color"
        )
        context_overrides["DistinguishingMark"] = context_overrides["DistinguishingMark"] or _first_field_value(
            fields, "distinguishingMark", "distinguishingMarks", "specialMarks", "special_mark"
        )
    context_overrides.update(
        {
            key: value
            for key, value in _driver_document_context_overrides(client, exams).items()
            if value not in (None, "")
        }
    )
    context_overrides.update(
        {
            key: value
            for key, value in _sport_context_overrides(exams).items()
            if value not in (None, "")
        }
    )
    context_overrides.update(_prof_29n_doctor_context_overrides(client, exams))
    context_overrides.update(_certificate_086_doctor_context_overrides(client, exams))
    context_overrides.update(_certificate_095_context_overrides(exams))
    context_overrides.update(_certificate_095_doctor_context_overrides(client, exams))

    return {
        "service_names": service_names,
        "service_rows": service_rows,
        "doctor_name": _document_doctor_name_for_context(exams),
        "diagnosis": diagnosis,
        "mkb10": mkb10,
        "exams": exams,
        "extract_required_doctors": required_doctors,
        "context_overrides": context_overrides,
    }


def _append_blank_entry_to_medical_record_legacy(
    db: Session,
    *,
    client: Client,
    encounter: Encounter,
    blank_number: str,
) -> None:
    medical_record = db.execute(
        select(MedicalRecord).where(MedicalRecord.client_id == client.id, MedicalRecord.deleted_at.is_(None))
    ).scalar_one_or_none()
    if medical_record is None:
        medical_record = MedicalRecord(
            client_id=client.id,
            center_id=encounter.center_id,
            card_number=client.card_number,
            opened_at=encounter.encounter_date,
            oms_policy=client.oms_policy,
            work_place=client.work_place,
            position=client.profession,
            mkb10=client.mkb10,
            notes=client.notes,
        )
        db.add(medical_record)
        db.flush()

    db.add(
        MedicalRecordEntry(
            medical_record_id=medical_record.id,
            encounter_id=encounter.id,
            entry_date=encounter.encounter_date,
            doctor_role_id="document",
            doctor_name="document",
            conclusion=f"Выдан номерной бланк медицинского заключения №{blank_number}",
        )
    )


def _append_blank_entry_to_medical_record(
    db: Session,
    *,
    client: Client,
    encounter: Encounter,
    blank_number: str,
) -> None:
    conclusion = f"Выдан номерной бланк медицинского заключения №{blank_number}"
    medical_record = db.execute(
        select(MedicalRecord).where(MedicalRecord.client_id == client.id, MedicalRecord.deleted_at.is_(None))
    ).scalar_one_or_none()
    if medical_record is None:
        medical_record = MedicalRecord(
            client_id=client.id,
            center_id=encounter.center_id,
            card_number=client.card_number,
            opened_at=encounter.encounter_date,
            oms_policy=client.oms_policy,
            work_place=client.work_place,
            position=client.profession,
            mkb10=client.mkb10,
            notes=client.notes,
        )
        db.add(medical_record)
        db.flush()

    existing_entry = db.execute(
        select(MedicalRecordEntry).where(
            MedicalRecordEntry.medical_record_id == medical_record.id,
            MedicalRecordEntry.encounter_id == encounter.id,
            MedicalRecordEntry.doctor_role_id == "document",
            MedicalRecordEntry.conclusion == conclusion,
        )
    ).scalar_one_or_none()
    if existing_entry is not None:
        return

    db.add(
        MedicalRecordEntry(
            medical_record_id=medical_record.id,
            encounter_id=encounter.id,
            entry_date=encounter.encounter_date,
            doctor_role_id="document",
            doctor_name="document",
            conclusion=conclusion,
        )
    )


def _blank_reference_number(blank_form: BlankForm) -> str:
    """Return the printable number body shown separately from the blank series."""

    full_number = str(blank_form.full_number or "").strip()
    series = str(blank_form.series or "").strip()
    if series and full_number.startswith(series):
        return full_number[len(series) :].strip()
    return full_number


def generate_document(
    db: Session,
    *,
    template_id: int | None,
    template_code: str | None,
    client_id: int,
    encounter_id: int | None,
    blank_form_id: int | None = None,
    print_variant: str | None = None,
    template_center_id: int | None = None,
    user_id: int = 1,
    duplicate_of_blank_form_id: int | None = None,
) -> DocumentGenerateResponse:
    print_variant_value = str(print_variant or "").strip().lower()
    side_print_variants = {"driver_front", "driver_back", "tractor_front", "tractor_back"}
    is_side_print = print_variant_value in side_print_variants
    # Дубликат печатают в окне водительской справки: сторона бланка на выбранном новом номере.
    if duplicate_of_blank_form_id is not None and not (is_side_print and blank_form_id is not None):
        raise ValueError("Дубликат печатается на выбранном новом бланке в окне водительской справки")
    template = None
    if template_id is not None:
        template = db.get(DocumentTemplate, template_id)
    elif template_code is not None:
        template = db.execute(select(DocumentTemplate).where(DocumentTemplate.code == template_code)).scalar_one_or_none()

    if template is None or not template.file_path:
        raise ValueError("Шаблон не найден")

    miac_xml_kind = _miac_xml_kind(template)

    client = db.get(Client, client_id)
    if client is None or client.deleted_at is not None:
        raise ValueError("Клиент не найден")

    encounter = None
    if encounter_id is not None:
        encounter = db.get(Encounter, encounter_id)
        if encounter is None or encounter.deleted_at is not None:
            raise ValueError("Обращение не найдено")

    # Тот же файл, что отдаёт страница «Шаблоны» этому медцентру: его клиентская
    # версия, если она есть, иначе встроенный шаблон. Центр берём у обращения,
    # если запрос не назвал другой: клиент может лежать в нескольких центрах, и
    # ему печатают договор каждого. Без центра печатается встроенный шаблон.
    if template_center_id is None and encounter is not None:
        template_center_id = encounter.center_id
    template_path = resolve_template_file(template, template_center_id) or Path(template.file_path)
    output_dir = Path(settings.generated_documents_dir)
    if template.template_type == "xml":
        output_dir = output_dir / "xml" / _xml_export_date_folder()
    elif _is_contract_template(template):
        output_dir = output_dir / "contracts"
    output_dir.mkdir(parents=True, exist_ok=True)

    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S_%f")
    output_file_name = f"{template_path.stem}_{client.id}_{timestamp}{template_path.suffix}"
    output_path = output_dir / output_file_name

    runtime_values = _load_encounter_document_values(db, client, encounter)
    contract_encounters = (
        _contract_encounter_group(db, encounter)
        if encounter is not None and _is_contract_template(template)
        else []
    )
    if len(contract_encounters) > 1:
        contract_service_names, contract_service_rows = _encounter_service_values(db, contract_encounters)
        if contract_service_rows:
            runtime_values["service_names"] = contract_service_names
            runtime_values["service_rows"] = contract_service_rows
    required_blank_type = (
        None
        if is_side_print
        else resolve_required_blank_type(template, print_variant=print_variant_value)
    )
    blank_form = None

    try:
        if required_blank_type:
            if encounter is None or encounter.center_id is None:
                raise ValueError(
                    "Для документа с номерным бланком требуется encounter_id и center_id. "
                    "Сначала оформите обращение в нужном медцентре."
                )

            if miac_xml_kind is not None and not (miac_xml_kind == "gims" and blank_form_id is not None):
                blank_form = _resolve_miac_issued_blank(
                    db,
                    blank_type=required_blank_type,
                    client_id=client.id,
                    encounter_id=encounter.id,
                    center_id=encounter.center_id,
                    blank_form_id=blank_form_id,
                )
            elif blank_form_id is not None:
                # Явный выбор проверяется под блокировкой. Занятый чужой номер
                # нельзя молча заменить прежним номером этого обращения.
                blank_form = issue_specific_blank(
                    db,
                    form_id=blank_form_id,
                    blank_type=required_blank_type,
                    client_id=client.id,
                    center_id=encounter.center_id,
                    encounter_id=encounter.id,
                    user_id=user_id,
                    allow_reuse=True,
                )
            else:
                blank_form = reuse_blank_for_existing_document(
                    db,
                    blank_type=required_blank_type,
                    client_id=client.id,
                    encounter_id=encounter.id,
                    template_id=template.id,
                )
                if blank_form is None:
                    blank_form = issue_next_blank(
                        db,
                        blank_type=required_blank_type,
                        client_id=client.id,
                        center_id=encounter.center_id,
                        encounter_id=encounter.id,
                        user_id=user_id,
                    )

        elif blank_form_id is not None:
            if encounter is None or encounter.center_id is None:
                raise ValueError(
                    "Для печати на номерном бланке требуется encounter_id и center_id. "
                    "Сначала оформите обращение в нужном медцентре."
                )
            # Обе стороны одного бланка повторно используют выданный ему номер.
            # Проверки центра, типа, пациента и обращения те же, что при выдаче.
            candidate_form = db.get(BlankForm, blank_form_id)
            if candidate_form is None:
                raise ValueError("Бланк не найден")
            blank_type = template.blank_type or (
                BLANK_TYPE_DRIVER_MEDICAL_CERTIFICATE if is_side_print else candidate_form.blank_type
            )
            blank_form = issue_specific_blank(
                db,
                form_id=blank_form_id,
                blank_type=blank_type,
                client_id=client.id,
                center_id=encounter.center_id,
                encounter_id=encounter.id,
                user_id=user_id,
                allow_reuse=True,
                duplicate_of_form_id=duplicate_of_blank_form_id,
            )

        context = build_document_context(
            client,
            encounter,
            service_names=runtime_values["service_names"],
            doctor_name=runtime_values["doctor_name"],
            diagnosis=runtime_values["diagnosis"],
            mkb10=runtime_values["mkb10"],
        )
        _apply_context_overrides(context, runtime_values.get("context_overrides"))
        document_exams = list(runtime_values.get("exams", []))
        context.update(_driver_document_context_overrides(client, document_exams))
        context.update(
            {
                key: str(value or "").strip()
                for key, value in _sport_context_overrides(document_exams).items()
            }
        )
        context.update(_chairman_certificate_date_context_overrides(template, document_exams))
        context.update(_pool_doctor_context_overrides(template, document_exams, context))
        context.update(_gto_context_overrides(template, document_exams, context))
        context.update(_semd196_context_overrides(template, client, document_exams, context))
        context.update(_ekg_context_overrides(template, document_exams, context))
        context.update(_lmk_context_overrides(template, context))
        context.setdefault("CertificateNumber", "")
        sequential_number = ""
        if blank_form is not None:
            reference_number = _blank_reference_number(blank_form)
            context["ReferenceNumber"] = reference_number
            context["SeriesNumberCalc"] = reference_number
            context["BlankNumber"] = blank_form.full_number
            context["BlankSeries"] = blank_form.series or ""
            context["BlankFullNumber"] = blank_form.full_number
            context["DocumentNumber"] = blank_form.full_number
            context["CertificateNumber"] = blank_form.full_number
        elif _is_lmk_certificate_template(template):
            certificate_center_id = encounter.center_id if encounter else None
            sequential_number = _next_sequential_document_number(
                db,
                template_id=template.id,
                client_id=client.id,
                encounter_id=encounter.id if encounter else None,
                center_id=certificate_center_id,
                start_after=_center_paper_journal_last_number(db, certificate_center_id),
            )
            context["CertificateNumber"] = sequential_number
        elif _is_prof2_certificate_template(template):
            # Номер протокола ВК: свой ряд у каждого медцентра, повторная печать
            # того же обращения получает тот же номер.
            sequential_number = _next_sequential_document_number(
                db,
                template_id=template.id,
                client_id=client.id,
                encounter_id=encounter.id if encounter else None,
                center_id=encounter.center_id if encounter else None,
            )
            context["ProtocolNumber"] = sequential_number
        context.update(_chairman_082_context_overrides(template, document_exams, blank_form, context))
        if contract_encounters:
            # Номер один на весь договор, с какой бы строки журнала его ни печатали.
            context["ContractNumber"] = f"Д-{contract_encounters[0].id}"
        if is_side_print:
            context["ReferenceNumber"] = ""
            context["SeriesNumberCalc"] = ""
            context["BlankNumber"] = ""
            context["BlankSeries"] = ""
            context["BlankFullNumber"] = ""
            context["CertificateNumber"] = ""

        if template.template_type == "docx":
            _generate_docx(
                template_path,
                output_path,
                context,
                runtime_values["service_rows"],
                cleanup_xml=_is_contract_template(template),
            )
        elif template.template_type == "xml" and miac_xml_kind is not None:
            _generate_miac_xml(
                output_path,
                kind=miac_xml_kind,
                client=client,
                blank_form=blank_form,
                exams=document_exams,
                duplicate_of=duplicate_original_of(db, blank_form),
            )
        elif template.template_type == "xml":
            xml_context = context.copy()
            xml_context.update(_driver_xml_context_overrides(xml_context, client, document_exams))
            _generate_xml(template_path, output_path, xml_context)
        elif template.template_type == "xls":
            _generate_runtime_xls(
                template_path,
                output_path,
                context,
                client,
                encounter,
                runtime_values,
                print_variant=print_variant,
            )
        elif template.template_type == "xlsx":
            _generate_runtime_xlsx(
                template_path,
                output_path,
                context,
                client,
                encounter,
                runtime_values,
                print_variant=print_variant,
            )
        else:
            shutil.copy2(template_path, output_path)

        if template.template_type == "xml" and miac_xml_kind is not None and blank_form is not None:
            output_path = _publish_miac_xml_by_blank_number(db, output_path, blank_form)
            output_file_name = output_path.name

        document_number = (
            blank_form.full_number
            if blank_form is not None
            else (sequential_number or client.reference_number)
        )
        document_series = blank_form.series if blank_form is not None else client.document_series

        generated_document = GeneratedDocument(
            encounter_id=encounter.id if encounter else None,
            client_id=client.id,
            template_id=template.id,
            document_number=document_number,
            series=document_series,
            file_name=output_file_name,
            file_path=str(output_path.resolve()),
            generated_by_user_id=user_id,
            blank_form_id=blank_form.id if blank_form is not None else None,
            blank_number_snapshot=blank_form.full_number if blank_form is not None else None,
        )
        db.add(generated_document)
        db.flush()

        if blank_form is not None and blank_form.generated_document_id is None:
            blank_form.generated_document_id = generated_document.id
            db.flush()

        journal_info = _get_journal_info(template)
        if journal_info is not None:
            journal_code, journal_name = journal_info
            db.add(
                DocumentJournalEntry(
                    journal_code=journal_code,
                    journal_name=journal_name,
                    generated_document_id=generated_document.id,
                    client_id=client.id,
                    encounter_id=encounter.id if encounter else None,
                    issued_at=encounter.encounter_date if encounter else None,
                    series=generated_document.series,
                    number=generated_document.document_number,
                    result_text=context.get("Diagnosis") or context.get("Conclusion") or "",
                    created_by_user_id=user_id,
                )
            )

        if blank_form is not None and encounter is not None:
            _append_blank_entry_to_medical_record(
                db,
                client=client,
                encounter=encounter,
                blank_number=blank_form.full_number,
            )

        write_audit_log(
            db,
            entity_type="document_template",
            entity_id=template.id,
            action="generate",
            user_id=user_id,
            center_id=encounter.center_id if encounter else None,
            payload_json={
                "client_id": client.id,
                "encounter_id": encounter.id if encounter else None,
                "blank_form_id": blank_form.id if blank_form is not None else None,
                "blank_number": blank_form.full_number if blank_form is not None else None,
            },
        )

        return DocumentGenerateResponse(
            template_name=template.name,
            template_type=template.template_type,
            output_file_name=output_file_name,
            output_file_path=str(output_path.resolve()),
            generated_document_id=generated_document.id,
            blank_form_id=blank_form.id if blank_form is not None else None,
            blank_number=blank_form.full_number if blank_form is not None else None,
            generated_fields=context,
        )
    except Exception:
        if output_path.exists():
            output_path.unlink(missing_ok=True)
        raise
