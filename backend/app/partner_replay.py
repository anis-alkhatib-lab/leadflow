from datetime import datetime
from hashlib import sha256

from pydantic import BaseModel

from app.schemas import ExternalEventId, FollowUpTime, InquiryInput


class _PartnerReplayProjection(BaseModel):
    """The historical field names and order used by existing partner fingerprints."""

    name: str
    email: str | None
    phone: str | None
    company: str
    city: str
    inquiry: str
    locale: str
    follow_up_at: datetime | None


class PartnerWebhookInput(InquiryInput):
    follow_up_at: FollowUpTime | None = None
    event_id: ExternalEventId

    def fingerprint(self) -> str:
        # Input validation has already normalized these values, including the legacy timestamp.
        projection = _PartnerReplayProjection.model_construct(
            name=self.name,
            email=self.email,
            phone=self.phone,
            company=self.company,
            city=self.city,
            inquiry=self.inquiry,
            locale=self.locale,
            follow_up_at=self.follow_up_at,
        )
        return sha256(projection.model_dump_json().encode()).hexdigest()
