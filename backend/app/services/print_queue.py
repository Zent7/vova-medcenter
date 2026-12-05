"""Очередь тихой печати.

Сотрудник ставит готовый документ в очередь агента своего компьютера: агента выбирают один
раз на каждом ПК в программе («Печать на этом ПК»). Печатный агент на рабочем месте сам
опрашивает сервер, забирает задание, скачивает файл, печатает его и сообщает результат. Агенту
нужен только исходящий доступ к серверу, поэтому браузер никогда не обращается к localhost.

Документ не должен выйти дважды или позже, на бланке другого клиента. Поэтому:
- задание получает только агент компьютера, на котором нажали «Печать», а не любой агент центра;
- задание, которое агент не взял за QUEUE_TIMEOUT, или файл которого не скачал за FILE_TIMEOUT
  после взятия, снимается: программа к этому времени уже открыла документ для ручной печати;
- файл агенту отдается по ссылке, привязанной к заданию, и только пока задание взято и не снято
  (begin_job_printing). Отмененное или просроченное задание не напечатает даже старый агент,
  который сам ничего не проверяет. Скачанный файл ушел на принтер: такое задание отменить нельзя;
- задание не переотправляется само: если агент пропал после скачивания, задание помечается
  ошибкой, а сотрудник проверяет принтер;
- пока агент не подтвердил документ, который скачал больше PRINTING_STUCK_AFTER назад, новое
  задание ему не ставится: оно вышло бы следом за зависшим, на бланке для следующей печати.
"""

from datetime import datetime, timedelta, timezone
import hashlib
import secrets

from sqlalchemy import or_, select, update
from sqlalchemy.orm import Session

from app.models.encounter import Encounter
from app.models.generated_document import GeneratedDocument
from app.models.print_queue import (
    PRINT_JOB_CANCELLED,
    PRINT_JOB_CLAIMED,
    PRINT_JOB_DONE,
    PRINT_JOB_FAILED,
    PRINT_JOB_PRINTING,
    PRINT_JOB_QUEUED,
    PrintAgent,
    PrintJob,
)

# Агент считается в сети, если опрашивал сервер не позже этого срока.
AGENT_ONLINE_WINDOW = timedelta(seconds=60)
# Задание, которое агент не взял за этот срок, уже не печатается. Свободный агент берет задание
# за пару секунд: дольше оно ждет, только если агент завис или занят.
QUEUE_TIMEOUT = timedelta(seconds=90)
# Взятое задание, файл которого агент не скачал за этот срок, тоже не печатается.
# QUEUE_TIMEOUT + FILE_TIMEOUT — сколько программа ждет агента (SILENT_PRINT_WAIT_MS в app.js):
# когда она сдается и открывает документ вручную, нескачанный файл агенту уже не отдается.
FILE_TIMEOUT = timedelta(seconds=30)
# Задание, файл которого агент скачал, но результат не прислал, через это время помечается ошибкой.
CLAIM_TIMEOUT = timedelta(minutes=5)
# Документ печатается за 10–20 секунд. Если агент не подтвердил его за минуту, Word или принтер
# завис, и новые задания этому агенту не ставятся, пока он не ответит или не пройдет CLAIM_TIMEOUT.
PRINTING_STUCK_AFTER = timedelta(seconds=60)
MAX_COPIES = 20
MAX_ERROR_LENGTH = 500
_CLAIM_ATTEMPTS = 5

QUEUE_TIMEOUT_ERROR = f"Агент не взял задание за {int(QUEUE_TIMEOUT.total_seconds())} секунд"
FILE_TIMEOUT_ERROR = "Агент не скачал файл документа вовремя"
NO_RESULT_ERROR = "Агент не сообщил результат печати: проверьте принтер"


class PrintQueueError(Exception):
    def __init__(self, status_code: int, detail: str) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def as_utc(value: datetime) -> datetime:
    # SQLite отдает даты без часового пояса, но пишем мы всегда в UTC.
    return value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)


def hash_agent_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def create_agent(db: Session, *, name: str, center_id: int | None, printer_name: str | None) -> tuple[PrintAgent, str]:
    """Заводит агент и возвращает его токен. Токен показывается один раз, в базе только хеш."""
    token = secrets.token_urlsafe(32)
    agent = PrintAgent(
        name=name.strip(),
        center_id=center_id,
        printer_name=(printer_name or "").strip() or None,
        token_hash=hash_agent_token(token),
        created_at=utc_now(),
    )
    db.add(agent)
    db.commit()
    db.refresh(agent)
    return agent, token


def revoke_agent(db: Session, agent_id: int) -> PrintAgent:
    agent = db.get(PrintAgent, agent_id)
    if agent is None:
        raise PrintQueueError(404, "Печатный агент не найден")
    if agent.revoked_at is None:
        agent.revoked_at = utc_now()
        db.commit()
    return agent


def authenticate_agent(db: Session, token: str | None) -> PrintAgent:
    if not token:
        raise PrintQueueError(401, "Нет токена печатного агента")
    agent = db.execute(
        select(PrintAgent).where(
            PrintAgent.token_hash == hash_agent_token(token),
            PrintAgent.revoked_at.is_(None),
        )
    ).scalar_one_or_none()
    if agent is None:
        raise PrintQueueError(401, "Токен печатного агента не подходит или отозван")
    return agent


def agent_is_online(agent: PrintAgent, now: datetime) -> bool:
    return (
        agent.revoked_at is None
        and agent.last_seen_at is not None
        and now - as_utc(agent.last_seen_at) <= AGENT_ONLINE_WINDOW
    )


def touch_agent(db: Session, agent: PrintAgent, now: datetime) -> None:
    agent.last_seen_at = now
    db.commit()


def list_selectable_agents(db: Session, center_ids: list[int] | None) -> list[PrintAgent]:
    """Агенты, из которых сотрудник выбирает агент своего ПК: действующие, его центров и без центра.

    center_ids None — все центры (админ).
    """
    query = select(PrintAgent).where(PrintAgent.revoked_at.is_(None))
    if center_ids is not None:
        query = query.where(or_(PrintAgent.center_id.is_(None), PrintAgent.center_id.in_(center_ids)))
    return list(db.execute(query.order_by(PrintAgent.name, PrintAgent.id)).scalars())


def expire_stale_jobs(db: Session, now: datetime) -> None:
    """Снимает задания, которые уже не должны печататься, и зависшие на агенте.

    Невзятое за QUEUE_TIMEOUT и нескачанное за FILE_TIMEOUT задание не напечатается: файл ему
    больше не отдадут. Скачанное, но без ответа за CLAIM_TIMEOUT могло и напечататься: в ошибке
    так и сказано, чтобы сотрудник проверил принтер.
    """
    db.execute(
        update(PrintJob)
        .where(PrintJob.status == PRINT_JOB_QUEUED, PrintJob.created_at < now - QUEUE_TIMEOUT)
        .values(status=PRINT_JOB_FAILED, error=QUEUE_TIMEOUT_ERROR, finished_at=now)
    )
    db.execute(
        update(PrintJob)
        .where(PrintJob.status == PRINT_JOB_CLAIMED, PrintJob.claimed_at < now - FILE_TIMEOUT)
        .values(status=PRINT_JOB_FAILED, error=FILE_TIMEOUT_ERROR, finished_at=now)
    )
    db.execute(
        update(PrintJob)
        .where(PrintJob.status == PRINT_JOB_PRINTING, PrintJob.claimed_at < now - CLAIM_TIMEOUT)
        .values(status=PRINT_JOB_FAILED, error=NO_RESULT_ERROR, finished_at=now)
    )
    db.commit()


def find_printable_document(db: Session, file_name: str) -> GeneratedDocument | None:
    return db.execute(
        select(GeneratedDocument)
        .where(
            GeneratedDocument.file_name == file_name,
            GeneratedDocument.cancelled_at.is_(None),
            GeneratedDocument.file_deleted_at.is_(None),
        )
        .order_by(GeneratedDocument.id.desc())
        .limit(1)
    ).scalar_one_or_none()


def document_center_id(db: Session, document: GeneratedDocument) -> int | None:
    if document.encounter_id is None:
        return None
    encounter = db.get(Encounter, document.encounter_id)
    return encounter.center_id if encounter is not None else None


def create_job(
    db: Session,
    *,
    document: GeneratedDocument,
    center_id: int | None,
    copies: int,
    user_id: int | None,
    agent_id: int | None,
    now: datetime,
) -> PrintJob:
    """Ставит документ в очередь агента этого компьютера.

    Без выбранного агента, с чужим, отозванным, не отвечающим или зависшим на прошлом документе
    агентом задание не создается (409): программа откроет документ для ручной печати и скажет почему.
    """
    if not 1 <= copies <= MAX_COPIES:
        raise PrintQueueError(422, f"Количество копий от 1 до {MAX_COPIES}")
    if agent_id is None:
        raise PrintQueueError(409, "На этом компьютере не выбран печатный агент")
    agent = db.get(PrintAgent, agent_id)
    if agent is None or agent.revoked_at is not None:
        raise PrintQueueError(409, "Печатный агент этого компьютера удален или отозван, выберите другой")
    if agent.center_id is not None and center_id is not None and agent.center_id != center_id:
        raise PrintQueueError(409, "Печатный агент этого компьютера печатает документы другого медцентра")
    expire_stale_jobs(db, now)
    if not agent_is_online(agent, now):
        raise PrintQueueError(409, "Печатный агент этого компьютера не в сети")
    stuck_file_name = db.execute(
        select(PrintJob.file_name)
        .where(
            PrintJob.agent_id == agent.id,
            PrintJob.status == PRINT_JOB_PRINTING,
            PrintJob.claimed_at < now - PRINTING_STUCK_AFTER,
        )
        .order_by(PrintJob.id)
        .limit(1)
    ).scalar_one_or_none()
    if stuck_file_name is not None:
        raise PrintQueueError(
            409,
            f"Печатный агент этого компьютера не подтвердил печать документа «{stuck_file_name}»: "
            "проверьте принтер и очередь печати Windows",
        )
    job = PrintJob(
        generated_document_id=document.id,
        file_name=document.file_name,
        center_id=center_id,
        copies=copies,
        status=PRINT_JOB_QUEUED,
        requested_by_user_id=user_id,
        agent_id=agent.id,
        created_at=now,
    )
    db.add(job)
    db.commit()
    db.refresh(job)
    return job


def claim_next_job(db: Session, agent: PrintAgent, now: datetime) -> PrintJob | None:
    """Отдает агенту самое раннее свежее задание его компьютера. Двойная выдача исключена условным UPDATE."""
    touch_agent(db, agent, now)
    expire_stale_jobs(db, now)
    conditions = [
        PrintJob.status == PRINT_JOB_QUEUED,
        PrintJob.agent_id == agent.id,
        PrintJob.created_at >= now - QUEUE_TIMEOUT,
    ]
    for _ in range(_CLAIM_ATTEMPTS):
        job_id = db.execute(select(PrintJob.id).where(*conditions).order_by(PrintJob.id).limit(1)).scalar_one_or_none()
        if job_id is None:
            return None
        claimed = db.execute(
            update(PrintJob)
            .where(PrintJob.id == job_id, PrintJob.status == PRINT_JOB_QUEUED)
            .values(status=PRINT_JOB_CLAIMED, claimed_at=now)
        ).rowcount
        if claimed == 1:
            db.commit()
            return db.get(PrintJob, job_id)
        db.rollback()
    return None


def begin_job_printing(db: Session, job_id: int, now: datetime) -> None:
    """Агент скачивает файл задания: с этой минуты документ уходит на принтер.

    Файл отдается один раз и только взятому, не снятому и свежему заданию. Отмененное,
    просроченное или уже скачанное задание получает 410, и агент, даже старый, его не печатает.
    """
    expire_stale_jobs(db, now)
    started = db.execute(
        update(PrintJob)
        .where(
            PrintJob.id == job_id,
            PrintJob.status == PRINT_JOB_CLAIMED,
            PrintJob.claimed_at >= now - FILE_TIMEOUT,
        )
        .values(status=PRINT_JOB_PRINTING)
    ).rowcount
    db.commit()
    if started != 1:
        raise PrintQueueError(410, "Задание печати отменено или устарело: файл не выдан")


def fail_claimed_job(db: Session, job: PrintJob, error: str, now: datetime) -> None:
    job.status = PRINT_JOB_FAILED
    job.error = error[:MAX_ERROR_LENGTH]
    job.finished_at = now
    db.commit()


def report_job_result(
    db: Session,
    agent: PrintAgent,
    job_id: int,
    *,
    ok: bool,
    error: str | None,
    now: datetime,
) -> PrintJob:
    job = db.get(PrintJob, job_id)
    if job is None or job.agent_id != agent.id:
        raise PrintQueueError(404, "Задание печати не найдено")
    touch_agent(db, agent, now)
    if job.status in (PRINT_JOB_DONE, PRINT_JOB_FAILED, PRINT_JOB_CANCELLED):
        # Повторный отчет того же агента (например, после обрыва сети) и отчет о снятом задании,
        # файл которого агенту не отдали, ничего не меняют.
        return job
    if job.status not in (PRINT_JOB_CLAIMED, PRINT_JOB_PRINTING):
        raise PrintQueueError(409, "Задание уже не в работе")
    job.status = PRINT_JOB_DONE if ok else PRINT_JOB_FAILED
    job.error = None if ok else ((error or "").strip()[:MAX_ERROR_LENGTH] or "Печать не удалась")
    job.finished_at = now
    db.commit()
    return job


def get_job(db: Session, job_id: int, now: datetime) -> PrintJob | None:
    expire_stale_jobs(db, now)
    return db.get(PrintJob, job_id)


def cancel_job(db: Session, job: PrintJob, now: datetime) -> PrintJob:
    """Снимает задание, пока агент не скачал его файл: после этого агент файл уже не получит.

    Завершенное задание возвращается как есть: по его статусу программа решает, что делать.
    Задание, файл которого агент уже скачал, отменить нельзя (409): документ ушел на принтер.
    """
    if job.status in (PRINT_JOB_CANCELLED, PRINT_JOB_DONE, PRINT_JOB_FAILED):
        return job
    cancelled = db.execute(
        update(PrintJob)
        .where(PrintJob.id == job.id, PrintJob.status.in_((PRINT_JOB_QUEUED, PRINT_JOB_CLAIMED)))
        .values(status=PRINT_JOB_CANCELLED, finished_at=now)
    ).rowcount
    db.commit()
    db.refresh(job)
    if cancelled != 1 and job.status not in (PRINT_JOB_CANCELLED, PRINT_JOB_DONE, PRINT_JOB_FAILED):
        raise PrintQueueError(409, "Агент уже получил файл: документ ушел на принтер, отменить нельзя")
    return job
