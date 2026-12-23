import re
import unicodedata
from datetime import UTC, datetime
from typing import Annotated, Literal

from pydantic import (
    AfterValidator,
    AwareDatetime,
    BaseModel,
    ConfigDict,
    EmailStr,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

Stage = Literal["new", "contacted", "qualified", "won", "lost"]
Source = Literal["manual", "csv", "webhook"]
Category = Literal["sales", "rental", "other"]
Language = Literal["en", "ar"]
Email = Annotated[EmailStr, AfterValidator(str.lower)]
BIDI_MARKS = "\u061c\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069"


def single_line(value: str) -> str:
    if any(ord(character) < 32 or ord(character) == 127 for character in value):
        raise ValueError("invalid_value")
    return value


def no_null(value: str) -> str:
    if "\x00" in value:
        raise ValueError("invalid_value")
    return value


Name = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=120),
    AfterValidator(single_line),
]
Short = Annotated[
    str, StringConstraints(strip_whitespace=True, max_length=120), AfterValidator(no_null)
]


def normalize_phone(value: str) -> str:
    value = unicodedata.normalize("NFKC", value.strip())
    digits = []
    for character in value:
        if character.isdecimal():
            digits.append(str(unicodedata.decimal(character)))
        elif character == "+" and not digits:
            digits.append(character)
        elif not (
            character in BIDI_MARKS
            or character.isspace()
            or unicodedata.category(character).startswith("P")
        ):
            raise ValueError("invalid_phone")
    result = "".join(digits)
    if result.startswith("00"):
        result = "+" + result[2:]
    if not re.fullmatch(r"\+[1-9][0-9]{7,14}", result):
        raise ValueError("invalid_phone")
    return result


class InquiryInput(BaseModel):
    """Shared normalized inquiry fields."""

    model_config = ConfigDict(extra="forbid")
    name: Name
    email: Email | None = None
    phone: str | None = Field(default=None, max_length=16)
    company: Short = ""
    city: Short = ""
    inquiry: Annotated[
        str,
        StringConstraints(strip_whitespace=True, max_length=4000),
        AfterValidator(no_null),
    ] = ""
    locale: Language = "en"

    @field_validator("email", "phone", mode="before")
    @classmethod
    def empty_to_none(cls, value):
        return (value.strip() or None) if isinstance(value, str) else value

    @field_validator("phone", mode="before")
    @classmethod
    def phone_format(cls, value):
        if isinstance(value, str) and value.strip():
            if len(value) > 80:
                raise ValueError("invalid_phone")
            return normalize_phone(value)
        return None if isinstance(value, str) else value

    @model_validator(mode="after")
    def require_contact(self):
        if not (self.email or self.phone):
            raise ValueError("contact_required")
        return self


def utc_follow_up(value: datetime) -> datetime:
    return value.astimezone(UTC)


FollowUpTime = Annotated[AwareDatetime, AfterValidator(utc_follow_up)]
ExternalEventId = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=160),
    AfterValidator(single_line),
]


class LeadInput(InquiryInput):
    follow_up_at: FollowUpTime | None = None


class WebhookInput(LeadInput):
    event_id: ExternalEventId


class AgentInput(BaseModel):
    name: Name
    email: Email
    active: bool = True


class AgentView(AgentInput):
    model_config = ConfigDict(from_attributes=True)
    id: int


class LeadView(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    name: str
    email: str | None
    phone: str | None
    company: str
    city: str
    inquiry: str
    locale: Language
    stage: Stage
    category: Category
    source: Source
    agent: AgentView | None
    created_at: datetime
    follow_up_at: datetime | None
    overdue: bool = False


class StageInput(BaseModel):
    stage: Stage


class RulesInput(BaseModel):
    sales: list[Name] = Field(max_length=30)
    rental: list[Name] = Field(max_length=30)


class ClockInput(BaseModel):
    hours: int = Field(ge=0, le=2160)
