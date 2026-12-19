import json
from dataclasses import asdict
from datetime import date, timedelta
from hashlib import sha256
from hmac import compare_digest
from typing import Annotated
from urllib.error import URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Response
from pydantic import BaseModel, ConfigDict
from sqlalchemy import select

from app.db import Db, clock, settings, utc_now, workspace_lock
from app.leads import ingest
from app.models import Lead, Notification, SalesReport
from app.notifications import queue_reminder, reminder_candidates
from app.report_email import render_report
from app.reporting import daily_sales, report_period
from app.schemas import Language, WebhookInput

WORKFLOWS = {
    "intake": "LFIntakeV1",
    "followUp": "LFFollowupV1",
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
def intake(payload: WebhookInput, db: Db, response: Response):
    fingerprint = sha256(payload.model_dump_json(exclude={"event_id"}).encode()).hexdigest()
    with db.begin():
        result = ingest(
            db,
            payload,
            "webhook",
            payload.event_id,
            enrich_duplicates=False,
            request_fingerprint=fingerprint,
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


def require_n8n_owner():
    if settings.reminder_owner != "n8n":
        raise HTTPException(409, "leadflow_owns_reminders")


@router.get("/reminders", dependencies=[Depends(require_n8n_owner)])
def reminders(
    db: Db, after: Annotated[int, Query(ge=0)] = 0, limit: Annotated[int, Query(ge=1, le=100)] = 50
):
    records = list(
        db.scalars(
            reminder_candidates(clock(db), settings.reminder_minutes)
            .where(Lead.id > after)
            .order_by(Lead.id)
            .limit(limit + 1)
        )
    )
    return {
        "items": [
            {"id": lead.id, "assigned": lead.agent_id is not None} for lead in records[:limit]
        ],
        "next_after": records[limit - 1].id if len(records) > limit else None,
    }


@router.post("/reminders/{lead_id}", dependencies=[Depends(require_n8n_owner)])
def dispatch_reminder(lead_id: int, db: Db):
    with db.begin():
        workspace_lock(db)
        existing = db.scalar(
            select(Notification).where(
                Notification.lead_id == lead_id,
                Notification.kind == "reminder",
                Notification.status != "cancelled",
            )
        )
        if existing:
            return {"outcome": "already_queued", "id": existing.id, "status": existing.status}
        now = clock(db)
        lead = db.scalar(
            reminder_candidates(now, settings.reminder_minutes).where(Lead.id == lead_id)
        )
        if lead is None:
            return {"outcome": "ineligible"}
        if lead.agent_id is None:
            return {"outcome": "unassigned"}
        notification = queue_reminder(db, lead, now)
        db.flush()
        return {"outcome": "queued", "id": notification.id, "status": notification.status}


class ReportRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    day: date | None = None
    language: Language | None = None


def report_context(day: date | None):
    try:
        zone = ZoneInfo(settings.report_timezone)
    except ZoneInfoNotFoundError as exc:
        raise HTTPException(503, "invalid_report_timezone_configuration") from exc
    today = utc_now().astimezone(zone).date()
    if day is not None:
        earliest = date(2000, 1, 1) if settings.demo_mode else today - timedelta(days=2)
        if not earliest <= day < today:
            raise HTTPException(422, "invalid_report_day")
    return day or today - timedelta(days=1), zone


@router.get("/reports/daily")
def report_preview(db: Db, day: date | None = None):
    return daily_sales(db, *report_context(day))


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
    day, zone = report_context(payload.day)
    if payload.language and not settings.demo_mode:
        raise HTTPException(422, "report_language_override_disabled")
    start, end = report_period(day, zone)
    recipient = settings.report_recipient.lower()
    with db.begin():
        workspace_lock(db)
        existing = db.scalar(
            select(SalesReport).where(
                SalesReport.period_start == start,
                SalesReport.period_end == end,
                SalesReport.recipient == recipient,
            )
        )
        if existing:
            response.status_code = 200
            return {"outcome": "already_queued", **report_status(existing)}
        metrics = daily_sales(db, day, zone)
        subject, body = render_report(metrics, payload.language or settings.report_language)
        now = utc_now()
        report = SalesReport(
            period_start=start,
            period_end=end,
            local_day=day,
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
        "reminder_owner": settings.reminder_owner,
        "workflows": workflows,
    }
