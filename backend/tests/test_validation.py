import pytest
from pydantic import ValidationError

from app.leads import categorize
from app.models import RULES
from app.schemas import LeadInput, normalize_phone


@pytest.mark.parametrize(
    "value",
    ["+966 (50) 123-4567", "00966 50 123 4567", "＋٩٦٦ ٥٠ ١٢٣ ٤٥٦٧", "\u200e+٩٦٦ ٥٠ ١٢٣ ٤٥٦٧"],
)
def test_international_phone_normalization(value):
    assert normalize_phone(value) == "+966501234567"


@pytest.mark.parametrize(
    "value", ["0501234567", "+966ABC1234567", "+00000000", "+9665012345671234"]
)
def test_reject_invalid_phones(value):
    with pytest.raises(ValidationError):
        LeadInput(name="Example", phone=value)


def test_email_is_trimmed_and_lowercased():
    assert LeadInput(name=" Example ", email=" CONTACT@Example.com ").email == "contact@example.com"


@pytest.mark.parametrize(
    ("text", "category"),
    [
        ("Interested in a PURCHASE", "sales"),
        ("أبحث عن إيجار مكتب", "rental"),
        ("شقة للبيع", "sales"),
        ("مكتب لِلإِيجَار في دبي", "rental"),
        ("We previously bought the current office", "other"),
        ("lease or purchase", "sales"),
    ],
)
def test_bilingual_keyword_precedence(text, category):
    assert categorize(text, RULES) == category
