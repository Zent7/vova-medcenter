from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session

from app.api.v1.routes.auth import get_current_user
from app.db.session import get_db
from app.models.blank_form import BlankBatch, BlankForm
from app.models.center import Center
from app.models.encounter import Encounter
from app.models.user import User
from app.schemas.blank_form import (
    BlankBatchCreate,
    BlankBatchPartDeleteResult,
    BlankBatchPartNameUpdate,
    BlankBatchPartRead,
    BlankBatchPartSplitRequest,
    BlankBatchRead,
    BlankClearPreview,
    BlankClearPreviewRequest,
    BlankClearRangeRequest,
    BlankClearRequest,
    BlankClearResult,
    BlankFormRead,
    BlankFormsPageRead,
    BlankFormSpoilRequest,
    BlankSeriesRead,
    BlankStatsItem,
    BlankStatsResponse,
    BlankTypeRead,
    BlankUnassignedRangeRead,
)
from app.services.blank_forms import (
    BlankClearRange,
    BlankNotFreeError,
    BlankPartGoneError,
    BlankPartNameInvalidError,
    BlankPartNotFoundError,
    BlankPartsExistError,
    BlankRangeInvalidError,
    BlankRangeOverlapError,
    BlankServiceError,
    clear_center_blank_range,
    clear_center_blanks,
    clear_free_center_blanks,
    create_auto_number_form,
    create_batch,
    delete_batch_part,
    enrich_form_for_read,
    find_duplicate_original,
    get_batch_part,
    get_form_by_printed_number,
    get_next_free_form,
    is_paper_certificate_series,
    list_batch_parts_with_counts,
    list_free_series,
    list_batches,
    list_blank_types,
    list_forms,
    list_forms_page,
    list_unassigned_free_ranges,
    manual_pick_form,
    next_part_numbers,
    preview_center_blanks_clear,
    release_form,
    rename_batch_part,
    resolve_blank_type_for_series,
    resolve_clear_range,
    split_batch_into_parts,
    spoil_form,
    stats as compute_stats,
)


router = APIRouter()

BLANK_CLEAR_ROLE_CODES = ("admin",)


def _check_center_access(current_user: User, center_id: int | None) -> None:
    if current_user.sees_all_centers:
        return
    if center_id not in {center.id for center in current_user.work_centers}:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Бланки другого медцентра недоступны")


def _check_part_choice(batch_part_id: int | None, outside_parts: bool) -> None:
    """Номер берут либо из своей пачки, либо из номеров без пачки, но не из обоих сразу."""

    if batch_part_id is not None and outside_parts:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Выберите либо свою пачку, либо «Без пачки»",
        )


@router.get("/types", response_model=list[BlankTypeRead])
def get_blank_types(db: Session = Depends(get_db)) -> list[BlankTypeRead]:
    return [BlankTypeRead.model_validate(item) for item in list_blank_types(db)]


@router.get("/series", response_model=list[BlankSeriesRead])
def get_free_series(
    blank_type: str = Query(...),
    center_id: int | None = Query(default=None),
    strict_only: bool = Query(default=False),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[BlankSeriesRead]:
    _check_center_access(current_user, center_id)
    items = list_free_series(db, blank_type=blank_type, center_id=center_id, strict_only=strict_only)
    return [BlankSeriesRead(**item) for item in items]


@router.get("/batches", response_model=list[BlankBatchRead])
def get_batches(
    blank_type: str | None = Query(default=None),
    center_id: int | None = Query(default=None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[BlankBatchRead]:
    _check_center_access(current_user, center_id)
    items = list_batches(db, blank_type=blank_type, center_id=center_id)
    batch_ids = [batch.id for batch, _ in items]
    parts_by_batch = list_batch_parts_with_counts(db, batch_ids)
    next_part_no_by_batch = next_part_numbers(db, batch_ids)
    unassigned_by_batch = list_unassigned_free_ranges(db, batch_ids)
    result: list[BlankBatchRead] = []
    for batch, counts in items:
        payload = BlankBatchRead.model_validate(batch)
        payload.free_count = counts.get("free", 0)
        payload.issued_count = counts.get("issued", 0)
        payload.spoiled_count = counts.get("spoiled", 0)
        payload.cancelled_count = counts.get("cancelled", 0)
        payload.is_paper_certificate = is_paper_certificate_series(batch.series, batch.comment)
        payload.parts = [BlankBatchPartRead(**part) for part in parts_by_batch.get(batch.id, [])]
        payload.next_part_no = next_part_no_by_batch.get(batch.id, 1)
        payload.unassigned_ranges = [
            BlankUnassignedRangeRead(**item) for item in unassigned_by_batch.get(batch.id, [])
        ]
        payload.unassigned_free_count = sum(item.free_count for item in payload.unassigned_ranges)
        result.append(payload)
    return result


@router.post("/batches", response_model=BlankBatchRead, status_code=status.HTTP_201_CREATED)
def create_batch_endpoint(
    payload: BlankBatchCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> BlankBatchRead:
    _check_center_access(current_user, payload.center_id)
    try:
        batch = create_batch(
            db,
            blank_type=payload.blank_type,
            series=payload.series,
            number_from_input=payload.number_from,
            number_to_input=payload.number_to,
            received_at=payload.received_at,
            comment=payload.comment,
            center_id=payload.center_id,
            user_id=current_user.id,
        )
    except BlankRangeOverlapError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except BlankRangeInvalidError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except BlankServiceError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    db.commit()
    db.refresh(batch)
    response = BlankBatchRead.model_validate(batch)
    response.free_count = batch.quantity
    return response


@router.post("/batches/{batch_id}/parts", response_model=list[BlankBatchPartRead], status_code=status.HTTP_201_CREATED)
def split_batch_endpoint(
    batch_id: int,
    payload: BlankBatchPartSplitRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[BlankBatchPartRead]:
    """Делает пачки из номеров партии: каждый оператор берёт свою.

    Номера, не вошедшие в пачки, остаются свободными без пачки; из них можно
    сделать пачки позже. Пачка, задевающая номера другой пачки, — 409.
    """

    batch = db.get(BlankBatch, batch_id)
    if batch is not None:
        _check_center_access(current_user, batch.center_id)
    try:
        split_batch_into_parts(
            db,
            batch_id=batch_id,
            pack_size=payload.pack_size,
            ranges=[(part.number_from, part.number_to) for part in payload.parts] if payload.parts is not None else None,
            names=[part.name for part in payload.parts] if payload.parts is not None else None,
            user_id=current_user.id,
        )
    except BlankPartsExistError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except (BlankRangeInvalidError, BlankPartNameInvalidError) as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except BlankServiceError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    db.commit()
    parts = list_batch_parts_with_counts(db, [batch_id]).get(batch_id, [])
    return [BlankBatchPartRead(**part) for part in parts]


@router.patch("/batches/{batch_id}/parts/{part_id}", response_model=BlankBatchPartRead)
def rename_batch_part_endpoint(
    batch_id: int,
    part_id: int,
    payload: BlankBatchPartNameUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> BlankBatchPartRead:
    """Присваивает пачке название, меняет его или убирает (пустое название)."""

    try:
        part, batch = get_batch_part(db, part_id)
    except BlankPartNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    if part.batch_id != batch_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Пачка не найдена. Обновите страницу")
    _check_center_access(current_user, batch.center_id)
    try:
        rename_batch_part(db, part_id=part_id, name=payload.name, user_id=current_user.id)
    except BlankPartNameInvalidError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    db.commit()
    parts = list_batch_parts_with_counts(db, [batch_id]).get(batch_id, [])
    return next(BlankBatchPartRead(**item) for item in parts if item["id"] == part_id)


@router.delete("/batches/{batch_id}/parts/{part_id}", response_model=BlankBatchPartDeleteResult)
def delete_batch_part_endpoint(
    batch_id: int,
    part_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> BlankBatchPartDeleteResult:
    """Удаляет пачку: её номера возвращаются в «Без пачки», выданные и история не меняются.

    Удалить пачку может тот, кто её создаёт: сотрудник своего медцентра и админ.
    """

    try:
        part, batch = get_batch_part(db, part_id)
    except BlankPartNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    if part.batch_id != batch_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Пачка не найдена. Обновите страницу")
    _check_center_access(current_user, batch.center_id)
    try:
        result = delete_batch_part(db, part_id=part_id, user_id=current_user.id)
    except BlankPartNotFoundError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    db.commit()
    return BlankBatchPartDeleteResult(**result)


@router.get("/forms", response_model=list[BlankFormRead])
def get_forms(
    blank_type: str | None = Query(default=None),
    batch_id: int | None = Query(default=None),
    blank_status: str | None = Query(default=None, alias="status"),
    center_id: int | None = Query(default=None),
    search: str | None = Query(default=None),
    limit: int = Query(default=200, ge=1, le=1000),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[BlankFormRead]:
    _check_center_access(current_user, center_id)
    items = list_forms(
        db,
        blank_type=blank_type,
        batch_id=batch_id,
        status=blank_status,
        center_id=center_id,
        search=search,
        limit=limit,
    )
    return [BlankFormRead.model_validate(enrich_form_for_read(db, item)) for item in items]


@router.get("/forms/page", response_model=BlankFormsPageRead)
def get_forms_page(
    blank_type: str | None = Query(default=None),
    batch_id: int | None = None,
    blank_status: str | None = Query(default=None, alias="status"),
    center_id: int | None = Query(default=None),
    search: str | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> BlankFormsPageRead:
    _check_center_access(current_user, center_id)
    items, total = list_forms_page(
        db,
        blank_type=blank_type,
        batch_id=batch_id,
        status=blank_status,
        center_id=center_id,
        search=search,
        limit=limit,
        offset=offset,
    )
    return BlankFormsPageRead(
        items=[BlankFormRead.model_validate(enrich_form_for_read(db, item)) for item in items],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.get("/forms/next", response_model=BlankFormRead)
def get_next_form(
    blank_type: str = Query(...),
    center_id: int | None = Query(default=None),
    series: str | None = Query(default=None),
    auto_create: bool = Query(default=False),
    strict_only: bool = Query(default=False),
    batch_part_id: int | None = Query(default=None),
    outside_parts: bool = Query(default=False),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> BlankFormRead:
    blank_type = resolve_blank_type_for_series(blank_type, series)
    _check_center_access(current_user, center_id)
    _check_part_choice(batch_part_id, outside_parts)
    if auto_create and (strict_only or batch_part_id is not None or outside_parts):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Для строгого бланка автонумерация не применяется: номер берётся из заведённой партии",
        )
    if auto_create:
        try:
            form = create_auto_number_form(
                db,
                blank_type=blank_type,
                center_id=center_id,
                series=series or "",
                user_id=current_user.id,
            )
        except BlankRangeInvalidError as exc:
            db.rollback()
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
        except BlankRangeOverlapError as exc:
            db.rollback()
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
        except BlankServiceError as exc:
            db.rollback()
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
        db.commit()
        db.refresh(form)
        return BlankFormRead.model_validate(enrich_form_for_read(db, form))

    try:
        form = get_next_free_form(
            db,
            blank_type=blank_type,
            center_id=center_id,
            series=series,
            strict_only=strict_only,
            batch_part_id=batch_part_id,
            outside_parts=outside_parts,
        )
    except BlankPartGoneError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    if form is None:
        if outside_parts:
            detail = "Свободных номеров без пачки не осталось. Выберите свою пачку"
        elif batch_part_id is not None:
            detail = "В этой пачке свободных бланков не осталось. Выберите другую пачку"
        else:
            detail = "Свободные бланки не найдены. Заведите диапазон номеров в разделе «Бланки»"
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=detail)
    return BlankFormRead.model_validate(enrich_form_for_read(db, form))


@router.get("/forms/exact", response_model=BlankFormRead)
def get_exact_form(
    blank_type: str = Query(...),
    center_id: int | None = Query(default=None),
    series: str = Query(...),
    number: str = Query(...),
    strict_only: bool = Query(default=False),
    batch_part_id: int | None = Query(default=None),
    outside_parts: bool = Query(default=False),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> BlankFormRead:
    blank_type = resolve_blank_type_for_series(blank_type, series)
    _check_center_access(current_user, center_id)
    _check_part_choice(batch_part_id, outside_parts)
    try:
        form = get_form_by_printed_number(
            db,
            blank_type=blank_type,
            center_id=center_id,
            series=series,
            number_input=number,
            strict_only=strict_only,
            batch_part_id=batch_part_id,
            outside_parts=outside_parts,
        )
    except BlankRangeInvalidError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except BlankPartGoneError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    if form is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Бланк с указанными серией и номером не найден",
        )
    return BlankFormRead.model_validate(enrich_form_for_read(db, form))


@router.get("/forms/duplicate-original", response_model=BlankFormRead)
def get_duplicate_original_form(
    blank_type: str = Query(...),
    encounter_id: int = Query(...),
    center_id: int | None = Query(default=None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> BlankFormRead:
    """Первоначальный бланк обращения: дубликат утраченной справки ссылается на него.

    center_id — медцентр окна печати; бланки обращения выдаёт только его медцентр.
    """

    encounter = db.get(Encounter, encounter_id)
    if encounter is None or encounter.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Обращение не найдено")
    _check_center_access(current_user, encounter.center_id)
    if center_id is not None and center_id != encounter.center_id:
        _check_center_access(current_user, center_id)
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Обращение оформлено в другом медцентре")
    form = find_duplicate_original(
        db,
        blank_type=blank_type,
        client_id=encounter.client_id,
        encounter_id=encounter.id,
    )
    if form is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="В этом обращении справка ещё не выдана: дубликат печатают в обращении, где выдан бланк",
        )
    return BlankFormRead.model_validate(enrich_form_for_read(db, form))


@router.post("/forms/{form_id}/manual-pick", response_model=BlankFormRead)
def manual_pick_endpoint(
    form_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> BlankFormRead:
    """Фиксирует выбор номера, вписанного вручную, в истории."""

    candidate = db.get(BlankForm, form_id)
    if candidate is not None:
        _check_center_access(current_user, candidate.center_id)
    try:
        form = manual_pick_form(db, form_id=form_id, user_id=current_user.id)
    except BlankNotFreeError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except BlankServiceError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    db.commit()
    db.refresh(form)
    return BlankFormRead.model_validate(enrich_form_for_read(db, form))


@router.post("/forms/{form_id}/spoil", response_model=BlankFormRead)
def spoil_form_endpoint(
    form_id: int,
    payload: BlankFormSpoilRequest | None = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> BlankFormRead:
    candidate = db.get(BlankForm, form_id)
    if candidate is not None:
        _check_center_access(current_user, candidate.center_id)
    reason = payload.reason if payload is not None else None
    try:
        form = spoil_form(db, form_id=form_id, reason=reason, user_id=current_user.id)
    except BlankServiceError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    db.commit()
    db.refresh(form)
    return BlankFormRead.model_validate(enrich_form_for_read(db, form))


@router.post("/forms/{form_id}/release", response_model=BlankFormRead)
def release_form_endpoint(
    form_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> BlankFormRead:
    candidate = db.get(BlankForm, form_id)
    if candidate is not None:
        _check_center_access(current_user, candidate.center_id)
    try:
        form = release_form(db, form_id=form_id, user_id=current_user.id)
    except BlankServiceError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    db.commit()
    db.refresh(form)
    return BlankFormRead.model_validate(enrich_form_for_read(db, form))


def require_blank_clear_access(current_user: User = Depends(get_current_user)) -> User:
    role_code = current_user.role.code if current_user.role is not None else ""
    if role_code not in BLANK_CLEAR_ROLE_CODES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Очищать бланки может только админ",
        )
    return current_user


@router.post("/clear", response_model=BlankClearResult)
def clear_blanks_endpoint(
    payload: BlankClearRequest,
    current_user: User = Depends(require_blank_clear_access),
    db: Session = Depends(get_db),
) -> BlankClearResult:
    if db.get(Center, payload.center_id) is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Медцентр не найден")
    result = clear_center_blanks(db, center_id=payload.center_id, user_id=current_user.id)
    db.commit()
    return BlankClearResult(center_id=payload.center_id, **result)


@router.post("/clear-free", response_model=BlankClearResult)
def clear_free_blanks_endpoint(
    payload: BlankClearRequest,
    current_user: User = Depends(require_blank_clear_access),
    db: Session = Depends(get_db),
) -> BlankClearResult:
    """Удаляет только свободные номера медцентра; выданные и их история остаются."""

    if db.get(Center, payload.center_id) is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Медцентр не найден")
    result = clear_free_center_blanks(db, center_id=payload.center_id, user_id=current_user.id)
    db.commit()
    return BlankClearResult(center_id=payload.center_id, **result)


def _clear_range_for_center(
    db: Session,
    *,
    center_id: int,
    blank_type: str | None,
    series: str | None,
    number_from: str | int | None,
    number_to: str | int | None,
) -> BlankClearRange:
    if db.get(Center, center_id) is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Медцентр не найден")
    try:
        return resolve_clear_range(
            db,
            center_id=center_id,
            blank_type=blank_type,
            series=series,
            number_from=number_from,
            number_to=number_to,
        )
    except BlankServiceError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc


@router.post("/clear-range", response_model=BlankClearResult)
def clear_range_endpoint(
    payload: BlankClearRangeRequest,
    current_user: User = Depends(require_blank_clear_access),
    db: Session = Depends(get_db),
) -> BlankClearResult:
    """Удаляет один номер или диапазон номеров медцентра; only_free — только свободные."""

    clear_range = _clear_range_for_center(
        db,
        center_id=payload.center_id,
        blank_type=payload.blank_type,
        series=payload.series,
        number_from=payload.number_from,
        number_to=payload.number_to,
    )
    result = clear_center_blank_range(
        db,
        center_id=payload.center_id,
        clear_range=clear_range,
        only_free=payload.only_free,
        user_id=current_user.id,
    )
    db.commit()
    return BlankClearResult(center_id=payload.center_id, **result)


@router.post("/clear/preview", response_model=BlankClearPreview)
def clear_preview_endpoint(
    payload: BlankClearPreviewRequest,
    _current_user: User = Depends(require_blank_clear_access),
    db: Session = Depends(get_db),
) -> BlankClearPreview:
    """Сколько номеров и в каких статусах попадёт под очистку; ничего не удаляет."""

    if not payload.selects_numbers():
        if db.get(Center, payload.center_id) is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Медцентр не найден")
        clear_range = None
    else:
        clear_range = _clear_range_for_center(
            db,
            center_id=payload.center_id,
            blank_type=payload.blank_type,
            series=payload.series,
            number_from=payload.number_from,
            number_to=payload.number_to,
        )
    return BlankClearPreview(
        center_id=payload.center_id,
        **preview_center_blanks_clear(db, center_id=payload.center_id, clear_range=clear_range),
    )


@router.get("/stats", response_model=BlankStatsResponse)
def get_stats(
    center_id: int | None = Query(default=None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> BlankStatsResponse:
    _check_center_access(current_user, center_id)
    return BlankStatsResponse(
        items=[BlankStatsItem(**row) for row in compute_stats(db, center_id=center_id)]
    )
