from datetime import datetime

from pydantic import BaseModel, Field


class PrintAgentCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    center_id: int | None = None
    printer_name: str | None = Field(default=None, max_length=255)


class PrintAgentRead(BaseModel):
    id: int
    name: str
    center_id: int | None = None
    center_name: str | None = None
    printer_name: str | None = None
    online: bool
    last_seen_at: datetime | None = None
    created_at: datetime
    revoked_at: datetime | None = None


class PrintAgentCreated(PrintAgentRead):
    # Токен показывается один раз: в базе хранится только его хеш, повторно сервер его не отдаст.
    token: str
