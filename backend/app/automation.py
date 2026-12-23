import json
from dataclasses import asdict
from datetime import date
from hmac import compare_digest
from typing import Annotated
from urllib.error import URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from fastapi import APIRouter, Depends, Header, HTTPException, Response
from pydantic import BaseModel, ConfigDict
from sqlalchemy import select

from app.db import Db, settings, utc_now, workspace_lock
from app.leads import ingest
from app.models import Lead, Notification, SalesReport
from app.partner_replay import PartnerWebhookInput
from app.report_email import render_report
from app.reporting import daily_sales, resolve_report_period
from app.schemas import Language

WORKFLOWS = {
    "intake": "LFIntakeV1",
    "dailyReport": "LFDailyReportV1",
}


def authorize(authorization: Annotated[str | None, Header()] = None):
    if not settings.automation_token or not compare_digest(
        (authorization or "").encode(), f"Bearer {settings.automation_token}".encode()
    ):
        raise HTTPException(401, "invalid_automation_token")


router = APIRouter(prefix="/integrations/n8n", dependencies=[Depends(authorize)], tags=["n8n"])
operator_router = APIRouter(tags=["local workspace"])


@router.post("/intake")
def intake(payload: PartnerWebhookInput, db: Db, response: Response):
    with db.begin():
        result = ingest(
            db,
            payload,
            "webhook",
            payload.event_id,
            enrich_duplicates=False,
            request_fingerprint=payload.fingerprint(),
        )
        lead = db.get(Lead, result.lead_id) if result.lead_id else None
        notification = (
            db.scalar(
                select(Notification).where(
                    Notification.lead_id == lead.id, Notification.kind == "assignment"
                )
            )
            if lead
            else None
        )
        details = {
            **asdict(result),
            "assignment": (
                {"status": "assigned", "agent_id": lead.agent_id}
                if lead and lead.agent_id
                else {"status": "unassigned" if lead else "not_applicable", "agent_id": None}
            ),
            "notification": (
                {"status": notification.status, "id": notification.id}
                if notification
                else {"status": "not_queued", "id": None}
            ),
        }
    if result.outcome in {"conflict", "event_id_conflict"}:
        response.status_code = 409
    elif result.outcome == "created" and not result.replayed:
        response.status_code = 201
    return details


class ReportRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    day: date | None = None
    language: Language | None = None


@router.get("/reports/daily/period")
def resolve_daily_report(day: date | None = None):
    return resolve_report_period(day, utc_now()).metadata()


@router.get("/reports/daily")
def report_preview(db: Db, day: date | None = None):
    return daily_sales(db, resolve_report_period(day, utc_now()))


def report_status(report: SalesReport):
    return {
        "id": report.id,
        "status": report.status,
        "attempts": report.attempts,
        "last_error": report.last_error,
        "sent_at": report.sent_at,
    }


@router.post("/reports/daily", status_code=202)
def queue_report(payload: ReportRequest, db: Db, response: Response):
    period = resolve_report_period(payload.day, utc_now())
    if payload.language and not settings.demo_mode:
        raise HTTPException(422, "report_language_override_disabled")
    recipient = settings.report_recipient.lower()
    with db.begin():
        workspace_lock(db)
        existing = db.scalar(
            select(SalesReport).where(
                SalesReport.period_start == period.start,
                SalesReport.period_end == period.end,
                SalesReport.recipient == recipient,
            )
        )
        if existing:
            response.status_code = 200
            return {"outcome": "already_queued", **report_status(existing)}
        metrics = daily_sales(db, period)
        subject, body = render_report(metrics, payload.language or settings.report_language)
        now = utc_now()
        report = SalesReport(
            period_start=period.start,
            period_end=period.end,
            local_day=period.day,
            recipient=recipient,
            subject=subject,
            body=body,
            metrics=metrics,
            created_at=now,
            next_attempt_at=now,
        )
        db.add(report)
        db.flush()
        return {"outcome": "queued", **report_status(report)}


@router.get("/reports/{report_id}")
def read_report_status(report_id: int, db: Db):
    report = db.get(SalesReport, report_id)
    if report is None:
        raise HTTPException(404, "report_not_found")
    return report_status(report)


@router.post("/reports/{report_id}/retry")
def retry_report(report_id: int, db: Db):
    with db.begin():
        report = db.get(SalesReport, report_id, with_for_update=True)
        if report is None:
            raise HTTPException(404, "report_not_found")
        if report.status == "failed":
            report.status = "pending"
            report.attempts = 0
            report.next_attempt_at = utc_now()
        return report_status(report)


def read_n8n(path: str):
    headers = {"X-N8N-API-KEY": settings.n8n_status_key} if path.startswith("/api/") else {}
    try:
        with urlopen(
            Request(settings.n8n_internal_url + path, headers=headers), timeout=1
        ) as result:
            return json.load(result)
    except (OSError, ValueError, URLError):
        return None


@operator_router.get("/settings/n8n")
def n8n_status():
    available = bool(settings.n8n_internal_url and read_n8n("/healthz/readiness"))
    workflows = []
    for key, identifier in WORKFLOWS.items():
        metadata = None
        recent = None
        if available and settings.n8n_status_key:
            metadata = read_n8n(f"/api/v1/workflows/{identifier}")
            query = urlencode({"workflowId": identifier, "limit": 3, "includeData": "false"})
            runs = read_n8n(f"/api/v1/executions?{query}")
            if isinstance(runs, dict):
                recent = [
                    {
                        "status": run.get("status"),
                        "started_at": run.get("startedAt"),
                        "stopped_at": run.get("stoppedAt"),
                    }
                    for run in runs.get("data", [])
                ]
        workflows.append(
            {"key": key, "enabled": metadata.get("active") if metadata else None, "recent": recent}
        )
    return {
        "available": available,
        "editor_url": settings.n8n_editor_url if available else None,
        "workflows": workflows,
    }
