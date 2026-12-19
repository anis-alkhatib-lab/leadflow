import os

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.api import app
from app.db import SessionLocal, engine
from app.models import RULES, Workspace


@pytest.fixture(scope="session")
def migrated():
    if not os.environ.get("DATABASE_URL") or engine.url.database != "leadflow_test":
        pytest.fail("Set DATABASE_URL to a dedicated PostgreSQL database named leadflow_test")
    command.upgrade(Config("alembic.ini"), "head")


@pytest.fixture
def client(migrated):
    with SessionLocal.begin() as db:
        db.execute(
            text(
                "TRUNCATE sales_reports, delivery_attempts, notifications, activities, source_events, "
                "leads, agents, workspace RESTART IDENTITY CASCADE"
            )
        )
        db.add(Workspace(id=1, rules=RULES))
    with TestClient(app) as client:
        yield client
