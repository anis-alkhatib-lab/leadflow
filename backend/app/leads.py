import re
import unicodedata
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta

from sqlalchemy import case, false, func, or_, select
from sqlalchemy.orm import Session

from app.db import clock, workspace_lock
from app.models import OPEN_STAGES, STAGES, Activity, Agent, Lead, SourceEvent, Workspace
from app.notifications import queue_notification
from app.schemas import LeadInput, LeadView

ARABIC_LETTERS = str.maketrans("أإآٱ", "اااا", "ـ")


def keyword_text(value: str) -> str:
    value = unicodedata.normalize("NFKC", value).casefold().translate(ARABIC_LETTERS)
    return re.sub(r"[\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06ed]", "", value)


def categorize(inquiry: str, rules: dict) -> str:
    normalized = keyword_text(inquiry)
    for category in ("sales", "rental"):
        for keyword in rules[category]:
            term = keyword_text(keyword)
            if not term:
                continue
            prefix = (
                r"(?:[وف]?(?:لل|[بكل]?ال|[بكل])?)" if re.match(r"[\u0621-\u064a]", term) else ""
            )
            if re.search(rf"(?<!\w){prefix}{re.escape(term)}(?!\w)", normalized):
                return category
    return "other"


def matches(db: Session, data: LeadInput) -> list[int]:
    clauses = []
    if data.email:
        clauses.append(Lead.email == data.email)
    if data.phone:
        clauses.append(Lead.phone == data.phone)
    query = select(Lead.id).where(or_(false(), *clauses)).order_by(Lead.id)
    return list(db.scalars(query))


def activity(db: Session, lead: Lead, kind: str, now: datetime, previous: str | None = None):
    db.add(
        Activity(
            lead_id=lead.id,
            kind=kind,
            created_at=now,
            previous_stage=previous,
            stage=lead.stage if kind in {"created", "stage"} else None,
        )
    )


def assign(db: Session, lead: Lead, now: datetime) -> bool:
    workspace = db.get_one(Workspace, 1)
    agents = list(db.scalars(select(Agent).where(Agent.active).order_by(Agent.id)))
    if not agents or lead.agent_id is not None:
        return False
    agent = next((a for a in agents if a.id > (workspace.last_agent_id or 0)), agents[0])
    workspace.last_agent_id = agent.id
    lead.agent = agent
    db.flush()
    activity(db, lead, "assigned", now)
    queue_notification(db, lead, "assignment", now)
    return True


@dataclass
class IntakeResult:
    outcome: str
    lead_id: int | None
    conflict_ids: list[int]
    replayed: bool = False


def ingest(
    db: Session,
    data: LeadInput,
    source: str,
    event_id: str | None = None,
    *,
    enrich_duplicates=True,
    request_fingerprint: str | None = None,
) -> IntakeResult:
    workspace_lock(db)
    if event_id is not None:
        stored = db.scalar(
            select(SourceEvent).where(
                SourceEvent.source == source,
                SourceEvent.external_id == event_id,
            )
        )
        if stored:
            if request_fingerprint and stored.request_fingerprint not in (
                None,
                request_fingerprint,
            ):
                return IntakeResult("event_id_conflict", None, [])
            return IntakeResult(stored.outcome, stored.lead_id, stored.conflict_ids, True)

    now = clock(db)
    found = matches(db, data)
    conflicts = found if len(found) > 1 else []
    if conflicts:
        outcome, lead_id = "conflict", None
    elif found:
        outcome, lead_id = "duplicate", found[0]
    else:
        fields = data.model_dump(exclude={"event_id"})
        lead = Lead(
            **fields,
            source=source,
            stage="new",
            created_at=now,
            category=categorize(data.inquiry, db.get_one(Workspace, 1).rules),
        )
        db.add(lead)
        db.flush()
        activity(db, lead, "created", now)
        assign(db, lead, now)
        outcome, lead_id = "created", lead.id
    if outcome == "duplicate" and enrich_duplicates:
        lead = db.get_one(Lead, lead_id)
        if lead.email is None and data.email:
            lead.email = data.email
            activity(db, lead, "edited", now)
        elif lead.phone is None and data.phone:
            lead.phone = data.phone
            activity(db, lead, "edited", now)
    db.add(
        SourceEvent(
            source=source,
            external_id=event_id,
            request_fingerprint=request_fingerprint,
            lead_id=lead_id,
            outcome=outcome,
            conflict_ids=conflicts,
            created_at=now,
        )
    )
    return IntakeResult(outcome, lead_id, conflicts)


def overdue(lead: Lead, now: datetime) -> bool:
    return bool(
        (lead.stage == "new" and lead.created_at + timedelta(hours=24) <= now)
        or (lead.stage in OPEN_STAGES and lead.follow_up_at and lead.follow_up_at <= now)
    )


def lead_view(lead: Lead, now: datetime) -> LeadView:
    view = LeadView.model_validate(lead)
    view.overdue = overdue(lead, now)
    return view


@dataclass
class Filters:
    source: str | None = None
    agent: int | None = None
    date_from: date | None = None
    date_to: date | None = None
    stage: str | None = None
    category: str | None = None
    q: str = ""

    def conditions(self):
        if self.source:
            yield Lead.source == self.source
        if self.agent is not None:
            yield Lead.agent_id == self.agent if self.agent else Lead.agent_id.is_(None)
        if self.date_from:
            yield Lead.created_at >= datetime.combine(self.date_from, time.min, UTC)
        if self.date_to:
            yield Lead.created_at <= datetime.combine(self.date_to, time.max, UTC)
        if self.stage:
            yield Lead.stage == self.stage
        if self.category:
            yield Lead.category == self.category
        if query := self.q.strip():
            yield or_(
                *[
                    column.icontains(query, autoescape=True)
                    for column in (Lead.name, Lead.email, Lead.phone, Lead.company, Lead.city)
                ]
            )


def list_leads(db: Session, filters: Filters, page: int, limit: int, sort: str):
    conditions = list(filters.conditions())
    orders = {
        "newest": Lead.created_at.desc(),
        "oldest": Lead.created_at.asc(),
        "name": func.lower(Lead.name).asc(),
        "stage": case({stage: index for index, stage in enumerate(STAGES)}, value=Lead.stage),
    }
    count = db.scalar(select(func.count()).select_from(Lead).where(*conditions))
    records = db.scalars(
        select(Lead)
        .where(*conditions)
        .order_by(orders[sort], Lead.id.desc())
        .limit(limit)
        .offset((page - 1) * limit)
    )
    now = clock(db)
    return {"items": [lead_view(lead, now) for lead in records], "total": count}
