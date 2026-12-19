from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import func, select

from app.db import SessionLocal, settings
from app.models import Notification, SalesReport
from app.notifications import run_tick
from app.report_email import render_report
from app.reporting import report_period

PREFIX = "/integrations/n8n"
AUTH = {"Authorization": "Bearer integration-test-only"}


def test_automation_intake_preserves_existing_contacts_and_replays(client, monkeypatch):
    monkeypatch.setattr(settings, "automation_token", "integration-test-only")
    payload = {"event_id": "same-event", "name": "First", "email": "first@example.com"}
    assert client.post(f"{PREFIX}/intake", json=payload).status_code == 401
    new = client.post(f"{PREFIX}/intake", json=payload, headers=AUTH)
    assert new.status_code == 201
    assert new.json()["assignment"]["status"] == "unassigned"
    replay = client.post(
        f"{PREFIX}/intake", json=dict(payload, email=" FIRST@EXAMPLE.COM "), headers=AUTH
    )
    assert replay.status_code == 200 and replay.json()["replayed"]
    payload.update(name="Different", phone="+971500001234")
    replay = client.post(f"{PREFIX}/intake", json=payload, headers=AUTH)
    assert replay.status_code == 409 and replay.json()["outcome"] == "event_id_conflict"
    assert replay.json()["lead_id"] is None
    payload["event_id"] = "another-event"
    match = client.post(f"{PREFIX}/intake", json=payload, headers=AUTH)
    assert match.json()["outcome"] == "duplicate"
    lead = client.get(f"/leads/{new.json()['lead_id']}").json()["lead"]
    assert lead["name"] == "First" and lead["phone"] is None


def test_handoff_concurrent_reminders_and_dispatch_recheck(client, monkeypatch):
    monkeypatch.setattr(settings, "automation_token", "integration-test-only")
    monkeypatch.setattr(settings, "reminder_owner", "n8n")
    client.post("/agents", json={"name": "Sales", "email": "sales@example.com"})
    lead = client.post("/leads", json={"name": "Due", "email": "due@example.com"}).json()["lead_id"]
    stale = client.post("/leads", json={"name": "Stale", "email": "stale@example.com"}).json()[
        "lead_id"
    ]
    client.put("/settings/clock", json={"hours": 24})
    run_tick(send=lambda _: None)
    page = client.get(f"{PREFIX}/reminders?limit=1", headers=AUTH).json()
    assert page == {"items": [{"id": lead, "assigned": True}], "next_after": lead}
    with SessionLocal() as db:
        assert db.scalar(select(func.count()).where(Notification.kind == "reminder")) == 0
    client.patch(f"/leads/{stale}/stage", json={"stage": "contacted"})
    assert client.post(f"{PREFIX}/reminders/{stale}", headers=AUTH).json() == {
        "outcome": "ineligible"
    }
    path = f"{PREFIX}/reminders/{lead}"
    with ThreadPoolExecutor(max_workers=4) as executor:
        outcomes = list(
            executor.map(lambda _: client.post(path, headers=AUTH).json()["outcome"], range(4))
        )
    assert outcomes.count("queued") == 1 and outcomes.count("already_queued") == 3
    client.patch(f"/leads/{lead}/stage", json={"stage": "contacted"})
    sent = []
    run_tick(send=sent.append)
    assert not sent
    with SessionLocal() as db:
        assert (
            db.scalar(select(Notification.status).where(Notification.kind == "reminder"))
            == "cancelled"
        )
    client.patch(f"/leads/{lead}/stage", json={"stage": "new"})
    assert client.post(path, headers=AUTH).json()["outcome"] == "queued"
    client.put("/settings/clock", json={"hours": 0})
    run_tick(send=sent.append)
    assert not sent
    client.put("/settings/clock", json={"hours": 24})
    run_tick(send=sent.append)
    assert len(sent) == 1
    assert client.post(path, headers=AUTH).json()["outcome"] == "already_queued"
    monkeypatch.setattr(settings, "reminder_owner", "leadflow")
    assert client.get(f"{PREFIX}/reminders", headers=AUTH).status_code == 409


def test_previous_day_report_empty_rtl_deduplication_and_retry(client, monkeypatch):
    monkeypatch.setattr(settings, "automation_token", "integration-test-only")
    day = "2025-03-09"
    metrics = client.get(f"{PREFIX}/reports/daily", params={"day": day}, headers=AUTH).json()
    assert sum(metrics["activity"].values()) == 0
    assert metrics["cumulative"]["conversion_rate"] is None
    assert "—" in render_report(metrics, "en")[1]
    created = client.post(
        f"{PREFIX}/reports/daily", json={"day": day, "language": "ar"}, headers=AUTH
    )
    replay = client.post(
        f"{PREFIX}/reports/daily", json={"day": day, "language": "en"}, headers=AUTH
    )
    assert created.status_code == 202 and replay.status_code == 200
    assert created.json()["id"] == replay.json()["id"]
    with SessionLocal() as db:
        assert 'lang="ar" dir="rtl"' in db.get_one(SalesReport, created.json()["id"]).body

    def fail(_):
        raise OSError("demo SMTP failure")

    for _ in range(3):
        run_tick(send=fail)
        with SessionLocal.begin() as db:
            db.get_one(SalesReport, created.json()["id"]).next_attempt_at = datetime.now(UTC)
    status_path = f"{PREFIX}/reports/{created.json()['id']}"
    assert client.get(status_path, headers=AUTH).json()["status"] == "failed"
    client.post(f"{status_path}/retry", headers=AUTH)
    run_tick(send=lambda _: None)
    assert client.get(status_path, headers=AUTH).json()["status"] == "sent"

    damascus = report_period(date(2025, 3, 9), ZoneInfo("Asia/Damascus"))
    assert damascus[0] == datetime(2025, 3, 8, 21, tzinfo=UTC)
    new_york = report_period(date(2025, 3, 9), ZoneInfo("America/New_York"))
    assert new_york[1] - new_york[0] == timedelta(hours=23)


def test_report_claim_keeps_preview_day_across_local_midnight(client, monkeypatch):
    monkeypatch.setattr(settings, "automation_token", "integration-test-only")
    monkeypatch.setattr(settings, "demo_mode", False)
    monkeypatch.setattr(settings, "report_timezone", "Asia/Damascus")
    monkeypatch.setattr(
        "app.automation.utc_now", lambda: datetime(2026, 12, 16, 20, 59, tzinfo=UTC)
    )
    preview = client.get(f"{PREFIX}/reports/daily", headers=AUTH).json()
    assert preview["period"]["day"] == "2026-12-15"
    monkeypatch.setattr("app.automation.utc_now", lambda: datetime(2026, 12, 16, 21, 0, tzinfo=UTC))
    queued = client.post(
        f"{PREFIX}/reports/daily", json={"day": preview["period"]["day"]}, headers=AUTH
    )
    assert queued.status_code == 202
    with SessionLocal() as db:
        assert db.get_one(SalesReport, queued.json()["id"]).local_day == date(2026, 12, 15)
    assert (
        client.post(f"{PREFIX}/reports/daily", json={"day": "2026-12-14"}, headers=AUTH).status_code
        == 422
    )
