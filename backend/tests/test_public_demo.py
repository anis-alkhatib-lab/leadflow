import pytest
from fastapi.testclient import TestClient

from app.api import app
from app.db import settings


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("POST", "/leads"),
        ("POST", "/imports/csv"),
        ("POST", "/webhooks/leads"),
        ("PUT", "/settings/clock"),
        ("PATCH", "/leads/1/stage"),
    ],
)
def test_public_demo_rejects_mutations(monkeypatch, method, path):
    monkeypatch.setattr(settings, "demo_read_only", True)
    with TestClient(app) as client:
        response = client.request(method, path)
        assert response.status_code == 403
        assert response.json() == {"detail": "demo_read_only"}
        assert client.get("/openapi.json").status_code == 200
