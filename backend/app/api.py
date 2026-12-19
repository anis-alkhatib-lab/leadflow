import csv
from dataclasses import asdict
from datetime import date
from hmac import compare_digest
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, File, Header, HTTPException, Query, Response, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.automation import operator_router
from app.automation import router as automation_router
from app.db import Db, clock, settings, workspace_lock
from app.imports import import_csv, validation_errors
from app.leads import Filters, activity, assign, categorize, ingest, lead_view, list_leads, matches
from app.models import Activity, Agent, DeliveryAttempt, Lead, Notification, SourceEvent, Workspace
from app.notifications import cancel_obsolete, notification_is_current
from app.reporting import dashboard
from app.schemas import (
    AgentInput,
    AgentView,
    Category,
    ClockInput,
    LeadInput,
    RulesInput,
    Source,
    Stage,
    StageInput,
    WebhookInput,
)

app = FastAPI(title="LeadFlow", version="1.0.0")
app.include_router(automation_router)
app.include_router(operator_router)


@app.exception_handler(RequestValidationError)
async def invalid_request(_request, exc):
    return JSONResponse(status_code=422, content={"detail": validation_errors(exc.errors())})


def get_record(db, model, identifier):
    record = db.get(model, identifier)
    if record is None:
        raise HTTPException(404, "not_found")
    return record


def filters(
    source: Source | None = None,
    agent: Annotated[int | None, Query(ge=0)] = None,
    date_from: date | None = None,
    date_to: date | None = None,
    stage: Stage | None = None,
    category: Category | None = None,
    q: Annotated[str, Query(max_length=120)] = "",
) -> Filters:
    if date_from and date_to and date_from > date_to:
        raise HTTPException(422, "invalid_date_range")
    return Filters(source, agent, date_from, date_to, stage, category, q)


FilterQuery = Annotated[Filters, Depends(filters)]


@app.get("/health")
def health(db: Db):
    db.execute(text("SELECT 1"))
    return {"status": "ok"}


@app.get("/leads")
def leads(
    db: Db,
    selected: FilterQuery,
    page: Annotated[int, Query(ge=1)] = 1,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    sort: Literal["newest", "oldest", "name", "stage"] = "newest",
):
    return list_leads(db, selected, page, limit, sort)


@app.get("/leads/{identifier}")
def lead_details(identifier: int, db: Db):
    lead = get_record(db, Lead, identifier)
    history = db.scalars(
        select(Activity)
        .where(Activity.lead_id == identifier)
        .order_by(Activity.created_at.desc(), Activity.id.desc())
    )
    return {"lead": lead_view(lead, clock(db)), "activity": list(history)}


@app.post("/leads")
def create_lead(payload: LeadInput, db: Db, response: Response):
    with db.begin():
        result = ingest(db, payload, "manual")
    response.status_code = 201 if result.outcome == "created" else 409
    return asdict(result)


@app.put("/leads/{identifier}")
def edit_lead(identifier: int, payload: LeadInput, db: Db, response: Response):
    with db.begin():
        workspace_lock(db)
        lead = get_record(db, Lead, identifier)
        found = matches(db, payload)
        if any(match != identifier for match in found):
            response.status_code = 409
            outcome = "conflict" if len(found) > 1 else "duplicate"
            db.add(
                SourceEvent(
                    source="manual",
                    lead_id=identifier,
                    outcome=outcome,
                    conflict_ids=found if len(found) > 1 else [],
                    created_at=clock(db),
                )
            )
            return {
                "outcome": outcome,
                "lead_id": found[0] if len(found) == 1 else None,
                "conflict_ids": found if len(found) > 1 else [],
            }
        now = clock(db)
        changes = payload.model_dump()
        if any(getattr(lead, key) != value for key, value in changes.items()):
            rescheduled = lead.follow_up_at != payload.follow_up_at
            if rescheduled:
                activity(db, lead, "follow_up", now)
            for key, value in changes.items():
                setattr(lead, key, value)
            if rescheduled:
                cancel_obsolete(db, lead)
            lead.category = categorize(lead.inquiry, db.get_one(Workspace, 1).rules)
            activity(db, lead, "edited", now)
        return lead_view(lead, now)


@app.patch("/leads/{identifier}/stage")
def set_stage(identifier: int, payload: StageInput, db: Db):
    with db.begin():
        workspace_lock(db)
        lead = get_record(db, Lead, identifier)
        now = clock(db)
        if payload.stage != lead.stage:
            previous = lead.stage
            lead.stage = payload.stage
            activity(db, lead, "stage", now, previous)
            cancel_obsolete(db, lead)
        return lead_view(lead, now)


@app.post("/leads/{identifier}/assign")
def assign_lead(identifier: int, db: Db):
    with db.begin():
        workspace_lock(db)
        lead = get_record(db, Lead, identifier)
        now = clock(db)
        if lead.agent_id is None and not assign(db, lead, now):
            raise HTTPException(409, "no_active_agents")
        return lead_view(lead, now)


@app.post("/imports/csv")
def upload_csv(db: Db, file: Annotated[UploadFile, File()]):
    size = 2 * 1024 * 1024
    data = file.file.read(size + 1)
    if len(data) > size:
        raise HTTPException(413, "file_too_large")
    try:
        return import_csv(db, data)
    except UnicodeDecodeError as exc:
        raise HTTPException(422, "invalid_encoding") from exc
    except csv.Error as exc:
        raise HTTPException(422, "csv_syntax") from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.post("/webhooks/leads")
def webhook(
    payload: WebhookInput,
    db: Db,
    response: Response,
    authorization: Annotated[str | None, Header()] = None,
):
    expected = f"Bearer {settings.webhook_token}".encode()
    if not compare_digest((authorization or "").encode(), expected):
        raise HTTPException(401, "invalid_token")
    with db.begin():
        result = ingest(db, payload, "webhook", payload.event_id)
    response.status_code = 201 if result.outcome == "created" and not result.replayed else 200
    return asdict(result)


@app.get("/conflicts")
def conflicts(db: Db):
    return [
        dict(row)
        for row in db.execute(
            select(
                SourceEvent.id,
                SourceEvent.source,
                SourceEvent.external_id,
                SourceEvent.lead_id,
                SourceEvent.outcome,
                SourceEvent.conflict_ids,
                SourceEvent.resolved_at,
                SourceEvent.created_at,
            )
            .where(
                SourceEvent.outcome == "conflict",
                SourceEvent.resolved_at.is_(None),
            )
            .order_by(SourceEvent.id.desc())
        ).mappings()
    ]


@app.post("/conflicts/{identifier}/resolve")
def resolve_conflict(identifier: int, db: Db):
    with db.begin():
        workspace_lock(db)
        event = get_record(db, SourceEvent, identifier)
        if event.outcome != "conflict":
            raise HTTPException(404, "not_found")
        if event.resolved_at is None:
            event.resolved_at = clock(db)
    return {"resolved": True}


@app.get("/agents", response_model=list[AgentView])
def agents(db: Db):
    return list(db.scalars(select(Agent).order_by(Agent.id)))


def apply_agent(db: Session, payload: AgentInput, identifier: int | None):
    workspace_lock(db)
    record = get_record(db, Agent, identifier) if identifier else Agent()
    existing = db.scalar(select(Agent.id).where(Agent.email == payload.email))
    if existing is not None and existing != identifier:
        raise HTTPException(409, "agent_email_exists")
    for key, value in payload.model_dump().items():
        setattr(record, key, value)
    db.add(record)
    db.flush()
    return record


@app.post("/agents", status_code=201, response_model=AgentView)
def add_agent(payload: AgentInput, db: Db):
    with db.begin():
        return apply_agent(db, payload, None)


@app.put("/agents/{identifier}", response_model=AgentView)
def edit_agent(identifier: int, payload: AgentInput, db: Db):
    with db.begin():
        return apply_agent(db, payload, identifier)


@app.get("/dashboard")
def report(db: Db, selected: FilterQuery):
    return dashboard(db, selected)


@app.get("/settings")
def automation_settings(db: Db):
    state = db.get_one(Workspace, 1)
    return {
        "rules": state.rules,
        "clock_hours": state.clock_hours,
        "demo_mode": settings.demo_mode,
        "now": clock(db),
    }


@app.put("/settings/rules")
def update_rules(payload: RulesInput, db: Db):
    with db.begin():
        workspace_lock(db)
        db.get_one(Workspace, 1).rules = payload.model_dump()
    return payload


@app.put("/settings/clock")
def update_clock(payload: ClockInput, db: Db):
    if not settings.demo_mode:
        raise HTTPException(404, "not_found")
    with db.begin():
        workspace_lock(db)
        db.get_one(Workspace, 1).clock_hours = payload.hours
        return {"clock_hours": payload.hours, "now": clock(db)}


@app.get("/notifications")
def notification_history(
    db: Db,
    status: Literal["pending", "failed", "sent", "cancelled"] | None = None,
    page: Annotated[int, Query(ge=1)] = 1,
):
    conditions = [Notification.status == status] if status else []
    total = db.scalar(select(func.count()).select_from(Notification).where(*conditions))
    items = list(
        db.scalars(
            select(Notification)
            .where(*conditions)
            .order_by(Notification.id.desc())
            .limit(20)
            .offset((page - 1) * 20)
        )
    )
    return {"items": items, "total": total}


@app.get("/notifications/{identifier}/attempts")
def notification_attempts(identifier: int, db: Db):
    get_record(db, Notification, identifier)
    return list(
        db.scalars(
            select(DeliveryAttempt)
            .where(DeliveryAttempt.notification_id == identifier)
            .order_by(DeliveryAttempt.id.desc())
        )
    )


@app.post("/notifications/{identifier}/retry")
def retry_notification(identifier: int, db: Db):
    with db.begin():
        row = db.scalar(select(Notification).where(Notification.id == identifier).with_for_update())
        if row is None:
            raise HTTPException(404, "not_found")
        if row.status == "failed":
            row.status = (
                "pending"
                if notification_is_current(row, db.get_one(Lead, row.lead_id))
                else "cancelled"
            )
    return {"status": row.status}
