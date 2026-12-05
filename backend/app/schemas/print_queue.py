from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, computed_field

from app.models.print_queue import PRINT_JOB_FAILED
from app.services.print_queue import MAX_COPIES, NO_RESULT_ERROR


class PrintJobCreate(BaseModel):
    file_name: str = Field(min_length=1, max_length=255)
    copies: int = Field(default=1, ge=1, le=MAX_COPIES)
    # Агент компьютера, на котором нажали «Печать»: его выбирают в программе на каждом ПК.
    # Без него задание не создается (409), и документ открывается для ручной печати.
    agent_id: int | None = None


class PrintTargetAgentRead(BaseModel):
    """Агент в списке «Печать на этом ПК». Токена и служебных дат здесь нет."""

    id: int
    name: str
    center_id: int | None = None
    center_name: str | None = None
    printer_name: str | None = None
    online: bool


class PrintJobRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    file_name: str
    copies: int
    status: str
    error: str | None = None
    created_at: datetime
    claimed_at: datetime | None = None
    finished_at: datetime | None = None

    @computed_field
    @property
    def result_unknown(self) -> bool:
        """Агент скачал файл и не ответил: документ мог напечататься.

        Программа не открывает такой документ для ручной печати, а просит проверить принтер.
        """
        return self.status == PRINT_JOB_FAILED and self.error == NO_RESULT_ERROR


class AgentHeartbeatResponse(BaseModel):
    ok: bool = True
    agent_id: int
    name: str
    center_id: int | None = None
    printer_name: str | None = None
    server_time: datetime


class AgentJob(BaseModel):
    id: int
    file_name: str
    copies: int
    printer_name: str | None = None
    file_url: str


class AgentClaimResponse(BaseModel):
    job: AgentJob | None = None


class AgentResultRequest(BaseModel):
    ok: bool
    error: str | None = Field(default=None, max_length=500)
