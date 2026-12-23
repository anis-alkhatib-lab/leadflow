from pathlib import Path

import pytest

from app.db import SessionLocal, settings

PARTNER_PATH = "/integrations/n8n/intake"
PARTNER_AUTH = {"Authorization": "Bearer integration-test-only"}
DIRECT_PATH = "/webhooks/leads"
DIRECT_AUTH = {"Authorization": "Bearer leadflow-local-demo"}


@pytest.fixture
def historical_intake(client):
    fixture = Path(__file__).parent / "fixtures" / "partner_replay_0004.sql"
    with SessionLocal.begin() as db:
        db.connection().exec_driver_sql(fixture.read_text(encoding="utf-8"))
    return client


@pytest.mark.parametrize("legacy_time", [{}, {"follow_up_at": None}])
def test_partner_replays_historical_inquiry_without_legacy_time(
    historical_intake, monkeypatch, legacy_time
):
    monkeypatch.setattr(settings, "automation_token", "integration-test-only")
    replay = historical_intake.post(
        PARTNER_PATH,
        headers=PARTNER_AUTH,
        json={
            "event_id": " historical-omitted ",
            "name": " Legacy inquiry ",
            "email": " LEGACY-OMITTED@EXAMPLE.COM ",
            **legacy_time,
        },
    )
    assert replay.status_code == 200
    assert replay.json() == {
        "outcome": "created",
        "lead_id": 1,
        "conflict_ids": [],
        "replayed": True,
        "assignment": {"status": "unassigned", "agent_id": None},
        "notification": {"status": "not_queued", "id": None},
    }


def test_partner_replays_historical_legacy_time_in_utc_and_rejects_changes(
    historical_intake, monkeypatch
):
    monkeypatch.setattr(settings, "automation_token", "integration-test-only")
    payload = {
        "event_id": "historical-dated",
        "name": " ريم ",
        "phone": "00971 (500) 001-234",
        "inquiry": 'طلب "عقار"',
        "locale": "ar",
        "follow_up_at": "2025-03-09T12:15:22.123456Z",
    }
    replay = historical_intake.post(PARTNER_PATH, headers=PARTNER_AUTH, json=payload)
    assert replay.status_code == 200
    assert replay.json()["replayed"] is True
    assert replay.json()["lead_id"] == 2

    changed = historical_intake.post(
        PARTNER_PATH, headers=PARTNER_AUTH, json={**payload, "follow_up_at": None}
    )
    assert changed.status_code == 409
    assert changed.json()["outcome"] == "event_id_conflict"
    assert changed.json()["lead_id"] is None


def test_partner_replays_historical_event_without_a_fingerprint(historical_intake, monkeypatch):
    monkeypatch.setattr(settings, "automation_token", "integration-test-only")
    replay = historical_intake.post(
        PARTNER_PATH,
        headers=PARTNER_AUTH,
        json={
            "event_id": "historical-no-fingerprint",
            "name": "Changed partner inquiry",
            "email": "changed@example.com",
        },
    )
    assert replay.status_code == 200
    assert replay.json()["outcome"] == "created"
    assert replay.json()["replayed"] is True
    assert replay.json()["lead_id"] == 3


@pytest.mark.parametrize("partner_first", [False, True])
def test_direct_and_partner_intake_share_event_identity(client, monkeypatch, partner_first):
    monkeypatch.setattr(settings, "automation_token", "integration-test-only")
    monkeypatch.setattr(settings, "webhook_token", "leadflow-local-demo")
    payload = {"event_id": "shared", "name": "Original", "email": "shared@example.com"}
    changed = {**payload, "name": "Changed", "phone": "+971500001234"}
    partner = (PARTNER_PATH, PARTNER_AUTH)
    direct = (DIRECT_PATH, DIRECT_AUTH)
    first, second = (partner, direct) if partner_first else (direct, partner)

    created = client.post(first[0], headers=first[1], json=payload)
    assert created.status_code == 201
    lead_id = created.json()["lead_id"]
    replay = client.post(second[0], headers=second[1], json=changed)
    assert replay.status_code == 200
    assert replay.json()["outcome"] == "created"
    assert replay.json()["replayed"] is True
    assert replay.json()["lead_id"] == lead_id
    lead = client.get(f"/leads/{lead_id}").json()["lead"]
    assert lead["name"] == "Original"
    assert lead["phone"] is None

    if partner_first:
        conflict = client.post(PARTNER_PATH, headers=PARTNER_AUTH, json=changed)
        assert conflict.status_code == 409
        assert conflict.json()["outcome"] == "event_id_conflict"

    duplicate = client.post(
        DIRECT_PATH, headers=DIRECT_AUTH, json={**changed, "event_id": "new-duplicate"}
    )
    assert duplicate.status_code == 200
    assert duplicate.json()["outcome"] == "duplicate"
    assert duplicate.json()["replayed"] is False
    assert duplicate.json()["lead_id"] == lead_id
    lead = client.get(f"/leads/{lead_id}").json()["lead"]
    assert lead["name"] == "Original"
    assert lead["phone"] == "+971500001234"
