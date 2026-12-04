"""Job lifecycle state machine.

All status changes go through ``transition`` so they are validated, recorded
in ``job_status_changes`` and in the audit log.
"""
from __future__ import annotations

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..models import Job, JobStatus as S, JobStatusChange, JobType, utcnow

ACTIVE = {S.new, S.assigned, S.acknowledged, S.in_progress, S.revision_required, S.overdue}
DONE = {S.approved, S.completed}
TERMINAL = {S.completed, S.cancelled}
WORKABLE = {S.assigned, S.acknowledged, S.in_progress, S.revision_required, S.overdue}

ALLOWED: dict[S, set[S]] = {
    S.new: {S.assigned, S.cancelled, S.overdue},
    S.assigned: {S.acknowledged, S.in_progress, S.under_review, S.cancelled, S.overdue, S.new},
    S.acknowledged: {S.in_progress, S.under_review, S.cancelled, S.overdue, S.assigned},
    S.in_progress: {S.under_review, S.cancelled, S.overdue, S.assigned},
    S.under_review: {S.approved, S.revision_required, S.in_progress, S.cancelled},
    S.revision_required: {S.in_progress, S.under_review, S.cancelled, S.overdue},
    S.overdue: {S.acknowledged, S.in_progress, S.under_review, S.cancelled, S.assigned},
    S.approved: {S.completed, S.revision_required, S.cancelled},
    S.completed: set(),
    S.cancelled: set(),
}

PUBLISHABLE_TYPES = {JobType.video, JobType.social_media}


def transition(db: Session, job: Job, to: S, actor_id: int | None, note: str | None = None) -> None:
    if job.status == to:
        return
    if to not in ALLOWED.get(job.status, set()):
        raise HTTPException(409, f"Cannot move job from '{job.status.value}' to '{to.value}'")
    db.add(JobStatusChange(job_id=job.id, from_status=job.status.value, to_status=to.value, actor_id=actor_id, note=note))
    job.status = to
    now = utcnow()
    if to == S.acknowledged and not job.acknowledged_at:
        job.acknowledged_at = now
    elif to == S.in_progress and not job.started_at:
        job.started_at = now
    elif to == S.approved:
        job.approved_at = now
    elif to == S.completed:
        job.completed_at = now


def next_reference(db: Session, company_id: int, slug: str) -> str:
    count = db.scalar(select(func.count(Job.id)).where(Job.company_id == company_id)) or 0
    prefix = "".join(ch for ch in slug.upper() if ch.isalnum())[:3] or "JOB"
    return f"{prefix}-{count + 1:05d}"
