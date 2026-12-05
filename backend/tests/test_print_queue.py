"""Очередь тихой печати: кто ставит задание, кто его забирает и как он заканчивается.

Проверяем, что: задание ставится только на агент компьютера, где нажали «Печать», и только когда
он в сети; сотрудник другого центра не ставит и не отменяет чужие документы; задание получает
только выбранный агент и ровно один раз; невзятое за 90 секунд задание агенту уже не выдается;
файл отдается по ссылке, привязанной к заданию, один раз и только живому заданию; задание можно
снять, пока агент не скачал файл; повторный отчет ничего не меняет; зависшее задание помечается
ошибкой, а не печатается повторно.

Случай 3 декабря: один бланк прошел через принтер дважды, с документами двух клиентов. Задание
тогда забирал любой агент медцентра, а задание в очереди не устаревало.
"""

from datetime import date, timedelta
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import app.models  # noqa: E402,F401
from app.api.v1.routes import documents  # noqa: E402
from app.api.v1.routes import print_queue as routes  # noqa: E402
from app.core.security import hash_password  # noqa: E402
from app.db.base import Base  # noqa: E402
from app.models.center import Center  # noqa: E402
from app.models.client import Client  # noqa: E402
from app.models.document_template import DocumentTemplate  # noqa: E402
from app.models.encounter import Encounter  # noqa: E402
from app.models.generated_document import GeneratedDocument  # noqa: E402
from app.models.print_queue import (  # noqa: E402
    PRINT_JOB_CANCELLED,
    PRINT_JOB_CLAIMED,
    PRINT_JOB_DONE,
    PRINT_JOB_FAILED,
    PRINT_JOB_PRINTING,
    PRINT_JOB_QUEUED,
    PrintJob,
)
from app.models.user import Role, User  # noqa: E402
from app.schemas.print_queue import AgentResultRequest, PrintJobCreate  # noqa: E402
from app.services import print_queue as service  # noqa: E402


class DummyRequest:
    """Минимальный Request: для выдачи ссылки нужны url_for и заголовок host, для скачивания — method."""

    def __init__(self, host: str = "localhost:8000", method: str = "GET") -> None:
        self.headers = {"host": host}
        self.method = method

    def url_for(self, route_name, **path_params):
        return f"http://localhost:8000/api/v1/documents/print-ticket/{path_params['token']}/{path_params['file_name']}"


def _token_from_url(file_url: str) -> str:
    return file_url.split("/print-ticket/", 1)[1].split("/", 1)[0]


class PrintQueueTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine)
        self.tmp = tempfile.TemporaryDirectory()
        self.file_path = Path(self.tmp.name) / "a.docx"
        self.file_path.write_bytes(b"docx")
        documents._print_tickets.clear()
        documents._print_ticket_jobs.clear()
        with self.Session() as db:
            admin_role = Role(code="admin", name="Администратор")
            employee_role = Role(code="employee", name="Сотрудник")
            db.add_all([admin_role, employee_role])
            db.flush()
            center_a = Center(code="center-a", name="Медцентр 1")
            center_b = Center(code="center-b", name="Медцентр 2")
            db.add_all([center_a, center_b])
            db.flush()
            db.add_all(
                [
                    User(role_id=admin_role.id, login="admin", password_hash=hash_password("x"), full_name="Админ", center_id=center_a.id),
                    User(role_id=employee_role.id, login="op_a", password_hash=hash_password("x"), full_name="Оператор A", center_id=center_a.id),
                    User(role_id=employee_role.id, login="op_b", password_hash=hash_password("x"), full_name="Оператор B", center_id=center_b.id),
                ]
            )
            client = Client(patient_number=1, last_name="Иванов", first_name="Иван", birth_date=date(1990, 1, 1))
            template = DocumentTemplate(code="ref", name="Справка", file_name="ref.docx")
            db.add_all([client, template])
            db.flush()
            encounter_a = Encounter(center_id=center_a.id, client_id=client.id, encounter_date=date(2026, 11, 19), payment_type="cash")
            encounter_b = Encounter(center_id=center_b.id, client_id=client.id, encounter_date=date(2026, 11, 19), payment_type="cash")
            db.add_all([encounter_a, encounter_b])
            db.flush()
            db.add_all(
                [
                    GeneratedDocument(encounter_id=encounter_a.id, client_id=client.id, template_id=template.id, file_name="a.docx", file_path="a.docx"),
                    GeneratedDocument(encounter_id=encounter_a.id, client_id=client.id, template_id=template.id, file_name="a2.docx", file_path="a2.docx"),
                    GeneratedDocument(encounter_id=encounter_b.id, client_id=client.id, template_id=template.id, file_name="b.docx", file_path="b.docx"),
                    GeneratedDocument(encounter_id=None, client_id=client.id, template_id=template.id, file_name="free.docx", file_path="free.docx"),
                ]
            )
            db.commit()
            self.center_a_id = center_a.id
            self.center_b_id = center_b.id

    def tearDown(self):
        Base.metadata.drop_all(self.engine)
        self.engine.dispose()
        self.tmp.cleanup()
        documents._print_tickets.clear()
        documents._print_ticket_jobs.clear()

    def _user(self, db, login: str) -> User:
        return db.execute(select(User).where(User.login == login)).scalar_one()

    def _agent(self, db, center_id, name="ПК 1"):
        agent, token = service.create_agent(db, name=name, center_id=center_id, printer_name="HP LaserJet")
        return agent, token

    def _online_agent(self, db, center_id, name="ПК 1"):
        agent, token = self._agent(db, center_id, name=name)
        self._bring_online(db, agent)
        return agent, token

    def _bring_online(self, db, agent) -> None:
        service.touch_agent(db, agent, service.utc_now())

    def _create_job(self, db, user_login: str, file_name: str, agent_id: int | None):
        user = self._user(db, user_login)
        return routes.create_print_job(PrintJobCreate(file_name=file_name, agent_id=agent_id), db=db, current_user=user)

    def _claim_via_route(self, db, token: str):
        agent = service.authenticate_agent(db, token)
        with patch.object(routes, "_resolve_generated_file", return_value=self.file_path):
            return routes.agent_claim_job(DummyRequest(), agent=agent, db=db)

    def _download(self, db, file_url: str, method: str = "GET"):
        return documents._serve_print_ticket(_token_from_url(file_url), DummyRequest(method=method), db)

    def _age_job(self, job_id: int, *, created_by=None, claimed_by=None) -> None:
        """Сдвигает время задания назад, как будто с создания или взятия прошло столько времени."""
        with self.Session() as db:
            job = db.get(PrintJob, job_id)
            if created_by is not None:
                job.created_at = service.utc_now() - created_by
            if claimed_by is not None:
                job.claimed_at = service.utc_now() - claimed_by
            db.commit()

    # --- постановка в очередь -------------------------------------------------------------

    def test_job_is_queued_for_the_chosen_agent_of_this_computer(self):
        with self.Session() as db:
            agent, _ = self._online_agent(db, self.center_a_id)
            job = self._create_job(db, "op_a", "a.docx", agent.id)
            stored = db.get(PrintJob, job.id)
            self.assertEqual(stored.agent_id, agent.id)
        self.assertEqual(job.status, PRINT_JOB_QUEUED)
        self.assertEqual(job.copies, 1)

    def test_without_chosen_agent_no_job_is_created_and_document_opens_by_hand(self):
        # Так ставила задание программа до выбора агента ПК: задание брал любой агент центра.
        with self.Session() as db:
            self._online_agent(db, self.center_a_id)
            with self.assertRaises(HTTPException) as ctx:
                self._create_job(db, "op_a", "a.docx", None)
            self.assertEqual(ctx.exception.status_code, 409)
            self.assertIn("не выбран печатный агент", ctx.exception.detail)
            self.assertEqual(db.execute(select(PrintJob)).scalars().all(), [])

    def test_offline_agent_means_no_job_and_409(self):
        with self.Session() as db:
            agent, _ = self._agent(db, self.center_a_id)  # агент есть, но ни разу не выходил на связь
            with self.assertRaises(HTTPException) as ctx:
                self._create_job(db, "op_a", "a.docx", agent.id)
            self.assertEqual(ctx.exception.status_code, 409)
            self.assertIn("не в сети", ctx.exception.detail)
            self.assertEqual(db.execute(select(PrintJob)).scalars().all(), [])

    def test_agent_of_other_center_does_not_print_the_document(self):
        with self.Session() as db:
            agent_b, _ = self._online_agent(db, self.center_b_id)
            with self.assertRaises(HTTPException) as ctx:
                self._create_job(db, "admin", "a.docx", agent_b.id)
            self.assertEqual(ctx.exception.status_code, 409)
            self.assertIn("другого медцентра", ctx.exception.detail)

    def test_agent_without_center_prints_any_center(self):
        with self.Session() as db:
            agent, _ = self._online_agent(db, None)
            job = self._create_job(db, "op_b", "b.docx", agent.id)
        self.assertEqual(job.status, PRINT_JOB_QUEUED)

    def test_revoked_or_unknown_agent_is_refused(self):
        with self.Session() as db:
            agent, _ = self._online_agent(db, self.center_a_id)
            service.revoke_agent(db, agent.id)
            for agent_id in (agent.id, 999):
                with self.assertRaises(HTTPException) as ctx:
                    self._create_job(db, "op_a", "a.docx", agent_id)
                self.assertEqual(ctx.exception.status_code, 409)
                self.assertIn("удален или отозван", ctx.exception.detail)

    def test_stale_agent_is_not_online(self):
        with self.Session() as db:
            agent, _ = self._agent(db, self.center_a_id)
            agent.last_seen_at = service.utc_now() - timedelta(minutes=5)
            db.commit()
            self.assertFalse(service.agent_is_online(agent, service.utc_now()))

    def test_employee_cannot_print_document_of_other_center(self):
        with self.Session() as db:
            agent, _ = self._online_agent(db, self.center_a_id)
            with self.assertRaises(HTTPException) as ctx:
                self._create_job(db, "op_b", "a.docx", agent.id)
            self.assertEqual(ctx.exception.status_code, 403)

    def test_admin_can_print_any_center(self):
        with self.Session() as db:
            agent, _ = self._online_agent(db, self.center_a_id)
            job = self._create_job(db, "admin", "a.docx", agent.id)
        self.assertEqual(job.status, PRINT_JOB_QUEUED)

    def test_unknown_or_cancelled_document_is_not_found(self):
        with self.Session() as db:
            agent, _ = self._online_agent(db, self.center_a_id)
            with self.assertRaises(HTTPException) as ctx:
                self._create_job(db, "op_a", "missing.docx", agent.id)
            self.assertEqual(ctx.exception.status_code, 404)

    # --- список агентов для выбора «Печать на этом ПК» ---------------------------------------

    def test_employee_chooses_among_agents_of_own_centers_and_agents_without_center(self):
        with self.Session() as db:
            agent_a, _ = self._online_agent(db, self.center_a_id, name="Регистратура")
            self._agent(db, self.center_b_id, name="Медилэнд")
            agent_all, _ = self._agent(db, None, name="Общий")
            revoked, _ = self._agent(db, self.center_a_id, name="Старый ПК")
            service.revoke_agent(db, revoked.id)
            listed = routes.list_print_target_agents(db=db, current_user=self._user(db, "op_a"))
            by_id = {item.id: item for item in listed}
            self.assertEqual(set(by_id), {agent_a.id, agent_all.id})
            self.assertTrue(by_id[agent_a.id].online)
            self.assertEqual(by_id[agent_a.id].center_name, "Медцентр 1")
            self.assertEqual(by_id[agent_a.id].printer_name, "HP LaserJet")
            self.assertFalse(by_id[agent_all.id].online)
            self.assertIsNone(by_id[agent_all.id].center_name)
            self.assertFalse(hasattr(by_id[agent_a.id], "token"))
            admin_listed = routes.list_print_target_agents(db=db, current_user=self._user(db, "admin"))
            self.assertEqual(len(admin_listed), 3)

    # --- агенты и выдача заданий ------------------------------------------------------------

    def test_token_is_checked_by_hash_and_revocation_blocks_it(self):
        with self.Session() as db:
            agent, token = self._agent(db, self.center_a_id)
            self.assertEqual(service.authenticate_agent(db, token).id, agent.id)
            with self.assertRaises(service.PrintQueueError) as ctx:
                service.authenticate_agent(db, "не-тот-токен")
            self.assertEqual(ctx.exception.status_code, 401)
            with self.assertRaises(HTTPException) as route_ctx:
                routes.get_print_agent(x_print_agent_token=None, db=db)
            self.assertEqual(route_ctx.exception.status_code, 401)
            service.revoke_agent(db, agent.id)
            with self.assertRaises(service.PrintQueueError):
                service.authenticate_agent(db, token)

    def test_token_is_stored_only_as_hash(self):
        with self.Session() as db:
            agent, token = self._agent(db, self.center_a_id)
            self.assertNotEqual(agent.token_hash, token)
            self.assertEqual(agent.token_hash, service.hash_agent_token(token))

    def test_job_goes_only_to_the_agent_of_the_computer_where_print_was_pressed(self):
        # Два ПК с агентами в одном центре: документ каждого оператора выходит на его принтере.
        with self.Session() as db:
            agent_1, token_1 = self._online_agent(db, self.center_a_id, name="ПК 1")
            agent_2, token_2 = self._online_agent(db, self.center_a_id, name="ПК 2")
            first_id = self._create_job(db, "op_a", "a.docx", agent_1.id).id
            second_id = self._create_job(db, "admin", "a2.docx", agent_2.id).id
        with self.Session() as db:
            agent = service.authenticate_agent(db, token_2)
            taken = service.claim_next_job(db, agent, service.utc_now())
            self.assertEqual(taken.id, second_id)
            self.assertEqual(taken.status, PRINT_JOB_CLAIMED)
            self.assertIsNone(service.claim_next_job(db, agent, service.utc_now()))
        with self.Session() as db:
            agent = service.authenticate_agent(db, token_1)
            taken = service.claim_next_job(db, agent, service.utc_now())
            self.assertEqual(taken.id, first_id)
            self.assertIsNone(service.claim_next_job(db, agent, service.utc_now()))

    def test_job_not_taken_within_90_seconds_is_never_given_out(self):
        # Задание, которое не взяли вовремя (агент завис, отмена не дошла), не печатается позже
        # на бланке, который к тому времени лежит в принтере для другого клиента.
        with self.Session() as db:
            agent, token = self._online_agent(db, self.center_a_id)
            job_id = self._create_job(db, "op_a", "a.docx", agent.id).id
        self._age_job(job_id, created_by=service.QUEUE_TIMEOUT + timedelta(seconds=1))
        with self.Session() as db:
            agent = service.authenticate_agent(db, token)
            self.assertIsNone(service.claim_next_job(db, agent, service.utc_now()))
            expired = db.get(PrintJob, job_id)
            self.assertEqual(expired.status, PRINT_JOB_FAILED)
            self.assertEqual(expired.error, service.QUEUE_TIMEOUT_ERROR)
            self.assertIn("90 секунд", expired.error)

    def test_program_sees_the_expired_job_as_failed(self):
        with self.Session() as db:
            agent, _ = self._online_agent(db, self.center_a_id)
            job_id = self._create_job(db, "op_a", "a.docx", agent.id).id
        self._age_job(job_id, created_by=service.QUEUE_TIMEOUT + timedelta(seconds=1))
        with self.Session() as db:
            seen = routes.get_print_job(job_id, db=db, current_user=self._user(db, "op_a"))
            self.assertEqual(seen.status, PRINT_JOB_FAILED)
            self.assertEqual(seen.error, service.QUEUE_TIMEOUT_ERROR)

    def test_claim_route_returns_job_bound_file_url_and_agent_printer(self):
        with self.Session() as db:
            agent, token = self._online_agent(db, self.center_a_id)
            job_id = self._create_job(db, "op_a", "a.docx", agent.id).id
        with self.Session() as db:
            response = self._claim_via_route(db, token)
        self.assertIsNotNone(response.job)
        self.assertEqual(response.job.file_name, "a.docx")
        self.assertEqual(response.job.printer_name, "HP LaserJet")
        # Путь прежний: старый агент скачивает только по /api/v1/documents/print-ticket/.
        self.assertIn("/api/v1/documents/print-ticket/", response.job.file_url)
        self.assertEqual(documents._print_ticket_jobs[_token_from_url(response.job.file_url)], job_id)

    def test_file_is_given_once_and_moves_the_job_to_printing(self):
        with self.Session() as db:
            agent, token = self._online_agent(db, self.center_a_id)
            job_id = self._create_job(db, "op_a", "a.docx", agent.id).id
        with self.Session() as db:
            file_url = self._claim_via_route(db, token).job.file_url
            # Проверка ссылки (HEAD) задание не трогает.
            self.assertEqual(self._download(db, file_url, method="HEAD").status_code, 200)
            self.assertEqual(db.get(PrintJob, job_id).status, PRINT_JOB_CLAIMED)
            response = self._download(db, file_url)
            self.assertEqual(Path(response.path), self.file_path)
            db.expire_all()
            self.assertEqual(db.get(PrintJob, job_id).status, PRINT_JOB_PRINTING)
            # Второй раз файл не отдается: документ не напечатается дважды.
            with self.assertRaises(HTTPException) as ctx:
                self._download(db, file_url)
            self.assertEqual(ctx.exception.status_code, 410)

    def test_cancelled_job_file_is_refused_even_to_an_old_agent(self):
        # Программа сдалась и открыла документ вручную, а агент взял задание в последний момент:
        # файл ему не отдается, отчет об ошибке ничего не ломает, задание остается снятым.
        with self.Session() as db:
            agent, token = self._online_agent(db, self.center_a_id)
            job_id = self._create_job(db, "op_a", "a.docx", agent.id).id
        with self.Session() as db:
            file_url = self._claim_via_route(db, token).job.file_url
        with self.Session() as db:
            cancelled = routes.cancel_print_job(job_id, db=db, current_user=self._user(db, "op_a"))
            self.assertEqual(cancelled.status, PRINT_JOB_CANCELLED)
        with self.Session() as db:
            with self.assertRaises(HTTPException) as ctx:
                self._download(db, file_url)
            self.assertEqual(ctx.exception.status_code, 410)
            agent = service.authenticate_agent(db, token)
            report = routes.agent_report_result(job_id, AgentResultRequest(ok=False, error="HTTP Error 410: Gone"), agent=agent, db=db)
            self.assertEqual(report.status, PRINT_JOB_CANCELLED)

    def test_file_not_downloaded_in_time_is_refused(self):
        with self.Session() as db:
            agent, token = self._online_agent(db, self.center_a_id)
            job_id = self._create_job(db, "op_a", "a.docx", agent.id).id
        with self.Session() as db:
            file_url = self._claim_via_route(db, token).job.file_url
        self._age_job(job_id, claimed_by=service.FILE_TIMEOUT + timedelta(seconds=1))
        with self.Session() as db:
            with self.assertRaises(HTTPException) as ctx:
                self._download(db, file_url)
            self.assertEqual(ctx.exception.status_code, 410)
            expired = db.get(PrintJob, job_id)
            self.assertEqual(expired.status, PRINT_JOB_FAILED)
            self.assertEqual(expired.error, service.FILE_TIMEOUT_ERROR)

    def test_browser_print_ticket_is_not_tied_to_a_job(self):
        with self.Session() as db:
            ticket = documents.issue_print_ticket(self.file_path, DummyRequest())
            token = _token_from_url(ticket.file_url)
            self.assertNotIn(token, documents._print_ticket_jobs)
            for _ in range(2):
                self.assertEqual(Path(self._download(db, ticket.file_url).path), self.file_path)

    def test_missing_file_fails_the_job_instead_of_stalling_the_queue(self):
        with self.Session() as db:
            agent, token = self._online_agent(db, self.center_a_id)
            job_id = self._create_job(db, "op_a", "a.docx", agent.id).id
        with self.Session() as db:
            agent = service.authenticate_agent(db, token)
            with patch.object(routes, "_resolve_generated_file", return_value=None):
                response = routes.agent_claim_job(DummyRequest(), agent=agent, db=db)
            self.assertIsNone(response.job)
            failed = db.get(PrintJob, job_id)
            self.assertEqual(failed.status, PRINT_JOB_FAILED)
            self.assertEqual(failed.error, "Файл документа не найден")

    # --- результат и отмена -----------------------------------------------------------------

    def test_result_is_recorded_once_and_repeat_does_not_change_it(self):
        with self.Session() as db:
            agent, token = self._online_agent(db, self.center_a_id)
            job_id = self._create_job(db, "op_a", "a.docx", agent.id).id
        with self.Session() as db:
            file_url = self._claim_via_route(db, token).job.file_url
            self._download(db, file_url)
            agent = service.authenticate_agent(db, token)
            done = routes.agent_report_result(job_id, AgentResultRequest(ok=True), agent=agent, db=db)
            self.assertEqual(done.status, PRINT_JOB_DONE)
            again = routes.agent_report_result(job_id, AgentResultRequest(ok=False, error="повтор"), agent=agent, db=db)
            self.assertEqual(again.status, PRINT_JOB_DONE)
            self.assertIsNone(again.error)

    def test_failed_print_keeps_the_error_for_the_employee(self):
        with self.Session() as db:
            agent, token = self._online_agent(db, self.center_a_id)
            job_id = self._create_job(db, "op_a", "a.docx", agent.id).id
        with self.Session() as db:
            agent = service.authenticate_agent(db, token)
            service.claim_next_job(db, agent, service.utc_now())
            failed = routes.agent_report_result(job_id, AgentResultRequest(ok=False, error="Принтер выключен"), agent=agent, db=db)
            self.assertEqual(failed.status, PRINT_JOB_FAILED)
            self.assertEqual(failed.error, "Принтер выключен")
            # Агент сам сказал «не напечатано»: документ можно печатать вручную.
            self.assertFalse(failed.result_unknown)

    def test_other_agent_cannot_report_a_job_of_another_computer(self):
        with self.Session() as db:
            agent, token = self._online_agent(db, self.center_a_id)
            _, other_token = self._online_agent(db, self.center_a_id, name="ПК 3")
            job_id = self._create_job(db, "op_a", "a.docx", agent.id).id
        with self.Session() as db:
            service.claim_next_job(db, service.authenticate_agent(db, token), service.utc_now())
            other = service.authenticate_agent(db, other_token)
            with self.assertRaises(HTTPException) as ctx:
                routes.agent_report_result(job_id, AgentResultRequest(ok=True), agent=other, db=db)
            self.assertEqual(ctx.exception.status_code, 404)

    def test_agent_cannot_report_a_job_it_has_not_taken(self):
        with self.Session() as db:
            agent, token = self._online_agent(db, self.center_a_id)
            job_id = self._create_job(db, "op_a", "a.docx", agent.id).id
        with self.Session() as db:
            agent = service.authenticate_agent(db, token)
            with self.assertRaises(HTTPException) as ctx:
                routes.agent_report_result(job_id, AgentResultRequest(ok=True), agent=agent, db=db)
            self.assertEqual(ctx.exception.status_code, 409)

    def test_job_can_be_cancelled_until_the_agent_downloads_the_file(self):
        with self.Session() as db:
            agent, token = self._online_agent(db, self.center_a_id)
            agent_id = agent.id
            queued_id = self._create_job(db, "op_a", "a.docx", agent_id).id
        with self.Session() as db:
            cancelled = routes.cancel_print_job(queued_id, db=db, current_user=self._user(db, "op_a"))
            self.assertEqual(cancelled.status, PRINT_JOB_CANCELLED)
            claimed_id = self._create_job(db, "op_a", "a2.docx", agent_id).id
        with self.Session() as db:
            self.assertEqual(self._claim_via_route(db, token).job.id, claimed_id)
            cancelled = routes.cancel_print_job(claimed_id, db=db, current_user=self._user(db, "op_a"))
            self.assertEqual(cancelled.status, PRINT_JOB_CANCELLED)

    def test_job_whose_file_went_to_the_printer_cannot_be_cancelled(self):
        with self.Session() as db:
            agent, token = self._online_agent(db, self.center_a_id)
            job_id = self._create_job(db, "op_a", "a.docx", agent.id).id
        with self.Session() as db:
            self._download(db, self._claim_via_route(db, token).job.file_url)
        with self.Session() as db:
            with self.assertRaises(HTTPException) as ctx:
                routes.cancel_print_job(job_id, db=db, current_user=self._user(db, "op_a"))
            self.assertEqual(ctx.exception.status_code, 409)
            self.assertEqual(db.get(PrintJob, job_id).status, PRINT_JOB_PRINTING)
            agent = service.authenticate_agent(db, token)
            done = routes.agent_report_result(job_id, AgentResultRequest(ok=True), agent=agent, db=db)
            self.assertEqual(done.status, PRINT_JOB_DONE)

    def test_no_new_job_behind_a_document_the_agent_has_not_confirmed(self):
        # Агент скачал файл и молчит больше минуты: Word или принтер завис. Новое задание вышло бы
        # следом за зависшим, на бланке, который вставили для следующей печати.
        with self.Session() as db:
            agent, token = self._online_agent(db, self.center_a_id)
            agent_id = agent.id
            first_id = self._create_job(db, "op_a", "a.docx", agent_id).id
        with self.Session() as db:
            self._download(db, self._claim_via_route(db, token).job.file_url)
            # Пока документ печатается обычное время, следующий встает в очередь.
            second_id = self._create_job(db, "op_a", "a2.docx", agent_id).id
            routes.cancel_print_job(second_id, db=db, current_user=self._user(db, "op_a"))
        self._age_job(first_id, claimed_by=service.PRINTING_STUCK_AFTER + timedelta(seconds=1))
        with self.Session() as db:
            with self.assertRaises(HTTPException) as ctx:
                self._create_job(db, "op_a", "a2.docx", agent_id)
            self.assertEqual(ctx.exception.status_code, 409)
            self.assertIn("не подтвердил печать документа «a.docx»", ctx.exception.detail)
            # Агент ответил — очередь снова принимает задания.
            agent = service.authenticate_agent(db, token)
            routes.agent_report_result(first_id, AgentResultRequest(ok=True), agent=agent, db=db)
            self.assertEqual(self._create_job(db, "op_a", "a2.docx", agent_id).status, PRINT_JOB_QUEUED)

    def test_agent_that_never_answers_blocks_new_jobs_only_until_the_claim_timeout(self):
        with self.Session() as db:
            agent, token = self._online_agent(db, self.center_a_id)
            agent_id = agent.id
            first_id = self._create_job(db, "op_a", "a.docx", agent_id).id
        with self.Session() as db:
            self._download(db, self._claim_via_route(db, token).job.file_url)
        self._age_job(first_id, claimed_by=service.CLAIM_TIMEOUT + timedelta(seconds=1))
        with self.Session() as db:
            self._bring_online(db, service.authenticate_agent(db, token))
            self.assertEqual(self._create_job(db, "op_a", "a2.docx", agent_id).status, PRINT_JOB_QUEUED)
            self.assertEqual(db.get(PrintJob, first_id).error, service.NO_RESULT_ERROR)

    def test_cancel_of_a_finished_job_returns_its_status(self):
        # Программа отменяет задание, а оно как раз завершилось: решает по статусу, без ошибки.
        with self.Session() as db:
            agent, _ = self._online_agent(db, self.center_a_id)
            job_id = self._create_job(db, "op_a", "a.docx", agent.id).id
        self._age_job(job_id, created_by=service.QUEUE_TIMEOUT + timedelta(seconds=1))
        with self.Session() as db:
            result = routes.cancel_print_job(job_id, db=db, current_user=self._user(db, "op_a"))
            self.assertEqual(result.status, PRINT_JOB_FAILED)
            self.assertEqual(result.error, service.QUEUE_TIMEOUT_ERROR)

    def test_employee_sees_only_own_or_own_center_jobs(self):
        with self.Session() as db:
            agent, _ = self._online_agent(db, self.center_a_id)
            job_id = self._create_job(db, "op_a", "a.docx", agent.id).id
        with self.Session() as db:
            with self.assertRaises(HTTPException) as ctx:
                routes.get_print_job(job_id, db=db, current_user=self._user(db, "op_b"))
            self.assertEqual(ctx.exception.status_code, 403)
            seen = routes.get_print_job(job_id, db=db, current_user=self._user(db, "admin"))
            self.assertEqual(seen.id, job_id)

    def test_printing_job_that_never_reports_back_fails_after_timeout(self):
        with self.Session() as db:
            agent, token = self._online_agent(db, self.center_a_id)
            job_id = self._create_job(db, "op_a", "a.docx", agent.id).id
        with self.Session() as db:
            self._download(db, self._claim_via_route(db, token).job.file_url)
        self._age_job(job_id, claimed_by=service.CLAIM_TIMEOUT + timedelta(seconds=1))
        with self.Session() as db:
            expired = service.get_job(db, job_id, service.utc_now())
            self.assertEqual(expired.status, PRINT_JOB_FAILED)
            # Файл ушел на принтер: лист мог выйти, поэтому сотрудника просят проверить принтер.
            self.assertEqual(expired.error, service.NO_RESULT_ERROR)
            self.assertIn("проверьте принтер", expired.error)
            # Задание не уходит повторно на печать: в очереди его больше нет.
            agent = service.authenticate_agent(db, token)
            self.assertIsNone(service.claim_next_job(db, agent, service.utc_now()))
            # Программа видит, что результат неизвестен, и не открывает документ для второй печати.
            seen = routes.get_print_job(job_id, db=db, current_user=self._user(db, "op_a"))
            self.assertTrue(seen.result_unknown)
            self.assertTrue(seen.model_dump()["result_unknown"])

    def test_program_waits_exactly_as_long_as_the_server_keeps_a_job_printable(self):
        # Программа ждет агента 120 секунд (SILENT_PRINT_WAIT_MS в app.js): к этому времени
        # нескачанное задание уже снято, и документ, открытый вручную, агент не напечатает.
        self.assertEqual((service.QUEUE_TIMEOUT + service.FILE_TIMEOUT).total_seconds(), 120)
        app_source = (Path(__file__).resolve().parents[2] / "frontend/public/demo/app.js").read_text(encoding="utf-8")
        self.assertIn("const SILENT_PRINT_WAIT_MS = 120000;", app_source)

    def test_copies_are_limited_between_1_and_20(self):
        self.assertEqual(PrintJobCreate(file_name="a.docx", copies=1).copies, 1)
        self.assertEqual(PrintJobCreate(file_name="a.docx", copies=20).copies, 20)
        for bad in (0, 21):
            with self.assertRaises(ValidationError):
                PrintJobCreate(file_name="a.docx", copies=bad)


if __name__ == "__main__":
    unittest.main()
