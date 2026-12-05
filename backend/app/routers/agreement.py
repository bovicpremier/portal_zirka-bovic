"""Company work agreement: read, sign, edit, and see who has signed."""
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select

from .. import serializers as ser
from ..deps import CompanyContext, get_company_context, require_perm
from ..models import AgreementAcceptance, Membership, utcnow
from ..services import agreement, audit
from ..services.realtime import queue_push

router = APIRouter(prefix="/api/companies/{company_id}/agreement", tags=["agreement"])


class AgreementIn(BaseModel):
    enabled: bool
    title: str = Field(min_length=3, max_length=200)
    body: str = Field(min_length=20, max_length=20000)


class SignIn(BaseModel):
    signature: str = Field(min_length=2, max_length=150)


@router.get("")
def get_agreement(ctx: CompanyContext = Depends(get_company_context)):
    s = agreement.settings(ctx.company)
    mine = agreement.accepted(ctx.db, ctx.company, ctx.user, s["version"])
    return {**s, "required_for_me": not agreement.exempt(ctx.user, ctx.membership),
            "my_acceptance": {"signature": mine.signature, "accepted_at": mine.accepted_at} if mine else None}


@router.post("/accept")
def accept(body: SignIn, ctx: CompanyContext = Depends(get_company_context)):
    s = agreement.settings(ctx.company)
    if not s["enabled"]:
        raise HTTPException(409, "There is no agreement to sign")
    if " ".join(body.signature.split()).casefold() != " ".join(ctx.user.full_name.split()).casefold():
        raise HTTPException(422, f"Type your full name exactly as shown: {ctx.user.full_name}")
    if not agreement.accepted(ctx.db, ctx.company, ctx.user, s["version"]):
        ctx.db.add(AgreementAcceptance(company_id=ctx.company_id, user_id=ctx.user.id, version=s["version"],
                                       signature=body.signature.strip(), ip_address=ctx.ip))
        audit.record_ctx(ctx, "agreement.signed", "user", ctx.user.id, f"v{s['version']} {s['title']}")
        ctx.db.commit()
    return {"ok": True}


@router.put("")
def save_agreement(body: AgreementIn, ctx: CompanyContext = Depends(require_perm("company.settings"))):
    old = agreement.settings(ctx.company)
    changed = (body.title.strip(), body.body.strip()) != (old["title"], old["body"])
    version = old["version"] + 1 if changed and ctx.company.agreement else old["version"]
    ctx.company.agreement = {"enabled": body.enabled, "title": body.title.strip(), "body": body.body.strip(), "version": version,
                             "updated_at": utcnow().isoformat() if changed or not old["updated_at"] else old["updated_at"]}
    audit.record_ctx(ctx, "agreement.updated", "company", ctx.company_id, f"v{version}", meta={"enabled": body.enabled, "new_version": changed})
    # Members with the portal open re-read their session; anyone who must (re)sign sees the agreement at once.
    for uid in ctx.db.scalars(select(Membership.user_id).where(Membership.company_id == ctx.company_id, Membership.is_active.is_(True))):
        queue_push(ctx.db, uid, {"type": "protection_updated", "company_id": ctx.company_id})
    ctx.db.commit()
    return agreement.settings(ctx.company)


@router.get("/signatures")
def signatures(ctx: CompanyContext = Depends(require_perm("users.view"))):
    s = agreement.settings(ctx.company)
    members = ctx.db.scalars(select(Membership).where(Membership.company_id == ctx.company_id, Membership.is_active.is_(True))).all()
    signed = {a.user_id: a for a in ctx.db.scalars(select(AgreementAcceptance).where(
        AgreementAcceptance.company_id == ctx.company_id, AgreementAcceptance.version == s["version"]))}
    rows = []
    for m in members:
        if agreement.exempt(m.user, m):
            continue
        a = signed.get(m.user_id)
        rows.append({"user": ser.user_brief(m.user), "role": m.role.value, "signed": bool(a),
                     "signature": a.signature if a else None, "accepted_at": a.accepted_at if a else None})
    rows.sort(key=lambda r: (r["signed"], r["user"]["full_name"]))
    return {"version": s["version"], "enabled": s["enabled"], "rows": rows}
