from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from time import monotonic, sleep

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError, IntegrityError

from app.db import SessionLocal, settings, utc_now
from app.models import Activity, Lead, Notification, SourceEvent, Workspace
from app.notifications import run_tick


def add_agent(client, letter="a"):
    response = client.post(
        "/agents", json={"name": f"Agent {letter}", "email": f"{letter}@example.com"}
    )
    assert response.status_code == 201, response.text
    return response.json()


def add_lead(client, letter):
    response = client.post(
        "/leads", json={"name": f"Lead {letter}", "email": f"{letter}@example.com"}
    )
    assert response.status_code == 201, response.text
    return response.json()["lead_id"]


def test_invalid_requests_return_public_validation_details(client):
    for response in (
        client.post("/leads", json={"name": "Missing contact"}),
        client.post("/leads", json={"name": "Invalid email", "email": "invalid"}),
        client.post("/leads", content="{", headers={"Content-Type": "application/json"}),
        client.get("/leads?page=0"),
        client.get("/leads/invalid"),
    ):
        assert response.status_code == 422
        issue = response.json()["detail"][0]
        assert set(issue) == {"code", "field", "message"}
    assert client.get("/leads").json()["total"] == 0


def test_csv_rejects_empty_records_but_accepts_later_rows(client):
    content = "name,email,phone\n,,\n\nValid,valid@example.com,\n"
    result = client.post("/imports/csv", files={"file": ("sample.csv", content, "text/csv")})
    assert result.status_code == 200
    assert [(row["line"], row["outcome"]) for row in result.json()["rows"]] == [
        (2, "rejected"),
        (4, "created"),
    ]


def test_duplicate_backfills_missing_contact_for_other_intake_channels(client):
    add_agent(client)
    lead = add_lead(client, "original")
    data = "name,email,phone\nExtra contact, ORIGINAL@example.com ,+971 50 123 0001\n"
    result = client.post("/imports/csv", files={"file": ("sample.csv", data, "text/csv")})
    assert result.json()["rows"][0]["outcome"] == "duplicate"
    assert client.get(f"/leads/{lead}").json()["lead"]["phone"] == "+971501230001"
    response = client.post(
        "/webhooks/leads",
        headers={"Authorization": f"Bearer {settings.webhook_token}"},
        json={"name": "Same contact", "phone": "00971 (50) 123 0001", "event_id": "phone-only"},
    )
    assert response.json()["outcome"] == "duplicate"
    assert response.json()["lead_id"] == lead
    assert client.get("/leads").json()["total"] == 1
    assert client.get("/notifications").json()["total"] == 1


def test_partial_csv_acceptance(client):
    add_agent(client)
    lines = ["name,email,phone"] + [f"New {i},person{i}@example.com," for i in range(8)]
    lines.extend(["Duplicate, PERSON0@EXAMPLE.COM ,", "Missing,,"])
    response = client.post(
        "/imports/csv", files={"file": ("sample.csv", "\n".join(lines), "text/csv")}
    )
    assert response.status_code == 200
    data = response.json()
    assert data["totals"] == {"created": 8, "duplicate": 1, "conflict": 0, "rejected": 1}
    assert [(row["line"], row["outcome"]) for row in data["rows"][-2:]] == [
        (10, "duplicate"),
        (11, "rejected"),
    ]
    assert data["rows"][-1]["errors"][0]["code"] == "contact_required"
    assert client.get("/leads").json()["total"] == 8
    assert client.get("/notifications").json()["total"] == 8


def test_contact_conflict_preserves_both_and_sends_nothing(client):
    add_agent(client)
    first = add_lead(client, "first")
    second = client.post("/leads", json={"name": "Second", "phone": "+971 (55) 123 0001"}).json()[
        "lead_id"
    ]
    response = client.post(
        "/leads",
        json={
            "name": "Conflicting",
            "email": " FIRST@example.COM ",
            "phone": "00971-55-123-0001",
        },
    )
    assert response.status_code == 409
    assert response.json()["outcome"] == "conflict"
    event = client.get("/conflicts").json()[0]
    assert event["conflict_ids"] == [first, second]
    assert client.get(f"/leads/{first}").json()["lead"]["email"] == "first@example.com"
    assert client.get(f"/leads/{second}").json()["lead"]["phone"] == "+971551230001"
    assert client.get("/leads").json()["total"] == 2
    assert client.get("/notifications").json()["total"] == 2
    assert client.post(f"/conflicts/{event['id']}/resolve").status_code == 200
    assert client.get("/conflicts").json() == []


def test_edit_flags_split_contact_match_including_the_current_lead(client):
    add_agent(client)
    first = add_lead(client, "first")
    second = client.post("/leads", json={"name": "Second", "phone": "+971551230001"}).json()[
        "lead_id"
    ]
    response = client.put(
        f"/leads/{first}",
        json={"name": "First", "email": " FIRST@example.COM ", "phone": "+971 55 123 0001"},
    )
    assert response.status_code == 409
    assert response.json()["outcome"] == "conflict"
    assert client.get("/conflicts").json()[0]["conflict_ids"] == [first, second]
    assert client.get(f"/leads/{first}").json()["lead"]["phone"] is None
    assert client.get("/notifications").json()["total"] == 2


def test_rotation_and_unassigned_queue(client):
    agents = [add_agent(client, letter) for letter in ("a", "b")]
    ids = [add_lead(client, str(i)) for i in range(4)]
    owners = [client.get(f"/leads/{i}").json()["lead"]["agent"]["id"] for i in ids]
    assert owners == [agent["id"] for agent in agents] * 2
    for agent in agents:
        assert (
            client.put(f"/agents/{agent['id']}", json={**agent, "active": False}).status_code == 200
        )
    fifth = add_lead(client, "fifth")
    assert client.get("/leads?agent=0").json()["items"][0]["id"] == fifth
    assert client.post(f"/leads/{fifth}/assign").status_code == 409
    assert client.get("/notifications").json()["total"] == 4
    agent = agents[0]
    assert client.put(f"/agents/{agent['id']}", json=agent).status_code == 200
    for _ in range(2):
        assert client.post(f"/leads/{fifth}/assign").json()["agent"]["id"] == agent["id"]
    assert client.get("/notifications").json()["total"] == 5


def test_workspace_and_daily_report_share_the_exact_24_hour_boundary(client, monkeypatch):
    start = datetime(2026, 12, 16, tzinfo=UTC)
    monkeypatch.setattr("app.db.utc_now", lambda: start)
    unassigned = add_lead(client, "unassigned")
    add_agent(client)
    first = add_lead(client, "new")
    second = add_lead(client, "contacted")
    client.patch(f"/leads/{second}/stage", json={"stage": "contacted"}).raise_for_status()
    # A legacy due time has no effect on a Contacted lead.
    with SessionLocal.begin() as db:
        db.get_one(Lead, second).follow_up_at = start
    monkeypatch.setattr("app.db.utc_now", lambda: start + timedelta(microseconds=1))
    younger = add_lead(client, "younger")
    monkeypatch.setattr(settings, "automation_token", "integration-test-only")
    deliveries = []

    def send(item):
        deliveries.append((item.lead_id, item.kind))

    run_tick(start + timedelta(hours=24, microseconds=-1), send=send)
    assert [kind for _, kind in deliveries] == ["assignment"] * 3
    monkeypatch.setattr("app.db.utc_now", lambda: start + timedelta(hours=24))
    for _ in range(2):
        run_tick(send=send)
    workspace = client.get("/dashboard").json()
    assert {row["id"]: row["overdue"] for row in workspace["recent"]} == {
        unassigned: True,
        first: True,
        second: False,
        younger: False,
    }
    assert client.get(f"/leads/{unassigned}").json()["lead"]["overdue"]
    report = client.get(
        "/integrations/n8n/reports/daily", headers={"Authorization": "Bearer integration-test-only"}
    )
    report.raise_for_status()
    assert report.json()["pipeline"]["overdue"] == workspace["overdue"] == 2
    assert "outstanding_follow_ups" not in report.json()["pipeline"]
    assert [lead for lead, kind in deliveries if kind == "reminder"] == [first]
    rows = client.get("/notifications").json()["items"]
    assert sum(row["kind"] == "reminder" and row["status"] == "sent" for row in rows) == 1


def test_won_stage_history_and_filtered_conversion(client):
    owner = add_agent(client)
    ids = [add_lead(client, str(i)) for i in range(4)]
    route = f"/leads/{ids[0]}"
    for _ in range(2):
        client.patch(f"{route}/stage", json={"stage": "won"}).raise_for_status()
    record = client.get(route).json()
    changes = [entry for entry in record["activity"] if entry["kind"] == "stage"]
    assert record["lead"]["stage"] == "won"
    assert (
        len(changes) == 1 and changes[0]["previous_stage"] == "new" and changes[0]["stage"] == "won"
    )
    assert datetime.fromisoformat(changes[0]["created_at"]).utcoffset() == timedelta(0)
    add_agent(client, "b")
    add_lead(client, "another-owner")
    filters = {"source": "manual", "agent": owner["id"]}
    response = client.get("/dashboard", params=filters)
    assert response.status_code == 200
    summary = response.json()
    assert "trend" not in summary
    assert summary["total"] == 4
    assert summary["overdue"] == 0
    assert summary["unassigned"] == 0
    assert summary["won_rate"] == 25
    assert summary["sources"] == [
        {"key": "manual", "count": 4},
        {"key": "csv", "count": 0},
        {"key": "webhook", "count": 0},
    ]
    assert [lead["id"] for lead in summary["recent"]] == ids[::-1]
    empty = client.get("/dashboard?source=csv").json()
    assert empty["total"] == 0
    assert empty["won_rate"] is None
    assert empty["recent"] == []
    client.put("/settings/clock", json={"hours": 25}).raise_for_status()
    assert client.get("/dashboard", params=filters).json()["overdue"] == 3


def test_notification_cancellation_failure_rolls_back_stage_and_history(client):
    add_agent(client)
    lead = add_lead(client, "due")
    when = utc_now() + timedelta(hours=24)

    def offline_for_reminder(item):
        if item.kind == "reminder":
            raise ConnectionRefusedError("SMTP is offline")

    run_tick(when, send=offline_for_reminder)
    route = f"/leads/{lead}"
    before = client.get(route).json()
    with SessionLocal.begin() as db:
        db.execute(
            text("""
            ALTER TABLE notifications ADD CONSTRAINT test_reject_cancellation
            CHECK (status <> 'cancelled')
        """)
        )
    try:
        with pytest.raises(IntegrityError, match="test_reject_cancellation"):
            client.patch(f"{route}/stage", json={"stage": "contacted"})
        assert client.get(route).json() == before
        assert client.get("/notifications?status=failed").json()["total"] == 1
    finally:
        with SessionLocal.begin() as db:
            db.execute(text("ALTER TABLE notifications DROP CONSTRAINT test_reject_cancellation"))

    for _ in range(2):
        client.patch(f"{route}/stage", json={"stage": "contacted"}).raise_for_status()
    details = client.get(route).json()
    assert details["lead"]["stage"] == "contacted"
    assert [row["stage"] for row in details["activity"] if row["kind"] == "stage"] == ["contacted"]
    cancelled = client.get("/notifications?status=cancelled").json()["items"]
    assert [(row["lead_id"], row["kind"]) for row in cancelled] == [(lead, "reminder")]


def test_concurrent_webhook_replays_and_cross_source_submissions(client):
    add_agent(client)
    auth = {"Authorization": f"Bearer {settings.webhook_token}"}
    data = {"name": "Webhook", "email": "repeat@example.com", "event_id": "once"}
    assert client.post("/webhooks/leads", json=data).status_code == 401
    with ThreadPoolExecutor(max_workers=8) as pool:
        responses = list(
            pool.map(lambda _: client.post("/webhooks/leads", headers=auth, json=data), range(8))
        )
    assert [response.status_code for response in responses].count(201) == 1
    assert len({response.json()["lead_id"] for response in responses}) == 1
    replay = client.post(
        "/webhooks/leads", headers=auth, json={**data, "email": "different@example.com"}
    )
    assert replay.json()["replayed"] is True
    manual = client.post("/leads", json={"name": "Manual", "email": "REPEAT@example.com"})
    assert manual.json()["outcome"] == "duplicate"
    with SessionLocal() as db:
        assert db.scalar(select(func.count()).select_from(Lead)) == 1
        assert db.scalar(select(func.count()).select_from(Notification)) == 1


def test_assignment_notification_write_failure_rolls_back_webhook_intake(client):
    first = add_agent(client, "a")
    second = add_agent(client, "b")
    existing = add_lead(client, "existing")
    headers = {"Authorization": f"Bearer {settings.webhook_token}"}
    payload = {"name": "Retry me", "email": "retry@example.com", "event_id": "retry-event"}
    with SessionLocal.begin() as db:
        db.execute(
            text("""
            CREATE FUNCTION reject_assignment_email() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                RAISE EXCEPTION 'test assignment email failure';
            END
            $$
        """)
        )
        db.execute(
            text("""
            CREATE CONSTRAINT TRIGGER reject_assignment_email
            AFTER INSERT ON notifications DEFERRABLE INITIALLY DEFERRED
            FOR EACH ROW WHEN (NEW.kind = 'assignment')
            EXECUTE FUNCTION reject_assignment_email()
        """)
        )
    try:
        with pytest.raises(DBAPIError, match="test assignment email failure"):
            client.post("/webhooks/leads", headers=headers, json=payload)
        assert [lead["id"] for lead in client.get("/leads").json()["items"]] == [existing]
        assert client.get("/notifications").json()["total"] == 1
        with SessionLocal() as db:
            assert db.scalars(select(Activity.lead_id)).all() == [existing, existing]
            assert db.scalars(select(SourceEvent.lead_id)).all() == [existing]
            assert db.get_one(Workspace, 1).last_agent_id == first["id"]
    finally:
        with SessionLocal.begin() as db:
            db.execute(text("DROP TRIGGER reject_assignment_email ON notifications"))
            db.execute(text("DROP FUNCTION reject_assignment_email()"))

    retry = client.post("/webhooks/leads", headers=headers, json=payload)
    assert retry.status_code == 201
    assert retry.json()["replayed"] is False
    details = client.get(f"/leads/{retry.json()['lead_id']}").json()
    assert details["lead"]["agent"]["id"] == second["id"]
    assert [row["kind"] for row in details["activity"]] == ["assigned", "created"]


def test_concurrent_retries_recover_assignment_and_reminder_once(client):
    add_agent(client)
    lead = add_lead(client, "recovery")
    when = utc_now() + timedelta(hours=24)

    def unavailable(_item):
        raise ConnectionRefusedError("SMTP is offline")

    run_tick(when, send=unavailable)
    failed = client.get("/notifications?status=failed").json()["items"]
    assert {(row["lead_id"], row["kind"], row["attempts"]) for row in failed} == {
        (lead, "assignment", 1),
        (lead, "reminder", 1),
    }

    def retry(row):
        response = client.post(f"/notifications/{row['id']}/retry")
        response.raise_for_status()
        return response.json()

    with ThreadPoolExecutor(max_workers=4) as pool:
        assert list(pool.map(retry, failed * 2)) == [{"status": "pending"}] * 4

    delivered = []
    for _ in range(2):
        run_tick(when, send=lambda item: delivered.append(item.kind))
    for row in failed:
        assert retry(row) == {"status": "sent"}
        attempts = client.get(f"/notifications/{row['id']}/attempts").json()
        assert [(attempt["status"], attempt["error"]) for attempt in attempts] == [
            ("sent", None),
            ("failed", "SMTP is offline"),
        ]
    run_tick(when, send=lambda item: delivered.append(item.kind))
    assert delivered == ["assignment", "reminder"]
    assert client.get("/leads").json()["total"] == 1


def test_notification_retry_locks_workspace_before_notification(client):
    add_agent(client)
    add_lead(client, "recovery")

    def unavailable(_item):
        raise ConnectionRefusedError("SMTP is offline")

    run_tick(send=unavailable)
    notification = client.get("/notifications?status=failed").json()["items"][0]

    with ThreadPoolExecutor(max_workers=1) as pool:
        with SessionLocal.begin() as db:
            db.get_one(Notification, notification["id"], with_for_update=True)
            retry = pool.submit(client.post, f"/notifications/{notification['id']}/retry")
            workspace_lock_held_by_retry = text("""
                SELECT EXISTS (
                    SELECT FROM pg_locks
                    WHERE locktype = 'advisory' AND granted
                      AND classid = 0 AND objid = 415021 AND objsubid = 1
                      AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
                )
            """)
            deadline = monotonic() + 5
            while not db.scalar(workspace_lock_held_by_retry):
                assert monotonic() < deadline, (
                    "retry waited on the notification without the workspace lock"
                )
                sleep(0.01)
        assert retry.result(timeout=5).json() == {"status": "pending"}


def test_failed_reminder_cannot_be_retried_after_contact(client):
    add_agent(client)
    lead = add_lead(client, "reminder")
    when = utc_now() + timedelta(hours=24)

    def offline_for_reminder(item):
        if item.kind == "reminder":
            raise ConnectionRefusedError("SMTP is offline")

    run_tick(when, send=offline_for_reminder)
    failed = client.get("/notifications?status=failed").json()["items"][0]
    assert failed["kind"] == "reminder"
    client.patch(f"/leads/{lead}/stage", json={"stage": "contacted"}).raise_for_status()
    assert client.post(f"/notifications/{failed['id']}/retry").json()["status"] == "cancelled"
    delivered = []
    run_tick(when, send=delivered.append)
    assert delivered == []
    attempts = client.get(f"/notifications/{failed['id']}/attempts").json()
    assert [attempt["status"] for attempt in attempts] == ["failed"]


def test_reminder_rechecks_the_clock_between_queue_and_send(client, monkeypatch):
    start = datetime(2026, 12, 16, tzinfo=UTC)
    now = start
    monkeypatch.setattr("app.db.utc_now", lambda: now)
    add_agent(client)
    lead = add_lead(client, "rewind")
    now = start + timedelta(hours=24)
    delivered = []

    def rewind_after_assignment(row):
        nonlocal now
        delivered.append(row.kind)
        if row.kind == "assignment":
            now = start

    run_tick(send=rewind_after_assignment)
    assert delivered == ["assignment"]
    pending = client.get("/notifications?status=pending").json()["items"]
    assert [(row["kind"], row["lead_id"], row["attempts"]) for row in pending] == [
        ("reminder", lead, 0)
    ]

    now = start + timedelta(hours=24)
    run_tick(send=lambda row: delivered.append(row.kind))
    assert delivered == ["assignment", "reminder"]


def test_reminder_rechecks_eligibility_after_clock_rewind_and_stage_reentry(client, monkeypatch):
    start = datetime(2026, 12, 16, tzinfo=UTC)
    monkeypatch.setattr("app.db.utc_now", lambda: start)
    add_agent(client)
    lead = add_lead(client, "reentry")
    route = f"/leads/{lead}/stage"

    def offline_for_reminder(row):
        if row.kind == "reminder":
            raise ConnectionRefusedError("SMTP is offline")

    client.put("/settings/clock", json={"hours": 24}).raise_for_status()
    run_tick(send=offline_for_reminder)
    failed = client.get("/notifications?status=failed").json()["items"][0]
    retry = f"/notifications/{failed['id']}/retry"
    assert client.post(retry).json() == {"status": "pending"}
    client.put("/settings/clock", json={"hours": 0}).raise_for_status()
    delivered = []
    run_tick(send=lambda row: delivered.append(row.id))
    assert delivered == []
    attempts = f"/notifications/{failed['id']}/attempts"
    assert [row["status"] for row in client.get(attempts).json()] == ["failed"]

    client.patch(route, json={"stage": "contacted"}).raise_for_status()
    client.put("/settings/clock", json={"hours": 24}).raise_for_status()
    run_tick(send=lambda row: delivered.append(row.id))
    assert delivered == []

    for _ in range(2):
        client.patch(route, json={"stage": "new"}).raise_for_status()
        run_tick(send=lambda row: delivered.append(row.id))
        client.patch(route, json={"stage": "contacted"}).raise_for_status()
    assert delivered == [failed["id"]]
    assert [row["status"] for row in client.get(attempts).json()] == ["sent", "failed"]


def test_legacy_scheduling_input_is_accepted_without_scheduling(client, monkeypatch):
    add_agent(client)
    monkeypatch.setattr(settings, "automation_token", "integration-test-only")
    legacy_time = "2025-03-09T12:15:22.123456Z"
    fields = {"name": "Legacy", "follow_up_at": legacy_time}
    manual = client.post("/leads", json={**fields, "email": "manual@example.com"})
    direct = client.post(
        "/webhooks/leads",
        headers={"Authorization": f"Bearer {settings.webhook_token}"},
        json={**fields, "email": "direct@example.com", "event_id": "legacy-direct"},
    )
    partner = client.post(
        "/integrations/n8n/intake",
        headers={"Authorization": "Bearer integration-test-only"},
        json={**fields, "email": "partner@example.com", "event_id": "legacy-partner"},
    )
    csv = client.post(
        "/imports/csv",
        files={
            "file": (
                "sample.csv",
                f"name,email,follow_up_at\nLegacy,csv@example.com,{legacy_time}\n",
            )
        },
    )
    assert [response.status_code for response in (manual, direct, partner, csv)] == [
        201,
        201,
        201,
        200,
    ]
    assert csv.json()["rows"][0]["outcome"] == "created"
    assert {row["follow_up_at"] for row in client.get("/leads").json()["items"]} == {None}
    deliveries = []
    run_tick(send=lambda item: deliveries.append(item.kind))
    assert deliveries == ["assignment"] * 4
