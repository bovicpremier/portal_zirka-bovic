"""Sales emails to prospects: the email itself, and the unsubscribe link every one must carry.

US law (CAN-SPAM) needs a real postal address and a working opt-out in every commercial email,
and opt-outs must be honoured. Prospects who opt out are flagged and can't be emailed again.
"""
from __future__ import annotations

import hashlib
import hmac
from html import escape

from ..config import get_settings
from . import integrations


def unsubscribe_sig(prospect_id: int) -> str:
    key = get_settings().secret_key.encode()
    return hmac.new(key, f"unsubscribe:{prospect_id}".encode(), hashlib.sha256).hexdigest()[:32]


def check_sig(prospect_id: int, sig: str) -> bool:
    return hmac.compare_digest(unsubscribe_sig(prospect_id), sig or "")


def unsubscribe_url(prospect_id: int) -> str:
    base = integrations.public_url()
    return f"{base}/api/unsubscribe/{prospect_id}/{unsubscribe_sig(prospect_id)}"


def build(body: str, agency: str, sender: str, address: str, unsub: str) -> tuple[str, str]:
    """Plain, personal-looking email (no images or tracking) as (html, text)."""
    footer_text = f"{agency} · {address}\nDon't want emails from us? Unsubscribe: {unsub}"
    text = f"{body.strip()}\n\n--\n{footer_text}\n"
    paras = "".join(
        f'<p style="margin:0 0 14px">{escape(p).replace(chr(10), "<br>")}</p>' for p in body.strip().split("\n\n") if p.strip()
    )
    html = (
        '<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#1f2328;max-width:600px">'
        f"{paras}"
        '<p style="margin:28px 0 0;font-size:12px;line-height:1.5;color:#6b7280">'
        f"{escape(agency)} · {escape(address)}<br>"
        f'Don\'t want emails from us? <a href="{escape(unsub)}" style="color:#6b7280">Unsubscribe</a>.</p></div>'
    )
    return html, text
