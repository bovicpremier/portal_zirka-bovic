"""Delivers rows from the email outbox via SMTP with exponential back-off.

Without SMTP configured (development), messages are written to
``data/mail/*.html`` so they can be inspected, and marked as ``logged``.
"""
from __future__ import annotations

import json
import logging
import smtplib
import ssl
import urllib.error
import urllib.request
from datetime import timedelta
from email.message import EmailMessage
from email.utils import formataddr
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import BASE_DIR, get_settings
from . import integrations
from ..models import Company, EmailOutbox, utcnow

log = logging.getLogger("portal.mailer")


def _send_smtp(settings, from_name: str, msg_row: EmailOutbox) -> None:
    msg = EmailMessage()
    msg["Subject"] = msg_row.subject
    msg["From"] = formataddr((from_name, settings.email_from_address))
    msg["To"] = msg_row.to_email
    if msg_row.reply_to:
        msg["Reply-To"] = msg_row.reply_to
    if msg_row.unsubscribe_url:
        msg["List-Unsubscribe"] = f"<{msg_row.unsubscribe_url}>"
        msg["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click"
    msg.set_content(msg_row.text or "This message requires an HTML-capable email client.")
    msg.add_alternative(msg_row.html, subtype="html")
    if settings.smtp_port == 465:
        server = smtplib.SMTP_SSL(settings.smtp_host, settings.smtp_port, context=ssl.create_default_context(), timeout=30)
    else:
        server = smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=30)
        if settings.smtp_use_tls:
            server.starttls(context=ssl.create_default_context())
    with server:
        if settings.smtp_user:
            server.login(settings.smtp_user, integrations.get("smtp_password"))
        server.send_message(msg)


def _send_resend(settings, from_name: str, msg_row: EmailOutbox) -> None:
    api_key = integrations.get("smtp_password")
    payload: dict = {
        "from": formataddr((from_name, settings.email_from_address)),
        "to": [msg_row.to_email],
        "subject": msg_row.subject,
        "html": msg_row.html,
    }
    if msg_row.text:
        payload["text"] = msg_row.text
    if msg_row.reply_to:
        payload["reply_to"] = msg_row.reply_to
    if msg_row.unsubscribe_url:
        payload["headers"] = {
            "List-Unsubscribe": f"<{msg_row.unsubscribe_url}>",
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        }
    req = urllib.request.Request(
        "https://api.resend.com/emails",
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "User-Agent": "WorkforcePortal/1.0",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            if resp.status >= 300:
                raise RuntimeError(f"Resend HTTP {resp.status}")
    except urllib.error.HTTPError as err:
        body = err.read().decode("utf-8", errors="replace")[:500]
        raise RuntimeError(f"Resend HTTP {err.code}: {body}") from err


def deliver_pending(db: Session, limit: int = 50) -> int:
    settings = get_settings()
    rows = db.scalars(
        select(EmailOutbox)
        .where(EmailOutbox.status == "pending", EmailOutbox.send_after <= utcnow())
        .order_by(EmailOutbox.id)
        .limit(limit)
    ).all()
    sent = 0
    for row in rows:
        company = db.get(Company, row.company_id) if row.company_id else None
        from_name = (company.email_from_name or company.name) if company else settings.app_name
        try:
            if settings.smtp_host:
                if settings.smtp_host.lower() in {"smtp.resend.com", "api.resend.com", "resend"} or integrations.get("smtp_password").startswith("re_"):
                    _send_resend(settings, from_name, row)
                else:
                    _send_smtp(settings, from_name, row)
                row.status = "sent"
            else:
                out = BASE_DIR / "data" / "mail"
                out.mkdir(parents=True, exist_ok=True)
                (out / f"{row.id:06d}-{row.to_email.replace('@', '_at_')}.html").write_text(row.html, encoding="utf-8")
                row.status = "logged"
            row.sent_at = utcnow()
            sent += 1
        except Exception as exc:  # network / auth errors: retry with back-off
            row.attempts += 1
            row.last_error = str(exc)[:2000]
            if row.attempts >= settings.email_max_attempts:
                row.status = "failed"
                log.error("Email %s permanently failed: %s", row.id, exc)
            else:
                row.send_after = utcnow() + timedelta(minutes=2 ** row.attempts)
        db.commit()
    return sent
