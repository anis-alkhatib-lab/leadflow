from collections import Counter
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import HTTPException
from sqlalchemy import distinct, func, select
from sqlalchemy.orm import Session

from app.db import clock, settings
from app.leads import Filters, lead_view
from app.models import OPEN_STAGES, SOURCES, STAGES, Activity, Agent, Lead
from app.overdue import is_overdue, overdue_condition


def won_rate(won: int, total: int) -> float | None:
    return round(won * 100 / total, 1) if total else None


def dashboard(db: Session, filters: Filters):
    now = clock(db)
    leads = list(
        db.scalars(
            select(Lead)
            .where(*filters.conditions())
            .order_by(Lead.created_at.desc(), Lead.id.desc())
        )
    )
    stages = Counter(lead.stage for lead in leads)
    sources = Counter(lead.source for lead in leads)
    return {
        "total": len(leads),
        "overdue": sum(is_overdue(lead, now) for lead in leads),
        "won_rate": won_rate(stages["won"], len(leads)),
        "unassigned": sum(lead.agent_id is None for lead in leads),
        "stages": [{"key": stage, "count": stages[stage]} for stage in STAGES],
        "sources": [{"key": source, "count": sources[source]} for source in SOURCES],
        "recent": [lead_view(lead, now) for lead in leads[:5]],
    }


def report_period(day: date, zone: ZoneInfo) -> tuple[datetime, datetime]:
    return tuple(
        datetime.combine(boundary, time.min, zone).astimezone(UTC)
        for boundary in (day, day + timedelta(days=1))
    )


@dataclass(frozen=True)
class ReportPeriod:
    day: date
    zone: ZoneInfo
    start: datetime
    end: datetime

    def metadata(self):
        return {
            "day": self.day.isoformat(),
            "timezone": self.zone.key,
            "start": self.start.isoformat(),
            "end": self.end.isoformat(),
        }


def resolve_report_period(day: date | None, now: datetime) -> ReportPeriod:
    try:
        zone = ZoneInfo(settings.report_timezone)
    except ZoneInfoNotFoundError as exc:
        raise HTTPException(503, "invalid_report_timezone_configuration") from exc
    today = now.astimezone(zone).date()
    if day is not None:
        earliest = date(2000, 1, 1) if settings.demo_mode else today - timedelta(days=2)
        if not earliest <= day < today:
            raise HTTPException(422, "invalid_report_day")
    resolved = day or today - timedelta(days=1)
    start, end = report_period(resolved, zone)
    return ReportPeriod(resolved, zone, start, end)


def daily_sales(db: Session, period: ReportPeriod):
    start, end = period.start, period.end
    cohort = (Lead.created_at >= start, Lead.created_at < end)
    source_counts = dict(
        db.execute(select(Lead.source, func.count()).where(*cohort).group_by(Lead.source))
        .tuples()
        .all()
    )
    created = sum(source_counts.values())
    transitions = dict(
        db.execute(
            select(Activity.stage, func.count(distinct(Activity.lead_id)))
            .where(
                Activity.kind == "stage", Activity.created_at >= start, Activity.created_at < end
            )
            .group_by(Activity.stage)
        )
        .tuples()
        .all()
    )
    agents = db.execute(
        select(Lead.agent_id, Agent.name, func.count(Lead.id))
        .outerjoin(Agent, Agent.id == Lead.agent_id)
        .where(*cohort)
        .group_by(Lead.agent_id, Agent.name)
        .order_by(Lead.agent_id.nulls_last())
    )
    now = clock(db)
    open_lead = Lead.stage.in_(OPEN_STAGES)
    total, won, open_count, unassigned, overdue_count = db.execute(
        select(
            func.count(Lead.id),
            func.count().filter(Lead.stage == "won"),
            func.count().filter(open_lead),
            func.count().filter(open_lead, Lead.agent_id.is_(None)),
            func.count().filter(overdue_condition(now)),
        ).select_from(Lead)
    ).one()
    return {
        "period": period.metadata(),
        "activity": {"new": created, **{stage: transitions.get(stage, 0) for stage in STAGES[1:]}},
        "pipeline": {
            "as_of": now.isoformat(),
            "open": open_count,
            "unassigned": unassigned,
            "overdue": overdue_count,
        },
        "cumulative": {"total": total, "won": won, "conversion_rate": won_rate(won, total)},
        "sources": [{"key": key, "count": source_counts.get(key, 0)} for key in SOURCES],
        "agents": [
            {"id": identifier, "name": name, "count": count} for identifier, name, count in agents
        ],
    }
