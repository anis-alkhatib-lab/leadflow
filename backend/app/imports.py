import csv
import io

from pydantic import ValidationError
from sqlalchemy.orm import Session

from app.leads import ingest
from app.schemas import LeadInput

CSV_COLUMNS = {"name", "email", "phone", "company", "city", "inquiry", "locale", "follow_up_at"}


def validation_errors(issues: list[dict]) -> list[dict]:
    result = []
    for issue in issues:
        message = issue["msg"]
        location = issue["loc"]
        code = next(
            (code for code in ("contact_required", "invalid_phone") if code in message),
            None,
        )
        if code is None:
            if issue["type"] == "missing":
                code = "required"
            elif issue["type"] == "string_too_long":
                code = "too_long"
            elif location and location[-1] == "email":
                code = "invalid_email"
            else:
                code = "invalid_value"
        result.append({"field": ".".join(map(str, location)), "code": code, "message": message})
    return result


def import_csv(db: Session, content: bytes):
    reader = csv.reader(io.StringIO(content.decode("utf-8-sig"), newline=""), strict=True)
    header = [column.strip().lower() for column in next(reader, [])]
    if "name" not in header or not {"email", "phone"}.intersection(header):
        raise ValueError("csv_headers")
    if len(set(header)) != len(header) or set(header) - CSV_COLUMNS:
        raise ValueError("csv_headers")

    totals = dict.fromkeys(("created", "duplicate", "conflict", "rejected"), 0)
    rows = []
    while True:
        line = reader.line_num + 1
        try:
            values = next(reader)
        except StopIteration:
            break
        except csv.Error:
            rows.append(
                {
                    "line": line,
                    "outcome": "rejected",
                    "errors": [{"field": "", "code": "csv_syntax"}],
                }
            )
            totals["rejected"] += 1
            continue
        if not values or (len(values) == 1 and not values[0].strip()):
            continue
        if len(values) != len(header):
            row = {
                "line": line,
                "outcome": "rejected",
                "errors": [{"field": "", "code": "csv_columns"}],
            }
        else:
            data = {field: value for field, value in zip(header, values) if value.strip()}
            try:
                lead = LeadInput.model_validate(data)
            except ValidationError as exc:
                row = {
                    "line": line,
                    "outcome": "rejected",
                    "errors": validation_errors(exc.errors()),
                }
            else:
                with db.begin():
                    result = ingest(db, lead, "csv")
                row = {
                    "line": line,
                    "outcome": result.outcome,
                    "lead_id": result.lead_id,
                    "conflict_ids": result.conflict_ids,
                    "errors": [],
                }
        totals[row["outcome"]] += 1
        rows.append(row)
    return {"totals": totals, "rows": rows}
