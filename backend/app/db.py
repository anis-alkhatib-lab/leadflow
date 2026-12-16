from datetime import UTC, datetime, timedelta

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


settings = Settings()
engine = create_engine(
    settings.database_url,
    pool_pre_ping=True,
    connect_args={
        "options": "-c timezone=UTC",
    },
)
SessionLocal = sessionmaker(engine, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


def utc_now() -> datetime:
    return datetime.now(UTC)


def workspace_lock(db: Session) -> None:
    db.execute(text("SELECT pg_advisory_xact_lock(415021)"))


def clock(db: Session) -> datetime:
    from app.models import Workspace

    return utc_now() + timedelta(hours=db.get_one(Workspace, 1).clock_hours)
