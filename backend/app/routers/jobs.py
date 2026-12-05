"""Job assignment, work submission, review/approval and publishing workflow."""
import json
from datetime import date, datetime, timedelta

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import RedirectResponse, StreamingResponse
from sqlalchemy import func, or_, select
from sqlalchemy.orm import selectinload

from .. import serializers as ser
from ..deps import CompanyContext, get_company_context, require_perm
from ..models import (
    Client,
    Comment,
    Department,
    Job,
    JobAssignment,
    JobStatus as S,
    JobStatusChange,
    JobType,
    Membership,
    Priority,
    Project,
    StoredFile,
    Submission,
    SubmissionStage,
    SubmissionStatus,
    User,
    utcnow,
)
from ..schemas import CommentIn, JobIn, JobUpdate, PublishedUrlIn, PublishIn, ReviewIn, StatusAction
from ..services import audit, protection
from ..services.notify import job_email_context, job_link, notify
from ..services.storage import get_storage, store_upload
from ..services.workflow import ACTIVE, PUBLISHABLE_TYPES, WORKABLE, next_reference, transition

router = APIRouter(prefix="/api/companies/{company_id}", tags=["jobs"])

MAX_FILES_PER_REQUEST = 20


# ---------------------------------------------------------------- helpers
def _load_job(ctx: CompanyContext, job_id: int) -> Job:
    job = ctx.get_owned(Job, job_id, "Job")
    if not can_view_job(ctx, job):
        raise HTTPException(404, "Job not found")
    return job


def can_view_job(ctx: CompanyContext, job: Job) -> bool:
    if ctx.can("jobs.view_all"):
        return True
    return job.manager_id == ctx.user.id or any(a.user_id == ctx.user.id for a in job.assignments)


def _is_assignee(ctx: CompanyContext, job: Job) -> bool:
    return any(a.user_id == ctx.user.id for a in job.assignments)


def _members(ctx: CompanyContext, user_ids: list[int]) -> list[User]:
    if not user_ids:
        return []
    ids = set(user_ids)
    rows = ctx.db.scalars(
        select(User).join(Membership).where(
            Membership.company_id == ctx.company_id, Membership.is_active.is_(True), User.is_active.is_(True), User.id.in_(ids)
        )
    ).all()
    if len(rows) != len(ids):
        raise HTTPException(422, "One or more selected people are not active members of this workspace")
    return list(rows)


def _check_refs(ctx: CompanyContext, data: dict) -> None:
    if data.get("project_id"):
        p = ctx.get_owned(Project, data["project_id"], "Project")
        if not data.get("client_id") and p.client_id:
            data["client_id"] = p.client_id
    if data.get("client_id"):
        ctx.get_owned(Client, data["client_id"], "Client")
    if data.get("department_id"):
        ctx.get_owned(Department, data["department_id"], "Department")
    if data.get("manager_id"):
        _members(ctx, [data["manager_id"]])


def _participants(ctx: CompanyContext, job: Job) -> list[User]:
    users = [a.user for a in job.assignments]
    if job.manager:
        users.append(job.manager)
    return users


def _manager_recipients(ctx: CompanyContext, job: Job) -> list[User]:
    if job.manager:
        return [job.manager]
    if job.created_by_id:
        u = ctx.db.get(User, job.created_by_id)
        return [u] if u else []
    return []


# ---------------------------------------------------------------- listing
@router.get("/jobs")
def list_jobs(
    status: list[S] | None = Query(None),
    priority: Priority | None = None,
    job_type: JobType | None = None,
    assignee_id: int | None = None,
    project_id: int | None = None,
    client_id: int | None = None,
    department_id: int | None = None,
    q: str | None = None,
    mine: bool = False,
    due_from: datetime | None = None,
    due_to: datetime | None = None,
    sort: str = "deadline",
    limit: int = Query(100, le=500),
    offset: int = 0,
    ctx: CompanyContext = Depends(get_company_context),
):
    stmt = select(Job).where(Job.company_id == ctx.company_id).options(
        selectinload(Job.assignments).selectinload(JobAssignment.user), selectinload(Job.project), selectinload(Job.client),
        selectinload(Job.department), selectinload(Job.manager))
    my_jobs = select(JobAssignment.job_id).where(JobAssignment.user_id == ctx.user.id)
    if mine or not ctx.can("jobs.view_all"):
        stmt = stmt.where(or_(Job.id.in_(my_jobs), Job.manager_id == ctx.user.id) if not mine else Job.id.in_(my_jobs))
    if status:
        stmt = stmt.where(Job.status.in_(status))
    if priority:
        stmt = stmt.where(Job.priority == priority)
    if job_type:
        stmt = stmt.where(Job.job_type == job_type)
    if assignee_id:
        stmt = stmt.where(Job.id.in_(select(JobAssignment.job_id).where(JobAssignment.user_id == assignee_id)))
    if project_id:
        stmt = stmt.where(Job.project_id == project_id)
    if client_id:
        stmt = stmt.where(Job.client_id == client_id)
    if department_id:
        stmt = stmt.where(Job.department_id == department_id)
    if due_from:
        stmt = stmt.where(Job.deadline >= due_from.replace(tzinfo=None))
    if due_to:
        stmt = stmt.where(Job.deadline <= due_to.replace(tzinfo=None))
    if q:
        like = f"%{q.lower()}%"
        stmt = stmt.where(or_(func.lower(Job.title).like(like), func.lower(Job.reference).like(like), func.lower(Job.description).like(like)))
    total = ctx.db.scalar(select(func.count()).select_from(stmt.subquery()))
    order = {
        "deadline": (Job.deadline.is_(None), Job.deadline.asc()),
        "newest": (Job.created_at.desc(),),
        "updated": (Job.updated_at.desc(),),
        "priority": (Job.priority.desc(),),
    }.get(sort, (Job.deadline.asc(),))
    rows = ctx.db.scalars(stmt.order_by(*order).offset(offset).limit(limit)).all()
    return {"total": total, "items": [ser.job(j) for j in rows]}


# ---------------------------------------------------------------- create / update
@router.post("/jobs", status_code=201)
def create_job(body: JobIn, ctx: CompanyContext = Depends(require_perm("jobs.create"))):
    data = body.model_dump()
    assignee_ids = data.pop("assignee_ids") or []
    if assignee_ids:
        ctx.require("jobs.assign")
    _check_refs(ctx, data)
    assignees = _members(ctx, assignee_ids)
    if data["requires_publish_authorization"] is None:
        data["requires_publish_authorization"] = data["job_type"] in PUBLISHABLE_TYPES
    data["manager_id"] = data["manager_id"] or ctx.user.id
    job = Job(company_id=ctx.company_id, reference=next_reference(ctx.db, ctx.company_id, ctx.company.slug),
              created_by_id=ctx.user.id, status=S.new, **data)
    ctx.db.add(job)
    ctx.db.flush()
    ctx.db.add(JobStatusChange(job_id=job.id, from_status=None, to_status=S.new.value, actor_id=ctx.user.id, note="Job created"))
    for u in assignees:
        ctx.db.add(JobAssignment(job_id=job.id, user_id=u.id, assigned_by_id=ctx.user.id))
    ctx.db.flush()
    ctx.db.refresh(job)
    if assignees:
        transition(ctx.db, job, S.assigned, ctx.user.id, "Assigned on creation")
        notify(ctx.db, company=ctx.company, recipients=assignees, event="job_assigned", title=f"New job: {job.title}",
               body=f"{job.reference} · {job.priority.value.title()} priority", link=f"/c/{ctx.company_id}/jobs/{job.id}",
               email_ctx=job_email_context(ctx.db, job), exclude_user_id=None)
    audit.record_ctx(ctx, "job.created", "job", job.id, f"{job.reference} {job.title}", meta={"assignees": assignee_ids})
    ctx.db.commit()
    return ser.job(job, detail=True)


@router.patch("/jobs/{job_id}")
def update_job(job_id: int, body: JobUpdate, ctx: CompanyContext = Depends(require_perm("jobs.create"))):
    job = _load_job(ctx, job_id)
    if job.status in (S.completed, S.cancelled):
        raise HTTPException(409, "Closed jobs cannot be edited")
    data = body.model_dump(exclude_unset=True)
    assignee_ids = data.pop("assignee_ids", None)
    _check_refs(ctx, data)
    changed = sorted(data)
    deadline_changed = "deadline" in data and data["deadline"] != job.deadline
    for k, v in data.items():
        setattr(job, k, v)
    if deadline_changed:
        job.reminder_sent_at = None
        job.overdue_notified_at = None
        if job.status == S.overdue and (job.deadline is None or job.deadline > utcnow()):
            transition(ctx.db, job, S.assigned if job.assignments else S.new, ctx.user.id, "Deadline extended")
    if assignee_ids is not None:
        ctx.require("jobs.assign")
        new_users = _members(ctx, assignee_ids)
        current = {a.user_id: a for a in job.assignments}
        added = [u for u in new_users if u.id not in current]
        for uid, a in current.items():
            if uid not in set(assignee_ids):
                ctx.db.delete(a)
        for u in added:
            ctx.db.add(JobAssignment(job_id=job.id, user_id=u.id, assigned_by_id=ctx.user.id))
        ctx.db.flush()
        ctx.db.refresh(job)
        if added:
            if job.status == S.new:
                transition(ctx.db, job, S.assigned, ctx.user.id, "Assigned")
            notify(ctx.db, company=ctx.company, recipients=added, event="job_reassigned" if current else "job_assigned",
                   title=f"{'Job reassigned' if current else 'New job'}: {job.title}", body=job.reference,
                   link=f"/c/{ctx.company_id}/jobs/{job.id}", email_ctx=job_email_context(ctx.db, job))
        if not job.assignments and job.status in (S.assigned, S.acknowledged):
            transition(ctx.db, job, S.new, ctx.user.id, "All assignees removed")
        changed.append("assignees")
    audit.record_ctx(ctx, "job.updated", "job", job.id, job.reference, meta={"fields": changed})
    ctx.db.commit()
    return ser.job(job, detail=True)


# ---------------------------------------------------------------- detail
@router.get("/jobs/{job_id}")
def get_job(job_id: int, ctx: CompanyContext = Depends(get_company_context)):
    job = _load_job(ctx, job_id)
    subs = ctx.db.scalars(select(Submission).where(Submission.job_id == job.id).options(selectinload(Submission.files)).order_by(Submission.version.desc())).all()
    resources = ctx.db.scalars(select(StoredFile).where(StoredFile.job_id == job.id, StoredFile.purpose == "resource").order_by(StoredFile.id)).all()
    history = ctx.db.execute(
        select(JobStatusChange, User).outerjoin(User, User.id == JobStatusChange.actor_id)
        .where(JobStatusChange.job_id == job.id).order_by(JobStatusChange.id)
    ).all()
    is_assignee = _is_assignee(ctx, job)
    latest = subs[0] if subs else None
    actions = {
        "acknowledge": is_assignee and job.status in (S.assigned, S.overdue) and not next((a.acknowledged_at for a in job.assignments if a.user_id == ctx.user.id), None),
        "start": is_assignee and job.status in (S.assigned, S.acknowledged, S.revision_required, S.overdue),
        "submit": is_assignee and job.status in WORKABLE,
        "review": ctx.can("jobs.review") and latest is not None and latest.status == SubmissionStatus.pending,
        "authorize_publish": ctx.can("jobs.publish") and job.requires_publish_authorization and job.status == S.approved and not job.publish_authorized_at,
        "complete": ctx.can("jobs.review") and job.status == S.approved and not job.requires_publish_authorization,
        "record_published_url": (is_assignee or ctx.can("jobs.publish")) and bool(job.publish_authorized_at),
        "edit": ctx.can("jobs.create") and job.status not in (S.completed, S.cancelled),
        "cancel": ctx.can("jobs.create") and job.status not in (S.completed, S.cancelled),
        "upload_resources": ctx.can("jobs.create") or is_assignee,
    }
    return {
        **ser.job(job, detail=True),
        "submissions": [ser.submission(s) for s in subs],
        "resources": [ser.file(f) for f in resources],
        "history": [{"from": h.from_status, "to": h.to_status, "note": h.note, "actor": ser.user_brief(u), "at": h.created_at} for h, u in history],
        "actions": actions,
        "allows_drafts": job.job_type in PUBLISHABLE_TYPES,
    }


# ---------------------------------------------------------------- employee actions
@router.post("/jobs/{job_id}/acknowledge")
def acknowledge(job_id: int, ctx: CompanyContext = Depends(require_perm("jobs.work"))):
    job = _load_job(ctx, job_id)
    a = next((a for a in job.assignments if a.user_id == ctx.user.id), None)
    if not a:
        raise HTTPException(403, "Only assignees can acknowledge this job")
    if not a.acknowledged_at:
        a.acknowledged_at = utcnow()
    if job.status == S.assigned:
        transition(ctx.db, job, S.acknowledged, ctx.user.id, f"Acknowledged by {ctx.user.full_name}")
    audit.record_ctx(ctx, "job.acknowledged", "job", job.id, job.reference)
    ctx.db.commit()
    return {"ok": True, "status": job.status.value}


@router.post("/jobs/{job_id}/start")
def start(job_id: int, body: StatusAction | None = None, ctx: CompanyContext = Depends(require_perm("jobs.work"))):
    job = _load_job(ctx, job_id)
    if not _is_assignee(ctx, job):
        raise HTTPException(403, "Only assignees can start this job")
    a = next(a for a in job.assignments if a.user_id == ctx.user.id)
    a.acknowledged_at = a.acknowledged_at or utcnow()
    job.acknowledged_at = job.acknowledged_at or utcnow()
    transition(ctx.db, job, S.in_progress, ctx.user.id, body.note if body else None)
    audit.record_ctx(ctx, "job.started", "job", job.id, job.reference)
    ctx.db.commit()
    return {"ok": True, "status": job.status.value}


# ---------------------------------------------------------------- manager actions
@router.post("/jobs/{job_id}/cancel")
def cancel(job_id: int, body: StatusAction, ctx: CompanyContext = Depends(require_perm("jobs.create"))):
    job = _load_job(ctx, job_id)
    transition(ctx.db, job, S.cancelled, ctx.user.id, body.note)
    audit.record_ctx(ctx, "job.cancelled", "job", job.id, job.reference)
    ctx.db.commit()
    return {"ok": True}


@router.post("/jobs/{job_id}/complete")
def complete(job_id: int, body: StatusAction, ctx: CompanyContext = Depends(require_perm("jobs.review"))):
    job = _load_job(ctx, job_id)
    if job.requires_publish_authorization:
        raise HTTPException(409, "This job must be completed through publishing authorisation")
    transition(ctx.db, job, S.completed, ctx.user.id, body.note)
    audit.record_ctx(ctx, "job.completed", "job", job.id, job.reference)
    ctx.db.commit()
    return {"ok": True}


@router.post("/jobs/{job_id}/authorize-publish")
def authorize_publish(job_id: int, body: PublishIn, ctx: CompanyContext = Depends(require_perm("jobs.publish"))):
    job = _load_job(ctx, job_id)
    if not job.requires_publish_authorization:
        raise HTTPException(409, "This job does not require publishing authorisation")
    latest = ctx.db.scalar(select(Submission).where(Submission.job_id == job.id).order_by(Submission.version.desc()))
    if job.status != S.approved or not latest or latest.stage != SubmissionStage.final or latest.status != SubmissionStatus.approved:
        raise HTTPException(409, "Publishing can only be authorised after the final submission has been approved")
    job.publish_authorized_at = utcnow()
    job.publish_authorized_by_id = ctx.user.id
    transition(ctx.db, job, S.completed, ctx.user.id, body.note or "Authorised for publishing")
    notify(ctx.db, company=ctx.company, recipients=[a.user for a in job.assignments], event="publish_authorized",
           title=f"Cleared for publishing: {job.title}", body=body.note, link=f"/c/{ctx.company_id}/jobs/{job.id}",
           email_ctx={**job_email_context(ctx.db, job), "actor_name": ctx.user.full_name, "message": body.note})
    audit.record_ctx(ctx, "job.publish_authorized", "job", job.id, job.reference, meta={"submission_id": latest.id, "version": latest.version})
    ctx.db.commit()
    return {"ok": True}


@router.post("/jobs/{job_id}/published-url")
def record_published_url(job_id: int, body: PublishedUrlIn, ctx: CompanyContext = Depends(get_company_context)):
    job = _load_job(ctx, job_id)
    if not job.publish_authorized_at:
        raise HTTPException(409, "This job has not been authorised for publishing")
    if not (_is_assignee(ctx, job) or ctx.can("jobs.publish")):
        raise HTTPException(403, "Not allowed")
    if not body.published_url.startswith(("http://", "https://")):
        raise HTTPException(422, "Enter a full URL starting with http:// or https://")
    job.published_url = body.published_url
    audit.record_ctx(ctx, "job.published", "job", job.id, body.published_url)
    ctx.db.commit()
    return {"ok": True}


# ---------------------------------------------------------------- resources (briefs, footage)
@router.post("/jobs/{job_id}/resources", status_code=201)
def upload_resources(job_id: int, files: list[UploadFile] = File(...), ctx: CompanyContext = Depends(get_company_context)):
    job = _load_job(ctx, job_id)
    if not (ctx.can("jobs.create") or _is_assignee(ctx, job)):
        raise HTTPException(403, "Not allowed to upload resources to this job")
    if len(files) > MAX_FILES_PER_REQUEST:
        raise HTTPException(400, f"Upload at most {MAX_FILES_PER_REQUEST} files at a time")
    out = []
    for up in files:
        meta = store_upload(ctx.company_id, up)
        f = StoredFile(company_id=ctx.company_id, job_id=job.id, purpose="resource", uploaded_by_id=ctx.user.id, **meta)
        ctx.db.add(f)
        ctx.db.flush()
        out.append(ser.file(f))
    audit.record_ctx(ctx, "job.resources_uploaded", "job", job.id, f"{len(out)} file(s)")
    ctx.db.commit()
    return out


# ---------------------------------------------------------------- submissions
@router.post("/jobs/{job_id}/submissions", status_code=201)
def submit_work(
    job_id: int,
    description: str = Form("", max_length=10000),
    stage: SubmissionStage = Form(SubmissionStage.final),
    links: str = Form("[]"),
    files: list[UploadFile] | None = File(None),
    ctx: CompanyContext = Depends(require_perm("jobs.work")),
):
    job = _load_job(ctx, job_id)
    if not _is_assignee(ctx, job):
        raise HTTPException(403, "Only assignees can submit work for this job")
    if job.status not in WORKABLE:
        raise HTTPException(409, f"Work cannot be submitted while the job is '{job.status.value}'")
    if stage == SubmissionStage.draft and job.job_type not in PUBLISHABLE_TYPES:
        stage = SubmissionStage.final
    try:
        link_list = [str(x).strip() for x in json.loads(links or "[]") if str(x).strip()]
    except (ValueError, TypeError):
        raise HTTPException(422, "links must be a JSON array of URLs")
    for url in link_list:
        if not url.startswith(("http://", "https://")) or len(url) > 1000:
            raise HTTPException(422, f"Invalid link: {url[:80]}")
    files = [f for f in (files or []) if f.filename]
    if not files and not link_list:
        raise HTTPException(422, "Attach at least one file or link")
    if len(files) > MAX_FILES_PER_REQUEST:
        raise HTTPException(400, f"Upload at most {MAX_FILES_PER_REQUEST} files at a time")
    if job.job_type == JobType.video and not any((f.content_type or "").startswith("video/") or f.filename.lower().endswith((".mp4", ".mov", ".m4v", ".mkv", ".webm", ".avi")) for f in files):
        raise HTTPException(422, "Video jobs require the video file to be uploaded to the portal")

    version = (ctx.db.scalar(select(func.max(Submission.version)).where(Submission.job_id == job.id)) or 0) + 1
    for old in ctx.db.scalars(select(Submission).where(Submission.job_id == job.id, Submission.status == SubmissionStatus.pending)):
        old.status = SubmissionStatus.superseded
    sub = Submission(company_id=ctx.company_id, job_id=job.id, submitted_by_id=ctx.user.id, version=version, stage=stage,
                     description=description.strip() or None, links=link_list)
    ctx.db.add(sub)
    ctx.db.flush()
    stored_keys = []
    try:
        for up in files:
            meta = store_upload(ctx.company_id, up)
            stored_keys.append(meta["storage_key"])
            ctx.db.add(StoredFile(company_id=ctx.company_id, job_id=job.id, submission_id=sub.id, purpose="deliverable", uploaded_by_id=ctx.user.id, **meta))
    except Exception:
        for k in stored_keys:
            get_storage().delete(k)
        ctx.db.rollback()
        raise
    transition(ctx.db, job, S.under_review, ctx.user.id, f"v{version} {stage.value} submitted")
    notify(ctx.db, company=ctx.company, recipients=_manager_recipients(ctx, job), event="submission_received",
           title=f"{stage.value.title()} v{version} ready for review: {job.title}", body=description[:200] or None,
           link=f"/c/{ctx.company_id}/jobs/{job.id}", email_ctx={**job_email_context(ctx.db, job), "actor_name": ctx.user.full_name, "message": description[:1000]})
    audit.record_ctx(ctx, "submission.created", "submission", sub.id, f"{job.reference} v{version} ({stage.value})", meta={"files": len(files), "links": len(link_list)})
    ctx.db.commit()
    ctx.db.refresh(sub)
    return ser.submission(sub)


def feedback_message(note: str | None, rating: int | None) -> str | None:
    """The feedback block of the review email: the reviewer's note plus their rating as stars."""
    parts = []
    if rating:
        parts.append(f"Rating: {'★' * rating}{'☆' * (5 - rating)} ({rating}/5)")
    if note and note.strip():
        parts.append(f"Feedback: {note.strip()}")
    return " — ".join(parts) or None


@router.post("/submissions/{submission_id}/review")
def review_submission(submission_id: int, body: ReviewIn, ctx: CompanyContext = Depends(require_perm("jobs.review"))):
    sub = ctx.get_owned(Submission, submission_id, "Submission")
    job = _load_job(ctx, sub.job_id)
    if sub.status != SubmissionStatus.pending:
        raise HTTPException(409, "This submission has already been reviewed or superseded")
    if sub.submitted_by_id == ctx.user.id and not ctx.user.is_super_admin:
        raise HTTPException(403, "You cannot review your own submission")
    if body.decision in ("reject", "revise") and not (body.note or "").strip():
        raise HTTPException(422, "Please explain what needs to change")
    sub.reviewed_by_id, sub.reviewed_at, sub.review_note, sub.rating = ctx.user.id, utcnow(), body.note, body.rating
    recipients = [sub.submitted_by] if sub.submitted_by else [a.user for a in job.assignments]
    email_ctx = {**job_email_context(ctx.db, job), "actor_name": ctx.user.full_name, "message": feedback_message(body.note, body.rating)}
    link = f"/c/{ctx.company_id}/jobs/{job.id}"

    if body.decision == "approve":
        sub.status = SubmissionStatus.approved
        if sub.stage == SubmissionStage.draft:
            transition(ctx.db, job, S.in_progress, ctx.user.id, f"Draft v{sub.version} approved — final upload required")
            title = f"Draft approved — upload the final: {job.title}"
        else:
            transition(ctx.db, job, S.approved, ctx.user.id, f"v{sub.version} approved")
            title = f"Approved: {job.title}"
        event = "submission_approved"
    elif body.decision == "revise":
        sub.status = SubmissionStatus.revision_requested
        transition(ctx.db, job, S.revision_required, ctx.user.id, f"Revisions requested on v{sub.version}")
        event, title = "revision_requested", f"Revision requested: {job.title}"
    else:
        sub.status = SubmissionStatus.rejected
        transition(ctx.db, job, S.in_progress, ctx.user.id, f"v{sub.version} rejected")
        event, title = "submission_rejected", f"Not approved: {job.title}"

    if body.note:
        ctx.db.add(Comment(company_id=ctx.company_id, job_id=job.id, submission_id=sub.id, author_id=ctx.user.id,
                           kind="revision_feedback" if body.decision != "approve" else "comment", body=body.note))
    notify(ctx.db, company=ctx.company, recipients=recipients, event=event, title=title, body=body.note, link=link, email_ctx=email_ctx)
    audit.record_ctx(ctx, f"submission.{sub.status.value}", "submission", sub.id, f"{job.reference} v{sub.version}", meta={"rating": body.rating})
    ctx.db.commit()
    return ser.submission(sub)


@router.get("/review-queue")
def review_queue(ctx: CompanyContext = Depends(require_perm("jobs.review"))):
    rows = ctx.db.scalars(
        select(Submission).join(Job).where(Submission.company_id == ctx.company_id, Submission.status == SubmissionStatus.pending)
        .options(selectinload(Submission.files)).order_by(Submission.created_at)
    ).all()
    out = []
    for s in rows:
        job = ctx.db.get(Job, s.job_id)
        out.append({**ser.submission(s), "job": ser.job(job)})
    return out


# ---------------------------------------------------------------- files
@router.get("/files/{file_id}/download")
def download(file_id: int, inline: bool = False, ctx: CompanyContext = Depends(get_company_context)):
    f = ctx.get_owned(StoredFile, file_id, "File")
    if f.job_id:
        _load_job(ctx, f.job_id)
    elif f.project_id:
        from .projects import _load_project

        _load_project(ctx, f.project_id)
    disp = "inline" if inline and f.content_type.startswith(("image/", "video/", "audio/", "application/pdf")) else "attachment"
    blocked = protection.downloads_blocked(ctx.user, ctx.membership, ctx.company)
    if blocked and disp == "attachment":
        audit.record_ctx(ctx, "protection.download_blocked", "file", f.id, f.filename)
        ctx.db.commit()
        raise HTTPException(403, "Downloads are disabled for your account. You can preview files in the browser.")
    storage = get_storage()
    # A presigned URL is a portable download link, so restricted users are always streamed through the API instead.
    url = None if blocked else storage.presigned_url(f.storage_key, f.filename)
    audit.record_ctx(ctx, "file.previewed" if blocked else "file.downloaded", "file", f.id, f.filename)
    ctx.db.commit()
    if url:
        return RedirectResponse(url)
    headers = {"Content-Disposition": f'{disp}; filename="{f.filename}"', "X-Content-Type-Options": "nosniff",
               "Content-Length": str(f.size_bytes), "Cache-Control": "private, max-age=0"}
    media = f.content_type if disp == "inline" else "application/octet-stream"
    return StreamingResponse(storage.open(f.storage_key), media_type=media, headers=headers)


# ---------------------------------------------------------------- comments
@router.get("/jobs/{job_id}/comments")
def comments(job_id: int, ctx: CompanyContext = Depends(get_company_context)):
    _load_job(ctx, job_id)
    rows = ctx.db.scalars(select(Comment).where(Comment.job_id == job_id).order_by(Comment.id)).all()
    return [{"id": c.id, "body": c.body, "kind": c.kind, "submission_id": c.submission_id, "author": ser.user_brief(c.author), "created_at": c.created_at} for c in rows]


@router.post("/jobs/{job_id}/comments", status_code=201)
def add_comment(job_id: int, body: CommentIn, ctx: CompanyContext = Depends(get_company_context)):
    job = _load_job(ctx, job_id)
    c = Comment(company_id=ctx.company_id, job_id=job.id, author_id=ctx.user.id, body=body.body.strip())
    ctx.db.add(c)
    ctx.db.flush()
    notify(ctx.db, company=ctx.company, recipients=_participants(ctx, job), event="comment_added",
           title=f"{ctx.user.full_name} commented on {job.reference}", body=body.body[:200], link=f"/c/{ctx.company_id}/jobs/{job.id}",
           email_ctx={**job_email_context(ctx.db, job), "actor_name": ctx.user.full_name, "message": body.body[:1500]}, exclude_user_id=ctx.user.id)
    ctx.db.commit()
    return {"id": c.id, "body": c.body, "kind": c.kind, "author": ser.user_brief(ctx.user), "created_at": c.created_at}


# ---------------------------------------------------------------- calendar
@router.get("/calendar")
def calendar(start: date, end: date, mine: bool = False, ctx: CompanyContext = Depends(get_company_context)):
    if (end - start).days > 120:
        raise HTTPException(400, "Range too large")
    stmt = select(Job).where(Job.company_id == ctx.company_id, Job.deadline.is_not(None),
                             Job.deadline >= datetime.combine(start, datetime.min.time()),
                             Job.deadline < datetime.combine(end + timedelta(days=1), datetime.min.time()),
                             Job.status != S.cancelled)
    if mine or not ctx.can("jobs.view_all"):
        stmt = stmt.where(or_(Job.id.in_(select(JobAssignment.job_id).where(JobAssignment.user_id == ctx.user.id)), Job.manager_id == ctx.user.id))
    return [{"id": j.id, "reference": j.reference, "title": j.title, "deadline": j.deadline, "status": j.status.value,
             "priority": j.priority.value, "job_type": j.job_type.value} for j in ctx.db.scalars(stmt.order_by(Job.deadline))]
