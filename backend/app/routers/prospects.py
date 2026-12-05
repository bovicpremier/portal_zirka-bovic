"""Prospects: local businesses we pitch our marketing services to, moved through a
simple pipeline (found -> contacted -> meeting -> proposal -> won / lost) with an
activity log and follow-up dates. Claude can find new prospects and draft outreach.

Everyone in the workspace can see and work prospects, so two people don't pitch the
same business. Managers can delete them and see everyone's numbers.
"""
from __future__ import annotations

import re
from datetime import date, datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, select

from .. import serializers as ser
from ..deps import CompanyContext, get_company_context, require_perm
from ..config import get_settings
from ..models import Membership, Prospect, ProspectActivity, utcnow
from ..services import ai, audit

router = APIRouter(prefix="/api/companies/{company_id}/prospects", tags=["prospects"])

STAGES = ("found", "contacted", "meeting", "proposal", "won", "lost")
OPEN_STAGES = ("found", "contacted", "meeting", "proposal")
CONTACT_KINDS = ("call", "visit", "email", "message")
KINDS = CONTACT_KINDS + ("note",)
SOURCES = ("google_maps", "walk_in", "referral", "sos", "chamber", "social", "ai", "other")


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
    area: str | None = Field(default=None, max_length=100)
    count: int = Field(default=8, ge=1, le=15)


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
        "source": p.source, "stage": p.stage, "value": p.value, "owner": ser.user_brief(p.owner) if p.owner_id else None,
        "next_follow_up": p.next_follow_up.isoformat() if p.next_follow_up else None,
        "follow_up_due": bool(p.next_follow_up and p.next_follow_up <= t and p.stage in OPEN_STAGES),
        "last_contacted_at": p.last_contacted_at, "notes": p.notes, "lost_reason": p.lost_reason,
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
        "ai": ai.enabled(),
        "market": get_settings().market_area,
    }


# ------------------------------------------------------------------ create / read / update / delete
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


# ------------------------------------------------------------------ Claude helper
@router.post("/find")
def find(body: FindIn, ctx: CompanyContext = Depends(get_company_context)):
    """Ask Claude to search the web for businesses with no website. Nothing is saved until imported."""
    existing = list(ctx.db.execute(select(Prospect.name, Prospect.phone).where(Prospect.company_id == ctx.company_id)).all())
    try:
        found = ai.find_prospects(body.category, body.area or "", body.count, [n for n, _ in existing])
    except ai.AIError as e:
        raise HTTPException(424, str(e))  # not 503: the app reads that as "server down"
    names = {_norm(n) for n, _ in existing}
    phones = {_digits(ph) for _, ph in existing if len(_digits(ph)) >= 7}
    for f in found:
        f["duplicate"] = _norm(f["name"]) in names or (len(_digits(f["phone"])) >= 7 and _digits(f["phone"]) in phones)
    audit.record_ctx(ctx, "prospect.ai_search", None, None, f"{body.category} in {body.area or get_settings().market_area}: {len(found)} found")
    ctx.db.commit()
    return {"results": found}


@router.post("/import", status_code=201)
def import_prospects(body: ImportIn, ctx: CompanyContext = Depends(get_company_context)):
    _check_owner(ctx, body.owner_id)
    added, skipped = [], []
    for it in body.items:
        if _duplicate(ctx, it.name, it.phone):
            skipped.append(it.name)
            continue
        p = Prospect(company_id=ctx.company_id, created_by_id=ctx.user.id, owner_id=body.owner_id or ctx.user.id, source="ai",
                     name=it.name.strip(), category=it.category or None, area=it.area or None, address=it.address or None,
                     phone=it.phone or None, website=_link(it.website), instagram=_link(it.instagram), facebook=_link(it.facebook),
                     maps_url=_link(it.maps_url), rating=it.rating, reviews=it.reviews or None, notes=it.why or None)
        _flags(p)
        ctx.db.add(p)
        ctx.db.flush()
        added.append(p)
    if added:
        audit.record_ctx(ctx, "prospect.imported", None, None, f"{len(added)} prospects added")
    ctx.db.commit()
    return {"added": [_out(p) for p in added], "skipped": skipped}


@router.post("/{prospect_id}/draft")
def draft(prospect_id: int, body: DraftIn, ctx: CompanyContext = Depends(get_company_context)):
    """Ask Claude for a call script, walk-in pitch, email or DM for this business."""
    p = ctx.get_owned(Prospect, prospect_id, "Prospect")
    facts = {k: v for k, v in {
        "name": p.name, "category": p.category, "area": p.area, "contact_name": p.contact_name,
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
