"""Single entry point for user-facing events: creates the in-app notification,
pushes it live over WebSocket (after commit), and enqueues the branded email
in the transactional outbox."""
from __future__ import annotations

from collections.abc import Iterable

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import get_settings
from . import integrations
from ..models import Company, EmailOutbox, EmailTemplate, Job, Notification, User
from . import email_templates
from .realtime import queue_push


def absolute_url(url: str | None) -> str | None:
    """Emails are read outside the portal, so site-relative asset paths (e.g. /logos/x.png) need the portal's origin."""
    if url and url.startswith("/") and not url.startswith("//"):
        return f"{integrations.public_url()}{url}"
    return url


def job_link(company_id: int, job_id: int) -> str:
    return f"{integrations.public_url()}/c/{company_id}/jobs/{job_id}"


def job_email_context(db: Session, job: Job) -> dict:
    manager = db.get(User, job.manager_id) if job.manager_id else None
    return {
        "job_title": job.title,
        "job_reference": job.reference,
        "job_description": (job.description or "")[:1200],
        "priority": job.priority.value.title() if job.priority else "",
        "deadline": job.deadline.strftime("%a %d %b %Y, %H:%M UTC") if job.deadline else "No deadline",
        "manager_name": manager.full_name if manager else "—",
        "link": job_link(job.company_id, job.id),
    }


def enqueue_email(db: Session, company: Company | None, to: User | str, event: str, ctx: dict, recipient_name: str | None = None) -> None:
    tpl = None
    if company:
        tpl = db.scalar(select(EmailTemplate).where(EmailTemplate.company_id == company.id, EmailTemplate.event == event))
        if tpl and not tpl.enabled:
            return
    subject_tpl, body_tpl = (tpl.subject, tpl.body_html) if tpl else email_templates.DEFAULT_TEMPLATES[event]
    to_email = to.email if isinstance(to, User) else to
    full_ctx = {
        "company_name": company.name if company else get_settings().app_name,
        "company_logo": absolute_url(company.logo_url) if company else None,
        "brand_color": company.primary_color if company else "#1F3A5F",
        "recipient_name": recipient_name or (to.full_name if isinstance(to, User) else ""),
        **ctx,
    }
    subject, html = email_templates.render(subject_tpl, body_tpl, full_ctx)
    db.add(EmailOutbox(company_id=company.id if company else None, to_email=to_email, subject=subject, html=html))


def notify(
    db: Session,
    *,
    company: Company,
    recipients: Iterable[User],
    event: str,
    title: str,
    body: str | None = None,
    link: str | None = None,
    email_ctx: dict | None = None,
    exclude_user_id: int | None = None,
) -> None:
    seen: set[int] = set()
    for user in recipients:
        if user is None or user.id in seen or user.id == exclude_user_id or not user.is_active:
            continue
        seen.add(user.id)
        n = Notification(user_id=user.id, company_id=company.id, event=event, title=title, body=body, link=link)
        db.add(n)
        db.flush()
        queue_push(db, user.id, {
            "type": "notification",
            "notification": {"id": n.id, "event": event, "title": title, "body": body, "link": link,
                             "company_id": company.id, "created_at": n.created_at.isoformat() if n.created_at else None},
        })
        if email_ctx is not None:
            enqueue_email(db, company, user, event, email_ctx)
