from collections import Counter
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import and_, distinct, func, or_, select
from sqlalchemy.orm import Session

from app.db import clock
from app.leads import Filters, lead_view, overdue
from app.models import OPEN_STAGES, SOURCES, STAGES, Activity, Agent, Lead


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
    end = filters.date_to or now.date()
    start = filters.date_from or date.fromordinal(max(1, end.toordinal() - 29))
    end = max(start, end)
    span = max(1, (end - start).days + 1)
    bucket = max(1, (span + 29) // 30)
    buckets = Counter(
        (lead.created_at.date() - start).days // bucket
        for lead in leads
        if start <= lead.created_at.date() <= end
    )
    trend = [
        {"date": (start + timedelta(days=offset)).isoformat(), "count": buckets[offset // bucket]}
        for offset in range(0, span, bucket)
    ]
    return {
        "total": len(leads),
        "overdue": sum(overdue(lead, now) for lead in leads),
        "won_rate": won_rate(stages["won"], len(leads)),
        "unassigned": sum(lead.agent_id is None for lead in leads),
        "stages": [{"key": stage, "count": stages[stage]} for stage in STAGES],
        "sources": [{"key": source, "count": sources[source]} for source in SOURCES],
        "trend": trend,
        "recent": [lead_view(lead, now) for lead in leads[:5]],
    }


def report_period(day: date, zone: ZoneInfo) -> tuple[datetime, datetime]:
    return tuple(
        datetime.combine(boundary, time.min, zone).astimezone(UTC)
        for boundary in (day, day + timedelta(days=1))
    )


def daily_sales(db: Session, day: date, zone: ZoneInfo):
    start, end = report_period(day, zone)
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
    follow_up_due = and_(open_lead, Lead.follow_up_at <= now)
    untouched = and_(Lead.stage == "new", Lead.created_at <= now - timedelta(hours=24))
    total, won, open_count, unassigned, outstanding, overdue_count = db.execute(
        select(
            func.count(Lead.id),
            func.count().filter(Lead.stage == "won"),
            func.count().filter(open_lead),
            func.count().filter(open_lead, Lead.agent_id.is_(None)),
            func.count().filter(follow_up_due),
            func.count().filter(or_(follow_up_due, untouched)),
        ).select_from(Lead)
    ).one()
    return {
        "period": {
            "day": day.isoformat(),
            "timezone": zone.key,
            "start": start.isoformat(),
            "end": end.isoformat(),
        },
        "activity": {"new": created, **{stage: transitions.get(stage, 0) for stage in STAGES[1:]}},
        "pipeline": {
            "as_of": now.isoformat(),
            "open": open_count,
            "unassigned": unassigned,
            "outstanding_follow_ups": outstanding,
            "overdue": overdue_count,
        },
        "cumulative": {"total": total, "won": won, "conversion_rate": won_rate(won, total)},
        "sources": [{"key": key, "count": source_counts.get(key, 0)} for key in SOURCES],
        "agents": [
            {"id": identifier, "name": name, "count": count} for identifier, name, count in agents
        ],
    }
