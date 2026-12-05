"""Growth: big pages to engage with, daily tasks (routines) with progress logs,
posting consistency (streaks) and weekly / monthly targets.

"Today" is the caller's local date, sent by the browser, so the day rolls over at
the person's own midnight. Writes are accepted only for recent days.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select

from .. import serializers as ser
from ..deps import CompanyContext, get_company_context, require_perm
from ..models import Goal, Membership, Prospect, ProspectActivity, Routine, TargetPage, TaskLog, User, utcnow
from ..services import audit

router = APIRouter(prefix="/api/companies/{company_id}/growth", tags=["growth"])

PLATFORMS = ("instagram", "tiktok", "facebook", "x", "linkedin", "youtube", "other")
KINDS = ("engage", "post", "other")
METRICS = ("posts", "engagements", "tasks", "contacts", "meetings", "clients", "custom")
PROSPECT_METRICS = {"contacts", "meetings", "clients"}
STREAK_LOOKBACK = 120


# ------------------------------------------------------------------ schemas
class PageIn(BaseModel):
    platform: str = Field(pattern="^(" + "|".join(PLATFORMS) + ")$")
    name: str = Field(min_length=1, max_length=150)
    handle: str | None = Field(default=None, max_length=150)
    url: str | None = Field(default=None, max_length=500)
    followers: int | None = Field(default=None, ge=0, le=10_000_000_000)
    niche: str | None = Field(default=None, max_length=100)
    notes: str | None = Field(default=None, max_length=2000)

    @field_validator("url")
    @classmethod
    def _url(cls, v):
        if v and not v.lower().startswith(("http://", "https://")):
            v = "https://" + v
        return v or None


class RoutineIn(BaseModel):
    title: str = Field(min_length=3, max_length=200)
    description: str | None = Field(default=None, max_length=2000)
    kind: str = Field(default="engage", pattern="^(engage|post|other)$")
    platform: str | None = Field(default=None, pattern="^(" + "|".join(PLATFORMS) + ")$")
    quantity: int = Field(default=1, ge=1, le=500)
    days: str = Field(default="0123456", pattern="^[0-6]{1,7}$")
    page_ids: list[int] = Field(default_factory=list, max_length=100)
    assignee_ids: list[int] = Field(default_factory=list, max_length=200)
    is_active: bool = True


class LogIn(BaseModel):
    routine_id: int
    day: date
    count: int = Field(ge=0, le=1000)
    links: list[str] = Field(default_factory=list, max_length=50)
    note: str | None = Field(default=None, max_length=1000)


class GoalIn(BaseModel):
    title: str = Field(min_length=3, max_length=200)
    metric: str = Field(pattern="^(" + "|".join(METRICS) + ")$")
    platform: str | None = Field(default=None, pattern="^(" + "|".join(PLATFORMS) + ")$")
    target: int = Field(ge=1, le=10_000_000)
    period: str = Field(default="month", pattern="^(week|month)$")
    user_id: int | None = None
    is_active: bool = True


class GoalProgressIn(BaseModel):
    value: int = Field(ge=0, le=10_000_000)


# ------------------------------------------------------------------ helpers
def _today() -> date:
    return utcnow().date()


def _writable_day(d: date) -> date:
    """People may log today (in any time zone) and catch up on the two days before."""
    t = _today()
    if not (t - timedelta(days=3) <= d <= t + timedelta(days=1)):
        raise HTTPException(400, "You can only update today's tasks or the last couple of days.")
    return d


def _member_ids(ctx: CompanyContext) -> set[int]:
    return set(ctx.db.scalars(select(Membership.user_id).where(Membership.company_id == ctx.company_id, Membership.is_active.is_(True))))


def _due(r: Routine, uid: int, d: date) -> bool:
    return r.is_active and str(d.weekday()) in r.days and r.created_at.date() <= d and any(u.id == uid for u in r.assignees)


def _routines(ctx: CompanyContext, active_only: bool = True) -> list[Routine]:
    stmt = select(Routine).where(Routine.company_id == ctx.company_id)
    if active_only:
        stmt = stmt.where(Routine.is_active.is_(True))
    return list(ctx.db.scalars(stmt.order_by(Routine.kind, Routine.id)))


def _logs(ctx: CompanyContext, start: date, end: date, user_ids: set[int] | None = None) -> dict[tuple[int, int, date], TaskLog]:
    stmt = select(TaskLog).where(TaskLog.company_id == ctx.company_id, TaskLog.day >= start, TaskLog.day <= end)
    if user_ids is not None:
        stmt = stmt.where(TaskLog.user_id.in_(user_ids))
    return {(lg.routine_id, lg.user_id, lg.day): lg for lg in ctx.db.scalars(stmt)}


def _day_score(routines, logs, uid: int, d: date) -> tuple[int, int]:
    """(tasks done, tasks due) for one person on one day."""
    due = [r for r in routines if _due(r, uid, d)]
    done = sum(1 for r in due if (lg := logs.get((r.id, uid, d))) and lg.count >= r.quantity)
    return done, len(due)


def _streak(routines, logs, uid: int, today: date) -> int:
    """Days in a row with every task done. Today counts once finished; days with nothing due are skipped."""
    streak, d = 0, today
    done, due = _day_score(routines, logs, uid, d)
    if due and done < due:
        d -= timedelta(days=1)  # today isn't over yet
    for _ in range(STREAK_LOOKBACK):
        done, due = _day_score(routines, logs, uid, d)
        if due:
            if done < due:
                break
            streak += 1
        d -= timedelta(days=1)
    return streak


def _window(period: str, d: date) -> tuple[date, date]:
    if period == "week":
        start = d - timedelta(days=d.weekday())
        return start, start + timedelta(days=6)
    start = d.replace(day=1)
    nxt = (start + timedelta(days=32)).replace(day=1)
    return start, nxt - timedelta(days=1)


def _page(p: TargetPage) -> dict:
    return {"id": p.id, "platform": p.platform, "name": p.name, "handle": p.handle, "url": p.url, "followers": p.followers,
            "niche": p.niche, "notes": p.notes, "is_active": p.is_active}


def _routine(r: Routine, pages: dict[int, TargetPage]) -> dict:
    return {"id": r.id, "title": r.title, "description": r.description, "kind": r.kind, "platform": r.platform, "quantity": r.quantity,
            "days": r.days, "is_active": r.is_active, "assignees": [ser.user_brief(u) for u in r.assignees],
            "pages": [_page(pages[i]) for i in (r.page_ids or []) if i in pages]}


def _pages_by_id(ctx: CompanyContext) -> dict[int, TargetPage]:
    return {p.id: p for p in ctx.db.scalars(select(TargetPage).where(TargetPage.company_id == ctx.company_id))}


def _goal(ctx: CompanyContext, g: Goal, routines: list[Routine], d: date) -> dict:
    start, end = _window(g.period, d)
    if g.metric == "custom":
        value = g.manual_value
    elif g.metric in PROSPECT_METRICS:
        # counted from the Prospects page: calls/visits/emails/messages, meetings booked, clients won
        stmt = select(ProspectActivity).where(ProspectActivity.company_id == ctx.company_id,
                                              ProspectActivity.created_at >= datetime.combine(start, datetime.min.time()),
                                              ProspectActivity.created_at < datetime.combine(end + timedelta(days=1), datetime.min.time()))
        if g.user_id:
            stmt = stmt.where(ProspectActivity.user_id == g.user_id)
        acts = list(ctx.db.scalars(stmt))
        if g.metric == "contacts":
            value = sum(1 for a in acts if a.kind in ("call", "visit", "email", "message"))
        else:
            want = "meeting" if g.metric == "meetings" else "won"
            value = len({a.prospect_id for a in acts if a.kind == "stage" and a.stage == want})
    else:
        rmap = {r.id: r for r in _routines(ctx, active_only=False)}
        stmt = select(TaskLog).where(TaskLog.company_id == ctx.company_id, TaskLog.day >= start, TaskLog.day <= end)
        if g.user_id:
            stmt = stmt.where(TaskLog.user_id == g.user_id)
        value = 0
        for lg in ctx.db.scalars(stmt):
            r = rmap.get(lg.routine_id)
            if not r or (g.platform and r.platform != g.platform):
                continue
            if g.metric == "posts" and r.kind == "post":
                value += lg.count
            elif g.metric == "engagements" and r.kind == "engage":
                value += lg.count
            elif g.metric == "tasks" and lg.count >= r.quantity:
                value += 1
    days_total = (end - start).days + 1
    days_left = max(0, (end - d).days)
    expected = round(g.target * min(days_total, (d - start).days + 1) / days_total)
    return {"id": g.id, "title": g.title, "metric": g.metric, "platform": g.platform, "target": g.target, "period": g.period,
            "user": ser.user_brief(g.user) if g.user_id else None, "is_active": g.is_active, "value": value,
            "start": start.isoformat(), "end": end.isoformat(), "days_left": days_left, "expected": expected,
            "pct": round(min(100, value / g.target * 100), 1) if g.target else 0,
            "on_track": value >= expected}


# ------------------------------------------------------------------ big pages
@router.get("/pages")
def list_pages(ctx: CompanyContext = Depends(get_company_context)):
    stmt = select(TargetPage).where(TargetPage.company_id == ctx.company_id)
    if not ctx.can("growth.manage"):
        stmt = stmt.where(TargetPage.is_active.is_(True))
    return [_page(p) for p in ctx.db.scalars(stmt.order_by(TargetPage.followers.desc().nulls_last(), TargetPage.name))]


@router.post("/pages", status_code=201)
def create_page(body: PageIn, ctx: CompanyContext = Depends(require_perm("growth.manage"))):
    p = TargetPage(company_id=ctx.company_id, created_by_id=ctx.user.id, **body.model_dump())
    ctx.db.add(p)
    ctx.db.flush()
    audit.record_ctx(ctx, "growth.page_added", "target_page", p.id, p.name)
    ctx.db.commit()
    return _page(p)


@router.patch("/pages/{page_id}")
def update_page(page_id: int, body: PageIn, ctx: CompanyContext = Depends(require_perm("growth.manage"))):
    p = ctx.get_owned(TargetPage, page_id, "Page")
    for k, v in body.model_dump().items():
        setattr(p, k, v)
    ctx.db.commit()
    return _page(p)


@router.delete("/pages/{page_id}", status_code=204)
def delete_page(page_id: int, ctx: CompanyContext = Depends(require_perm("growth.manage"))):
    p = ctx.get_owned(TargetPage, page_id, "Page")
    audit.record_ctx(ctx, "growth.page_removed", "target_page", p.id, p.name)
    ctx.db.delete(p)
    ctx.db.commit()


# ------------------------------------------------------------------ routines (daily tasks)
def _apply_routine(ctx: CompanyContext, r: Routine, body: RoutineIn):
    members = _member_ids(ctx)
    bad = set(body.assignee_ids) - members
    if bad:
        raise HTTPException(400, "Everyone assigned must be an active member of this workspace.")
    pages = _pages_by_id(ctx)
    for k in ("title", "description", "kind", "platform", "quantity", "is_active"):
        setattr(r, k, getattr(body, k))
    r.days = "".join(sorted(set(body.days)))
    r.page_ids = [i for i in dict.fromkeys(body.page_ids) if i in pages]
    r.assignees = list(ctx.db.scalars(select(User).where(User.id.in_(body.assignee_ids)))) if body.assignee_ids else []


@router.get("/routines")
def list_routines(ctx: CompanyContext = Depends(require_perm("growth.manage"))):
    pages = _pages_by_id(ctx)
    return [_routine(r, pages) for r in _routines(ctx, active_only=False)]


@router.post("/routines", status_code=201)
def create_routine(body: RoutineIn, ctx: CompanyContext = Depends(require_perm("growth.manage"))):
    r = Routine(company_id=ctx.company_id, created_by_id=ctx.user.id)
    _apply_routine(ctx, r, body)
    ctx.db.add(r)
    ctx.db.flush()
    audit.record_ctx(ctx, "growth.task_created", "routine", r.id, r.title)
    ctx.db.commit()
    return _routine(r, _pages_by_id(ctx))


@router.patch("/routines/{routine_id}")
def update_routine(routine_id: int, body: RoutineIn, ctx: CompanyContext = Depends(require_perm("growth.manage"))):
    r = ctx.get_owned(Routine, routine_id, "Daily task")
    _apply_routine(ctx, r, body)
    ctx.db.commit()
    return _routine(r, _pages_by_id(ctx))


@router.delete("/routines/{routine_id}", status_code=204)
def delete_routine(routine_id: int, ctx: CompanyContext = Depends(require_perm("growth.manage"))):
    r = ctx.get_owned(Routine, routine_id, "Daily task")
    audit.record_ctx(ctx, "growth.task_deleted", "routine", r.id, r.title)
    ctx.db.delete(r)
    ctx.db.commit()


# ------------------------------------------------------------------ today (one person)
@router.get("/today")
def today(day: date | None = None, user_id: int | None = None, ctx: CompanyContext = Depends(get_company_context)):
    d = day or _today()
    uid = user_id or ctx.user.id
    if uid != ctx.user.id and not ctx.can("growth.manage"):
        raise HTTPException(403, "You can only see your own tasks.")
    routines = _routines(ctx)
    pages = _pages_by_id(ctx)
    logs = _logs(ctx, d - timedelta(days=STREAK_LOOKBACK), d, {uid})
    tasks = []
    for r in routines:
        if not _due(r, uid, d):
            continue
        lg = logs.get((r.id, uid, d))
        item = _routine(r, pages)
        item.pop("assignees")
        item["log"] = {"count": lg.count if lg else 0, "links": (lg.links or []) if lg else [], "note": lg.note if lg else None}
        item["done"] = bool(lg and lg.count >= r.quantity)
        tasks.append(item)
    week = []
    for i in range(13, -1, -1):
        x = d - timedelta(days=i)
        done, due = _day_score(routines, logs, uid, x)
        week.append({"day": x.isoformat(), "done": done, "due": due})
    goals = ctx.db.scalars(select(Goal).where(Goal.company_id == ctx.company_id, Goal.is_active.is_(True),
                                              (Goal.user_id == uid) | (Goal.user_id.is_(None))).order_by(Goal.user_id.is_(None), Goal.id))
    return {"day": d.isoformat(), "user_id": uid, "tasks": tasks, "streak": _streak(routines, logs, uid, d), "days": week,
            "goals": [_goal(ctx, g, routines, d) for g in goals],
            "follow_ups": [{"id": p.id, "name": p.name, "category": p.category, "area": p.area, "stage": p.stage, "phone": p.phone,
                            "next_follow_up": p.next_follow_up.isoformat()}
                           for p in (ctx.db.scalars(select(Prospect).where(
                               Prospect.company_id == ctx.company_id, Prospect.owner_id == uid, Prospect.next_follow_up <= d,
                               Prospect.stage.in_(("found", "contacted", "meeting", "proposal"))).order_by(Prospect.next_follow_up).limit(20))
                                     if ctx.can("sales.use") else [])],
            "has_any": any(any(u.id == uid for u in r.assignees) for r in routines)}


@router.put("/logs")
def save_log(body: LogIn, ctx: CompanyContext = Depends(get_company_context)):
    d = _writable_day(body.day)
    r = ctx.get_owned(Routine, body.routine_id, "Daily task")
    if not any(u.id == ctx.user.id for u in r.assignees):
        raise HTTPException(403, "This task isn't assigned to you.")
    links = [x.strip()[:500] for x in body.links if x.strip()]
    lg = ctx.db.scalar(select(TaskLog).where(TaskLog.routine_id == r.id, TaskLog.user_id == ctx.user.id, TaskLog.day == d))
    if not lg:
        lg = TaskLog(company_id=ctx.company_id, routine_id=r.id, user_id=ctx.user.id, day=d)
        ctx.db.add(lg)
    lg.count, lg.links, lg.note = body.count, links or None, (body.note or None)
    ctx.db.commit()
    return {"routine_id": r.id, "day": d.isoformat(), "count": lg.count, "links": lg.links or [], "note": lg.note, "done": lg.count >= r.quantity}


# ------------------------------------------------------------------ team view
@router.get("/team")
def team(day: date | None = None, ctx: CompanyContext = Depends(require_perm("growth.manage"))):
    d = day or _today()
    routines = _routines(ctx)
    people: dict[int, User] = {}
    for r in routines:
        for u in r.assignees:
            people[u.id] = u
    logs = _logs(ctx, d - timedelta(days=STREAK_LOOKBACK), d, set(people))
    rows = []
    for uid, u in people.items():
        done, due = _day_score(routines, logs, uid, d)
        units = sum(min(logs[(r.id, uid, d)].count, r.quantity) for r in routines if _due(r, uid, d) and (r.id, uid, d) in logs)
        need = sum(r.quantity for r in routines if _due(r, uid, d))
        days = []
        for i in range(13, -1, -1):
            x = d - timedelta(days=i)
            a, b = _day_score(routines, logs, uid, x)
            days.append({"day": x.isoformat(), "done": a, "due": b})
        scored = [x for x in days if x["due"]]
        rows.append({"user": ser.user_brief(u), "done": done, "due": due, "units": units, "units_needed": need,
                     "streak": _streak(routines, logs, uid, d), "days": days,
                     "consistency": round(sum(1 for x in scored if x["done"] >= x["due"]) / len(scored) * 100) if scored else None})
    rows.sort(key=lambda x: (-(x["done"] / x["due"] if x["due"] else 1), x["user"]["full_name"]))
    total_due = sum(x["due"] for x in rows)
    return {"day": d.isoformat(), "people": rows, "done": sum(x["done"] for x in rows), "due": total_due,
            "complete_people": sum(1 for x in rows if x["due"] and x["done"] >= x["due"])}


# ------------------------------------------------------------------ targets
@router.get("/goals")
def list_goals(day: date | None = None, ctx: CompanyContext = Depends(get_company_context)):
    d = day or _today()
    stmt = select(Goal).where(Goal.company_id == ctx.company_id)
    if not ctx.can("growth.manage"):
        stmt = stmt.where(Goal.is_active.is_(True), (Goal.user_id == ctx.user.id) | (Goal.user_id.is_(None)))
    routines = _routines(ctx)
    return [_goal(ctx, g, routines, d) for g in ctx.db.scalars(stmt.order_by(Goal.is_active.desc(), Goal.user_id.is_(None).desc(), Goal.id))]


def _apply_goal(ctx: CompanyContext, g: Goal, body: GoalIn):
    if body.user_id and body.user_id not in _member_ids(ctx):
        raise HTTPException(400, "That person isn't an active member of this workspace.")
    for k in ("title", "metric", "platform", "target", "period", "user_id", "is_active"):
        setattr(g, k, getattr(body, k))


@router.post("/goals", status_code=201)
def create_goal(body: GoalIn, ctx: CompanyContext = Depends(require_perm("growth.manage"))):
    g = Goal(company_id=ctx.company_id, created_by_id=ctx.user.id)
    _apply_goal(ctx, g, body)
    ctx.db.add(g)
    ctx.db.flush()
    audit.record_ctx(ctx, "growth.target_set", "goal", g.id, f"{g.title}: {g.target} per {g.period}")
    ctx.db.commit()
    ctx.db.refresh(g)
    return _goal(ctx, g, _routines(ctx), _today())


@router.patch("/goals/{goal_id}")
def update_goal(goal_id: int, body: GoalIn, ctx: CompanyContext = Depends(require_perm("growth.manage"))):
    g = ctx.get_owned(Goal, goal_id, "Target")
    _apply_goal(ctx, g, body)
    ctx.db.commit()
    ctx.db.refresh(g)
    return _goal(ctx, g, _routines(ctx), _today())


@router.post("/goals/{goal_id}/progress")
def goal_progress(goal_id: int, body: GoalProgressIn, ctx: CompanyContext = Depends(get_company_context)):
    """Update a custom target (e.g. followers gained). The person it belongs to, or a manager."""
    g = ctx.get_owned(Goal, goal_id, "Target")
    if g.metric != "custom":
        raise HTTPException(400, "This target is counted automatically from daily tasks.")
    if not ctx.can("growth.manage") and g.user_id != ctx.user.id:
        raise HTTPException(403, "Only the person this target belongs to, or a manager, can update it.")
    g.manual_value = body.value
    ctx.db.commit()
    return _goal(ctx, g, _routines(ctx), _today())


@router.delete("/goals/{goal_id}", status_code=204)
def delete_goal(goal_id: int, ctx: CompanyContext = Depends(require_perm("growth.manage"))):
    g = ctx.get_owned(Goal, goal_id, "Target")
    ctx.db.delete(g)
    ctx.db.commit()
