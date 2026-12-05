"""Background worker: email delivery, deadline reminders, overdue detection and Claude's daily prospect searches.

Run alongside the API:  python -m app.worker
Each pass is idempotent, so several workers (or a cron-driven `--once`) are safe.
"""
import argparse
import logging
import time
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.orm import selectinload

from .config import get_settings
from .db import SessionLocal
from .models import Company, Job, JobAssignment, JobStatus as S, utcnow
from .services.leads import run_due as run_lead_searches
from .services.mailer import deliver_pending
from .services.sales import run_morning_drafts, run_weekly_reports
from .services.notify import job_email_context, notify
from .services.workflow import transition

log = logging.getLogger("portal.worker")

OVERDUE_FROM = {S.new, S.assigned, S.acknowledged, S.in_progress, S.revision_required}
REMIND_FOR = OVERDUE_FROM


def deadline_reminders(db) -> int:
    hours = get_settings().reminder_hours_before_deadline
    now = utcnow()
    jobs = db.scalars(
        select(Job).where(Job.status.in_(REMIND_FOR), Job.deadline.is_not(None), Job.deadline > now,
                          Job.deadline <= now + timedelta(hours=hours), Job.reminder_sent_at.is_(None))
        .options(selectinload(Job.assignments).selectinload(JobAssignment.user))
    ).all()
    for job in jobs:
        company = db.get(Company, job.company_id)
        notify(db, company=company, recipients=[a.user for a in job.assignments], event="deadline_approaching",
               title=f"Due soon: {job.title}", body=f"Deadline {job.deadline:%d %b %H:%M} UTC", link=f"/c/{company.id}/jobs/{job.id}",
               email_ctx=job_email_context(db, job))
        job.reminder_sent_at = now
        db.commit()
    return len(jobs)


def mark_overdue(db) -> int:
    now = utcnow()
    jobs = db.scalars(
        select(Job).where(Job.status.in_(OVERDUE_FROM), Job.deadline.is_not(None), Job.deadline < now)
        .options(selectinload(Job.assignments).selectinload(JobAssignment.user), selectinload(Job.manager))
    ).all()
    for job in jobs:
        transition(db, job, S.overdue, None, "Deadline passed")
        if not job.overdue_notified_at:
            company = db.get(Company, job.company_id)
            recipients = [a.user for a in job.assignments] + ([job.manager] if job.manager else [])
            notify(db, company=company, recipients=recipients, event="job_overdue", title=f"Overdue: {job.title}",
                   body=f"Deadline was {job.deadline:%d %b %H:%M} UTC", link=f"/c/{company.id}/jobs/{job.id}", email_ctx=job_email_context(db, job))
            job.overdue_notified_at = now
        db.commit()
    return len(jobs)


def run_once() -> dict:
    with SessionLocal() as db:
        stats = {"reminders": deadline_reminders(db), "overdue": mark_overdue(db)}
        stats["emails"] = deliver_pending(db)
        stats["sales_reports"] = run_weekly_reports(db)
        stats["morning_drafts"] = run_morning_drafts(db)  # AI calls: a few per pass
        stats["lead_searches"] = run_lead_searches(db)  # slow (a minute or two each), so last
    return stats


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    p = argparse.ArgumentParser()
    p.add_argument("--once", action="store_true", help="run a single pass and exit (for cron)")
    args = p.parse_args()
    interval = get_settings().worker_interval_seconds
    while True:
        try:
            stats = run_once()
            if any(stats.values()):
                log.info("worker pass: %s", stats)
        except Exception:
            log.exception("worker pass failed")
        if args.once:
            return
        time.sleep(interval)


if __name__ == "__main__":
    main()
