import argparse
from datetime import timedelta
from random import Random
from urllib.request import Request, urlopen

from sqlalchemy import delete, func, select

from app.db import SessionLocal, settings, utc_now, workspace_lock
from app.leads import activity
from app.models import (
    RULES,
    Activity,
    Agent,
    DeliveryAttempt,
    Lead,
    Notification,
    SalesReport,
    SourceEvent,
    Workspace,
)

AGENTS = [
    ("Sara Al Harbi", "sara@example.com"),
    ("عمر المنصوري", "omar@example.com"),
    ("Layla Haddad", "layla@example.com"),
    ("نورة العتيبي", "noura@example.com"),
    ("Khalid Al Mazrouei", "khalid@example.com"),
]
EN_FIRST = (
    "Amal",
    "Faisal",
    "Hessa",
    "Mariam",
    "Yousef",
    "Rashid",
    "Dana",
    "Ibrahim",
    "Reem",
    "Tariq",
)
EN_LAST = (
    "Al Mansouri",
    "Al Otaibi",
    "Al Qahtani",
    "Al Shehri",
    "Al Nuaimi",
    "Al Ghamdi",
    "Al Khaldi",
    "Al Rashed",
    "Al Nahyan",
)
AR_FIRST = ("ريم", "فيصل", "مي", "مريم", "يوسف", "راشد", "دانة", "إبراهيم", "هند", "طارق")
AR_LAST = (
    "المنصوري",
    "العتيبي",
    "القحطاني",
    "الشهري",
    "النعيمي",
    "الغامدي",
    "الخالدي",
    "الراشد",
    "الظاهري",
)
CITIES = (
    ("Riyadh", "الرياض"),
    ("Dubai", "دبي"),
    ("Jeddah", "جدة"),
    ("Abu Dhabi", "أبوظبي"),
    ("Dammam", "الدمام"),
    ("Sharjah", "الشارقة"),
)
COMPANIES = (
    ("Mizan Properties", "ميزان العقارية"),
    ("Wadi Retail", "وادي للتجزئة"),
    ("Sahm Advisory", "سهم للاستشارات"),
    ("Reef Hospitality", "ريف للضيافة"),
    ("Manar Holdings", "منار القابضة"),
    ("Naseem Logistics", "نسيم للخدمات اللوجستية"),
)
INQUIRIES = (
    (
        "sales",
        "Interested in buying a commercial unit near the business district.",
        "نرغب في شراء وحدة تجارية بالقرب من حي الأعمال.",
    ),
    (
        "rental",
        "Looking to rent office space with parking for a growing team.",
        "نبحث عن إيجار مكتب مع مواقف لفريقنا المتنامي.",
    ),
    (
        "other",
        "Could you send more information about your property management services?",
        "هل يمكن إرسال معلومات عن خدمات إدارة العقارات؟",
    ),
)
STAGES = (
    "contacted",
    "qualified",
    "won",
    "contacted",
    "lost",
    "qualified",
    "contacted",
    "won",
    "qualified",
    "new",
    "contacted",
    "qualified",
)


def seed(db):
    agents = [Agent(name=name, email=email, active=True) for name, email in AGENTS]
    db.add_all(agents)
    db.flush()
    now = utc_now().replace(minute=0, second=0, microsecond=0)
    offsets = sorted(Random(415).sample(range(60, 90 * 1440), 150))
    for i, minutes in enumerate(offsets):
        language = int(i % 5 in (1, 3))
        first, last = (AR_FIRST, AR_LAST) if language else (EN_FIRST, EN_LAST)
        name = f"{first[(i * 3) % 10]} {last[(i // 5 + i) % 9]}"
        category, english, arabic = INQUIRIES[(i + i // 7) % 3]
        created = now - timedelta(minutes=minutes)
        stage = STAGES[i % len(STAGES)]
        if i < 8:
            stage = "new"
        owner = None if stage == "new" and i % 4 != 0 else agents[(i * 3) % 5]
        follow_up = None
        if stage in ("contacted", "qualified") and i % 7 == 0:
            follow_up = now + timedelta(hours=4 + i)
        elif stage in ("contacted", "qualified") and i in (12, 14, 17):
            follow_up = now - timedelta(hours=5)
        source = ("manual", "webhook", "csv", "manual", "webhook")[i % 5]
        lead = Lead(
            name=name,
            email=f"gcc.lead.{i + 1:03}@example.com",
            company=COMPANIES[(i // 3) % len(COMPANIES)][language],
            city=CITIES[(i * 7) % len(CITIES)][language],
            inquiry=arabic if language else english,
            locale="ar" if language else "en",
            source=source,
            stage="new",
            category=category,
            agent=owner,
            created_at=created,
            follow_up_at=follow_up,
        )
        db.add(lead)
        db.flush()
        db.add(
            SourceEvent(
                source=source,
                lead_id=lead.id,
                outcome="created",
                created_at=created,
                external_id=f"demo-{i + 1:03}" if source == "webhook" else None,
            )
        )
        activity(db, lead, "created", created)
        if owner:
            activity(db, lead, "assigned", created)
        paths = {
            "new": (),
            "contacted": ("contacted",),
            "qualified": ("contacted", "qualified"),
            "won": ("contacted", "qualified", "won"),
            "lost": ("contacted", "lost"),
        }
        age_seconds = (now - created).total_seconds()
        for step, next_stage in enumerate(paths[stage], 1):
            previous = lead.stage
            lead.stage = next_stage
            activity(
                db, lead, "stage", created + timedelta(seconds=age_seconds * step / 5), previous
            )


def main():
    parser = argparse.ArgumentParser(description="Manage local synthetic LeadFlow data")
    parser.add_argument("command", choices=["bootstrap", "seed", "reset"])
    parser.add_argument("--clear-mail", action="store_true")
    args = parser.parse_args()
    with SessionLocal.begin() as db:
        workspace_lock(db)
        state = db.get(Workspace, 1)
        if state is None:
            state = Workspace(id=1, rules=RULES)
            db.add(state)
            db.flush()
        if args.command == "reset":
            for table in (
                SalesReport,
                DeliveryAttempt,
                Notification,
                Activity,
                SourceEvent,
                Lead,
                Agent,
            ):
                db.execute(delete(table))
            state.rules = RULES
            state.last_agent_id = None
            state.clock_hours = 0
            state.seeded = False
        requested = args.command != "bootstrap" or (settings.demo_mode and settings.demo_seed)
        if requested and not state.seeded:
            if db.scalar(select(func.count()).select_from(Lead)) or db.scalar(
                select(func.count()).select_from(Agent)
            ):
                if args.command == "seed":
                    raise SystemExit(
                        "The workspace already contains records. Use reset for a fresh demo."
                    )
            else:
                seed(db)
                state.seeded = True
    if args.clear_mail:
        with urlopen(
            Request(f"http://{settings.smtp_host}:8025/api/v1/messages", method="DELETE"), timeout=5
        ) as response:
            print(f"Mailpit cleared ({response.status})")


if __name__ == "__main__":
    main()
