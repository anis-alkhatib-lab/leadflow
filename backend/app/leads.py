import re
import unicodedata
from dataclasses import dataclass
from datetime import UTC, date, datetime, time
from typing import Literal

from sqlalchemy import case, false, func, or_, select
from sqlalchemy.orm import Session

from app.db import clock, workspace_lock
from app.models import STAGES, Activity, Agent, Lead, SourceEvent, Workspace
from app.notifications import cancel_obsolete, queue_notification
from app.overdue import is_overdue, overdue_condition
from app.schemas import InquiryInput, LeadInput, LeadView, Stage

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


def matches(db: Session, data: InquiryInput) -> list[int]:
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


def _assign_next_owner(db: Session, lead: Lead, now: datetime) -> None:
    workspace = db.get_one(Workspace, 1)
    agents = list(db.scalars(select(Agent).where(Agent.active).order_by(Agent.id)))
    if not agents or lead.agent_id is not None:
        return
    agent = next((a for a in agents if a.id > (workspace.last_agent_id or 0)), agents[0])
    workspace.last_agent_id = agent.id
    lead.agent = agent
    db.flush()
    activity(db, lead, "assigned", now)
    queue_notification(db, lead, "assignment", now)


@dataclass
class IntakeResult:
    outcome: str
    lead_id: int | None
    conflict_ids: list[int]
    replayed: bool = False


def ingest(
    db: Session,
    data: InquiryInput,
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
        fields = data.model_dump(exclude={"event_id", "follow_up_at"})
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
        _assign_next_owner(db, lead, now)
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


@dataclass
class EditConflict:
    outcome: str
    lead_id: int | None
    conflict_ids: list[int]


def update_lead(db: Session, identifier: int, data: LeadInput) -> LeadView | EditConflict | None:
    workspace_lock(db)
    lead = db.get(Lead, identifier)
    if lead is None:
        return None

    now = clock(db)
    found = matches(db, data)
    if any(match != identifier for match in found):
        conflict_ids = found if len(found) > 1 else []
        outcome = "conflict" if conflict_ids else "duplicate"
        db.add(
            SourceEvent(
                source="manual",
                lead_id=identifier,
                outcome=outcome,
                conflict_ids=conflict_ids,
                created_at=now,
            )
        )
        return EditConflict(outcome, None if conflict_ids else found[0], conflict_ids)

    changes = data.model_dump(exclude={"follow_up_at"})
    if any(getattr(lead, key) != value for key, value in changes.items()):
        for key, value in changes.items():
            setattr(lead, key, value)
        lead.category = categorize(lead.inquiry, db.get_one(Workspace, 1).rules)
        activity(db, lead, "edited", now)
    return lead_view(lead, now)


def change_stage(db: Session, identifier: int, stage: Stage) -> LeadView | None:
    workspace_lock(db)
    lead = db.get(Lead, identifier)
    if lead is None:
        return None

    now = clock(db)
    if stage != lead.stage:
        previous = lead.stage
        lead.stage = stage
        activity(db, lead, "stage", now, previous)
        cancel_obsolete(db, lead)
    return lead_view(lead, now)


def assign_owner(db: Session, identifier: int) -> LeadView | None:
    workspace_lock(db)
    lead = db.get(Lead, identifier)
    if lead is None:
        return None

    now = clock(db)
    if lead.agent_id is None:
        _assign_next_owner(db, lead, now)
    return lead_view(lead, now)


def lead_view(lead: Lead, now: datetime) -> LeadView:
    view = LeadView.model_validate(lead)
    view.overdue = is_overdue(lead, now)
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


QueueView = Literal["all", "overdue", "unassigned"]


def list_leads(
    db: Session, filters: Filters, page: int, limit: int, sort: str, queue: QueueView | None = None
):
    now = clock(db)
    conditions = list(filters.conditions())
    overdue = overdue_condition(now)
    unassigned = Lead.agent_id.is_(None)
    if queue == "overdue":
        conditions.append(overdue)
    if queue == "unassigned":
        conditions.append(unassigned)
    orders = {
        "newest": Lead.created_at.desc(),
        "oldest": Lead.created_at.asc(),
        "name": func.lower(Lead.name).asc(),
        "stage": case({stage: index for index, stage in enumerate(STAGES)}, value=Lead.stage),
    }
    order = [orders[sort], Lead.id.desc()]
    if queue is not None:
        order = [overdue.desc(), unassigned.desc(), *order]
    count = db.scalar(select(func.count()).select_from(Lead).where(*conditions))
    records = db.scalars(
        select(Lead).where(*conditions).order_by(*order).limit(limit).offset((page - 1) * limit)
    )
    return {"items": [lead_view(lead, now) for lead in records], "total": count}
