from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal

from fastapi import Depends
from pydantic import EmailStr, Field
from pydantic_settings import BaseSettings
from sqlalchemy import create_engine, text
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker


class Settings(BaseSettings):
    database_url: str = "postgresql+psycopg://leadflow:leadflow-local@127.0.0.1/leadflow"
    smtp_host: str = "127.0.0.1"
    smtp_port: int = 1025
    smtp_sender: str = "leadflow@example.test"
    webhook_token: str = "leadflow-local-demo"
    demo_mode: bool = True
    demo_seed: bool = False
    automation_token: str = ""
    reminder_owner: Literal["leadflow", "n8n"] = "leadflow"
    reminder_minutes: Annotated[int, Field(ge=1, le=129600)] = 1440
    report_timezone: str = "Asia/Damascus"
    report_language: Literal["en", "ar"] = "en"
    report_recipient: EmailStr = "management@example.com"
    n8n_internal_url: str = ""
    n8n_editor_url: str = ""
    n8n_status_key: str = ""


settings = Settings()
engine = create_engine(
    settings.database_url,
    pool_pre_ping=True,
    connect_args={
        "options": "-c timezone=UTC",
    },
)
SessionLocal = sessionmaker(engine, expire_on_commit=False)


def database():
    with SessionLocal() as db:
        yield db


Db = Annotated[Session, Depends(database)]


class Base(DeclarativeBase):
    pass


def utc_now() -> datetime:
    return datetime.now(UTC)


def workspace_lock(db: Session) -> None:
    db.execute(text("SELECT pg_advisory_xact_lock(415021)"))


def clock(db: Session) -> datetime:
    from app.models import Workspace

    return utc_now() + timedelta(hours=db.get_one(Workspace, 1).clock_hours)
