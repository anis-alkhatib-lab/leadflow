from datetime import datetime, timedelta

from sqlalchemy import and_

from app.models import Lead

NEW_STAGE = "new"
OVERDUE_AGE = timedelta(hours=24)


def is_overdue(lead: Lead, now: datetime) -> bool:
    return lead.stage == NEW_STAGE and lead.created_at <= now - OVERDUE_AGE


def overdue_condition(now: datetime):
    return and_(Lead.stage == NEW_STAGE, Lead.created_at <= now - OVERDUE_AGE)
