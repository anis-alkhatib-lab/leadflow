from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta

from sqlalchemy import func, select

from app.db import SessionLocal, settings, utc_now
from app.models import Lead, Notification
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


def test_24_hour_reminder_is_sent_once_only_for_new(client):
    add_agent(client)
    first = add_lead(client, "new")
    second = add_lead(client, "contacted")
    client.patch(f"/leads/{second}/stage", json={"stage": "contacted"}).raise_for_status()
    start = datetime.fromisoformat(client.get(f"/leads/{first}").json()["lead"]["created_at"])
    deliveries = []

    def send(item):
        deliveries.append((item.lead_id, item.kind))

    run_tick(start + timedelta(hours=24, microseconds=-1), send=send)
    assert [kind for _, kind in deliveries] == ["assignment", "assignment"]
    for _ in range(2):
        run_tick(start + timedelta(hours=24), send=send)
    assert [lead for lead, kind in deliveries if kind == "reminder"] == [first]
    rows = client.get("/notifications").json()["items"]
    assert sum(row["kind"] == "reminder" and row["status"] == "sent" for row in rows) == 1


def test_won_stage_history_and_filtered_conversion(client):
    add_agent(client)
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
    assert client.get("/dashboard?source=manual&agent=1").json()["won_rate"] == 25
    assert client.get("/dashboard?source=csv").json()["won_rate"] is None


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


def test_smtp_failure_requires_one_retry_and_keeps_attempts(client):
    add_agent(client)
    lead = add_lead(client, "recovery")

    def unavailable(_item):
        raise ConnectionRefusedError("SMTP is offline")

    run_tick(utc_now(), send=unavailable)
    record = client.get("/notifications?status=failed").json()["items"][0]
    assert record["lead_id"] == lead and record["attempts"] == 1
    for _ in range(2):
        client.post(f"/notifications/{record['id']}/retry").raise_for_status()
    delivered = []
    for _ in range(2):
        run_tick(utc_now(), send=lambda item: delivered.append(item.id))
    assert delivered == [record["id"]]
    attempts = client.get(f"/notifications/{record['id']}/attempts").json()
    assert [attempt["status"] for attempt in attempts] == ["sent", "failed"]
    assert client.get("/leads").json()["total"] == 1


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


def test_rescheduled_follow_up_cancels_the_old_delivery(client):
    add_agent(client)
    when = utc_now() + timedelta(hours=1)
    fields = {"name": "Reschedule", "email": "reschedule@example.com"}
    response = client.post("/leads", json={**fields, "follow_up_at": when.isoformat()})
    lead = response.json()["lead_id"]

    def offline_for_follow_up(item):
        if item.kind == "follow_up":
            raise ConnectionRefusedError("SMTP is offline")

    run_tick(when, send=offline_for_follow_up)
    old = client.get("/notifications?status=failed").json()["items"][0]
    later = when + timedelta(hours=1)
    client.put(
        f"/leads/{lead}", json={**fields, "follow_up_at": later.isoformat()}
    ).raise_for_status()
    assert client.post(f"/notifications/{old['id']}/retry").json()["status"] == "cancelled"
    delivered = []
    run_tick(when, send=lambda item: delivered.append(item.id))
    assert delivered == []
    for _ in range(2):
        run_tick(later, send=lambda item: delivered.append(item.id))
    assert len(delivered) == 1 and delivered[0] != old["id"]


def test_edit_follow_up_and_new_intake_use_updated_rules(client):
    add_agent(client)
    lead = add_lead(client, "scheduled")
    client.put("/settings/rules", json={"sales": ["عقار"], "rental": []}).raise_for_status()
    when = utc_now() + timedelta(hours=4)
    updated = client.put(
        f"/leads/{lead}",
        json={
            "name": "أحمد",
            "email": "scheduled@example.com",
            "inquiry": "أبحث عن عقار",
            "follow_up_at": when.isoformat(),
            "locale": "ar",
        },
    )
    assert updated.json()["category"] == "sales"
    assert updated.json()["follow_up_at"]
    for _ in range(2):
        run_tick(when, send=lambda _: None)
    assert (
        sum(row["kind"] == "follow_up" for row in client.get("/notifications").json()["items"]) == 1
    )
