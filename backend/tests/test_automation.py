from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import func, select

from app.db import SessionLocal, settings
from app.models import SalesReport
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


def test_n8n_reminder_routes_are_retired(client, monkeypatch):
    monkeypatch.setattr(settings, "automation_token", "integration-test-only")
    assert client.get(f"{PREFIX}/reminders", headers=AUTH).status_code == 404
    assert client.post(f"{PREFIX}/reminders/1", headers=AUTH).status_code == 404


def test_previous_day_report_empty_rtl_deduplication_and_retry(client, monkeypatch):
    monkeypatch.setattr(settings, "automation_token", "integration-test-only")
    day = "2025-03-09"
    metrics = client.get(f"{PREFIX}/reports/daily", params={"day": day}, headers=AUTH).json()
    assert sum(metrics["activity"].values()) == 0
    assert metrics["cumulative"]["conversion_rate"] is None
    assert "—" in render_report(metrics, "en")[1]
    with SessionLocal() as db:
        assert db.scalar(select(func.count()).select_from(SalesReport)) == 0
    created = client.post(
        f"{PREFIX}/reports/daily", json={"day": day, "language": "ar"}, headers=AUTH
    )
    assert created.status_code == 202
    with SessionLocal() as db:
        original = db.get_one(SalesReport, created.json()["id"])
        assert 'lang="ar" dir="rtl"' in original.body

    assert (
        client.post("/leads", json={"name": "New lead", "email": "report@example.com"}).status_code
        == 201
    )
    preview = client.get(f"{PREFIX}/reports/daily", params={"day": day}, headers=AUTH).json()
    assert preview["cumulative"] == {"total": 1, "won": 0, "conversion_rate": 0.0}
    assert preview["pipeline"]["open"] == preview["pipeline"]["unassigned"] == 1

    replay = client.post(
        f"{PREFIX}/reports/daily", json={"day": day, "language": "en"}, headers=AUTH
    )
    assert replay.status_code == 200
    assert created.json()["id"] == replay.json()["id"]
    with SessionLocal() as db:
        unchanged = db.get_one(SalesReport, original.id)
        assert unchanged.metrics == original.metrics
        assert unchanged.body == original.body

    monkeypatch.setattr(settings, "report_recipient", "second-manager@example.com")
    second = client.post(
        f"{PREFIX}/reports/daily", json={"day": day, "language": "en"}, headers=AUTH
    )
    assert second.status_code == 202 and second.json()["id"] != original.id
    with SessionLocal() as db:
        new_report = db.get_one(SalesReport, second.json()["id"])
        assert new_report.recipient == "second-manager@example.com"
        assert new_report.metrics["cumulative"] == preview["cumulative"]
        assert 'lang="en" dir="ltr"' in new_report.body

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


def test_report_delivery_keeps_resolved_day_across_local_midnight(client, monkeypatch):
    monkeypatch.setattr(settings, "automation_token", "integration-test-only")
    monkeypatch.setattr(settings, "demo_mode", False)
    monkeypatch.setattr(settings, "report_timezone", "Asia/Damascus")
    monkeypatch.setattr(
        "app.automation.utc_now", lambda: datetime(2026, 12, 16, 20, 59, tzinfo=UTC)
    )
    path = f"{PREFIX}/reports/daily/period"
    assert client.get(path).status_code == 401
    resolved = client.get(path, headers=AUTH)
    assert resolved.status_code == 200
    assert resolved.json() == {
        "day": "2026-12-15",
        "timezone": "Asia/Damascus",
        "start": "2026-12-14T21:00:00+00:00",
        "end": "2026-12-15T21:00:00+00:00",
    }
    monkeypatch.setattr("app.automation.utc_now", lambda: datetime(2026, 12, 16, 21, 0, tzinfo=UTC))
    assert client.get(path, headers=AUTH).json()["day"] == "2026-12-16"
    assert client.get(path, params={"day": "2026-12-14"}, headers=AUTH).status_code == 422
    queued = client.post(
        f"{PREFIX}/reports/daily", json={"day": resolved.json()["day"]}, headers=AUTH
    )
    assert queued.status_code == 202
    with SessionLocal() as db:
        assert db.get_one(SalesReport, queued.json()["id"]).local_day == date(2026, 12, 15)
    assert (
        client.post(f"{PREFIX}/reports/daily", json={"day": "2026-12-14"}, headers=AUTH).status_code
        == 422
    )
