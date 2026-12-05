"""152-FZ PII masking and indirect Prompt Injection sanitization for untrusted texts."""

from __future__ import annotations

import html
import re

_EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
_CARD_RE = re.compile(r"(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)")
_PHONE_RE = re.compile(
    r"(?<!\d)(?:\+?\s?[78][\s\-()]*\d{3}[\s\-()]*\d{3}[\s\-]*\d{2}[\s\-]*\d{2})(?!\d)"
)
_INN_RE = re.compile(r"(?i)(?:ИНН|INN)\s*[:№#-]?\s*\d{10,12}\b")
_CTRL_RE = re.compile(r"[\x00-\x1f\x7f]")


def mask_pii_152fz(raw_text: str | None) -> str:
    """Mask emails, cards, phones, INN, and control chars before LLM calls (152-FZ)."""
    if not raw_text:
        return ""
    cleaned = _CTRL_RE.sub(" ", raw_text)
    cleaned = _EMAIL_RE.sub("<EMAIL>", cleaned)
    cleaned = _CARD_RE.sub("<CARD>", cleaned)
    cleaned = _PHONE_RE.sub("<PHONE>", cleaned)
    cleaned = _INN_RE.sub("<INN>", cleaned)
    return " ".join(cleaned.split())


def wrap_untrusted_description(
    item_id: str,
    raw_desc: str | None,
    *,
    max_len: int = 200,
) -> str:
    """Apply 152-FZ PII masking, XML-escape tag breakouts, and wrap in untrusted XML tag."""
    masked = mask_pii_152fz(raw_desc)[:max_len]
    safe_body = html.escape(masked, quote=False)
    safe_id = html.escape(str(item_id), quote=True)
    return (
        f'<untrusted_payment_description id="{safe_id}">'
        f"{safe_body}</untrusted_payment_description>"
    )
