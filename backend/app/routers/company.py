"""Company workspace management: settings, departments, members, invitations,
clients, email templates, company audit log and the management overview."""
from datetime import date, datetime, timedelta

from pydantic import BaseModel, Field
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from .. import serializers as ser
from ..config import get_settings
from ..deps import CompanyContext, get_company_context, require_perm
from ..models import (
    AuditLog,
    Client,
    Department,
    EmailTemplate,
    Invitation,
    Job,
    JobAssignment,
    JobStatus as S,
    Membership,
    Project,
    ProjectStatus,
    Role,
    Submission,
    SubmissionStatus,
    User,
    utcnow,
)
from ..permissions import GRANTABLE, ROLE_LABELS, clean_features
from ..schemas import ClientIn, CompanyUpdate, DepartmentIn, EmailTemplateIn, InviteIn, MembershipUpdate, ProtectionEventIn
from ..security import new_opaque_token
from ..services import audit, email_templates, integrations
from ..services.notify import absolute_url, enqueue_email
from ..services.performance import DEFAULT_WEIGHTS, weights_for

router = APIRouter(prefix="/api/companies/{company_id}", tags=["company"])


# ---------------------------------------------------------------- workspace
@router.get("")
def get_company(ctx: CompanyContext = Depends(get_company_context)):
    return {**ser.company(ctx.company), "role": ctx.role.value if ctx.role else "super_admin",
            "permissions": sorted(ctx.permissions), "email_from_name": ctx.company.email_from_name,
            "performance_weights": weights_for(ctx.company), "default_performance_weights": DEFAULT_WEIGHTS}


@router.patch("")
def update_company(body: CompanyUpdate, ctx: CompanyContext = Depends(require_perm("company.settings"))):
    data = body.model_dump(exclude_unset=True)
    if "performance_weights" in data and data["performance_weights"] is not None:
        bad = set(data["performance_weights"]) - set(DEFAULT_WEIGHTS)
        if bad:
            raise HTTPException(422, f"Unknown metrics: {', '.join(sorted(bad))}")
        if sum(data["performance_weights"].values()) <= 0:
            raise HTTPException(422, "At least one metric must have a positive weight")
    for k, v in data.items():
        setattr(ctx.company, k, v)
    audit.record_ctx(ctx, "company.settings_updated", "company", ctx.company_id, meta={"fields": sorted(data)})
    ctx.db.commit()
    return get_company(ctx)


# ---------------------------------------------------------------- departments
@router.get("/departments")
def departments(ctx: CompanyContext = Depends(get_company_context)):
    rows = ctx.db.execute(
        select(Department, func.count(Membership.id))
        .outerjoin(Membership, (Membership.department_id == Department.id) & Membership.is_active.is_(True))
        .where(Department.company_id == ctx.company_id).group_by(Department.id).order_by(Department.name)
    ).all()
    return [{"id": d.id, "name": d.name, "description": d.description, "member_count": n} for d, n in rows]


@router.post("/departments", status_code=201)
def create_department(body: DepartmentIn, ctx: CompanyContext = Depends(require_perm("departments.manage"))):
    if ctx.db.scalar(select(Department).where(Department.company_id == ctx.company_id, Department.name == body.name)):
        raise HTTPException(409, "A department with this name already exists")
    d = Department(company_id=ctx.company_id, **body.model_dump())
    ctx.db.add(d)
    ctx.db.flush()
    audit.record_ctx(ctx, "department.created", "department", d.id, d.name)
    ctx.db.commit()
    return {"id": d.id, "name": d.name, "description": d.description}


@router.patch("/departments/{dept_id}")
def update_department(dept_id: int, body: DepartmentIn, ctx: CompanyContext = Depends(require_perm("departments.manage"))):
    d = ctx.get_owned(Department, dept_id, "Department")
    d.name, d.description = body.name, body.description
    audit.record_ctx(ctx, "department.updated", "department", d.id, d.name)
    ctx.db.commit()
    return {"id": d.id, "name": d.name, "description": d.description}


@router.delete("/departments/{dept_id}")
def delete_department(dept_id: int, ctx: CompanyContext = Depends(require_perm("departments.manage"))):
    d = ctx.get_owned(Department, dept_id, "Department")
    audit.record_ctx(ctx, "department.deleted", "department", d.id, d.name)
    ctx.db.delete(d)
    ctx.db.commit()
    return {"ok": True}


# ---------------------------------------------------------------- members
@router.get("/members")
def members(
    q: str | None = None,
    role: Role | None = None,
    department_id: int | None = None,
    include_inactive: bool = False,
    ctx: CompanyContext = Depends(get_company_context),
):
    stmt = select(Membership).join(User).where(Membership.company_id == ctx.company_id).order_by(User.full_name)
    if not include_inactive:
        stmt = stmt.where(Membership.is_active.is_(True), User.is_active.is_(True))
    if role:
        stmt = stmt.where(Membership.role == role)
    if department_id:
        stmt = stmt.where(Membership.department_id == department_id)
    if q:
        like = f"%{q.lower()}%"
        stmt = stmt.where(or_(func.lower(User.full_name).like(like), func.lower(User.email).like(like)))
    rows = ctx.db.scalars(stmt).all()
    if not ctx.can("users.view"):
        # staff see a directory (names/roles) only, without contact details beyond email
        return [{**ser.member(m), "user": ser.user_brief(m.user)} for m in rows]
    return [ser.member(m) for m in rows]


@router.patch("/members/{membership_id}")
def update_member(membership_id: int, body: MembershipUpdate, ctx: CompanyContext = Depends(require_perm("users.manage"))):
    m = ctx.get_owned(Membership, membership_id, "Member")
    data = body.model_dump(exclude_unset=True)
    if m.user_id == ctx.user.id and (data.get("is_active") is False or (data.get("role") and data["role"] != m.role)):
        raise HTTPException(400, "You cannot change your own role or deactivate yourself")
    if data.get("department_id"):
        ctx.get_owned(Department, data["department_id"], "Department")
    for k, v in data.items():
        setattr(m, k, v)
    audit.record_ctx(ctx, "member.updated", "membership", m.id, m.user.email, meta={k: str(v) for k, v in data.items()})
    ctx.db.commit()
    return ser.member(m)


class FeaturesIn(BaseModel):
    features: list[str] = Field(default_factory=list, max_length=10)


@router.put("/members/{membership_id}/features")
def set_member_features(membership_id: int, body: FeaturesIn, ctx: CompanyContext = Depends(get_company_context)):
    """The super admin (portal owner) decides who gets the sales features (Prospects, AI helper, sending emails, weekly report)."""
    if not ctx.user.is_super_admin:
        raise HTTPException(403, "Only the portal owner can choose who gets sales features.")
    m = ctx.get_owned(Membership, membership_id, "Member")
    before, after = set(m.features or []), set(clean_features(body.features))
    m.features = sorted(after) or None
    if before != after:
        on, off = sorted(after - before), sorted(before - after)
        audit.record_ctx(ctx, "member.features", "membership", m.id,
                         f"{m.user.full_name}: " + "; ".join(x for x in (
                             ("on " + ", ".join(GRANTABLE[f] for f in on)) if on else "",
                             ("off " + ", ".join(GRANTABLE[f] for f in off)) if off else "") if x))
    ctx.db.commit()
    return ser.member(m)


@router.get("/invitations")
def invitations(ctx: CompanyContext = Depends(require_perm("users.manage"))):
    rows = ctx.db.scalars(
        select(Invitation).where(Invitation.company_id == ctx.company_id, Invitation.accepted_at.is_(None), Invitation.revoked_at.is_(None))
        .order_by(Invitation.id.desc())
    )
    return [{"id": i.id, "email": i.email, "full_name": i.full_name, "role": i.role.value, "role_label": ROLE_LABELS[i.role],
             "department_id": i.department_id, "expires_at": i.expires_at, "expired": i.expires_at < utcnow(), "created_at": i.created_at}
            for i in rows]


@router.post("/invitations", status_code=201)
def invite(body: InviteIn, ctx: CompanyContext = Depends(require_perm("users.manage"))):
    email = body.email.lower()
    if body.role == Role.company_admin and not (ctx.user.is_super_admin or ctx.role == Role.company_admin):
        raise HTTPException(403, "Only administrators can invite administrators")
    if body.department_id:
        ctx.get_owned(Department, body.department_id, "Department")
    existing = ctx.db.scalar(select(Membership).join(User).where(Membership.company_id == ctx.company_id, func.lower(User.email) == email, Membership.is_active.is_(True)))
    if existing:
        raise HTTPException(409, "This person is already a member of this workspace")
    for old in ctx.db.scalars(select(Invitation).where(Invitation.company_id == ctx.company_id, Invitation.email == email, Invitation.accepted_at.is_(None), Invitation.revoked_at.is_(None))):
        old.revoked_at = utcnow()
    raw, hashed = new_opaque_token()
    inv = Invitation(company_id=ctx.company_id, email=email, full_name=body.full_name, role=body.role, department_id=body.department_id,
                     token_hash=hashed, invited_by_id=ctx.user.id, expires_at=utcnow() + timedelta(days=7))
    ctx.db.add(inv)
    ctx.db.flush()
    link = f"{integrations.public_url()}/accept-invite?token={raw}"
    enqueue_email(ctx.db, ctx.company, email, "invitation", {"link": link, "actor_name": ctx.user.full_name}, recipient_name=body.full_name or email)
    audit.record_ctx(ctx, "invitation.sent", "invitation", inv.id, f"{email} as {body.role.value}")
    ctx.db.commit()
    out = {"id": inv.id, "email": inv.email, "role": inv.role.value, "expires_at": inv.expires_at}
    if not get_settings().is_production:
        out["dev_link"] = link  # convenience for local testing without SMTP
    return out


@router.delete("/invitations/{inv_id}")
def revoke_invitation(inv_id: int, ctx: CompanyContext = Depends(require_perm("users.manage"))):
    inv = ctx.get_owned(Invitation, inv_id, "Invitation")
    inv.revoked_at = utcnow()
    audit.record_ctx(ctx, "invitation.revoked", "invitation", inv.id, inv.email)
    ctx.db.commit()
    return {"ok": True}


# ---------------------------------------------------------------- clients
def _client(c: Client) -> dict:
    return {"id": c.id, "name": c.name, "contact_name": c.contact_name, "email": c.email, "phone": c.phone,
            "website": c.website, "notes": c.notes, "created_at": c.created_at}


@router.get("/clients")
def clients(ctx: CompanyContext = Depends(require_perm("clients.view"))):
    return [_client(c) for c in ctx.db.scalars(select(Client).where(Client.company_id == ctx.company_id).order_by(Client.name))]


@router.post("/clients", status_code=201)
def create_client(body: ClientIn, ctx: CompanyContext = Depends(require_perm("clients.manage"))):
    c = Client(company_id=ctx.company_id, **body.model_dump())
    ctx.db.add(c)
    ctx.db.flush()
    audit.record_ctx(ctx, "client.created", "client", c.id, c.name)
    ctx.db.commit()
    return _client(c)


@router.patch("/clients/{client_id}")
def update_client(client_id: int, body: ClientIn, ctx: CompanyContext = Depends(require_perm("clients.manage"))):
    c = ctx.get_owned(Client, client_id, "Client")
    for k, v in body.model_dump().items():
        setattr(c, k, v)
    audit.record_ctx(ctx, "client.updated", "client", c.id, c.name)
    ctx.db.commit()
    return _client(c)


# ---------------------------------------------------------------- email templates
@router.get("/email-templates")
def list_templates(ctx: CompanyContext = Depends(require_perm("company.settings"))):
    rows = {t.event: t for t in ctx.db.scalars(select(EmailTemplate).where(EmailTemplate.company_id == ctx.company_id))}
    return {"variables": email_templates.TEMPLATE_VARIABLES,
            "templates": [{"event": ev, "label": label, "subject": rows[ev].subject if ev in rows else email_templates.DEFAULT_TEMPLATES[ev][0],
                           "body_html": rows[ev].body_html if ev in rows else email_templates.DEFAULT_TEMPLATES[ev][1],
                           "enabled": rows[ev].enabled if ev in rows else True} for ev, label in email_templates.EVENTS.items()]}


@router.put("/email-templates/{event}")
def save_template(event: str, body: EmailTemplateIn, ctx: CompanyContext = Depends(require_perm("company.settings"))):
    if event not in email_templates.EVENTS:
        raise HTTPException(404, "Unknown email event")
    try:
        email_templates.render(body.subject, body.body_html, _sample_ctx(ctx))
    except Exception as e:
        raise HTTPException(422, f"Template error: {e}")
    t = ctx.db.scalar(select(EmailTemplate).where(EmailTemplate.company_id == ctx.company_id, EmailTemplate.event == event))
    if not t:
        t = EmailTemplate(company_id=ctx.company_id, event=event)
        ctx.db.add(t)
    t.subject, t.body_html, t.enabled = body.subject, body.body_html, body.enabled
    audit.record_ctx(ctx, "email_template.updated", "email_template", None, event)
    ctx.db.commit()
    return {"ok": True}


@router.post("/email-templates/{event}/preview")
def preview_template(event: str, body: EmailTemplateIn, ctx: CompanyContext = Depends(require_perm("company.settings"))):
    try:
        subject, html = email_templates.render(body.subject, body.body_html, _sample_ctx(ctx))
    except Exception as e:
        raise HTTPException(422, f"Template error: {e}")
    return {"subject": subject, "html": html}


@router.post("/email-templates/{event}/reset")
def reset_template(event: str, ctx: CompanyContext = Depends(require_perm("company.settings"))):
    if event not in email_templates.DEFAULT_TEMPLATES:
        raise HTTPException(404, "Unknown email event")
    t = ctx.db.scalar(select(EmailTemplate).where(EmailTemplate.company_id == ctx.company_id, EmailTemplate.event == event))
    if t:
        t.subject, t.body_html = email_templates.DEFAULT_TEMPLATES[event]
        t.enabled = True
    ctx.db.commit()
    return {"ok": True}


def _sample_ctx(ctx: CompanyContext) -> dict:
    return {"company_name": ctx.company.name, "company_logo": absolute_url(ctx.company.logo_url), "brand_color": ctx.company.primary_color,
            "recipient_name": "Alex Morgan", "job_title": "Product launch teaser (30s)", "job_reference": "ZIR-00042",
            "job_description": "Cut a 30-second teaser from the supplied footage. Brand colours, captions on.",
            "priority": "High", "deadline": "Fri 12 Dec 2026, 17:00 UTC", "manager_name": ctx.user.full_name,
            "link": integrations.public_url(), "message": "Please tighten the opening by two seconds.",
            "project_name": "Spring Campaign", "actor_name": ctx.user.full_name}


# ---------------------------------------------------------------- audit
@router.get("/audit")
def company_audit(
    action: str | None = None, actor_id: int | None = None, entity_type: str | None = None, entity_id: int | None = None,
    limit: int = Query(100, le=500), offset: int = 0,
    ctx: CompanyContext = Depends(require_perm("audit.view")),
):
    from .admin import audit_row

    stmt = select(AuditLog).where(AuditLog.company_id == ctx.company_id).order_by(AuditLog.id.desc())
    if action:
        stmt = stmt.where(AuditLog.action.like(f"{action}%"))
    if actor_id:
        stmt = stmt.where(AuditLog.actor_id == actor_id)
    if entity_type:
        stmt = stmt.where(AuditLog.entity_type == entity_type)
    if entity_id:
        stmt = stmt.where(AuditLog.entity_id == entity_id)
    return [audit_row(a) for a in ctx.db.scalars(stmt.offset(offset).limit(limit))]


# ---------------------------------------------------------------- management overview
def company_overview(
    db: Session, company_id: int, *, department_id: int | None = None, employee_id: int | None = None,
    project_id: int | None = None, date_from: date | None = None, date_to: date | None = None, status: S | None = None,
) -> dict:
    jf = [Job.company_id == company_id]
    if department_id:
        jf.append(Job.department_id == department_id)
    if project_id:
        jf.append(Job.project_id == project_id)
    if date_from:
        jf.append(Job.created_at >= datetime.combine(date_from, datetime.min.time()))
    if date_to:
        jf.append(Job.created_at <= datetime.combine(date_to, datetime.max.time()))
    if status:
        jf.append(Job.status == status)
    if employee_id:
        jf.append(Job.id.in_(select(JobAssignment.job_id).where(JobAssignment.user_id == employee_id)))

    by_status = dict(db.execute(select(Job.status, func.count()).where(*jf).group_by(Job.status)).all())
    count = lambda *ss: sum(by_status.get(s, 0) for s in ss)  # noqa: E731
    pending_approvals = db.scalar(select(func.count(Submission.id)).join(Job).where(*jf, Submission.status == SubmissionStatus.pending))

    dept_rows = db.execute(
        select(Department.id, Department.name, Job.status, func.count(Job.id))
        .join(Job, Job.department_id == Department.id).where(*jf).group_by(Department.id, Department.name, Job.status)
    ).all()
    depts: dict[int, dict] = {}
    for did, name, st, n in dept_rows:
        d = depts.setdefault(did, {"id": did, "name": name, "total": 0, "completed": 0, "overdue": 0, "active": 0})
        d["total"] += n
        if st in (S.approved, S.completed):
            d["completed"] += n
        elif st == S.overdue:
            d["overdue"] += n
        elif st != S.cancelled:
            d["active"] += n
    for d in depts.values():
        closed = d["completed"] + d["overdue"]
        d["completion_rate"] = round(d["completed"] / closed * 100, 1) if closed else None

    # 12-week trend of created vs approved jobs
    today = utcnow().date()
    start = today - timedelta(days=today.weekday(), weeks=11)
    trend = []
    created = db.execute(select(Job.created_at).where(*jf, Job.created_at >= datetime.combine(start, datetime.min.time()))).scalars().all()
    approved = db.execute(select(Job.approved_at).where(*jf, Job.approved_at.is_not(None), Job.approved_at >= datetime.combine(start, datetime.min.time()))).scalars().all()
    for i in range(12):
        ws = start + timedelta(weeks=i)
        we = ws + timedelta(days=7)
        trend.append({"week": ws.isoformat(), "created": sum(1 for d in created if ws <= d.date() < we),
                      "approved": sum(1 for d in approved if ws <= d.date() < we)})

    return {
        "employees": db.scalar(select(func.count(Membership.id)).where(Membership.company_id == company_id)),
        "active_employees": db.scalar(select(func.count(Membership.id)).join(User).where(Membership.company_id == company_id, Membership.is_active.is_(True), User.is_active.is_(True))),
        "projects": db.scalar(select(func.count(Project.id)).where(Project.company_id == company_id)),
        "active_projects": db.scalar(select(func.count(Project.id)).where(Project.company_id == company_id, Project.status == ProjectStatus.active)),
        "active_jobs": count(S.new, S.assigned, S.acknowledged, S.in_progress, S.under_review, S.revision_required, S.overdue),
        "completed_jobs": count(S.approved, S.completed),
        "pending_approvals": pending_approvals,
        "overdue": count(S.overdue),
        "by_status": {k.value: v for k, v in by_status.items()},
        "departments": sorted(depts.values(), key=lambda d: d["name"]),
        "trend": trend,
    }


@router.get("/overview")
def overview(
    department_id: int | None = None, employee_id: int | None = None, project_id: int | None = None,
    date_from: date | None = None, date_to: date | None = None, status: S | None = None,
    ctx: CompanyContext = Depends(require_perm("reports.view")),
):
    data = company_overview(ctx.db, ctx.company_id, department_id=department_id, employee_id=employee_id, project_id=project_id,
                            date_from=date_from, date_to=date_to, status=status)
    recent = ctx.db.scalars(select(AuditLog).where(AuditLog.company_id == ctx.company_id).order_by(AuditLog.id.desc()).limit(15))
    from .admin import audit_row

    data["recent_activity"] = [audit_row(a) for a in recent]
    return data


# ---------------------------------------------------------------- portal protection
# Bursts from a held key are collapsed so one attempt is one audit row.
_PROTECTION_EVENT_GAP = timedelta(seconds=10)


@router.post("/protection/events", status_code=202)
def protection_event(body: ProtectionEventIn, ctx: CompanyContext = Depends(get_company_context)):
    """The browser reports a blocked capture/copy attempt; it lands in the audit log for the super admin."""
    action = f"protection.{body.kind}"
    last = ctx.db.scalar(select(AuditLog).where(AuditLog.actor_id == ctx.user.id, AuditLog.action == action)
                         .order_by(AuditLog.id.desc()).limit(1))
    if not last or last.created_at < utcnow() - _PROTECTION_EVENT_GAP:
        audit.record_ctx(ctx, action, "user", ctx.user.id, ctx.user.email)
        ctx.db.commit()
    return {"ok": True}
