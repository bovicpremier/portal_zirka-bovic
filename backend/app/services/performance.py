"""Transparent, configurable performance scoring.

The score is a weighted average of outcome-based components (never login
time). Components without data are excluded and the remaining weights are
re-normalised; the full breakdown is returned so anyone can verify the maths.
"""
from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import (
    Company,
    Job,
    JobAssignment,
    JobStatus as S,
    PerformanceReview,
    Submission,
    SubmissionStage,
    SubmissionStatus,
    utcnow,
)

DEFAULT_WEIGHTS = {
    "on_time_delivery": 30,
    "first_pass_approval": 25,
    "quality_rating": 25,
    "completion_rate": 20,
}

COMPONENT_LABELS = {
    "on_time_delivery": "Approved work delivered on or before deadline",
    "first_pass_approval": "Final submissions approved without revisions",
    "quality_rating": "Average manager rating (reviews and submission ratings) on a 5-point scale",
    "completion_rate": "Completed jobs ÷ (completed + overdue) jobs",
}

ACTIVE = {S.new, S.assigned, S.acknowledged, S.in_progress, S.revision_required, S.under_review}


def weights_for(company: Company) -> dict[str, float]:
    w = dict(DEFAULT_WEIGHTS)
    for k, v in (company.performance_weights or {}).items():
        if k in w:
            w[k] = max(0.0, float(v))
    return w


def _dt(d: date | None, end=False) -> datetime | None:
    if d is None:
        return None
    return datetime.combine(d, datetime.max.time() if end else datetime.min.time())


def compute(db: Session, company: Company, user_id: int, start: date | None = None, end: date | None = None) -> dict:
    q = (
        select(Job, JobAssignment)
        .join(JobAssignment, JobAssignment.job_id == Job.id)
        .where(Job.company_id == company.id, JobAssignment.user_id == user_id, Job.status != S.cancelled)
    )
    if start:
        q = q.where(JobAssignment.created_at >= _dt(start))
    if end:
        q = q.where(JobAssignment.created_at <= _dt(end, True))
    rows = db.execute(q).all()
    jobs = [j for j, _ in rows]
    assigned_at = {j.id: a.created_at for j, a in rows}
    job_ids = [j.id for j in jobs]

    subs_by_job: dict[int, list[Submission]] = defaultdict(list)
    if job_ids:
        for s in db.scalars(
            select(Submission).where(Submission.job_id.in_(job_ids), Submission.submitted_by_id == user_id).order_by(Submission.version)
        ):
            subs_by_job[s.job_id].append(s)

    now = utcnow()
    completed = [j for j in jobs if j.status in (S.approved, S.completed)]
    overdue = [j for j in jobs if j.status == S.overdue or (j.status in ACTIVE - {S.under_review} and j.deadline and j.deadline < now)]
    pending = [j for j in jobs if j.status in ACTIVE]

    # completion time (assignment -> approval)
    durations = [(j.approved_at - assigned_at[j.id]).total_seconds() / 3600 for j in completed if j.approved_at and assigned_at.get(j.id)]
    avg_hours = round(sum(durations) / len(durations), 1) if durations else None

    # on-time: approved submission timestamp vs deadline
    on_time_eligible, on_time = 0, 0
    for j in completed:
        if not j.deadline:
            continue
        approved = [s for s in subs_by_job[j.id] if s.status == SubmissionStatus.approved and s.stage == SubmissionStage.final]
        delivered = approved[-1].created_at if approved else j.approved_at
        if delivered:
            on_time_eligible += 1
            on_time += delivered <= j.deadline

    # first-pass approval & revision frequency (final-stage submissions only)
    fp_eligible, fp_ok, revisions = 0, 0, 0
    jobs_with_subs = 0
    for j_id, subs in subs_by_job.items():
        reviewed = [s for s in subs if s.status in (SubmissionStatus.approved, SubmissionStatus.rejected, SubmissionStatus.revision_requested)]
        if reviewed:
            jobs_with_subs += 1
            revisions += sum(1 for s in reviewed if s.status != SubmissionStatus.approved)
        finals = [s for s in reviewed if s.stage == SubmissionStage.final]
        if finals:
            fp_eligible += 1
            fp_ok += finals[0].status == SubmissionStatus.approved

    # ratings
    rq = select(PerformanceReview.rating).where(PerformanceReview.company_id == company.id, PerformanceReview.employee_id == user_id)
    if start:
        rq = rq.where(PerformanceReview.period_end >= start)
    if end:
        rq = rq.where(PerformanceReview.period_start <= end)
    ratings = list(db.scalars(rq)) + [s.rating for subs in subs_by_job.values() for s in subs if s.rating]
    avg_rating = round(sum(ratings) / len(ratings), 2) if ratings else None

    components: dict[str, float | None] = {
        "on_time_delivery": (on_time / on_time_eligible * 100) if on_time_eligible else None,
        "first_pass_approval": (fp_ok / fp_eligible * 100) if fp_eligible else None,
        "quality_rating": (avg_rating / 5 * 100) if avg_rating else None,
        "completion_rate": (len(completed) / (len(completed) + len(overdue)) * 100) if (completed or overdue) else None,
    }
    weights = weights_for(company)
    used = {k: weights[k] for k, v in components.items() if v is not None and weights[k] > 0}
    total_w = sum(used.values())
    score = round(sum(components[k] * w for k, w in used.items()) / total_w, 1) if total_w else None
    breakdown = [
        {
            "key": k,
            "label": COMPONENT_LABELS[k],
            "value": round(v, 1) if v is not None else None,
            "weight": weights[k],
            "effective_weight": round(used[k] / total_w * 100, 1) if k in used else 0,
            "contribution": round(components[k] * used[k] / total_w, 1) if k in used else 0,
        }
        for k, v in components.items()
    ]

    return {
        "user_id": user_id,
        "period": {"start": start, "end": end},
        "total_assigned": len(jobs),
        "completed": len(completed),
        "pending": len(pending),
        "overdue": len(overdue),
        "avg_completion_hours": avg_hours,
        "on_time_rate": round(on_time / on_time_eligible * 100, 1) if on_time_eligible else None,
        "first_pass_approval_rate": round(fp_ok / fp_eligible * 100, 1) if fp_eligible else None,
        "revision_frequency": round(revisions / jobs_with_subs, 2) if jobs_with_subs else None,
        "avg_rating": avg_rating,
        "rating_count": len(ratings),
        "project_contributions": len({j.project_id for j in jobs if j.project_id}),
        "score": score,
        "breakdown": breakdown,
        "weekly_completed": weekly_completed(completed),
    }


def weekly_completed(completed_jobs: list[Job], weeks: int = 8) -> list[dict]:
    today = utcnow().date()
    monday = today - timedelta(days=today.weekday())
    buckets = []
    for i in range(weeks - 1, -1, -1):
        ws = monday - timedelta(weeks=i)
        we = ws + timedelta(days=7)
        n = sum(1 for j in completed_jobs if j.approved_at and ws <= j.approved_at.date() < we)
        buckets.append({"week": ws.isoformat(), "completed": n})
    return buckets
