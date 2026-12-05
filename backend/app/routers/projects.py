from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from sqlalchemy import func, or_, select
from sqlalchemy.orm import selectinload

from .. import serializers as ser
from ..config import get_settings
from ..deps import CompanyContext, get_company_context, require_perm
from ..models import (
    AuditLog,
    Client,
    Comment,
    Department,
    Job,
    JobAssignment,
    JobStatus as S,
    Membership,
    Milestone,
    Project,
    ProjectMember,
    StoredFile,
    User,
    utcnow,
)
from ..schemas import CommentIn, MilestoneIn, ProjectIn, ProjectUpdate
from ..services import audit, integrations
from ..services.notify import notify
from ..services.storage import store_upload

router = APIRouter(prefix="/api/companies/{company_id}/projects", tags=["projects"])


def _is_member(ctx: CompanyContext, p: Project) -> bool:
    return p.manager_id == ctx.user.id or any(m.user_id == ctx.user.id for m in p.members)


def _load_project(ctx: CompanyContext, project_id: int) -> Project:
    p = ctx.get_owned(Project, project_id, "Project")
    if not ctx.can("projects.view_all") and not _is_member(ctx, p):
        # employees may also see projects they have jobs in
        has_job = ctx.db.scalar(select(func.count(Job.id)).join(JobAssignment).where(Job.project_id == p.id, JobAssignment.user_id == ctx.user.id))
        if not has_job:
            raise HTTPException(404, "Project not found")
    return p


def _budget_visible(ctx: CompanyContext, p: Project | None = None) -> bool:
    return ctx.can("projects.budget") or (p is not None and p.manager_id == ctx.user.id and ctx.can("projects.manage"))


def progress_for(ctx: CompanyContext, project_ids: list[int]) -> dict[int, dict]:
    if not project_ids:
        return {}
    rows = ctx.db.execute(
        select(Job.project_id, Job.status, func.count()).where(Job.project_id.in_(project_ids), Job.status != S.cancelled).group_by(Job.project_id, Job.status)
    ).all()
    out: dict[int, dict] = {pid: {"total": 0, "done": 0, "overdue": 0, "under_review": 0} for pid in project_ids}
    for pid, st, n in rows:
        d = out[pid]
        d["total"] += n
        if st in (S.approved, S.completed):
            d["done"] += n
        elif st == S.overdue:
            d["overdue"] += n
        elif st == S.under_review:
            d["under_review"] += n
    for d in out.values():
        d["percent"] = round(d["done"] / d["total"] * 100) if d["total"] else 0
    return out


def _validate_people(ctx: CompanyContext, ids: list[int]) -> list[User]:
    if not ids:
        return []
    rows = ctx.db.scalars(select(User).join(Membership).where(Membership.company_id == ctx.company_id, Membership.is_active.is_(True), User.id.in_(set(ids)))).all()
    if len(rows) != len(set(ids)):
        raise HTTPException(422, "One or more selected people are not members of this workspace")
    return list(rows)


@router.get("")
def list_projects(status: str | None = None, q: str | None = None, client_id: int | None = None, ctx: CompanyContext = Depends(get_company_context)):
    stmt = select(Project).where(Project.company_id == ctx.company_id).options(
        selectinload(Project.members).selectinload(ProjectMember.user), selectinload(Project.milestones), selectinload(Project.client), selectinload(Project.manager))
    if not ctx.can("projects.view_all"):
        mine = select(ProjectMember.project_id).where(ProjectMember.user_id == ctx.user.id)
        with_jobs = select(Job.project_id).join(JobAssignment).where(JobAssignment.user_id == ctx.user.id, Job.project_id.is_not(None))
        stmt = stmt.where(or_(Project.id.in_(mine), Project.id.in_(with_jobs), Project.manager_id == ctx.user.id))
    if status:
        stmt = stmt.where(Project.status == status)
    if client_id:
        stmt = stmt.where(Project.client_id == client_id)
    if q:
        stmt = stmt.where(func.lower(Project.name).like(f"%{q.lower()}%"))
    rows = ctx.db.scalars(stmt.order_by(Project.updated_at.desc())).all()
    prog = progress_for(ctx, [p.id for p in rows])
    return [ser.project(p, show_budget=_budget_visible(ctx, p), progress=prog.get(p.id)) for p in rows]


@router.post("", status_code=201)
def create_project(body: ProjectIn, ctx: CompanyContext = Depends(require_perm("projects.manage"))):
    data = body.model_dump()
    member_ids = data.pop("member_ids")
    if data.get("budget") is not None and not ctx.can("projects.budget"):
        raise HTTPException(403, "You are not allowed to set project budgets")
    if data.get("client_id"):
        ctx.get_owned(Client, data["client_id"], "Client")
    if data.get("department_id"):
        ctx.get_owned(Department, data["department_id"], "Department")
    data["manager_id"] = data.get("manager_id") or ctx.user.id
    _validate_people(ctx, [data["manager_id"]])
    members = _validate_people(ctx, member_ids)
    p = Project(company_id=ctx.company_id, created_by_id=ctx.user.id, **data)
    ctx.db.add(p)
    ctx.db.flush()
    for u in members:
        ctx.db.add(ProjectMember(project_id=p.id, user_id=u.id))
    notify(ctx.db, company=ctx.company, recipients=members, event="project_assigned", title=f"Added to project {p.name}",
           link=f"/c/{ctx.company_id}/projects/{p.id}", email_ctx={"project_name": p.name, "actor_name": ctx.user.full_name,
           "link": f"{integrations.public_url()}/c/{ctx.company_id}/projects/{p.id}"}, exclude_user_id=ctx.user.id)
    audit.record_ctx(ctx, "project.created", "project", p.id, p.name)
    ctx.db.commit()
    ctx.db.refresh(p)
    return ser.project(p, show_budget=_budget_visible(ctx, p))


@router.get("/{project_id}")
def get_project(project_id: int, ctx: CompanyContext = Depends(get_company_context)):
    p = _load_project(ctx, project_id)
    jobs = ctx.db.scalars(select(Job).where(Job.project_id == p.id).options(selectinload(Job.assignments).selectinload(JobAssignment.user)).order_by(Job.deadline)).all()
    files = ctx.db.scalars(select(StoredFile).where(StoredFile.project_id == p.id).order_by(StoredFile.id.desc())).all()
    activity = ctx.db.scalars(
        select(AuditLog).where(AuditLog.company_id == ctx.company_id, or_(
            (AuditLog.entity_type == "project") & (AuditLog.entity_id == p.id),
            (AuditLog.entity_type == "job") & AuditLog.entity_id.in_([j.id for j in jobs] or [0]),
        )).order_by(AuditLog.id.desc()).limit(40)
    ).all()
    from .admin import audit_row

    return {
        **ser.project(p, show_budget=_budget_visible(ctx, p), progress=progress_for(ctx, [p.id])[p.id]),
        "jobs": [ser.job(j) for j in jobs],
        "files": [ser.file(f) for f in files],
        "activity": [audit_row(a) for a in activity],
        "can_manage": ctx.can("projects.manage"),
    }


@router.patch("/{project_id}")
def update_project(project_id: int, body: ProjectUpdate, ctx: CompanyContext = Depends(require_perm("projects.manage"))):
    p = _load_project(ctx, project_id)
    data = body.model_dump(exclude_unset=True)
    member_ids = data.pop("member_ids", None)
    if ("budget" in data or "currency" in data) and not _budget_visible(ctx, p):
        raise HTTPException(403, "You are not allowed to change project budgets")
    if data.get("client_id"):
        ctx.get_owned(Client, data["client_id"], "Client")
    if data.get("manager_id"):
        _validate_people(ctx, [data["manager_id"]])
    for k, v in data.items():
        setattr(p, k, v)
    if member_ids is not None:
        people = _validate_people(ctx, member_ids)
        current = {m.user_id: m for m in p.members}
        added = [u for u in people if u.id not in current]
        for uid, m in current.items():
            if uid not in set(member_ids):
                ctx.db.delete(m)
        for u in added:
            ctx.db.add(ProjectMember(project_id=p.id, user_id=u.id))
        notify(ctx.db, company=ctx.company, recipients=added, event="project_assigned", title=f"Added to project {p.name}",
               link=f"/c/{ctx.company_id}/projects/{p.id}", email_ctx={"project_name": p.name, "actor_name": ctx.user.full_name,
               "link": f"{integrations.public_url()}/c/{ctx.company_id}/projects/{p.id}"}, exclude_user_id=ctx.user.id)
    audit.record_ctx(ctx, "project.updated", "project", p.id, p.name, meta={"fields": sorted(data) + (["members"] if member_ids is not None else [])})
    ctx.db.commit()
    ctx.db.refresh(p)
    return ser.project(p, show_budget=_budget_visible(ctx, p))


@router.post("/{project_id}/milestones", status_code=201)
def add_milestone(project_id: int, body: MilestoneIn, ctx: CompanyContext = Depends(require_perm("projects.manage"))):
    p = _load_project(ctx, project_id)
    m = Milestone(project_id=p.id, **body.model_dump())
    ctx.db.add(m)
    ctx.db.flush()
    audit.record_ctx(ctx, "project.milestone_added", "project", p.id, m.title)
    ctx.db.commit()
    return {"id": m.id, "title": m.title, "due_date": m.due_date, "completed_at": None}


@router.post("/{project_id}/milestones/{milestone_id}/toggle")
def toggle_milestone(project_id: int, milestone_id: int, ctx: CompanyContext = Depends(require_perm("projects.manage"))):
    p = _load_project(ctx, project_id)
    m = ctx.db.get(Milestone, milestone_id)
    if not m or m.project_id != p.id:
        raise HTTPException(404, "Milestone not found")
    m.completed_at = None if m.completed_at else utcnow()
    audit.record_ctx(ctx, "project.milestone_" + ("completed" if m.completed_at else "reopened"), "project", p.id, m.title)
    ctx.db.commit()
    return {"id": m.id, "completed_at": m.completed_at}


@router.post("/{project_id}/files", status_code=201)
def upload_project_files(project_id: int, files: list[UploadFile] = File(...), ctx: CompanyContext = Depends(get_company_context)):
    p = _load_project(ctx, project_id)
    if not (ctx.can("projects.manage") or _is_member(ctx, p)):
        raise HTTPException(403, "Not allowed")
    out = []
    for up in files[:20]:
        meta = store_upload(ctx.company_id, up)
        f = StoredFile(company_id=ctx.company_id, project_id=p.id, purpose="project", uploaded_by_id=ctx.user.id, **meta)
        ctx.db.add(f)
        ctx.db.flush()
        out.append(ser.file(f))
    audit.record_ctx(ctx, "project.files_uploaded", "project", p.id, f"{len(out)} file(s)")
    ctx.db.commit()
    return out


@router.get("/{project_id}/discussion")
def discussion(project_id: int, ctx: CompanyContext = Depends(get_company_context)):
    _load_project(ctx, project_id)
    rows = ctx.db.scalars(select(Comment).where(Comment.project_id == project_id).order_by(Comment.id)).all()
    return [{"id": c.id, "body": c.body, "author": ser.user_brief(c.author), "created_at": c.created_at} for c in rows]


@router.post("/{project_id}/discussion", status_code=201)
def post_discussion(project_id: int, body: CommentIn, ctx: CompanyContext = Depends(get_company_context)):
    p = _load_project(ctx, project_id)
    c = Comment(company_id=ctx.company_id, project_id=p.id, author_id=ctx.user.id, body=body.body.strip())
    ctx.db.add(c)
    ctx.db.flush()
    recipients = [m.user for m in p.members] + ([p.manager] if p.manager else [])
    notify(ctx.db, company=ctx.company, recipients=recipients, event="project_discussion", title=f"{ctx.user.full_name} posted in {p.name}",
           body=body.body[:200], link=f"/c/{ctx.company_id}/projects/{p.id}", exclude_user_id=ctx.user.id)
    ctx.db.commit()
    return {"id": c.id, "body": c.body, "author": ser.user_brief(ctx.user), "created_at": c.created_at}
