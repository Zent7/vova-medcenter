from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.v1.routes.auth import require_admin
from app.db.session import get_db
from app.models.center import Center
from app.models.print_queue import PrintAgent
from app.schemas.print_agent import PrintAgentCreate, PrintAgentCreated, PrintAgentRead
from app.services.print_queue import PrintQueueError, agent_is_online, create_agent, revoke_agent, utc_now

# Печатные агенты рабочих мест: список, выдача токена и отзыв. Только админ: токен дает доступ к печати.
router = APIRouter(dependencies=[Depends(require_admin)])


def _center_names(db: Session) -> dict[int, str]:
    return {center.id: center.name for center in db.execute(select(Center)).scalars().all()}


def _agent_read(agent: PrintAgent, center_names: dict[int, str], now: datetime) -> PrintAgentRead:
    return PrintAgentRead(
        id=agent.id,
        name=agent.name,
        center_id=agent.center_id,
        center_name=center_names.get(agent.center_id) if agent.center_id is not None else None,
        printer_name=agent.printer_name,
        online=agent_is_online(agent, now),
        last_seen_at=agent.last_seen_at,
        created_at=agent.created_at,
        revoked_at=agent.revoked_at,
    )


@router.get("", response_model=list[PrintAgentRead])
def list_print_agents(db: Session = Depends(get_db)) -> list[PrintAgentRead]:
    now = utc_now()
    center_names = _center_names(db)
    agents = db.execute(select(PrintAgent).order_by(PrintAgent.id)).scalars().all()
    return [_agent_read(agent, center_names, now) for agent in agents]


@router.post("", response_model=PrintAgentCreated, status_code=status.HTTP_201_CREATED)
def create_print_agent(payload: PrintAgentCreate, db: Session = Depends(get_db)) -> PrintAgentCreated:
    center_names = _center_names(db)
    if payload.center_id is not None and payload.center_id not in center_names:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Медцентр не найден")
    try:
        agent, token = create_agent(
            db,
            name=payload.name,
            center_id=payload.center_id,
            printer_name=payload.printer_name,
        )
    except PrintQueueError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
    base = _agent_read(agent, center_names, utc_now())
    return PrintAgentCreated(**base.model_dump(), token=token)


@router.post("/{agent_id}/revoke", response_model=PrintAgentRead)
def revoke_print_agent(agent_id: int, db: Session = Depends(get_db)) -> PrintAgentRead:
    try:
        agent = revoke_agent(db, agent_id)
    except PrintQueueError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
    return _agent_read(agent, _center_names(db), utc_now())
