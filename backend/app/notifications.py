import smtplib
from datetime import datetime, timedelta
from email.message import EmailMessage

from sqlalchemy import exists, select, text
from sqlalchemy.orm import Session

from app.db import SessionLocal, clock, settings, workspace_lock
from app.models import OPEN_STAGES, DeliveryAttempt, Lead, Notification


def notification_is_current(notification: Notification, lead: Lead) -> bool:
    if notification.kind == "reminder":
        return lead.stage == "new"
    if notification.kind == "follow_up":
        return (
            lead.stage in OPEN_STAGES
            and lead.follow_up_at is not None
            and notification.occurrence == lead.follow_up_at.isoformat()
        )
    return True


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
        if not notification_is_current(notification, lead):
            notification.status = "cancelled"


def queue_notification(db: Session, lead: Lead, kind: str, now: datetime, occurrence: str = ""):
    if not lead.agent:
        return
    labels = {
        "assignment": ("New lead assigned", "تم تعيين عميل محتمل"),
        "reminder": ("24-hour lead reminder", "تذكير بعميل محتمل بعد ٢٤ ساعة"),
        "follow_up": ("Scheduled follow-up", "موعد متابعة مجدول"),
    }
    title = labels[kind][lead.locale == "ar"]
    db.add(
        Notification(
            lead_id=lead.id,
            kind=kind,
            occurrence=occurrence,
            recipient=lead.agent.email,
            subject=f"{title} · {lead.name}",
            created_at=now,
            body=f"{title}\n{lead.name}\n{lead.email or lead.phone}\n\n{lead.inquiry}",
        )
    )


def queue_due(db: Session, now: datetime):
    has_reminder = exists().where(Notification.lead_id == Lead.id, Notification.kind == "reminder")
    new_leads = db.scalars(
        select(Lead).where(
            Lead.stage == "new",
            Lead.agent_id.is_not(None),
            Lead.created_at <= now - timedelta(hours=24),
            ~has_reminder,
        )
    )
    for lead in new_leads:
        queue_notification(db, lead, "reminder", now)

    scheduled = list(
        db.scalars(
            select(Lead).where(
                Lead.stage.in_(OPEN_STAGES),
                Lead.agent_id.is_not(None),
                Lead.follow_up_at <= now,
            )
        )
    )
    existing = {
        (notification.lead_id, notification.occurrence): notification
        for notification in db.scalars(
            select(Notification).where(
                Notification.kind == "follow_up",
                Notification.lead_id.in_([lead.id for lead in scheduled]),
            )
        )
    }
    for lead in scheduled:
        occurrence = lead.follow_up_at.isoformat()
        notification = existing.get((lead.id, occurrence))
        if notification is None:
            queue_notification(db, lead, "follow_up", now, occurrence)
        elif notification.status == "cancelled":
            notification.status = "pending"


def send_message(notification: Notification):
    message = EmailMessage()
    message["From"] = settings.smtp_sender
    message["To"] = notification.recipient
    message["Subject"] = notification.subject
    created = notification.created_at.strftime("%Y%m%d%H%M%S%f")
    message["Message-ID"] = f"<notification-{notification.id}-{created}@leadflow.local>"
    message.set_content(notification.body)
    smtp = smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=4)
    try:
        smtp.send_message(message)
    finally:
        # A dropped QUIT after SMTP accepted DATA must not mark the delivery failed.
        smtp.close()


def deliver_pending(db: Session, now: datetime, send=send_message, batch: int = 100):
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
            if not notification_is_current(row, db.get_one(Lead, row.lead_id)):
                row.status = "cancelled"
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
                row.sent_at = now
            db.add(
                DeliveryAttempt(
                    notification_id=row.id,
                    status=row.status,
                    error=row.last_error,
                    created_at=now,
                )
            )


def run_tick(now: datetime | None = None, session_factory=SessionLocal, send=send_message):
    with session_factory() as db:
        with db.begin():
            workspace_lock(db)
            effective_time = now or clock(db)
            queue_due(db, effective_time)
        deliver_pending(db, effective_time, send=send)


def start_worker_lock(connection):
    return connection.scalar(text("SELECT pg_try_advisory_lock(415022)"))
