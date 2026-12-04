"""Notifications, direct messages, announcements and daily/weekly work reports."""
from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import and_, func, or_, select, update
from sqlalchemy.orm import Session

from .. import serializers as ser
from ..db import get_db
from ..deps import CompanyContext, get_company_context, get_current_user, require_perm
from ..models import Announcement, Job, Membership, Message, Notification, Project, User, WorkReport, utcnow
from ..schemas import AnnouncementIn, MessageIn, WorkReportIn
from ..services import audit
from ..services.notify import notify
from ..services.realtime import queue_push

router = APIRouter(tags=["communication"])


# ---------------------------------------------------------------- notifications (cross-company, per user)
@router.get("/api/notifications")
def my_notifications(unread_only: bool = False, company_id: int | None = None, limit: int = Query(50, le=200),
                     user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    stmt = select(Notification).where(Notification.user_id == user.id)
    if unread_only:
        stmt = stmt.where(Notification.read_at.is_(None))
    if company_id:
        stmt = stmt.where(Notification.company_id == company_id)
    rows = db.scalars(stmt.order_by(Notification.id.desc()).limit(limit)).all()
    unread = db.scalar(select(func.count(Notification.id)).where(Notification.user_id == user.id, Notification.read_at.is_(None)))
    return {"unread": unread, "items": [{"id": n.id, "event": n.event, "title": n.title, "body": n.body, "link": n.link,
                                         "company_id": n.company_id, "read_at": n.read_at, "created_at": n.created_at} for n in rows]}


@router.post("/api/notifications/read")
def mark_read(ids: list[int] | None = None, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    stmt = update(Notification).where(Notification.user_id == user.id, Notification.read_at.is_(None))
    if ids:
        stmt = stmt.where(Notification.id.in_(ids))
    db.execute(stmt.values(read_at=utcnow()))
    db.commit()
    return {"ok": True}


# ---------------------------------------------------------------- direct messages
@router.get("/api/companies/{company_id}/messages/threads")
def threads(ctx: CompanyContext = Depends(get_company_context)):
    me = ctx.user.id
    rows = ctx.db.scalars(
        select(Message).where(Message.company_id == ctx.company_id, or_(Message.sender_id == me, Message.recipient_id == me)).order_by(Message.id.desc()).limit(1000)
    ).all()
    seen: dict[int, dict] = {}
    for m in rows:
        other = m.recipient_id if m.sender_id == me else m.sender_id
        t = seen.get(other)
        if not t:
            t = seen[other] = {"user": ser.user_brief(ctx.db.get(User, other)), "last": m.body[:140], "last_at": m.created_at, "unread": 0}
        if m.recipient_id == me and m.read_at is None:
            t["unread"] += 1
    return list(seen.values())


@router.get("/api/companies/{company_id}/messages/{other_id}")
def conversation(other_id: int, ctx: CompanyContext = Depends(get_company_context)):
    me = ctx.user.id
    rows = ctx.db.scalars(
        select(Message).where(Message.company_id == ctx.company_id, or_(
            and_(Message.sender_id == me, Message.recipient_id == other_id),
            and_(Message.sender_id == other_id, Message.recipient_id == me))).order_by(Message.id)
    ).all()
    ctx.db.execute(update(Message).where(Message.company_id == ctx.company_id, Message.sender_id == other_id, Message.recipient_id == me, Message.read_at.is_(None)).values(read_at=utcnow()))
    ctx.db.commit()
    return [{"id": m.id, "sender_id": m.sender_id, "body": m.body, "job_id": m.job_id, "project_id": m.project_id, "created_at": m.created_at, "read_at": m.read_at} for m in rows]


@router.post("/api/companies/{company_id}/messages", status_code=201)
def send_message(body: MessageIn, ctx: CompanyContext = Depends(get_company_context)):
    if body.recipient_id == ctx.user.id:
        raise HTTPException(400, "You cannot message yourself")
    recipient = ctx.db.scalar(select(User).join(Membership).where(Membership.company_id == ctx.company_id, Membership.is_active.is_(True), User.id == body.recipient_id))
    if not recipient:
        raise HTTPException(404, "Recipient not found in this workspace")
    if body.job_id:
        ctx.get_owned(Job, body.job_id, "Job")
    if body.project_id:
        ctx.get_owned(Project, body.project_id, "Project")
    m = Message(company_id=ctx.company_id, sender_id=ctx.user.id, **body.model_dump())
    ctx.db.add(m)
    ctx.db.flush()
    queue_push(ctx.db, recipient.id, {"type": "message", "company_id": ctx.company_id, "from": ser.user_brief(ctx.user), "body": m.body[:200]})
    notify(ctx.db, company=ctx.company, recipients=[recipient], event="message", title=f"Message from {ctx.user.full_name}",
           body=m.body[:200], link=f"/c/{ctx.company_id}/messages?with={ctx.user.id}")
    ctx.db.commit()
    return {"id": m.id, "sender_id": m.sender_id, "body": m.body, "created_at": m.created_at}


# ---------------------------------------------------------------- announcements
@router.get("/api/companies/{company_id}/announcements")
def announcements(ctx: CompanyContext = Depends(get_company_context)):
    stmt = select(Announcement).where(Announcement.company_id == ctx.company_id)
    if not ctx.is_management:
        dept = ctx.membership.department_id if ctx.membership else None
        stmt = stmt.where(or_(Announcement.department_id.is_(None), Announcement.department_id == dept))
    rows = ctx.db.scalars(stmt.order_by(Announcement.pinned.desc(), Announcement.id.desc()).limit(50)).all()
    return [{"id": a.id, "title": a.title, "body": a.body, "pinned": a.pinned, "department_id": a.department_id,
             "author": ser.user_brief(a.author), "created_at": a.created_at} for a in rows]


@router.post("/api/companies/{company_id}/announcements", status_code=201)
def create_announcement(body: AnnouncementIn, ctx: CompanyContext = Depends(require_perm("announcements.create"))):
    a = Announcement(company_id=ctx.company_id, author_id=ctx.user.id, **body.model_dump())
    ctx.db.add(a)
    ctx.db.flush()
    stmt = select(User).join(Membership).where(Membership.company_id == ctx.company_id, Membership.is_active.is_(True))
    if body.department_id:
        stmt = stmt.where(Membership.department_id == body.department_id)
    notify(ctx.db, company=ctx.company, recipients=ctx.db.scalars(stmt).all(), event="announcement", title=f"Announcement: {a.title}",
           body=a.body[:200], link=f"/c/{ctx.company_id}/messages?tab=announcements", exclude_user_id=ctx.user.id)
    audit.record_ctx(ctx, "announcement.created", "announcement", a.id, a.title)
    ctx.db.commit()
    return {"id": a.id}


@router.delete("/api/companies/{company_id}/announcements/{ann_id}")
def delete_announcement(ann_id: int, ctx: CompanyContext = Depends(require_perm("announcements.create"))):
    a = ctx.get_owned(Announcement, ann_id, "Announcement")
    ctx.db.delete(a)
    audit.record_ctx(ctx, "announcement.deleted", "announcement", ann_id, a.title)
    ctx.db.commit()
    return {"ok": True}


# ---------------------------------------------------------------- work reports
@router.get("/api/companies/{company_id}/work-reports")
def work_reports(user_id: int | None = None, period: str | None = None, date_from: date | None = None, date_to: date | None = None,
                 ctx: CompanyContext = Depends(get_company_context)):
    stmt = select(WorkReport).where(WorkReport.company_id == ctx.company_id)
    if not ctx.can("performance.view_all"):
        stmt = stmt.where(WorkReport.user_id == ctx.user.id)
    elif user_id:
        stmt = stmt.where(WorkReport.user_id == user_id)
    if period:
        stmt = stmt.where(WorkReport.period == period)
    if date_from:
        stmt = stmt.where(WorkReport.report_date >= date_from)
    if date_to:
        stmt = stmt.where(WorkReport.report_date <= date_to)
    rows = ctx.db.scalars(stmt.order_by(WorkReport.report_date.desc(), WorkReport.id.desc()).limit(200)).all()
    return [{"id": r.id, "user": ser.user_brief(r.user), "period": r.period, "report_date": r.report_date, "summary": r.summary,
             "blockers": r.blockers, "next_steps": r.next_steps, "hours_worked": r.hours_worked, "created_at": r.created_at} for r in rows]


@router.post("/api/companies/{company_id}/work-reports", status_code=201)
def submit_work_report(body: WorkReportIn, ctx: CompanyContext = Depends(get_company_context)):
    if not ctx.membership:
        raise HTTPException(403, "Only workspace members can submit work reports")
    if body.report_date > utcnow().date():
        raise HTTPException(422, "Report date cannot be in the future")
    r = WorkReport(company_id=ctx.company_id, user_id=ctx.user.id, **body.model_dump())
    ctx.db.add(r)
    ctx.db.flush()
    audit.record_ctx(ctx, "work_report.submitted", "work_report", r.id, f"{body.period} {body.report_date}")
    ctx.db.commit()
    return {"id": r.id}
