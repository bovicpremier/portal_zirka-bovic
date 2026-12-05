"""Super-administrator endpoints: cross-company management and oversight."""
from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import serializers as ser
from ..config import get_settings
from ..db import get_db
from ..deps import require_super_admin
from ..models import AuditLog, Company, EmailOutbox, Job, JobStatus, Membership, Project, StoredFile, Submission, SubmissionStatus, User, utcnow
from ..schemas import BanIn, CompanyCreate, CompanyUpdate, ProtectionIn, ThemeIn
from pydantic import BaseModel, Field

from ..services import ai, audit, integrations, protection, theme
from ..services.bootstrap import seed_company_defaults
from ..services.realtime import queue_push
from .auth import ban_message
from .company import company_overview

router = APIRouter(prefix="/api/admin", tags=["super-admin"])


@router.get("/overview")
def overview(user: User = Depends(require_super_admin), db: Session = Depends(get_db)):
    companies = db.scalars(select(Company).order_by(Company.name)).all()
    per_company = [{"company": ser.company(c), **company_overview(db, c.id)} for c in companies]
    storage = db.scalar(select(func.coalesce(func.sum(StoredFile.size_bytes), 0)))
    email_stats = dict(db.execute(select(EmailOutbox.status, func.count()).group_by(EmailOutbox.status)).all())
    return {
        "companies": per_company,
        "totals": {
            "users": db.scalar(select(func.count(User.id))),
            "active_users": db.scalar(select(func.count(User.id)).where(User.is_active.is_(True))),
            "projects": db.scalar(select(func.count(Project.id))),
            "active_jobs": db.scalar(select(func.count(Job.id)).where(Job.status.notin_([JobStatus.completed, JobStatus.cancelled]))),
            "pending_approvals": db.scalar(select(func.count(Submission.id)).where(Submission.status == SubmissionStatus.pending)),
            "overdue": db.scalar(select(func.count(Job.id)).where(Job.status == JobStatus.overdue)),
            "storage_bytes": storage,
            "emails": email_stats,
        },
    }


@router.get("/companies")
def list_companies(user: User = Depends(require_super_admin), db: Session = Depends(get_db)):
    return [ser.company(c) for c in db.scalars(select(Company).order_by(Company.name))]


@router.post("/companies", status_code=201)
def create_company(body: CompanyCreate, request: Request, user: User = Depends(require_super_admin), db: Session = Depends(get_db)):
    if db.scalar(select(Company).where(Company.slug == body.slug)):
        raise HTTPException(409, "A company with this slug already exists")
    c = Company(**body.model_dump())
    db.add(c)
    db.flush()
    seed_company_defaults(db, c)
    audit.record(db, "company.created", actor_id=user.id, company_id=c.id, entity_type="company", entity_id=c.id, summary=c.name,
                 ip=request.client.host if request.client else None)
    db.commit()
    return ser.company(c)


@router.patch("/companies/{company_id}")
def update_company(company_id: int, body: CompanyUpdate, user: User = Depends(require_super_admin), db: Session = Depends(get_db)):
    c = db.get(Company, company_id)
    if not c:
        raise HTTPException(404, "Company not found")
    for k, v in body.model_dump(exclude_unset=True).items():
        setattr(c, k, v)
    audit.record(db, "company.updated", actor_id=user.id, company_id=c.id, entity_type="company", entity_id=c.id)
    db.commit()
    return ser.company(c)


@router.get("/users")
def all_users(q: str | None = None, user: User = Depends(require_super_admin), db: Session = Depends(get_db)):
    stmt = select(User).order_by(User.full_name)
    if q:
        like = f"%{q.lower()}%"
        stmt = stmt.where(func.lower(User.full_name).like(like) | func.lower(User.email).like(like))
    out = []
    for u in db.scalars(stmt.limit(500)):
        ms = db.scalars(select(Membership).where(Membership.user_id == u.id)).all()
        out.append({**ser.user_brief(u), "is_active": u.is_active, "is_super_admin": u.is_super_admin,
                    "is_banned": u.is_banned, "banned_at": u.banned_at, "banned_reason": u.banned_reason,
                    "totp_enabled": u.totp_enabled, "last_login_at": u.last_login_at,
                    "memberships": [{"company_id": m.company_id, "company": m.company.name, "role": m.role.value, "is_active": m.is_active} for m in ms]})
    return out


@router.post("/users/{user_id}/active")
def set_user_active(user_id: int, active: bool, user: User = Depends(require_super_admin), db: Session = Depends(get_db)):
    target = db.get(User, user_id)
    if not target:
        raise HTTPException(404, "User not found")
    if target.id == user.id:
        raise HTTPException(400, "You cannot deactivate yourself")
    target.is_active = active
    if not active:
        target.token_version += 1
    audit.record(db, "user.activated" if active else "user.deactivated", actor_id=user.id, entity_type="user", entity_id=target.id, summary=target.email)
    db.commit()
    return {"ok": True}


@router.post("/users/{user_id}/ban")
def ban_user(user_id: int, body: BanIn, request: Request, user: User = Depends(require_super_admin), db: Session = Depends(get_db)):
    target = db.get(User, user_id)
    if not target:
        raise HTTPException(404, "User not found")
    if target.id == user.id or target.is_super_admin:
        raise HTTPException(400, "A super administrator cannot be banned")
    target.banned_at = utcnow()
    target.banned_reason = (body.reason or "").strip() or None
    target.banned_by_id = user.id
    target.token_version += 1  # every open session is revoked at once
    audit.record(db, "user.banned", actor_id=user.id, entity_type="user", entity_id=target.id, summary=target.email,
                 meta={"reason": target.banned_reason}, ip=request.client.host if request.client else None)
    queue_push(db, target.id, {"type": "banned", "message": ban_message(target)})
    db.commit()
    return {"ok": True}


@router.post("/users/{user_id}/unban")
def unban_user(user_id: int, request: Request, user: User = Depends(require_super_admin), db: Session = Depends(get_db)):
    target = db.get(User, user_id)
    if not target:
        raise HTTPException(404, "User not found")
    target.banned_at = target.banned_reason = target.banned_by_id = None
    target.failed_logins, target.locked_until = 0, None
    audit.record(db, "user.unbanned", actor_id=user.id, entity_type="user", entity_id=target.id, summary=target.email,
                 ip=request.client.host if request.client else None)
    db.commit()
    return {"ok": True}


@router.get("/protection")
def list_protection(user: User = Depends(require_super_admin), db: Session = Depends(get_db)):
    out = []
    for c in db.scalars(select(Company).order_by(Company.name)):
        since = utcnow() - timedelta(days=30)
        attempts = db.scalar(select(func.count(AuditLog.id)).where(
            AuditLog.company_id == c.id, AuditLog.action.like("protection.%"), AuditLog.created_at >= since))
        out.append({"company": ser.company(c), "settings": protection.settings_for(c), "attempts_30d": attempts})
    return out


@router.put("/companies/{company_id}/protection")
def set_protection(company_id: int, body: ProtectionIn, request: Request, user: User = Depends(require_super_admin), db: Session = Depends(get_db)):
    c = db.get(Company, company_id)
    if not c:
        raise HTTPException(404, "Company not found")
    before = protection.settings_for(c)
    c.protection = body.model_dump()
    changed = {k: v for k, v in c.protection.items() if before.get(k) != v}
    audit.record(db, "company.protection_updated", actor_id=user.id, company_id=c.id, entity_type="company", entity_id=c.id,
                 summary=c.name, meta=changed, ip=request.client.host if request.client else None)
    # Open sessions in this company re-read their session and apply the change immediately.
    for uid in db.scalars(select(Membership.user_id).where(Membership.company_id == c.id, Membership.is_active.is_(True))):
        queue_push(db, uid, {"type": "protection_updated", "company_id": c.id})
    db.commit()
    return {"company": ser.company(c), "settings": protection.settings_for(c)}


@router.get("/audit")
def audit_logs(
    company_id: int | None = None,
    action: str | None = None,
    actor_id: int | None = None,
    limit: int = Query(100, le=500),
    offset: int = 0,
    user: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    stmt = select(AuditLog).order_by(AuditLog.id.desc())
    if company_id:
        stmt = stmt.where(AuditLog.company_id == company_id)
    if action:
        stmt = stmt.where(AuditLog.action.like(f"{action}%"))
    if actor_id:
        stmt = stmt.where(AuditLog.actor_id == actor_id)
    return [audit_row(a) for a in db.scalars(stmt.offset(offset).limit(limit))]


def audit_row(a: AuditLog) -> dict:
    return {"id": a.id, "action": a.action, "company_id": a.company_id, "actor": ser.user_brief(a.actor),
            "entity_type": a.entity_type, "entity_id": a.entity_id, "summary": a.summary, "meta": a.meta,
            "ip_address": a.ip_address, "created_at": a.created_at}


@router.get("/emails")
def email_log(status: str | None = None, user: User = Depends(require_super_admin), db: Session = Depends(get_db)):
    stmt = select(EmailOutbox).order_by(EmailOutbox.id.desc()).limit(200)
    if status:
        stmt = stmt.where(EmailOutbox.status == status)
    return [{"id": e.id, "to": e.to_email, "subject": e.subject, "status": e.status, "attempts": e.attempts,
             "last_error": e.last_error, "created_at": e.created_at, "sent_at": e.sent_at, "company_id": e.company_id} for e in db.scalars(stmt)]


@router.post("/emails/{email_id}/retry")
def retry_email(email_id: int, user: User = Depends(require_super_admin), db: Session = Depends(get_db)):
    e = db.get(EmailOutbox, email_id)
    if not e:
        raise HTTPException(404, "Email not found")
    e.status, e.attempts, e.send_after = "pending", 0, utcnow()
    db.commit()
    return {"ok": True}


@router.get("/theme")
def get_theme(user: User = Depends(require_super_admin), db: Session = Depends(get_db)):
    return theme.current(db)


@router.put("/theme")
def put_theme(body: ThemeIn, request: Request, user: User = Depends(require_super_admin), db: Session = Depends(get_db)):
    before = theme.get_mode(db)
    out = theme.set_mode(db, body.mode, user.id)
    audit.record(db, "system.theme_updated", actor_id=user.id, entity_type="system", summary=f"Seasonal theme: {before} → {body.mode}")
    db.commit()
    return out


# ------------------------------------------------------------------ AI and email keys
class IntegrationsIn(BaseModel):
    gemini_api_key: str | None = Field(default=None, max_length=500)
    anthropic_api_key: str | None = Field(default=None, max_length=500)
    smtp_password: str | None = Field(default=None, max_length=500)
    outreach_postal_address: str | None = Field(default=None, max_length=300)
    public_url: str | None = Field(default=None, max_length=300)


class TestIn(BaseModel):
    what: str = Field(pattern="^(gemini|claude|email)$")


def _integrations_out(db: Session) -> dict:
    st = get_settings()
    return {"fields": integrations.status(db), "ai": ai.names(),
            "email": {"host": st.smtp_host or None, "from": st.email_from_address}}


@router.get("/integrations")
def get_integrations(user: User = Depends(require_super_admin), db: Session = Depends(get_db)):
    return _integrations_out(db)


@router.put("/integrations")
def put_integrations(body: IntegrationsIn, user: User = Depends(require_super_admin), db: Session = Depends(get_db)):
    data = body.model_dump(exclude_none=True)
    url = (data.get("public_url") or "").strip()
    if url and not url.lower().startswith(("https://", "http://")):
        raise HTTPException(400, "The public address should start with https://")
    changed = integrations.save(db, data, user.id)
    if changed:  # never log values
        audit.record(db, "system.integrations_updated", actor_id=user.id, entity_type="system",
                     summary="Updated: " + ", ".join(integrations.FIELDS[n][0] for n in changed))
    db.commit()
    return _integrations_out(db)


@router.post("/integrations/test")
def test_integration(body: TestIn, user: User = Depends(require_super_admin), db: Session = Depends(get_db)):
    """Check a key works: a tiny AI request, or a test email to you."""
    if body.what == "email":
        db.add(EmailOutbox(company_id=None, to_email=user.email, subject="Test email from your portal",
                           html="<p>This is a test. If you can read it, sales and notification emails can be sent.</p>"))
        db.commit()
        return {"ok": True, "message": f"Test email queued to {user.email}. The background worker sends it within a minute."}
    try:
        ai.ping(body.what)
    except ai.AIError as e:
        return {"ok": False, "message": str(e)}
    return {"ok": True, "message": f"{ai.NAMES[body.what]} is working."}
