from datetime import date, timedelta

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import selectinload

from .. import serializers as ser
from ..deps import CompanyContext, get_company_context, require_perm
from ..models import (
    Job,
    JobAssignment,
    JobStatus as S,
    Membership,
    Notification,
    PerformanceReview,
    Role,
    Submission,
    SubmissionStage,
    SubmissionStatus,
    User,
    utcnow,
)
from ..permissions import ROLE_LABELS, STAFF_ROLES
from ..schemas import ReviewCreate
from ..services import audit, performance
from ..services.notify import notify
from ..services.workflow import PUBLISHABLE_TYPES

router = APIRouter(prefix="/api/companies/{company_id}", tags=["performance"])


def period_bounds(period: str | None, start: date | None, end: date | None) -> tuple[date | None, date | None]:
    today = utcnow().date()
    if period == "week":
        s = today - timedelta(days=today.weekday())
        return s, s + timedelta(days=6)
    if period == "month":
        s = today.replace(day=1)
        e = (s + timedelta(days=32)).replace(day=1) - timedelta(days=1)
        return s, e
    if period == "last_30":
        return today - timedelta(days=29), today
    if period == "quarter":
        return today - timedelta(days=89), today
    return start, end


def _ensure_member(ctx: CompanyContext, user_id: int) -> Membership:
    m = ctx.db.scalar(select(Membership).where(Membership.company_id == ctx.company_id, Membership.user_id == user_id))
    if not m:
        raise HTTPException(404, "Employee not found")
    return m


@router.get("/performance/team")
def team(period: str | None = "month", start: date | None = None, end: date | None = None, department_id: int | None = None,
         ctx: CompanyContext = Depends(require_perm("performance.view_all"))):
    s, e = period_bounds(period, start, end)
    stmt = select(Membership).where(Membership.company_id == ctx.company_id, Membership.is_active.is_(True))
    if department_id:
        stmt = stmt.where(Membership.department_id == department_id)
    out = []
    for m in ctx.db.scalars(stmt):
        metrics = performance.compute(ctx.db, ctx.company, m.user_id, s, e)
        metrics.pop("weekly_completed", None)
        out.append({"user": ser.user_brief(m.user), "role": m.role.value, "role_label": ROLE_LABELS[m.role],
                    "department": m.department.name if m.department else None, **metrics})
    out.sort(key=lambda r: (r["score"] is None, -(r["score"] or 0)))
    return {"period": {"start": s, "end": e}, "weights": performance.weights_for(ctx.company), "items": out}


@router.get("/performance/users/{user_id}")
def user_performance(user_id: int, period: str | None = None, start: date | None = None, end: date | None = None,
                     ctx: CompanyContext = Depends(get_company_context)):
    if user_id != ctx.user.id and not ctx.can("performance.view_all"):
        raise HTTPException(403, "You can only view your own performance")
    m = _ensure_member(ctx, user_id)
    s, e = period_bounds(period, start, end)
    data = performance.compute(ctx.db, ctx.company, user_id, s, e)
    reviews = ctx.db.scalars(select(PerformanceReview).where(PerformanceReview.company_id == ctx.company_id, PerformanceReview.employee_id == user_id)
                             .order_by(PerformanceReview.period_end.desc())).all()
    return {**data, "user": ser.user_brief(m.user), "role": m.role.value, "role_label": ROLE_LABELS[m.role],
            "weights": performance.weights_for(ctx.company),
            "reviews": [_review(r) for r in reviews]}


def _review(r: PerformanceReview) -> dict:
    return {"id": r.id, "period_start": r.period_start, "period_end": r.period_end, "rating": r.rating, "strengths": r.strengths,
            "improvements": r.improvements, "feedback": r.feedback, "reviewer": ser.user_brief(r.reviewer), "created_at": r.created_at}


@router.post("/performance/reviews", status_code=201)
def create_review(body: ReviewCreate, ctx: CompanyContext = Depends(require_perm("performance.review"))):
    m = _ensure_member(ctx, body.employee_id)
    if body.employee_id == ctx.user.id:
        raise HTTPException(400, "You cannot review yourself")
    if body.period_end < body.period_start:
        raise HTTPException(422, "Period end must be after period start")
    r = PerformanceReview(company_id=ctx.company_id, reviewer_id=ctx.user.id, **body.model_dump())
    ctx.db.add(r)
    ctx.db.flush()
    notify(ctx.db, company=ctx.company, recipients=[m.user], event="performance_review", title="You received a performance review",
           body=f"{body.period_start} – {body.period_end}", link=f"/c/{ctx.company_id}/performance")
    audit.record_ctx(ctx, "performance.review_created", "user", body.employee_id, m.user.full_name, meta={"rating": body.rating})
    ctx.db.commit()
    return _review(r)


# ---------------------------------------------------------------- employee dashboard
@router.get("/dashboard/me")
def my_dashboard(ctx: CompanyContext = Depends(get_company_context)):
    uid = ctx.user.id
    now = utcnow()
    jobs = ctx.db.scalars(
        select(Job).join(JobAssignment).where(Job.company_id == ctx.company_id, JobAssignment.user_id == uid)
        .options(selectinload(Job.assignments).selectinload(JobAssignment.user), selectinload(Job.project), selectinload(Job.manager), selectinload(Job.client), selectinload(Job.department))
    ).all()
    my_assign = {a.job_id: a for j in jobs for a in j.assignments if a.user_id == uid}
    buckets = {
        "new": [j for j in jobs if j.status == S.assigned and not my_assign[j.id].acknowledged_at],
        "pending": [j for j in jobs if j.status in (S.assigned, S.acknowledged, S.revision_required)],
        "in_progress": [j for j in jobs if j.status in (S.in_progress, S.under_review)],
        "completed": [j for j in jobs if j.status in (S.approved, S.completed)],
        "overdue": [j for j in jobs if j.status == S.overdue],
    }
    upcoming = sorted([j for j in jobs if j.deadline and j.deadline >= now and j.status not in (S.approved, S.completed, S.cancelled)], key=lambda j: j.deadline)[:8]
    subs = ctx.db.scalars(select(Submission).where(Submission.company_id == ctx.company_id, Submission.submitted_by_id == uid)
                          .options(selectinload(Submission.files)).order_by(Submission.id.desc()).limit(10)).all()
    feedback = ctx.db.scalars(select(Submission).where(Submission.company_id == ctx.company_id, Submission.submitted_by_id == uid,
                                                       Submission.review_note.is_not(None)).order_by(Submission.reviewed_at.desc()).limit(6)).all()
    reviews = ctx.db.scalars(select(PerformanceReview).where(PerformanceReview.company_id == ctx.company_id, PerformanceReview.employee_id == uid)
                             .order_by(PerformanceReview.id.desc()).limit(3)).all()
    notes = ctx.db.scalars(select(Notification).where(Notification.user_id == uid, Notification.company_id == ctx.company_id).order_by(Notification.id.desc()).limit(8)).all()
    perf = performance.compute(ctx.db, ctx.company, uid)
    jobs_by_id = {j.id: j for j in jobs}

    # One simple list for the worker: everything open, plus what was approved in the last two weeks.
    recent_cutoff = now - timedelta(days=14)
    card_jobs = [j for j in jobs if j.status not in (S.cancelled, S.approved, S.completed)
                 or (j.approved_at or j.completed_at or j.updated_at or now) >= recent_cutoff and j.status in (S.approved, S.completed)]
    card_jobs.sort(key=lambda j: (j.status in (S.approved, S.completed), j.deadline is None, j.deadline or now))
    all_subs = ctx.db.scalars(select(Submission).where(Submission.job_id.in_([j.id for j in card_jobs] or [0]))
                              .order_by(Submission.version)).all() if card_jobs else []
    by_job: dict[int, list[Submission]] = {}
    for s in all_subs:
        by_job.setdefault(s.job_id, []).append(s)

    def card(j: Job) -> dict:
        subs_j = by_job.get(j.id, [])
        latest = subs_j[-1] if subs_j else None
        return {**ser.job(j), "acknowledged": bool(my_assign[j.id].acknowledged_at), "allows_drafts": j.job_type in PUBLISHABLE_TYPES,
                "draft_approved": any(s.stage == SubmissionStage.draft and s.status == SubmissionStatus.approved for s in subs_j),
                "latest_submission": {"id": latest.id, "version": latest.version, "stage": latest.stage.value, "status": latest.status.value,
                                      "review_note": latest.review_note, "rating": latest.rating, "reviewed_by": ser.user_brief(latest.reviewed_by),
                                      "reviewed_at": latest.reviewed_at, "created_at": latest.created_at} if latest else None}
    reviewed = [s for s in subs if s.status in (SubmissionStatus.approved, SubmissionStatus.rejected, SubmissionStatus.revision_requested)]
    return {
        "profile": {**ser.user_brief(ctx.user), "role": ctx.role.value if ctx.role else "super_admin",
                    "role_label": ROLE_LABELS[ctx.role] if ctx.role else "Super Administrator",
                    "department": ctx.membership.department.name if ctx.membership and ctx.membership.department else None,
                    "member_since": ctx.membership.created_at if ctx.membership else None},
        "counts": {k: len(v) for k, v in buckets.items()} | {"total": len(jobs), "in_review": sum(1 for j in jobs if j.status == S.under_review)},
        "my_jobs": [card(j) for j in card_jobs[:20]],
        "new_assignments": [ser.job(j) for j in buckets["new"]],
        "active_jobs": [ser.job(j) for j in sorted(buckets["pending"] + buckets["in_progress"] + buckets["overdue"], key=lambda j: (j.deadline is None, j.deadline or now))][:12],
        "upcoming_deadlines": [ser.job(j) for j in upcoming],
        "submission_history": [{**ser.submission(s), "job": {"id": s.job_id, "title": jobs_by_id[s.job_id].title if s.job_id in jobs_by_id else None,
                                                              "reference": jobs_by_id[s.job_id].reference if s.job_id in jobs_by_id else None}} for s in subs],
        "feedback": [{"job_id": s.job_id, "job_title": jobs_by_id[s.job_id].title if s.job_id in jobs_by_id else None, "version": s.version,
                      "status": s.status.value, "note": s.review_note, "rating": s.rating, "reviewer": ser.user_brief(s.reviewed_by), "at": s.reviewed_at} for s in feedback],
        "reviews": [_review(r) for r in reviews],
        "notifications": [{"id": n.id, "title": n.title, "body": n.body, "link": n.link, "read_at": n.read_at, "created_at": n.created_at} for n in notes],
        "performance": perf,
        "recent_approval_rate": round(sum(1 for s in reviewed if s.status == SubmissionStatus.approved) / len(reviewed) * 100, 1) if reviewed else None,
    }


@router.get("/staff-roles")
def staff_roles(ctx: CompanyContext = Depends(get_company_context)):
    return [{"value": r.value, "label": ROLE_LABELS[r], "is_staff": r in STAFF_ROLES} for r in Role]
