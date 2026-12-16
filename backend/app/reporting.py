from collections import Counter
from datetime import date, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import clock
from app.leads import Filters, lead_view, overdue
from app.models import SOURCES, STAGES, Lead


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
        "won_rate": round(stages["won"] * 100 / len(leads), 1) if leads else None,
        "unassigned": sum(lead.agent_id is None for lead in leads),
        "stages": [{"key": stage, "count": stages[stage]} for stage in STAGES],
        "sources": [{"key": source, "count": sources[source]} for source in SOURCES],
        "trend": trend,
        "recent": [lead_view(lead, now) for lead in leads[:5]],
    }
