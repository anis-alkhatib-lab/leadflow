from html import escape

COPY = {
    "en": {
        "title": "Daily sales intelligence",
        "activity": "Daily activity",
        "summary": "{new} new leads entered the workspace. {open} leads are currently open.",
        "pipeline": "Current pipeline",
        "cumulative": "Cumulative performance",
        "sources": "New leads by acquisition source",
        "agents": "New leads by assigned agent",
        "attention": "Recommended attention",
        "empty": "No leads in this period.",
        "triage": "Assign owners to the {unassigned} open leads in the unassigned queue.",
        "follow": "Review the {overdue} overdue leads and prioritize the oldest inquiries.",
        "clear": "No urgent work is indicated by the current pipeline.",
        "definition": "Daily stage counts include distinct leads entering each stage. The cumulative conversion rate is won leads divided by all leads.",
        "new": "New",
        "contacted": "Contacted",
        "qualified": "Qualified",
        "won": "Won",
        "lost": "Lost",
        "open": "Open",
        "overdue": "Overdue leads",
        "unassigned": "Unassigned",
        "outstanding_follow_ups": "Due scheduled follow-ups",
        "total": "All leads",
        "conversion_rate": "Conversion rate",
        "manual": "Web form",
        "csv": "CSV import",
        "webhook": "Webhook",
    },
    "ar": {
        "title": "التقرير اليومي للمبيعات",
        "activity": "النشاط اليومي",
        "summary": "أُضيف {new} من العملاء المحتملين. يوجد حالياً {open} في مراحل مفتوحة.",
        "pipeline": "حالة مسار المبيعات الحالية",
        "cumulative": "الأداء التراكمي",
        "sources": "العملاء الجدد حسب مصدر الاستحواذ",
        "agents": "العملاء الجدد حسب المسؤول",
        "attention": "أولويات المتابعة",
        "empty": "لا يوجد عملاء محتملون في هذه الفترة.",
        "triage": "عيّن مسؤولين للعملاء المحتملين المفتوحين غير المعيّنين وعددهم {unassigned}.",
        "follow": "راجع العملاء المتأخرين وعددهم {overdue} وابدأ بأقدم الاستفسارات.",
        "clear": "لا توجد إجراءات عاجلة في مسار المبيعات الحالي.",
        "definition": "يُحسب كل عميل مرة واحدة في كل مرحلة دخلها خلال اليوم. معدل التحويل التراكمي هو الصفقات الرابحة مقسومة على جميع العملاء المحتملين.",
        "new": "جديد",
        "contacted": "تم التواصل",
        "qualified": "مؤهل",
        "won": "رابح",
        "lost": "خاسر",
        "open": "مفتوح",
        "overdue": "العملاء المتأخرون",
        "unassigned": "غير معيّن",
        "outstanding_follow_ups": "المتابعات المجدولة المستحقة",
        "total": "جميع العملاء",
        "conversion_rate": "معدل التحويل",
        "manual": "نموذج الويب",
        "csv": "استيراد CSV",
        "webhook": "خطاف الويب",
    },
}


def render_report(metrics: dict, language: str) -> tuple[str, str]:
    labels = COPY[language]
    activity, pipeline = metrics["activity"], metrics["pipeline"]
    period = metrics["period"]
    conversion = metrics["cumulative"]["conversion_rate"]
    direction = "rtl" if language == "ar" else "ltr"
    alignment = "right" if language == "ar" else "left"

    def section(key, rows):
        cells = "".join(
            f'<tr><th scope="row" style="padding:8px 0;text-align:{alignment};font-weight:500;'
            f'border-bottom:1px solid #e1ece9"><bdi>{escape(label)}</bdi></th>'
            f'<td style="padding:8px 0;border-bottom:1px solid #e1ece9"><bdi>{value}</bdi></td></tr>'
            for label, value in rows
        )
        content = (
            f'<table style="width:100%;border-collapse:collapse">{cells}</table>'
            if cells
            else (f"<p>{labels['empty']}</p>")
        )
        return f'<h2 style="font-size:18px;color:#0f6658;margin:24px 0 6px">{labels[key]}</h2>{content}'

    attention = [
        labels[key].format(**pipeline)
        for key, count in (("triage", pipeline["unassigned"]), ("follow", pipeline["overdue"]))
        if count
    ] or [labels["clear"]]
    subject = f"{labels['title']} · {period['day']}"
    content = (
        section("activity", [(labels[key], value) for key, value in activity.items()])
        + section(
            "pipeline", [(labels[key], value) for key, value in pipeline.items() if key != "as_of"]
        )
        + section(
            "cumulative",
            [
                (labels["total"], metrics["cumulative"]["total"]),
                (labels["won"], metrics["cumulative"]["won"]),
                (
                    labels["conversion_rate"],
                    f"{conversion:.1f}%" if conversion is not None else "—",
                ),
            ],
        )
        + section(
            "agents",
            [(row["name"] or labels["unassigned"], row["count"]) for row in metrics["agents"]],
        )
        + section("sources", [(labels[row["key"]], row["count"]) for row in metrics["sources"]])
    )
    bullets = "".join(f"<li>{line}</li>" for line in attention)
    return (
        subject,
        f'''<!doctype html>
<html lang="{language}" dir="{direction}"><head><meta charset="utf-8"></head>
<body dir="{direction}" style="margin:0;background:#f0f7f5;font:15px/1.5 Arial,sans-serif;color:#16322e">
<main style="max-width:640px;margin:auto;padding:28px;background:#fff;text-align:{alignment}">
<header style="background:#114b42;color:#fff;padding:22px;border-radius:12px">
<p style="margin:0;color:#a8e3d3">LeadFlow</p><h1 style="margin:6px 0;font-size:26px">{labels["title"]}</h1>
<p style="margin:0"><bdi>{period["day"]} · {escape(period["timezone"])}</bdi></p></header>
<p>{labels["summary"].format(new=activity["new"], open=pipeline["open"])}</p>{content}
<h2 style="font-size:18px;color:#0f6658">{labels["attention"]}</h2><ul>{bullets}</ul>
<p style="font-size:12px;color:#446760">{labels["definition"]}</p></main></body></html>''',
    )
