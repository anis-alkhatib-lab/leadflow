from datetime import UTC, datetime
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import text

from app.db import SessionLocal, settings
from app.models import Lead
from app.notifications import run_tick

FIXTURES = Path(__file__).parent / "fixtures"
LEAD = "/leads/2"


def test_populated_upgrade_cancels_only_unsent_custom_mail(client, monkeypatch):
    config = Config("alembic.ini")
    command.downgrade(config, "0004")
    with SessionLocal.begin() as db:
        for name in ("partner_replay_0004.sql", "custom_follow_ups_0004.sql"):
            db.connection().exec_driver_sql((FIXTURES / name).read_text(encoding="utf-8-sig"))
    monkeypatch.setattr("app.db.utc_now", lambda: datetime(2026, 12, 22, tzinfo=UTC))
    before = client.get(LEAD).json()
    rows = client.get("/notifications").json()["items"]
    attempts = {
        row["id"]: client.get(f"/notifications/{row['id']}/attempts").json() for row in rows
    }

    command.upgrade(config, "head")
    command.upgrade(config, "head")

    assert client.get(LEAD).json() == before
    assert client.get("/notifications").json()["items"] == [
        {**row, "status": "cancelled"} if row["id"] in {1, 2} else row for row in rows
    ]
    for identifier, history in attempts.items():
        assert client.get(f"/notifications/{identifier}/attempts").json() == history

    monkeypatch.setattr(settings, "automation_token", "integration-test-only")
    replay = client.post(
        "/integrations/n8n/intake",
        headers={"Authorization": "Bearer integration-test-only"},
        json={
            "event_id": "historical-dated",
            "name": " ريم ",
            "phone": "00971 (500) 001-234",
            "inquiry": 'طلب "عقار"',
            "locale": "ar",
            "follow_up_at": "2025-03-09T12:15:22.123456Z",
        },
    )
    assert replay.status_code == 200 and replay.json()["replayed"] is True

    fields = {"name": "Updated", "phone": "+971500001234", "locale": "ar"}
    for legacy in ({}, {"follow_up_at": None}, {"follow_up_at": "2027-01-01T10:00:00Z"}):
        updated = client.put(LEAD, json={**fields, **legacy})
        assert updated.status_code == 200
        assert updated.json()["follow_up_at"] == "2025-03-09T12:15:22.123456Z"
    assert [row["kind"] for row in client.get(LEAD).json()["activity"]] == ["edited", "follow_up"]

    # Exercise runtime guards on old queued rows independently of the migration.
    with SessionLocal.begin() as db:
        db.execute(text("UPDATE notifications SET status = 'pending' WHERE id = 1"))
        db.execute(text("UPDATE notifications SET status = 'failed' WHERE id = 2"))
    deliveries = []
    for _ in range(2):
        run_tick(send=lambda row: deliveries.append(row.id))
    assert deliveries == [5]
    assert client.get("/notifications/1/attempts").json() == []
    with SessionLocal.begin() as db:
        db.get_one(Lead, 2).follow_up_at = datetime(2025, 3, 9, 12, 16, tzinfo=UTC)
    assert client.post("/notifications/2/retry").json() == {"status": "cancelled"}
    run_tick(send=lambda row: deliveries.append(row.id))
    assert deliveries == [5]
    assert client.get("/notifications/2/attempts").json() == attempts[2]
