from collections import defaultdict
from datetime import date, datetime, timezone
import re

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, status
from sqlalchemy import String, and_, case, cast, func, or_, select
from sqlalchemy.orm import Session, selectinload

from app.api.v1.routes.auth import get_current_user
from app.db.session import get_db
from app.models.blank_form import BlankForm
from app.models.client import Client
from app.models.encounter import Encounter
from app.models.encounter_service import EncounterService
from app.models.medical_record import MedicalRecord
from app.models.service import Service
from app.models.user import User
from app.schemas.client import (
    ClientCreate,
    ClientNotesUpdate,
    ClientPurgePreview,
    ClientPurgeResult,
    ClientRead,
    ClientSearchRead,
    ClientUpdate,
    DeletedClientRead,
)
from app.services.audit import write_audit_log
from app.services.client_centers import client_in_centers_condition, resolve_center_ids, set_client_centers
from app.services.client_purge import count_client_data, delete_document_files, purge_all_clients
from app.services.duplicates import build_duplicate_check_keys
from app.services.notifications import build_deletion_body, notify_change, send_deletion_notification
from app.services.system_user import get_system_user_id

router = APIRouter()


def normalize_optional(value: str | None) -> str | None:
    if value is None:
        return None
    value = value.strip()
    return value or None


def capitalize_name_part(value: str | None) -> str | None:
    if value is None:
        return None

    normalized = value.strip()
    if not normalized:
        return None

    return re.sub(
        r"[^\s-]+",
        lambda match: match.group(0)[:1].upper() + match.group(0)[1:].lower(),
        normalized,
    )


def normalize_payload(payload: ClientCreate | ClientUpdate) -> dict:
    data = payload.model_dump()
    # The client card sends only the fields it shows, so an update changes just
    # the fields that were sent. An explicit null still clears a field.
    if isinstance(payload, ClientUpdate):
        data = {key: value for key, value in data.items() if key in payload.model_fields_set}
    for key, value in list(data.items()):
        if isinstance(value, str):
            data[key] = normalize_optional(value)
    for key in ("last_name", "first_name", "middle_name"):
        if key in data:
            data[key] = capitalize_name_part(data[key])
    data["last_name"] = data["last_name"] or ""
    data["first_name"] = data["first_name"] or ""
    return data


def parse_search_date(value: str):
    for date_format in ("%d.%m.%Y", "%Y-%m-%d"):
        try:
            return datetime.strptime(value, date_format).date()
        except ValueError:
            continue
    short_match = re.fullmatch(r"(\d{2})\.(\d{2})\.(\d{2})", value)
    if short_match:
        day, month, year = short_match.groups()
        current_year = date.today().year
        current_century = current_year // 100 * 100
        full_year = (current_century if int(year) <= current_year % 100 + 20 else current_century - 100) + int(year)
        try:
            return date(full_year, int(month), int(day))
        except ValueError:
            return None
    return None


def client_full_name(client: Client) -> str:
    return f"{client.last_name} {client.first_name} {client.middle_name or ''}".strip()


def duplicate_conditions_for(payload: ClientCreate | ClientUpdate):
    if not (payload.last_name and payload.first_name and payload.middle_name):
        return []

    return [
        (Client.last_name == payload.last_name)
        & (Client.first_name == payload.first_name)
        & (Client.middle_name == payload.middle_name),
        (func.lower(Client.last_name) == payload.last_name.lower())
        & (func.lower(Client.first_name) == payload.first_name.lower())
        & (func.lower(Client.middle_name) == payload.middle_name.lower())
    ]


def find_duplicate(
    db: Session,
    payload: ClientCreate | ClientUpdate,
    exclude_client_id: int | None = None,
    center_ids: list[int] | None = None,
) -> Client | None:
    """Клиент с тем же ФИО. У каждого центра своя база, поэтому дублем считается
    только клиент из тех же центров: тёзка из чужого центра заводиться не мешает."""
    conditions = duplicate_conditions_for(payload)
    if not conditions:
        return None

    query = select(Client).where(Client.deleted_at.is_(None), or_(*conditions))
    if center_ids:
        query = query.where(client_in_centers_condition(center_ids))
    if exclude_client_id is not None:
        query = query.where(Client.id != exclude_client_id)
    return db.execute(query).scalars().first()


def get_next_patient_number(db: Session) -> int:
    patient_numbers = db.execute(select(Client.patient_number).order_by(Client.patient_number.asc())).scalars()
    expected_number = 1
    for patient_number in patient_numbers:
        if patient_number is None or patient_number < expected_number:
            continue
        if patient_number > expected_number:
            break
        expected_number += 1
    return expected_number


def latest_services_by_client_ids(db: Session, client_ids: list[int]) -> dict[int, list[str]]:
    if not client_ids:
        return {}

    encounter_rows = db.execute(
        select(Encounter.id, Encounter.client_id)
        .where(Encounter.deleted_at.is_(None), Encounter.client_id.in_(client_ids))
        .order_by(Encounter.client_id.asc(), Encounter.created_at.desc(), Encounter.id.desc())
    ).all()

    latest_encounter_by_client: dict[int, int] = {}
    for encounter_id, client_id in encounter_rows:
        latest_encounter_by_client.setdefault(client_id, encounter_id)

    if not latest_encounter_by_client:
        return {}

    service_rows = db.execute(
        select(EncounterService.encounter_id, Service.name)
        .join(Service, Service.id == EncounterService.service_id)
        .where(EncounterService.encounter_id.in_(list(latest_encounter_by_client.values())))
        .order_by(EncounterService.encounter_id.asc(), EncounterService.id.asc())
    ).all()

    names_by_encounter: dict[int, list[str]] = defaultdict(list)
    for encounter_id, service_name in service_rows:
        if service_name:
            names_by_encounter[encounter_id].append(service_name)

    return {
        client_id: names_by_encounter.get(encounter_id, [])
        for client_id, encounter_id in latest_encounter_by_client.items()
    }


def latest_encounter_created_at_by_client_ids(db: Session, client_ids: list[int]) -> dict[int, datetime]:
    if not client_ids:
        return {}

    rows = db.execute(
        select(Encounter.client_id, Encounter.created_at)
        .where(Encounter.deleted_at.is_(None), Encounter.client_id.in_(client_ids))
        .order_by(Encounter.client_id.asc(), Encounter.created_at.desc(), Encounter.id.desc())
    ).all()

    result: dict[int, datetime] = {}
    for client_id, created_at in rows:
        result.setdefault(client_id, created_at)
    return result


def serialize_client(db: Session, client: Client) -> ClientRead:
    services = latest_services_by_client_ids(db, [client.id]).get(client.id, [])
    latest_encounter_created_at = latest_encounter_created_at_by_client_ids(db, [client.id]).get(client.id)
    payload = ClientRead.model_validate(client).model_dump()
    payload["services"] = services
    payload["latest_encounter_created_at"] = latest_encounter_created_at
    return ClientRead.model_validate(payload)


def serialize_clients(db: Session, clients: list[Client]) -> list[ClientRead]:
    client_ids = [client.id for client in clients]
    services_by_client = latest_services_by_client_ids(db, client_ids)
    latest_encounter_created_at_by_client = latest_encounter_created_at_by_client_ids(db, client_ids)
    result: list[ClientRead] = []
    for client in clients:
        payload = ClientRead.model_validate(client).model_dump()
        payload["services"] = services_by_client.get(client.id, [])
        payload["latest_encounter_created_at"] = latest_encounter_created_at_by_client.get(client.id)
        result.append(ClientRead.model_validate(payload))
    return result


def duplicate_error(payload: ClientCreate | ClientUpdate, client: Client) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail={
            "message": "Клиент с таким полным ФИО уже есть",
            "duplicate_keys": build_duplicate_check_keys(payload),
            "client_id": client.id,
            "patient_number": client.patient_number,
            "full_name": client_full_name(client),
        },
    )


def latest_encounter_subquery():
    return (
        select(
            Encounter.id.label("encounter_id"),
            Encounter.client_id.label("client_id"),
            Encounter.encounter_date.label("encounter_date"),
            Encounter.created_at.label("created_at"),
            func.row_number()
            .over(
                partition_by=Encounter.client_id,
                order_by=(Encounter.created_at.desc(), Encounter.id.desc()),
            )
            .label("row_number"),
        )
        .where(Encounter.deleted_at.is_(None))
        .subquery()
    )


CLIENT_SEARCH_FIELDS = (
    Client.last_name,
    Client.first_name,
    Client.middle_name,
    Client.phone,
    Client.snils,
    Client.oms_policy,
    Client.document_type,
    Client.document_series,
    Client.document_number,
    Client.address_text,
    Client.citizenship,
    Client.arrival_country,
    Client.registration_text,
    Client.admission_category,
    Client.reference_number,
    Client.card_number,
    Client.journal_number,
    Client.profession,
    Client.work_place,
    Client.organization,
    Client.mkb10,
)

CLIENT_SEARCH_COLUMNS = (
    Client.id,
    Client.patient_number,
    Client.created_at,
    Client.last_name,
    Client.first_name,
    Client.middle_name,
    Client.birth_date,
    Client.sex,
    Client.phone,
    Client.document_type,
    Client.document_series,
    Client.document_number,
    Client.snils,
    Client.address_text,
    Client.citizenship,
    Client.arrival_country,
    Client.registration_text,
    Client.admission_category,
    Client.reference_number,
    Client.notes,
    Client.encounter_date_text,
    Client.card_number,
    Client.profession,
    Client.work_place,
    Client.organization,
    Client.real_date_text,
)


def client_full_name_expr():
    return (
        func.coalesce(Client.last_name, "")
        .concat(" ")
        .concat(func.coalesce(Client.first_name, ""))
        .concat(" ")
        .concat(func.coalesce(Client.middle_name, ""))
    )


def client_search_text_expr():
    full_name = client_full_name_expr()
    expression = func.coalesce(cast(Client.patient_number, String), "")
    for field in CLIENT_SEARCH_FIELDS:
        expression = expression.concat(" ").concat(func.coalesce(field, ""))
    # Агент живёт только в импортированном JSON клиента, в отдельной колонке его нет.
    expression = expression.concat(" ").concat(func.coalesce(Client.legacy_payload_json["agent"].as_string(), ""))
    return func.lower(expression.concat(" ").concat(func.replace(full_name, " ", "")))


def client_blank_number_matches(token: str):
    """Есть ли у клиента выданный бланк (справка, ВУ) с таким номером."""

    return (
        select(BlankForm.id)
        .where(BlankForm.client_id == Client.id, BlankForm.full_number.ilike(f"%{token}%"))
        .exists()
    )


def client_search_conditions(value: str):
    # Keep the caller's casing here. PostgreSQL ILIKE remains case-insensitive,
    # while SQLite's lower() does not fold Cyrillic during local diagnostics.
    # Каждое слово запроса ищется по всем полям клиента, включая номера выданных бланков.
    tokens = [token for token in value.split() if token]
    conditions = []
    if tokens:
        search_text = client_search_text_expr()
        conditions.append(
            and_(*[or_(search_text.ilike(f"%{token}%"), client_blank_number_matches(token)) for token in tokens])
        )

    if value.isdigit() and len(value) <= 9:
        conditions.insert(0, Client.patient_number == int(value))

    date_value = parse_search_date(value)
    if date_value is not None:
        conditions.insert(0, Client.birth_date == date_value)

    return conditions


def apply_client_filters_and_order(
    query,
    value: str,
    encounter_date: date | None,
    encounter_date_from: date | None = None,
    encounter_date_to: date | None = None,
    center_ids: list[int] | None = None,
):
    query = query.where(Client.deleted_at.is_(None))
    if center_ids:
        query = query.where(client_in_centers_condition(center_ids))
    if value:
        query = query.where(or_(*client_search_conditions(value)))

    range_from = encounter_date_from or encounter_date
    range_to = encounter_date_to or encounter_date

    if range_from is not None or range_to is not None:
        latest_encounter = latest_encounter_subquery()
        query = query.join(latest_encounter, latest_encounter.c.client_id == Client.id).where(
            latest_encounter.c.row_number == 1,
        )
        if range_from is not None:
            query = query.where(latest_encounter.c.encounter_date >= range_from)
        if range_to is not None:
            query = query.where(latest_encounter.c.encounter_date <= range_to)
        return (
            query.order_by(
                latest_encounter.c.encounter_date.desc(),
                latest_encounter.c.created_at.desc(),
                latest_encounter.c.encounter_id.desc(),
                Client.patient_number.desc(),
            )
        )

    if not value:
        return query.order_by(Client.created_at.desc(), Client.id.desc())

    pattern = f"%{value}%"
    full_name = func.lower(client_full_name_expr())
    rank_conditions = []
    if value.isdigit() and len(value) <= 9:
        rank_conditions.append((Client.patient_number == int(value), -2))
    date_value = parse_search_date(value)
    if date_value is not None:
        rank_conditions.append((Client.birth_date == date_value, -1))
    rank_conditions.extend(
        [
            (func.lower(Client.last_name) == value.lower(), 0),
            (Client.last_name.ilike(f"{value}%"), 1),
            (Client.last_name.ilike(pattern), 2),
            (full_name.ilike(f"{value.lower()}%"), 3),
        ]
    )
    surname_rank = case(*rank_conditions, else_=9)
    return query.order_by(
        surname_rank.asc(),
        Client.last_name.asc(),
        Client.first_name.asc(),
        Client.patient_number.asc(),
    )


@router.get("/search", response_model=list[ClientSearchRead])
def search_clients(
    search: str | None = Query(default=None),
    encounter_date: date | None = Query(default=None),
    encounter_date_from: date | None = Query(default=None),
    encounter_date_to: date | None = Query(default=None),
    center_ids: list[int] | None = Query(default=None),
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
) -> list[ClientSearchRead]:
    value = search.strip() if search else ""
    query = apply_client_filters_and_order(
        select(*CLIENT_SEARCH_COLUMNS),
        value,
        encounter_date,
        encounter_date_from,
        encounter_date_to,
        center_ids,
    ).offset(offset).limit(limit)
    rows = db.execute(query).mappings().all()
    client_ids = [row["id"] for row in rows]
    services_by_client = latest_services_by_client_ids(db, client_ids)
    latest_encounter_created_at_by_client = latest_encounter_created_at_by_client_ids(db, client_ids)
    result: list[ClientSearchRead] = []
    for row in rows:
        payload = dict(row)
        payload["services"] = services_by_client.get(row["id"], [])
        payload["latest_encounter_created_at"] = latest_encounter_created_at_by_client.get(row["id"])
        result.append(ClientSearchRead.model_validate(payload))
    return result


@router.get("", response_model=list[ClientRead])
def list_clients(
    search: str | None = Query(default=None),
    encounter_date: date | None = Query(default=None),
    encounter_date_from: date | None = Query(default=None),
    encounter_date_to: date | None = Query(default=None),
    center_ids: list[int] | None = Query(default=None),
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
) -> list[ClientRead]:
    value = search.strip() if search else ""
    query = apply_client_filters_and_order(
        select(Client).options(selectinload(Client.centers)),
        value,
        encounter_date,
        encounter_date_from,
        encounter_date_to,
        center_ids,
    ).offset(offset).limit(limit)
    clients = db.execute(query).scalars().all()
    return serialize_clients(db, clients)


@router.get("/deleted", response_model=list[DeletedClientRead])
def list_deleted_clients(
    search: str | None = Query(default=None),
    center_ids: list[int] | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    db: Session = Depends(get_db),
) -> list[DeletedClientRead]:
    query = select(Client).where(Client.deleted_at.is_not(None))
    if center_ids:
        query = query.where(client_in_centers_condition(center_ids))
    value = search.strip() if search else ""
    if value:
        pattern = f"%{value}%"
        query = query.where(
            or_(
                Client.last_name.ilike(pattern),
                Client.first_name.ilike(pattern),
                Client.middle_name.ilike(pattern),
                Client.phone.ilike(pattern),
                Client.card_number.ilike(pattern),
                cast(Client.patient_number, String).ilike(pattern),
            )
        )

    query = query.order_by(Client.deleted_at.desc()).limit(limit)
    clients = db.execute(query).scalars().all()
    return [
        DeletedClientRead(
            id=client.id,
            patient_number=client.patient_number,
            full_name=client_full_name(client),
            birth_date=client.birth_date,
            deleted_at=client.deleted_at,
        )
        for client in clients
        if client.deleted_at is not None
    ]


# Полное удаление всех клиентов необратимо, поэтому доступно только админу.
CLIENT_PURGE_ROLE_CODES = ("admin",)


def require_client_purge_access(current_user: User = Depends(get_current_user)) -> User:
    role_code = current_user.role.code if current_user.role is not None else ""
    if role_code not in CLIENT_PURGE_ROLE_CODES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Удалять всех клиентов может только админ",
        )
    return current_user


# Маршруты объявлены до /{client_id}: иначе «purge-all» попал бы туда вместо номера клиента.
@router.get("/purge-all/preview", response_model=ClientPurgePreview)
def preview_purge_all_clients(
    current_user: User = Depends(require_client_purge_access),
    db: Session = Depends(get_db),
) -> ClientPurgePreview:
    return ClientPurgePreview(**count_client_data(db))


@router.post("/purge-all", response_model=ClientPurgeResult)
def purge_all_clients_endpoint(
    current_user: User = Depends(require_client_purge_access),
    db: Session = Depends(get_db),
) -> ClientPurgeResult:
    """Удаляет всех клиентов всех медцентров вместе с визитами, документами и медкартами."""

    deleted_by = current_user.full_name
    result, file_paths = purge_all_clients(db, user_id=current_user.id)
    db.commit()
    files_deleted = delete_document_files(file_paths)

    try:
        send_deletion_notification(
            db,
            subject="Удалены все клиенты",
            body=build_deletion_body(
                entity_label="все клиенты всех медцентров",
                entity_id=0,
                deleted_by=deleted_by,
                deleted_at=datetime.now(timezone.utc).isoformat(),
                details={
                    "Клиентов": result["clients_deleted"],
                    "Визитов": result["encounters_deleted"],
                    "Документов": result["documents_deleted"],
                },
            ),
        )
    except Exception:
        # Уведомление не должно мешать работе; удаление уже записано в журнал аудита.
        pass
    return ClientPurgeResult(**result, files_deleted=files_deleted)


@router.get("/{client_id}", response_model=ClientRead)
def get_client(client_id: int, db: Session = Depends(get_db)) -> ClientRead:
    client = db.get(Client, client_id)
    if client is None or client.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Клиент не найден")
    return serialize_client(db, client)


@router.post("", response_model=ClientRead)
def create_client(
    payload: ClientCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> ClientRead:
    normalized_data = normalize_payload(payload)
    center_ids = resolve_center_ids(db, normalized_data.pop("center_ids", None), current_user)
    normalized_payload = ClientCreate(**normalized_data)
    possible_duplicate = find_duplicate(db, normalized_payload, center_ids=center_ids)
    if possible_duplicate is not None:
        raise duplicate_error(normalized_payload, possible_duplicate)

    next_patient_number = get_next_patient_number(db)
    normalized_data["card_number"] = normalized_data.get("card_number") or f"{next_patient_number:07d}"
    created_by_user_id = get_system_user_id(db)
    client = Client(**normalized_data, patient_number=next_patient_number, created_by_user_id=created_by_user_id)
    set_client_centers(db, client, center_ids)
    db.add(client)
    db.flush()
    db.add(
        MedicalRecord(
            client_id=client.id,
            card_number=client.card_number or f"{client.patient_number:07d}",
            opened_at=date.today(),
            oms_policy=client.oms_policy,
            work_place=client.work_place,
            position=client.profession,
            diagnosis=client.indications,
            mkb10=client.mkb10,
            notes=client.notes,
        )
    )
    db.commit()
    db.refresh(client)
    write_audit_log(
        db,
        entity_type="client",
        entity_id=client.id,
        action="create",
        user_id=created_by_user_id,
        payload_json={"full_name": f"{client.last_name} {client.first_name}"},
    )
    db.commit()
    return ClientRead.model_validate(client)


def client_name_parts(client: Client) -> tuple[str, str, str]:
    """ФИО клиента без пробелов по краям; пустое отчество — пустая строка, как и пустое имя."""
    return tuple((value or "").strip() for value in (client.last_name, client.first_name, client.middle_name))


def _edit_distance(a: str, b: str) -> int:
    """Число вставок, удалений и замен букв, чтобы из a получить b (Левенштейн)."""
    previous = list(range(len(b) + 1))
    for i, char_a in enumerate(a, 1):
        current = [i]
        for j, char_b in enumerate(b, 1):
            current.append(min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (char_a != char_b)))
        previous = current
    return previous[-1]


def is_name_typo_fix(before: str, after: str) -> bool:
    """Правка части ФИО — исправление опечатки: отличие до 2 букв, и это меньше половины слова."""
    before, after = before.casefold(), after.casefold()
    if before == after:
        return True
    distance = _edit_distance(before, after)
    return distance <= 2 and distance * 2 < max(len(before), len(after))


def is_full_name_change(before: tuple[str, str, str], after: tuple[str, str, str]) -> bool:
    """ФИО сменили, а не поправили: хотя бы фамилия, имя или отчество заменены другим словом."""
    return any(not is_name_typo_fix(old, new) for old, new in zip(before, after))


@router.put("/{client_id}", response_model=ClientRead)
def update_client(
    client_id: int,
    payload: ClientUpdate,
    background_tasks: BackgroundTasks,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ClientRead:
    client = db.get(Client, client_id)
    if client is None or client.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Клиент не найден")

    normalized_data = normalize_payload(payload)
    requested_center_ids = normalized_data.pop("center_ids", None)
    if requested_center_ids is not None and not requested_center_ids:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="У клиента должен остаться хотя бы один медцентр",
        )
    center_ids = (
        resolve_center_ids(db, requested_center_ids) if requested_center_ids is not None else client.center_ids
    )
    current_data = {key: getattr(client, key) for key in ClientUpdate.model_fields if key != "center_ids"}
    normalized_payload = ClientUpdate(**{**current_data, **normalized_data})
    possible_duplicate = find_duplicate(db, normalized_payload, exclude_client_id=client_id, center_ids=center_ids)
    if possible_duplicate is not None:
        raise duplicate_error(normalized_payload, possible_duplicate)

    # Callers send only the legacy keys they edit, or null when their copy of the
    # client lacks the payload; the imported keys that documents read must stay.
    legacy_payload = normalized_data.pop("legacy_payload_json", None)
    name_before = client_name_parts(client)
    for key, value in normalized_data.items():
        setattr(client, key, value)
    if legacy_payload:
        client.legacy_payload_json = {**(client.legacy_payload_json or {}), **legacy_payload}
    if requested_center_ids is not None:
        set_client_centers(db, client, center_ids)

    updated_by_user_id = get_system_user_id(db)
    db.commit()
    db.refresh(client)
    write_audit_log(
        db,
        entity_type="client",
        entity_id=client.id,
        action="update",
        user_id=updated_by_user_id,
        payload_json={"full_name": f"{client.last_name} {client.first_name}"},
    )
    db.commit()
    name_after = client_name_parts(client)
    # Опечатки (1-2 буквы) не шлем: уведомление только о смене ФИО.
    if is_full_name_change(name_before, name_after):
        before_text = " ".join(part for part in name_before if part)
        after_text = " ".join(part for part in name_after if part)
        notify_change(
            background_tasks,
            db,
            title="Изменено ФИО клиента",
            actor=current_user.full_name or current_user.login,
            lines=[f"Клиент: id {client.id}", f"Было: {before_text}", f"Стало: {after_text}"],
        )
    return ClientRead.model_validate(client)


@router.put("/{client_id}/notes", response_model=ClientRead)
def update_client_notes(client_id: int, payload: ClientNotesUpdate, db: Session = Depends(get_db)) -> ClientRead:
    # Комментарий окна обращения пишется и в визит, и в примечание карточки. Полная
    # правка карточки для этого не годится: PUT /clients/{id} требует все обязательные поля.
    client = db.get(Client, client_id)
    if client is None or client.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Клиент не найден")

    client.notes = normalize_optional(payload.notes)
    updated_by_user_id = get_system_user_id(db)
    db.commit()
    db.refresh(client)
    write_audit_log(
        db,
        entity_type="client",
        entity_id=client.id,
        action="update",
        user_id=updated_by_user_id,
        payload_json={"full_name": f"{client.last_name} {client.first_name}", "fields": ["notes"]},
    )
    db.commit()
    return ClientRead.model_validate(client)


@router.delete("/{client_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_client(
    client_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> None:
    client = db.get(Client, client_id)
    if client is None or client.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Клиент не найден")

    client.deleted_at = datetime.now(timezone.utc)
    full_name = client_full_name(client)
    deleted_at_iso = client.deleted_at.isoformat()
    deleted_by_user_id = current_user.id
    write_audit_log(
        db,
        entity_type="client",
        entity_id=client.id,
        action="delete",
        user_id=deleted_by_user_id,
        payload_json={
            "full_name": full_name,
            "patient_number": client.patient_number,
            "deleted_at": deleted_at_iso,
        },
    )
    db.commit()

    try:
        send_deletion_notification(
            db,
            subject=f"Удален клиент №{client.patient_number}",
            body=build_deletion_body(
                entity_label="клиент",
                entity_id=client.id,
                deleted_by=current_user.full_name,
                deleted_at=deleted_at_iso,
                details={
                    "ФИО": full_name,
                    "Номер пациента": client.patient_number,
                },
            ),
        )
    except Exception:
        # The notification must not block the operator workflow; audit log already keeps the deletion.
        pass


@router.post("/{client_id}/restore", response_model=ClientRead)
def restore_client(
    client_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> ClientRead:
    client = db.get(Client, client_id)
    if client is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Клиент не найден")
    if client.deleted_at is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Клиент не находится в удаленных")

    client.deleted_at = None
    restored_by_user_id = current_user.id
    db.commit()
    db.refresh(client)
    write_audit_log(
        db,
        entity_type="client",
        entity_id=client.id,
        action="restore",
        user_id=restored_by_user_id,
        payload_json={"full_name": client_full_name(client), "patient_number": client.patient_number},
    )
    db.commit()
    return ClientRead.model_validate(client)
