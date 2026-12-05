"""Prospects: local businesses we pitch our marketing services to, moved through a
simple pipeline (found -> contacted -> meeting -> proposal -> won / lost) with an
activity log and follow-up dates. Claude and/or Gemini can find new prospects and draft outreach.

Everyone in the workspace can see and work prospects, so two people don't pitch the
same business. Managers can delete them and see everyone's numbers.
"""
from __future__ import annotations

import re
from datetime import date, datetime, timedelta

from fastapi import APIRouter, Depends, Form, HTTPException
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import serializers as ser
from ..deps import CompanyContext, get_company_context, require_perm
from ..config import get_settings
from ..models import Membership, Prospect, ProspectActivity, utcnow
from ..db import get_db
from ..models import Company, EmailOutbox, LeadSearch
from ..services import ai, audit, leads, outreach

router = APIRouter(prefix="/api/companies/{company_id}/prospects", tags=["prospects"])
public_router = APIRouter(prefix="/api/unsubscribe", tags=["prospects"])  # no sign-in: the link in sales emails
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")

STAGES = ("found", "contacted", "meeting", "proposal", "won", "lost")
OPEN_STAGES = ("found", "contacted", "meeting", "proposal")
CONTACT_KINDS = ("call", "visit", "email", "message")
KINDS = CONTACT_KINDS + ("note",)
SOURCES = ("google_maps", "walk_in", "referral", "sos", "chamber", "social", "ai", "other")
NEEDS = ("website", "social", "hiring")
NEED_PATTERN = "^(website|social|hiring)$"


# ------------------------------------------------------------------ schemas
def _link(v: str | None) -> str | None:
    v = (v or "").strip()
    if v and not v.lower().startswith(("http://", "https://")):
        v = "https://" + v
    return v or None


class ProspectIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    category: str | None = Field(default=None, max_length=100)
    area: str | None = Field(default=None, max_length=100)
    address: str | None = Field(default=None, max_length=300)
    contact_name: str | None = Field(default=None, max_length=150)
    phone: str | None = Field(default=None, max_length=50)
    email: str | None = Field(default=None, max_length=200)
    website: str | None = Field(default=None, max_length=500)
    instagram: str | None = Field(default=None, max_length=300)
    facebook: str | None = Field(default=None, max_length=300)
    maps_url: str | None = Field(default=None, max_length=800)
    rating: float | None = Field(default=None, ge=0, le=5)
    reviews: int | None = Field(default=None, ge=0, le=1_000_000)
    source: str | None = Field(default=None, pattern="^(" + "|".join(SOURCES) + ")$")
    need: str | None = Field(default=None, pattern=NEED_PATTERN)
    stage: str = Field(default="found", pattern="^(" + "|".join(STAGES) + ")$")
    value: int | None = Field(default=None, ge=0, le=10_000_000)
    owner_id: int | None = None
    next_follow_up: date | None = None
    notes: str | None = Field(default=None, max_length=5000)
    lost_reason: str | None = Field(default=None, max_length=300)

    @field_validator("website", "instagram", "facebook", "maps_url")
    @classmethod
    def _links(cls, v):
        return _link(v)

    @field_validator("name")
    @classmethod
    def _name(cls, v):
        if not v.strip():
            raise ValueError("Enter the business name")
        return v.strip()

    @field_validator("category", "area", "address", "contact_name", "phone", "email", "notes", "lost_reason")
    @classmethod
    def _strip(cls, v):
        return (v.strip() or None) if v is not None else None


class EmailIn(BaseModel):
    to: str | None = Field(default=None, max_length=200)
    subject: str = Field(min_length=3, max_length=200)
    body: str = Field(min_length=20, max_length=6000)
    follow_up_days: int = Field(default=3, ge=0, le=30)

    @field_validator("to")
    @classmethod
    def _to(cls, v):
        v = (v or "").strip()
        if v and not EMAIL_RE.match(v):
            raise ValueError("That doesn't look like an email address")
        return v or None


class ActivityIn(BaseModel):
    kind: str = Field(pattern="^(" + "|".join(KINDS) + ")$")
    note: str | None = Field(default=None, max_length=3000)
    stage: str | None = Field(default=None, pattern="^(" + "|".join(STAGES) + ")$")  # move to this stage too
    next_follow_up: date | None = None
    clear_follow_up: bool = False


class StageIn(BaseModel):
    stage: str = Field(pattern="^(" + "|".join(STAGES) + ")$")
    lost_reason: str | None = Field(default=None, max_length=300)


class FindIn(BaseModel):
    category: str = Field(min_length=2, max_length=100)
    area: str | None = Field(default=None, max_length=100)  # empty = anywhere in the US
    count: int = Field(default=8, ge=1, le=15)
    need: str = Field(default="website", pattern=NEED_PATTERN)


class SearchIn(BaseModel):
    need: str = Field(default="website", pattern=NEED_PATTERN)
    category: str = Field(min_length=2, max_length=100)
    location: str | None = Field(default=None, max_length=100)  # empty = rotate through US cities
    count: int = Field(default=10, ge=1, le=15)
    days: str = Field(default="01234", pattern="^[0-6]{1,7}$")
    owner_id: int | None = None
    is_active: bool = True


class ImportItem(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    category: str | None = Field(default=None, max_length=100)
    area: str | None = Field(default=None, max_length=100)
    address: str | None = Field(default=None, max_length=300)
    phone: str | None = Field(default=None, max_length=50)
    website: str | None = Field(default=None, max_length=500)
    instagram: str | None = Field(default=None, max_length=300)
    facebook: str | None = Field(default=None, max_length=300)
    maps_url: str | None = Field(default=None, max_length=800)
    rating: float | None = Field(default=None, ge=0, le=5)
    reviews: int | None = Field(default=None, ge=0)
    why: str | None = Field(default=None, max_length=500)


class ImportIn(BaseModel):
    items: list[ImportItem] = Field(min_length=1, max_length=50)
    owner_id: int | None = None
    need: str | None = Field(default=None, pattern=NEED_PATTERN)


class DraftIn(BaseModel):
    channel: str = Field(pattern="^(call|visit|email|message|follow_up)$")


# ------------------------------------------------------------------ helpers
def _today() -> date:
    return utcnow().date()


def _norm(s: str | None) -> str:
    return re.sub(r"[^a-z0-9]", "", (s or "").lower())


def _digits(s: str | None) -> str:
    d = re.sub(r"\D", "", s or "")
    return d[-10:]


def _member_ids(ctx: CompanyContext) -> set[int]:
    return set(ctx.db.scalars(select(Membership.user_id).where(Membership.company_id == ctx.company_id, Membership.is_active.is_(True))))


def _duplicate(ctx: CompanyContext, name: str, phone: str | None, exclude: int | None = None) -> Prospect | None:
    """Same business already in the list? Matched on name, or on phone number."""
    n, ph = _norm(name), _digits(phone)
    for p in ctx.db.scalars(select(Prospect).where(Prospect.company_id == ctx.company_id)):
        if p.id != exclude and ((n and _norm(p.name) == n) or (len(ph) >= 7 and _digits(p.phone) == ph)):
            return p
    return None


def _flags(p: Prospect):
    p.has_website = bool(p.website)
    p.has_social = bool(p.instagram or p.facebook)


def _out(p: Prospect, today: date | None = None) -> dict:
    t = today or _today()
    return {
        "id": p.id, "name": p.name, "category": p.category, "area": p.area, "address": p.address, "contact_name": p.contact_name,
        "phone": p.phone, "email": p.email, "website": p.website, "instagram": p.instagram, "facebook": p.facebook,
        "maps_url": p.maps_url, "has_website": p.has_website, "has_social": p.has_social, "rating": p.rating, "reviews": p.reviews,
        "source": p.source, "need": p.need, "stage": p.stage, "value": p.value, "owner": ser.user_brief(p.owner) if p.owner_id else None,
        "next_follow_up": p.next_follow_up.isoformat() if p.next_follow_up else None,
        "follow_up_due": bool(p.next_follow_up and p.next_follow_up <= t and p.stage in OPEN_STAGES),
        "last_contacted_at": p.last_contacted_at, "notes": p.notes, "email_opt_out": p.email_opt_out,
        "email_ready": bool(p.email and not p.email_opt_out and p.stage in OPEN_STAGES
                            and (p.last_contacted_at is None or (p.next_follow_up and p.next_follow_up <= t))), "lost_reason": p.lost_reason,
        "created_at": p.created_at, "updated_at": p.updated_at,
    }


def _activity(a: ProspectActivity) -> dict:
    return {"id": a.id, "kind": a.kind, "stage": a.stage, "note": a.note, "created_at": a.created_at,
            "user": ser.user_brief(a.user) if a.user_id else None}


def _set_stage(ctx: CompanyContext, p: Prospect, stage: str, note: str | None = None):
    if stage == p.stage:
        return
    p.stage = stage
    if stage in ("won", "lost"):
        p.next_follow_up = None
    ctx.db.add(ProspectActivity(company_id=ctx.company_id, prospect_id=p.id, user_id=ctx.user.id, kind="stage", stage=stage, note=note))


def _check_owner(ctx: CompanyContext, owner_id: int | None, current: int | None = None):
    if owner_id is None or owner_id == current:
        return
    if owner_id not in _member_ids(ctx):
        raise HTTPException(400, "That person isn't an active member of this workspace.")
    if owner_id != ctx.user.id and not ctx.can("growth.manage"):
        raise HTTPException(403, "Only managers can give a prospect to someone else.")


# ------------------------------------------------------------------ list and summary
@router.get("")
def list_prospects(stage: str | None = None, owner_id: int | None = None, q: str | None = None, due: bool = False,
                   day: date | None = None, ctx: CompanyContext = Depends(get_company_context)):
    t = day or _today()
    stmt = select(Prospect).where(Prospect.company_id == ctx.company_id)
    if stage:
        stmt = stmt.where(Prospect.stage == stage)
    if owner_id:
        stmt = stmt.where(Prospect.owner_id == owner_id)
    if due:
        stmt = stmt.where(Prospect.next_follow_up <= t, Prospect.stage.in_(OPEN_STAGES))
    if q and q.strip():
        like = f"%{q.strip()}%"
        stmt = stmt.where(Prospect.name.ilike(like) | Prospect.category.ilike(like) | Prospect.area.ilike(like) | Prospect.phone.ilike(like))
    rows = ctx.db.scalars(stmt.order_by(Prospect.next_follow_up.is_(None), Prospect.next_follow_up, Prospect.updated_at.desc()).limit(1000))
    return [_out(p, t) for p in rows]


@router.get("/summary")
def summary(day: date | None = None, ctx: CompanyContext = Depends(get_company_context)):
    t = day or _today()
    counts = dict(ctx.db.execute(select(Prospect.stage, func.count()).where(Prospect.company_id == ctx.company_id).group_by(Prospect.stage)).all())
    won_value = ctx.db.scalar(select(func.coalesce(func.sum(Prospect.value), 0)).where(Prospect.company_id == ctx.company_id, Prospect.stage == "won"))
    pipeline_value = ctx.db.scalar(select(func.coalesce(func.sum(Prospect.value), 0)).where(Prospect.company_id == ctx.company_id, Prospect.stage.in_(("meeting", "proposal"))))
    due_q = select(func.count()).where(Prospect.company_id == ctx.company_id, Prospect.next_follow_up <= t, Prospect.stage.in_(OPEN_STAGES))
    week_start = datetime.combine(t - timedelta(days=t.weekday()), datetime.min.time())
    acts = list(ctx.db.execute(select(ProspectActivity.kind, ProspectActivity.stage, ProspectActivity.user_id).where(
        ProspectActivity.company_id == ctx.company_id, ProspectActivity.created_at >= week_start)).all())
    return {
        "stages": {s: counts.get(s, 0) for s in STAGES},
        "total": sum(counts.values()),
        "due": ctx.db.scalar(due_q),
        "my_due": ctx.db.scalar(due_q.where(Prospect.owner_id == ctx.user.id)),
        "won_value": won_value, "pipeline_value": pipeline_value,
        "week": {
            "contacts": sum(1 for k, _, _ in acts if k in CONTACT_KINDS),
            "meetings": sum(1 for k, s, _ in acts if k == "stage" and s == "meeting"),
            "won": sum(1 for k, s, _ in acts if k == "stage" and s == "won"),
            "my_contacts": sum(1 for k, _, u in acts if k in CONTACT_KINDS and u == ctx.user.id),
        },
        "ai": ai.enabled(), "ai_names": ai.names(),
        "market": get_settings().search_region,
        "email": {
            "live": _mail_live(), "address": bool(get_settings().outreach_postal_address.strip()),
            "sent_today": _sent_today(ctx), "limit": get_settings().outreach_daily_limit,
        },
        "auto_searches": ctx.db.scalar(select(func.count()).where(LeadSearch.company_id == ctx.company_id, LeadSearch.is_active.is_(True))),
    }


# ------------------------------------------------------------------ create / read / update / delete
# ------------------------------------------------------------------ automatic searches (managers)
def _search_out(s: LeadSearch) -> dict:
    return {"id": s.id, "need": s.need, "category": s.category, "location": s.location, "count": s.count, "days": s.days,
            "owner": ser.user_brief(s.owner) if s.owner_id else None, "is_active": s.is_active,
            "next_location": leads.next_location(s), "last_run_at": s.last_run_at, "last_location": s.last_location,
            "last_added": s.last_added, "last_error": s.last_error, "total_added": s.total_added}


@router.get("/searches")
def list_searches(ctx: CompanyContext = Depends(require_perm("growth.manage"))):
    rows = ctx.db.scalars(select(LeadSearch).where(LeadSearch.company_id == ctx.company_id).order_by(LeadSearch.is_active.desc(), LeadSearch.id))
    return {"searches": [_search_out(s) for s in rows], "ai": ai.enabled(), "ai_names": ai.names(), "region": get_settings().search_region}


def _apply_search(ctx: CompanyContext, s: LeadSearch, body: SearchIn):
    if body.owner_id and body.owner_id not in _member_ids(ctx):
        raise HTTPException(400, "That person isn't an active member of this workspace.")
    for k, v in body.model_dump().items():
        setattr(s, k, (v.strip() or None) if k == "location" and isinstance(v, str) else v)


@router.post("/searches", status_code=201)
def create_search(body: SearchIn, ctx: CompanyContext = Depends(require_perm("growth.manage"))):
    s = LeadSearch(company_id=ctx.company_id, created_by_id=ctx.user.id)
    _apply_search(ctx, s, body)
    ctx.db.add(s)
    ctx.db.flush()
    audit.record_ctx(ctx, "prospect.auto_search_set", "lead_search", s.id, f"{s.category} in {s.location or 'the US'}")
    ctx.db.commit()
    ctx.db.refresh(s)
    return _search_out(s)


@router.patch("/searches/{search_id}")
def update_search(search_id: int, body: SearchIn, ctx: CompanyContext = Depends(require_perm("growth.manage"))):
    s = ctx.get_owned(LeadSearch, search_id, "Search")
    _apply_search(ctx, s, body)
    ctx.db.commit()
    ctx.db.refresh(s)
    return _search_out(s)


@router.delete("/searches/{search_id}", status_code=204)
def delete_search(search_id: int, ctx: CompanyContext = Depends(require_perm("growth.manage"))):
    s = ctx.get_owned(LeadSearch, search_id, "Search")
    ctx.db.delete(s)
    ctx.db.commit()


@router.post("/searches/{search_id}/run")
def run_search_now(search_id: int, ctx: CompanyContext = Depends(require_perm("growth.manage"))):
    """Run a saved search straight away (it still runs on its normal days too)."""
    s = ctx.get_owned(LeadSearch, search_id, "Search")
    if not ai.enabled():
        raise HTTPException(424, "The AI helper is off. Add GEMINI_API_KEY or ANTHROPIC_API_KEY to backend/.env and restart the server.")
    res = leads.run_search(ctx.db, s, by_user_id=ctx.user.id)
    if res["error"]:
        raise HTTPException(424, res["error"])
    ctx.db.refresh(s)
    return {**res, "search": _search_out(s)}


@router.post("", status_code=201)
def create_prospect(body: ProspectIn, ctx: CompanyContext = Depends(get_company_context)):
    if dup := _duplicate(ctx, body.name, body.phone):
        raise HTTPException(409, f"{dup.name} is already in the list" + (f" ({dup.owner.full_name} has it)." if dup.owner_id else "."))
    _check_owner(ctx, body.owner_id)
    p = Prospect(company_id=ctx.company_id, created_by_id=ctx.user.id, **body.model_dump(exclude={"owner_id"}))
    p.owner_id = body.owner_id if body.owner_id is not None else ctx.user.id
    _flags(p)
    ctx.db.add(p)
    ctx.db.flush()
    if p.stage != "found":  # added straight into a later stage: record it so meeting / client targets count it
        ctx.db.add(ProspectActivity(company_id=ctx.company_id, prospect_id=p.id, user_id=ctx.user.id, kind="stage", stage=p.stage))
    audit.record_ctx(ctx, "prospect.added", "prospect", p.id, p.name)
    ctx.db.commit()
    ctx.db.refresh(p)
    return _out(p)


@router.get("/{prospect_id}")
def get_prospect(prospect_id: int, ctx: CompanyContext = Depends(get_company_context)):
    p = ctx.get_owned(Prospect, prospect_id, "Prospect")
    acts = ctx.db.scalars(select(ProspectActivity).where(ProspectActivity.prospect_id == p.id).order_by(ProspectActivity.created_at.desc(), ProspectActivity.id.desc()).limit(200))
    return {**_out(p), "activities": [_activity(a) for a in acts]}


@router.patch("/{prospect_id}")
def update_prospect(prospect_id: int, body: ProspectIn, ctx: CompanyContext = Depends(get_company_context)):
    p = ctx.get_owned(Prospect, prospect_id, "Prospect")
    if dup := _duplicate(ctx, body.name, body.phone, exclude=p.id):
        raise HTTPException(409, f"{dup.name} is already in the list.")
    _check_owner(ctx, body.owner_id, p.owner_id)
    new_stage = body.stage
    for k, v in body.model_dump(exclude={"stage"}).items():
        setattr(p, k, v)
    _flags(p)
    _set_stage(ctx, p, new_stage)
    ctx.db.commit()
    ctx.db.refresh(p)
    return _out(p)


@router.post("/{prospect_id}/stage")
def move_stage(prospect_id: int, body: StageIn, ctx: CompanyContext = Depends(get_company_context)):
    p = ctx.get_owned(Prospect, prospect_id, "Prospect")
    if body.stage == "lost":
        p.lost_reason = body.lost_reason
    _set_stage(ctx, p, body.stage, body.lost_reason if body.stage == "lost" else None)
    if body.stage == "won":
        audit.record_ctx(ctx, "prospect.won", "prospect", p.id, p.name)
    ctx.db.commit()
    ctx.db.refresh(p)
    return _out(p)


@router.delete("/{prospect_id}", status_code=204)
def delete_prospect(prospect_id: int, ctx: CompanyContext = Depends(require_perm("growth.manage"))):
    p = ctx.get_owned(Prospect, prospect_id, "Prospect")
    audit.record_ctx(ctx, "prospect.deleted", "prospect", p.id, p.name)
    ctx.db.delete(p)
    ctx.db.commit()


# ------------------------------------------------------------------ activity
@router.post("/{prospect_id}/activity", status_code=201)
def log_activity(prospect_id: int, body: ActivityIn, ctx: CompanyContext = Depends(get_company_context)):
    """Log a call, visit, email, message or note. A first contact moves a new prospect to "Contacted"."""
    p = ctx.get_owned(Prospect, prospect_id, "Prospect")
    ctx.db.add(ProspectActivity(company_id=ctx.company_id, prospect_id=p.id, user_id=ctx.user.id, kind=body.kind, note=body.note))
    if body.kind in CONTACT_KINDS:
        p.last_contacted_at = utcnow()
        if p.owner_id is None:
            p.owner_id = ctx.user.id
    target = body.stage or ("contacted" if body.kind in CONTACT_KINDS and p.stage == "found" else None)
    if target:
        _set_stage(ctx, p, target)
    if body.clear_follow_up:
        p.next_follow_up = None
    elif body.next_follow_up:
        p.next_follow_up = body.next_follow_up
    ctx.db.commit()
    return get_prospect(prospect_id, ctx)


# ------------------------------------------------------------------ sending sales emails
def _mail_live() -> bool:
    """Real sending is set up (not just written to data/mail): an SMTP server, and its password if it needs one."""
    st = get_settings()
    return bool(st.smtp_host and (not st.smtp_user or st.smtp_password))


def _sent_today(ctx: CompanyContext) -> int:
    start = datetime.combine(_today(), datetime.min.time())
    return ctx.db.scalar(select(func.count()).where(EmailOutbox.company_id == ctx.company_id, EmailOutbox.unsubscribe_url.is_not(None),
                                                    EmailOutbox.created_at >= start)) or 0


@router.post("/{prospect_id}/email")
def send_email(prospect_id: int, body: EmailIn, ctx: CompanyContext = Depends(get_company_context)):
    """Send one sales email (written or checked by a person) from the portal, log it and set a follow-up."""
    st = get_settings()
    p = ctx.get_owned(Prospect, prospect_id, "Prospect")
    if p.email_opt_out:
        raise HTTPException(409, f"{p.name} asked not to be emailed. Call or visit instead.")
    to = body.to or p.email
    if not to:
        raise HTTPException(400, "Add their email address first.")
    address = st.outreach_postal_address.strip()
    if not address:
        raise HTTPException(400, "Sales emails need your business mailing address (US law). An admin needs to add "
                                 "OUTREACH_POSTAL_ADDRESS to backend/.env and restart the server.")
    if _mail_live() and any(h in st.frontend_url for h in ("localhost", "127.0.0.1")):
        raise HTTPException(400, "The unsubscribe link in sales emails must open from anywhere. An admin needs to set "
                                 "FRONTEND_URL in backend/.env to the portal's public address and restart the server.")
    if _sent_today(ctx) >= st.outreach_daily_limit:
        raise HTTPException(400, f"That's {st.outreach_daily_limit} sales emails today, the daily limit that keeps your "
                                 "emails out of spam folders. Call or DM the rest, or send tomorrow.")
    recent = datetime.combine(_today(), datetime.min.time())
    if ctx.db.scalar(select(func.count()).where(ProspectActivity.prospect_id == p.id, ProspectActivity.kind == "email",
                                                ProspectActivity.created_at >= recent, ProspectActivity.note.like("Sent from the portal%"))):
        raise HTTPException(409, f"{p.name} was already emailed today. Give them a few days before following up.")
    if not p.email:
        p.email = to
    unsub = outreach.unsubscribe_url(p.id)
    html, text = outreach.build(body.body, ctx.company.name, ctx.user.full_name, address, unsub)
    ctx.db.add(EmailOutbox(company_id=ctx.company_id, to_email=to, subject=body.subject.strip(), html=html, text=text,
                           reply_to=ctx.user.email, unsubscribe_url=unsub))
    ctx.db.add(ProspectActivity(company_id=ctx.company_id, prospect_id=p.id, user_id=ctx.user.id, kind="email",
                                note=f"Sent from the portal to {to}: \"{body.subject.strip()}\""))
    p.last_contacted_at = utcnow()
    if p.owner_id is None:
        p.owner_id = ctx.user.id
    if p.stage == "found":
        _set_stage(ctx, p, "contacted")
    p.next_follow_up = _today() + timedelta(days=body.follow_up_days) if body.follow_up_days else None
    audit.record_ctx(ctx, "prospect.email", "prospect", p.id, f"Sales email to {p.name}: {body.subject.strip()}")
    ctx.db.commit()
    return {**get_prospect(prospect_id, ctx), "mail_live": _mail_live()}


def _page(title: str, text: str, form: str = "") -> HTMLResponse:
    return HTMLResponse(
        '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
        f'<meta name="robots" content="noindex"><title>{title}</title></head>'
        '<body style="margin:0;background:#f5f6f8;font-family:Arial,Helvetica,sans-serif;color:#1f2328">'
        '<div style="max-width:440px;margin:12vh auto;padding:28px 24px;background:#fff;border-radius:14px;box-shadow:0 2px 14px rgba(0,0,0,.07)">'
        f'<h1 style="font-size:20px;margin:0 0 10px">{title}</h1><p style="margin:0;line-height:1.55;color:#4b5563">{text}</p>{form}</div></body></html>')


def _unsub_target(db: Session, prospect_id: int, sig: str) -> Prospect:
    p = db.get(Prospect, prospect_id) if outreach.check_sig(prospect_id, sig) else None
    if not p:
        raise HTTPException(404, "This unsubscribe link isn't valid.")
    return p


@public_router.get("/{prospect_id}/{sig}", response_class=HTMLResponse)
def unsubscribe_page(prospect_id: int, sig: str, db: Session = Depends(get_db)):
    # A button, not an instant opt-out: email security scanners open links on their own.
    p = _unsub_target(db, prospect_id, sig)
    company = db.get(Company, p.company_id)
    if p.email_opt_out:
        return _page("You're unsubscribed", f"{company.name} won't email you again.")
    return _page("Unsubscribe", f"Stop sales emails from {company.name} to {p.name}?",
                 '<form method="post" style="margin-top:20px"><input type="hidden" name="confirm" value="1">'
                 '<button style="font:inherit;font-weight:600;padding:10px 18px;border:0;border-radius:9px;background:#1f2328;color:#fff;cursor:pointer">'
                 'Unsubscribe</button></form>')


@public_router.post("/{prospect_id}/{sig}", response_class=HTMLResponse)
def unsubscribe(prospect_id: int, sig: str, db: Session = Depends(get_db), confirm: str | None = Form(default=None)):
    """Also the one-click unsubscribe that Gmail and Yahoo call (List-Unsubscribe-Post)."""
    p = _unsub_target(db, prospect_id, sig)
    company = db.get(Company, p.company_id)
    if not p.email_opt_out:
        p.email_opt_out, p.opted_out_at = True, utcnow()
        db.add(ProspectActivity(company_id=p.company_id, prospect_id=p.id, kind="note", note="Unsubscribed from our emails. Don't email again."))
        audit.record(db, "prospect.unsubscribed", actor_id=None, company_id=p.company_id, entity_type="prospect", entity_id=p.id,
                     summary=f"{p.name} unsubscribed from sales emails")
        db.commit()
    return _page("You're unsubscribed", f"{company.name} won't email you again. Sorry for the bother.")


# ------------------------------------------------------------------ AI helper (Claude / Gemini)
@router.post("/find")
def find(body: FindIn, ctx: CompanyContext = Depends(get_company_context)):
    """Ask the AI to search the web for businesses that need marketing help. Nothing is saved until imported."""
    known = leads.Known(ctx.db, ctx.company_id)
    try:
        found = ai.find_prospects(body.category, body.area or "", body.count, known.names_list, body.need)
    except ai.AIError as e:
        raise HTTPException(424, str(e))  # not 503: the app reads that as "server down"
    for f in found:
        f["duplicate"] = known.has(f["name"], f["phone"])
    audit.record_ctx(ctx, "prospect.ai_search", None, None,
                     f"{body.category} ({leads.NEED_LABEL[body.need]}) in {body.area or 'the US'}: {len(found)} found")
    ctx.db.commit()
    return {"results": found}


@router.post("/import", status_code=201)
def import_prospects(body: ImportIn, ctx: CompanyContext = Depends(get_company_context)):
    _check_owner(ctx, body.owner_id)
    added, skipped = leads.add_found(ctx.db, ctx.company_id, [it.model_dump() for it in body.items],
                                     body.owner_id or ctx.user.id, ctx.user.id, body.need)
    if added:
        audit.record_ctx(ctx, "prospect.imported", None, None, f"{len(added)} prospects added")
    ctx.db.commit()
    return {"added": [_out(p) for p in added], "skipped": skipped}


@router.post("/{prospect_id}/draft")
def draft(prospect_id: int, body: DraftIn, ctx: CompanyContext = Depends(get_company_context)):
    """Ask the AI for a call script, walk-in pitch, email or DM for this business."""
    p = ctx.get_owned(Prospect, prospect_id, "Prospect")
    facts = {k: v for k, v in {
        "name": p.name, "category": p.category, "area": p.area, "contact_name": p.contact_name,
        "need": {"website": "no website", "social": "no social media", "hiring": "hiring a social media / account manager"}.get(p.need or ""),
        "has_website": p.has_website, "website": p.website, "has_instagram_or_facebook": p.has_social,
        "google_rating": p.rating, "review_count": p.reviews, "stage": p.stage, "our_notes": p.notes,
    }.items() if v not in (None, "")}
    acts = ctx.db.scalars(select(ProspectActivity).where(ProspectActivity.prospect_id == p.id).order_by(ProspectActivity.created_at.desc()).limit(6))
    history = [f"{a.created_at:%b %d}: {a.kind}{' to ' + a.stage if a.stage else ''}{': ' + a.note if a.note else ''}" for a in acts]
    try:
        out = ai.draft_outreach(ctx.company.name, ctx.user.full_name, facts, history, body.channel)
    except ai.AIError as e:
        raise HTTPException(424, str(e))  # not 503: the app reads that as "server down"
    return out
