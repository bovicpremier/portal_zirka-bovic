"""Adding AI search results to Prospects, and the saved searches the AI runs by itself.

The background worker calls run_due() every pass; it runs at most a couple of searches each
time (each takes a minute or two), once per saved search per day, on the days chosen.
"""
from __future__ import annotations

import logging
import re

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..models import Company, LeadSearch, Membership, Prospect, User, utcnow
from . import ai, audit
from .notify import notify

log = logging.getLogger("portal.leads")

NEED_LABEL = {"website": "no website", "social": "no social media", "hiring": "hiring a social media / account manager"}


def norm(s: str | None) -> str:
    return re.sub(r"[^a-z0-9]", "", (s or "").lower())


def digits(s: str | None) -> str:
    return re.sub(r"\D", "", s or "")[-10:]


def link(v: str | None) -> str | None:
    v = (v or "").strip()
    if v and not v.lower().startswith(("http://", "https://")):
        v = "https://" + v
    return v or None


class Known:
    """Names and phone numbers already in a company's prospect list, for duplicate checks."""

    def __init__(self, db: Session, company_id: int):
        rows = db.execute(select(Prospect.name, Prospect.phone).where(Prospect.company_id == company_id)).all()
        self.names_list = [n for n, _ in rows]
        self.names = {norm(n) for n, _ in rows}
        self.phones = {digits(p) for _, p in rows if len(digits(p)) >= 7}

    def has(self, name: str, phone: str | None) -> bool:
        return norm(name) in self.names or (len(digits(phone)) >= 7 and digits(phone) in self.phones)

    def add(self, name: str, phone: str | None):
        self.names.add(norm(name))
        if len(digits(phone)) >= 7:
            self.phones.add(digits(phone))


def add_found(db: Session, company_id: int, items: list[dict], owner_id: int | None, created_by_id: int | None,
              need: str | None) -> tuple[list[Prospect], list[str]]:
    """Save search results as new prospects, skipping businesses already in the list."""
    known = Known(db, company_id)
    added, skipped = [], []
    for it in items:
        name = (it.get("name") or "").strip()
        if not name:
            continue
        if known.has(name, it.get("phone")):
            skipped.append(name)
            continue
        p = Prospect(company_id=company_id, created_by_id=created_by_id, owner_id=owner_id, source="ai", need=need,
                     name=name[:200], category=(it.get("category") or None), area=(it.get("area") or None),
                     address=(it.get("address") or None), phone=(it.get("phone") or None), website=link(it.get("website")),
                     instagram=link(it.get("instagram")), facebook=link(it.get("facebook")), maps_url=link(it.get("maps_url")),
                     rating=it.get("rating"), reviews=it.get("reviews") or None, notes=(it.get("why") or None))
        p.has_website = bool(p.website)
        p.has_social = bool(p.instagram or p.facebook)
        db.add(p)
        known.add(name, it.get("phone"))
        added.append(p)
    db.flush()
    return added, skipped


def next_location(s: LeadSearch) -> str:
    """The search's own location, or the next US city in the rotation for "anywhere in the US"."""
    if s.location and s.location.strip():
        return s.location.strip()
    return ai.US_METROS[s.rotation % len(ai.US_METROS)]


def run_search(db: Session, s: LeadSearch, by_user_id: int | None = None) -> dict:
    """Run one saved search now: ask the AI (Gemini or Claude), add new prospects, tell the owner."""
    company = db.get(Company, s.company_id)
    where = next_location(s)
    s.last_run_at = utcnow()
    s.last_location = where
    known = Known(db, s.company_id)
    try:
        found = ai.find_prospects(s.category, where, s.count, known.names_list, s.need)
    except ai.AIError as e:
        s.last_error = str(e)[:300]
        s.last_added = 0
        db.commit()
        return {"added": 0, "skipped": 0, "location": where, "error": s.last_error}
    owner = s.owner_id if s.owner_id and _active_member(db, s.company_id, s.owner_id) else None
    added, skipped = add_found(db, s.company_id, found, owner, by_user_id or s.created_by_id, s.need)
    if not s.location:
        s.rotation += 1
    s.last_error = None
    s.last_added = len(added)
    s.total_added += len(added)
    audit.record(db, "prospect.auto_search", company_id=s.company_id, actor_id=by_user_id, entity_type="lead_search", entity_id=s.id,
                 summary=f"{s.category} ({NEED_LABEL.get(s.need, s.need)}) in {where}: {len(added)} added")
    tell = owner or s.created_by_id
    if added and tell:
        user = db.get(User, tell)
        notify(db, company=company, recipients=[user], event="prospects_found",
               title=f"{found[0].get('found_by') or 'AI'} found {len(added)} new prospect{'s' if len(added) != 1 else ''}",
               body=f"{s.category} in {where} with {NEED_LABEL.get(s.need, s.need)}", link=f"/c/{company.id}/prospects")
    db.commit()
    return {"added": len(added), "skipped": len(skipped), "location": where, "error": None}


def _active_member(db: Session, company_id: int, user_id: int) -> bool:
    return bool(db.scalar(select(Membership.id).where(Membership.company_id == company_id, Membership.user_id == user_id,
                                                      Membership.is_active.is_(True))))


def run_due(db: Session, limit: int | None = None) -> int:
    """Run saved searches that are due today and haven't run yet today. Returns how many ran."""
    if not ai.enabled():
        return 0
    limit = limit or get_settings().ai_searches_per_pass
    now = utcnow()
    today, weekday = now.date(), str(now.weekday())
    ran = 0
    for s in db.scalars(select(LeadSearch).where(LeadSearch.is_active.is_(True)).order_by(LeadSearch.last_run_at.is_not(None), LeadSearch.last_run_at)):
        if ran >= limit:
            break
        if weekday not in s.days or (s.last_run_at and s.last_run_at.date() >= today):
            continue
        try:
            res = run_search(db, s)
            log.info("auto search %s (%s in %s): %s", s.id, s.category, res["location"], res)
        except Exception:
            db.rollback()
            log.exception("auto search %s failed", s.id)
            s = db.get(LeadSearch, s.id)
            s.last_run_at, s.last_error = utcnow(), "Something went wrong running this search."
            db.commit()
        ran += 1
    return ran
