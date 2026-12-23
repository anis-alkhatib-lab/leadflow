import smtplib
from datetime import datetime, timedelta
from email.message import EmailMessage

from sqlalchemy import exists, select, text
from sqlalchemy.orm import Session

from app.db import SessionLocal, clock, settings, utc_now, workspace_lock
from app.models import DeliveryAttempt, Lead, Notification, SalesReport
from app.overdue import NEW_STAGE, is_overdue, overdue_condition


def _cancel_if_obsolete(notification: Notification, lead: Lead) -> bool:
    if notification.kind == "follow_up" or (
        notification.kind == "reminder" and (lead.stage != NEW_STAGE or lead.agent_id is None)
    ):
        notification.status = "cancelled"
        return True
    return False


def cancel_obsolete(db: Session, lead: Lead) -> None:
    notifications = db.scalars(
        select(Notification)
        .where(
            Notification.lead_id == lead.id,
            Notification.kind.in_(("reminder", "follow_up")),
            Notification.status.in_(("pending", "failed")),
        )
        .with_for_update()
    )
    for notification in notifications:
        _cancel_if_obsolete(notification, lead)


def retry_delivery(db: Session, identifier: int) -> str | None:
    workspace_lock(db)
    row = db.scalar(select(Notification).where(Notification.id == identifier).with_for_update())
    if row is None:
        return None
    if row.status == "failed" and not _cancel_if_obsolete(row, db.get_one(Lead, row.lead_id)):
        row.status = "pending"
    return row.status


def queue_notification(db: Session, lead: Lead, kind: str, now: datetime):
    if not lead.agent:
        return
    labels = {
        "assignment": ("New lead assigned", "تم تعيين عميل محتمل"),
        "reminder": ("24-hour lead reminder", "تذكير بعميل محتمل بعد ٢٤ ساعة"),
    }
    title = labels[kind][lead.locale == "ar"]
    notification = Notification(
        lead_id=lead.id,
        kind=kind,
        occurrence="",
        recipient=lead.agent.email,
        subject=f"{title} · {lead.name}",
        created_at=now,
        body=f"{title}\n{lead.name}\n{lead.email or lead.phone}\n\n{lead.inquiry}",
    )
    db.add(notification)
    return notification


def reminder_candidates(now: datetime):
    has_reminder = exists().where(
        Notification.lead_id == Lead.id,
        Notification.kind == "reminder",
        Notification.status != "cancelled",
    )
    return select(Lead).where(overdue_condition(now), ~has_reminder)


def queue_reminder(db: Session, lead: Lead, now: datetime):
    existing = db.scalar(
        select(Notification)
        .where(
            Notification.lead_id == lead.id,
            Notification.kind == "reminder",
        )
        .with_for_update()
    )
    if existing is None:
        return queue_notification(db, lead, "reminder", now)
    if existing.status == "cancelled":
        existing.status = "pending"
    return existing


def queue_due(db: Session, now: datetime):
    new_leads = db.scalars(reminder_candidates(now).where(Lead.agent_id.is_not(None)))
    for lead in new_leads:
        queue_reminder(db, lead, now)


def send_message(notification: Notification | SalesReport):
    message = EmailMessage()
    message["From"] = settings.smtp_sender
    message["To"] = notification.recipient
    message["Subject"] = notification.subject
    created = notification.created_at.strftime("%Y%m%d%H%M%S%f")
    kind = "report" if isinstance(notification, SalesReport) else "notification"
    message["Message-ID"] = f"<{kind}-{notification.id}-{created}@leadflow.local>"
    if isinstance(notification, SalesReport):
        message.set_content(notification.subject)
        message.add_alternative(notification.body, subtype="html")
    else:
        message.set_content(notification.body)
    smtp = smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=4)
    try:
        smtp.send_message(message)
    finally:
        # A dropped QUIT after SMTP accepted DATA must not mark the delivery failed.
        smtp.close()


def deliver_pending(db: Session, now: datetime | None, send=send_message, batch: int = 100):
    pending = list(
        db.scalars(
            select(Notification.id)
            .where(Notification.status == "pending")
            .order_by(Notification.id)
            .limit(batch)
        )
    )
    db.commit()
    for identifier in pending:
        with db.begin():
            workspace_lock(db)
            row = db.scalar(
                select(Notification)
                .where(
                    Notification.id == identifier,
                    Notification.status == "pending",
                )
                .with_for_update(skip_locked=True)
            )
            if row is None:
                continue
            lead = db.get_one(Lead, row.lead_id)
            if _cancel_if_obsolete(row, lead):
                continue
            delivery_time = now or clock(db)
            if row.kind == "reminder" and not is_overdue(lead, delivery_time):
                continue
            row.attempts += 1
            try:
                send(row)
            except (OSError, smtplib.SMTPException) as exc:
                row.status = "failed"
                row.last_error = str(exc)[:500]
            else:
                row.status = "sent"
                row.last_error = None
                row.sent_at = delivery_time
            db.add(
                DeliveryAttempt(
                    notification_id=row.id,
                    status=row.status,
                    error=row.last_error,
                    created_at=delivery_time,
                )
            )


def deliver_reports(db: Session, send=send_message, batch: int = 20):
    now = utc_now()
    due = (SalesReport.status == "pending", SalesReport.next_attempt_at <= now)
    identifiers = list(
        db.scalars(select(SalesReport.id).where(*due).order_by(SalesReport.id).limit(batch))
    )
    db.commit()
    for identifier in identifiers:
        with db.begin():
            report = db.scalar(
                select(SalesReport)
                .where(SalesReport.id == identifier, *due)
                .with_for_update(skip_locked=True)
            )
            if report is None:
                continue
            report.attempts += 1
            try:
                send(report)
            except (OSError, smtplib.SMTPException) as exc:
                report.last_error = type(exc).__name__
                report.next_attempt_at = now + timedelta(seconds=30 * report.attempts)
                if report.attempts >= 3:
                    report.status = "failed"
            else:
                report.status = "sent"
                report.last_error = None
                report.sent_at = now


def run_tick(now: datetime | None = None, session_factory=SessionLocal, send=send_message):
    with session_factory() as db:
        with db.begin():
            workspace_lock(db)
            queue_due(db, now or clock(db))
        deliver_pending(db, now, send=send)
        deliver_reports(db, send=send)


def start_worker_lock(connection):
    return connection.scalar(text("SELECT pg_try_advisory_lock(415022)"))
