"""Sales tools around Prospects: the morning email queue, won prospects becoming clients,
service packages and proposals (PDF), and the weekly sales report.
"""
from __future__ import annotations

import io
import logging
from datetime import date, datetime, timedelta
from html import escape

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..models import (
    AppSetting, Client, Company, EmailOutbox, Job, JobStatusChange, JobType, Membership, OutreachDraft, Project,
    ProjectStatus, Prospect, ProspectActivity, User, utcnow,
)
from ..permissions import MANAGEMENT_ROLES, permissions_for
from . import ai, audit, integrations
from .notify import notify

log = logging.getLogger("portal.sales")
OPEN_STAGES = ("found", "contacted", "meeting", "proposal")
CONTACT_KINDS = ("call", "visit", "email", "message")
NEED_TEXT = {"website": "no website", "social": "no social media", "hiring": "hiring a social media / account manager"}


# ------------------------------------------------------------------ facts for the AI
def facts(p: Prospect) -> dict:
    return {k: v for k, v in {
        "name": p.name, "category": p.category, "area": p.area, "address": p.address, "phone": p.phone,
        "contact_name": p.contact_name, "need": NEED_TEXT.get(p.need or ""), "has_website": p.has_website,
        "website": p.website, "has_instagram_or_facebook": p.has_social, "google_rating": p.rating,
        "review_count": p.reviews, "stage": p.stage, "our_notes": p.notes,
    }.items() if v not in (None, "")}


def history(db: Session, p: Prospect, limit: int = 6) -> list[str]:
    acts = db.scalars(select(ProspectActivity).where(ProspectActivity.prospect_id == p.id)
                      .order_by(ProspectActivity.created_at.desc()).limit(limit))
    return [f"{a.created_at:%b %d}: {a.kind}{' to ' + a.stage if a.stage else ''}{': ' + a.note if a.note else ''}" for a in acts]


# ------------------------------------------------------------------ morning email queue
def is_ready(p: Prospect, today: date) -> bool:
    """Has an email address, may be emailed, and is new (never contacted) or due a follow-up today."""
    if not p.email or p.email_opt_out or p.stage not in OPEN_STAGES:
        return False
    if p.next_follow_up:
        return p.next_follow_up <= today
    return p.last_contacted_at is None


def ready_query(company_id: int, today: date):
    return select(Prospect).where(
        Prospect.company_id == company_id, Prospect.email.is_not(None), Prospect.email != "", Prospect.email_opt_out.is_(False),
        Prospect.stage.in_(OPEN_STAGES),
        (Prospect.next_follow_up <= today) | (Prospect.next_follow_up.is_(None) & Prospect.last_contacted_at.is_(None)),
    ).order_by(Prospect.next_follow_up.is_(None), Prospect.next_follow_up, Prospect.created_at)


def write_draft(db: Session, p: Prospect, company: Company) -> OutreachDraft:
    """Ask the AI for the next email to this prospect and keep it as a draft (replacing any older one)."""
    sender = p.owner.full_name if p.owner_id and p.owner else f"the {company.name} team"
    first = p.last_contacted_at is None
    out = ai.draft_outreach(company.name, sender, facts(p), history(db, p), "email")
    subject = (out.get("subject") or "").strip() or (f"A quick idea for {p.name}" if first else f"Following up, {p.name}")
    d = db.scalar(select(OutreachDraft).where(OutreachDraft.prospect_id == p.id))
    if not d:
        d = OutreachDraft(company_id=company.id, prospect_id=p.id)
        db.add(d)
    d.kind, d.subject, d.body = ("first" if first else "follow_up"), subject[:200], out.get("message") or ""
    d.written_by, d.created_at = ai.names()["write"], utcnow()
    db.flush()
    return d


def run_morning_drafts(db: Session, limit: int | None = None) -> int:
    """Worker: early each morning, write drafts for prospects due an email. A few per pass, capped per day."""
    st = get_settings()
    now = utcnow()
    if not ai.enabled() or now.hour < st.drafts_start_hour_utc:
        return 0
    limit = limit or 3
    today = now.date()
    day_start = datetime.combine(today, datetime.min.time())
    # old drafts go stale: the prospect may have moved on
    for old in db.scalars(select(OutreachDraft).where(OutreachDraft.created_at < now - timedelta(days=3))):
        db.delete(old)
    written = 0
    for company in db.scalars(select(Company).where(Company.is_active.is_(True))):
        made_today = db.scalar(select(func.count()).where(OutreachDraft.company_id == company.id, OutreachDraft.created_at >= day_start)) or 0
        room = st.outreach_drafts_per_day - made_today
        if room <= 0:
            continue
        have = set(db.scalars(select(OutreachDraft.prospect_id).where(OutreachDraft.company_id == company.id)))
        for p in db.scalars(ready_query(company.id, today).limit(200)):
            if written >= limit or room <= 0:
                break
            if p.id in have:
                continue
            try:
                write_draft(db, p, company)
                db.commit()
                written += 1
                room -= 1
            except ai.AIError as e:
                db.rollback()
                log.warning("Morning draft for prospect %s failed: %s", p.id, e)
                return written  # the AI is unavailable; try again next pass
        if written >= limit:
            break
    db.commit()
    return written


# ------------------------------------------------------------------ won: client + launch project
STARTER_JOBS = {
    "website": ("Build their website", JobType.web_development, "One-page or small website, mobile-friendly, with contact details and services."),
    "google": ("Set up their Google Business Profile", JobType.general, "Claim or create the profile, add hours, photos, services, and ask happy customers for reviews."),
    "social": ("Set up Instagram and Facebook", JobType.social_media, "Create or tidy the accounts, profile photo, bio, first posts."),
    "ads": ("Launch a 30-day local ad campaign", JobType.social_media, "Google and/or Facebook/Instagram ads to their area. Agree the budget with the client first."),
    "content": ("Monthly content and page management", JobType.social_media, "Plan and post regularly, answer messages, report monthly."),
}


def managers(db: Session, company_id: int) -> list[User]:
    rows = db.scalars(select(Membership).where(Membership.company_id == company_id, Membership.is_active.is_(True),
                                               Membership.role.in_(list(MANAGEMENT_ROLES))))
    return [m.user for m in rows if m.user.is_active]


def tell_managers_won(db: Session, company: Company, p: Prospect, by: User):
    if p.project_id:
        return
    people = [u for u in managers(db, company.id) if u.id != by.id]
    if people:
        notify(db, company=company, recipients=people, event="prospect_won", title=f"{p.name} is a new client!",
               body=f"{by.full_name} won them. Set them up as a client and launch project.", link=f"/c/{company.id}/prospects?open={p.id}")


def convert(db: Session, company: Company, p: Prospect, user: User, jobs: list[str], due_days: int = 14) -> Project:
    """Make the client, a launch project and starter jobs for a won prospect."""
    from .workflow import next_reference

    if p.client_id is None:
        c = Client(company_id=company.id, name=p.name[:150], contact_name=p.contact_name, email=p.email, phone=p.phone,
                   website=p.website, notes=f"Won from Prospects. {p.notes or ''}".strip())
        db.add(c)
        db.flush()
        p.client_id = c.id
    proj = Project(company_id=company.id, client_id=p.client_id, name=f"{p.name}: launch"[:200], status=ProjectStatus.planning,
                   description=f"Getting {p.name} online. Monthly value: ${p.value or 0:,.0f}.",
                   start_date=utcnow().date(), end_date=utcnow().date() + timedelta(days=30), manager_id=user.id, created_by_id=user.id)
    db.add(proj)
    db.flush()
    deadline = datetime.combine(utcnow().date() + timedelta(days=due_days), datetime.min.time()).replace(hour=17)
    for key in jobs:
        if key not in STARTER_JOBS:
            continue
        title, jtype, desc = STARTER_JOBS[key]
        j = Job(company_id=company.id, reference=next_reference(db, company.id, company.slug), project_id=proj.id, client_id=p.client_id,
                title=title, description=f"{desc}\n\nClient: {p.name}" + (f", {p.phone}" if p.phone else ""), job_type=jtype,
                deadline=deadline, manager_id=user.id, created_by_id=user.id)
        db.add(j)
        db.flush()
        db.add(JobStatusChange(job_id=j.id, from_status=None, to_status="new", actor_id=user.id, note="Created from a won prospect"))
    p.project_id = proj.id
    if p.stage != "won":
        p.stage = "won"
        p.next_follow_up = None
        db.add(ProspectActivity(company_id=company.id, prospect_id=p.id, user_id=user.id, kind="stage", stage="won"))
    db.add(ProspectActivity(company_id=company.id, prospect_id=p.id, user_id=user.id, kind="note",
                            note=f"Set up as a client with a launch project ({len(jobs)} job{'s' if len(jobs) != 1 else ''})."))
    db.flush()
    return proj


# ------------------------------------------------------------------ packages and proposals
DEFAULT_PACKAGES = [
    {"name": "Get found online", "price": None, "period": "one-time",
     "items": ["Google Business Profile set up and verified", "Instagram and Facebook pages set up", "Listing on Yelp, Bing and Apple Maps"]},
    {"name": "Website", "price": None, "period": "one-time",
     "items": ["Mobile-friendly website (up to 5 pages)", "Contact form and click-to-call", "Basic search engine setup", "Domain and hosting set up"]},
    {"name": "Social media management", "price": None, "period": "month",
     "items": ["12 posts a month on Instagram and Facebook", "Replying to comments and messages", "Monthly report"]},
    {"name": "Local ad campaigns", "price": None, "period": "month",
     "items": ["Google and Facebook/Instagram ads to your area", "Ad design and copy", "Weekly tuning and monthly report", "Ad spend paid separately"]},
]


def _pkg_key(company_id: int) -> str:
    return f"sales_packages:{company_id}"


def get_packages(db: Session, company_id: int) -> list[dict]:
    row = db.get(AppSetting, _pkg_key(company_id))
    return list(row.value.get("packages", [])) if row and isinstance(row.value, dict) else [dict(x) for x in DEFAULT_PACKAGES]


def save_packages(db: Session, company_id: int, packages: list[dict], user_id: int):
    row = db.get(AppSetting, _pkg_key(company_id))
    if row:
        row.value, row.updated_by_id, row.updated_at = {"packages": packages}, user_id, utcnow()
    else:
        db.add(AppSetting(key=_pkg_key(company_id), value={"packages": packages}, updated_by_id=user_id, updated_at=utcnow()))
    db.flush()


def _money(v) -> str:
    return f"${float(v):,.0f}" if v not in (None, "") else "Ask us"


def proposal_pdf(company: Company, p: Prospect, packages: list[dict], sender: User, note: str | None, valid_days: int) -> bytes:
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import LETTER
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.units import inch
    from reportlab.platypus import KeepTogether, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    brand = colors.HexColor(company.primary_color or "#1F3A5F")
    accent = colors.HexColor(company.accent_color or "#E8A33D")
    ink, soft = colors.HexColor("#1F2328"), colors.HexColor("#5B6470")
    base = ParagraphStyle("b", fontName="Helvetica", fontSize=10.5, leading=15, textColor=ink)
    small = ParagraphStyle("s", parent=base, fontSize=9, leading=13, textColor=soft)
    h1 = ParagraphStyle("h1", parent=base, fontName="Helvetica-Bold", fontSize=22, leading=27, textColor=brand)
    h2 = ParagraphStyle("h2", parent=base, fontName="Helvetica-Bold", fontSize=13, leading=17, textColor=brand, spaceBefore=6)
    item = ParagraphStyle("i", parent=base, fontSize=10, leading=14, leftIndent=10, textColor=ink)

    today = utcnow().date()
    gaps = [x for x in ((not p.has_website) and "no website yet", (not p.has_social) and "no Instagram or Facebook page") if x]
    if p.need == "hiring":
        why = (f"You're looking to hire someone for your social media and marketing. Instead of recruiting, training and paying a "
               f"full-time salary, our whole team at {company.name} can take it on for a monthly fee, starting this week.")
    elif gaps:
        why = (f"Right now {p.name} has {' and '.join(gaps)}, so customers searching online are finding other businesses first. "
               "Here is how we would fix that.")
    else:
        why = f"Here is how {company.name} can help {p.name} reach more customers online."
    if p.rating and p.reviews:
        why += f" With {p.rating} stars from {p.reviews} reviews, your customers already love you: let's make sure new ones can find you."

    story = [Paragraph(escape(company.name), ParagraphStyle("brand", parent=base, fontName="Helvetica-Bold", fontSize=11, textColor=accent)),
             Spacer(1, 4), Paragraph(f"Proposal for {escape(p.name)}", h1), Spacer(1, 2),
             Paragraph(f"{today:%B} {today.day}, {today.year} · Valid for {valid_days} days" + (f" · {escape(p.area)}" if p.area else ""), small),
             Spacer(1, 14), Paragraph(escape(why), base)]
    if note:
        story += [Spacer(1, 8), Paragraph(escape(note).replace("\n", "<br/>"), base)]
    story += [Spacer(1, 12), Paragraph("What we'll do", h2), Spacer(1, 4)]

    one_time = monthly = 0.0
    priced = True
    for pk in packages:
        price = pk.get("price")
        if price in (None, ""):
            priced = False
        elif pk.get("period") == "month":
            monthly += float(price)
        else:
            one_time += float(price)
        head = Table([[Paragraph(f"<b>{escape(pk.get('name') or '')}</b>", base),
                       Paragraph(f"<b>{_money(price)}</b>" + (" / month" if pk.get("period") == "month" and price not in (None, '') else ""),
                                 ParagraphStyle("r", parent=base, alignment=2))]], colWidths=[4.6 * inch, 2.1 * inch])
        head.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#F3F5F8")), ("LEFTPADDING", (0, 0), (-1, -1), 10),
                                  ("RIGHTPADDING", (0, 0), (-1, -1), 10), ("TOPPADDING", (0, 0), (-1, -1), 7), ("BOTTOMPADDING", (0, 0), (-1, -1), 7)]))
        block = [head] + [Paragraph(f"• {escape(i)}", item) for i in pk.get("items") or []] + [Spacer(1, 10)]
        story.append(KeepTogether(block))

    rows = []
    if one_time:
        rows.append(["One-time setup", _money(one_time)])
    if monthly:
        rows.append(["Monthly", _money(monthly) + " / month"])
    if rows:
        t = Table(rows, colWidths=[4.6 * inch, 2.1 * inch])
        t.setStyle(TableStyle([("FONT", (0, 0), (-1, -1), "Helvetica-Bold", 11), ("TEXTCOLOR", (0, 0), (-1, -1), brand),
                               ("ALIGN", (1, 0), (1, -1), "RIGHT"), ("LINEABOVE", (0, 0), (-1, 0), 1, brand),
                               ("TOPPADDING", (0, 0), (-1, -1), 6), ("LEFTPADDING", (0, 0), (-1, -1), 10), ("RIGHTPADDING", (0, 0), (-1, -1), 10)]))
        story += [t]
    if not priced:
        story += [Spacer(1, 6), Paragraph("Prices marked “Ask us” depend on your needs; we'll confirm them with you.", small)]
    story += [Spacer(1, 16), Paragraph("Next steps", h2),
              Paragraph("1. Reply or call to say which parts you'd like.<br/>2. We send a simple agreement and the first invoice.<br/>"
                        "3. We start within a few days and keep you updated every week.", base),
              Spacer(1, 18), Paragraph(f"{escape(sender.full_name)}<br/>{escape(company.name)}"
                                       + (f"<br/>{escape(sender.email)}" if sender.email else ""), base)]
    address = integrations.get("outreach_postal_address").strip()

    def footer(canvas, doc):
        canvas.saveState()
        canvas.setFillColor(brand)
        canvas.rect(0, LETTER[1] - 6, LETTER[0], 6, stroke=0, fill=1)
        canvas.setFont("Helvetica", 8)
        canvas.setFillColor(soft)
        canvas.drawString(0.8 * inch, 0.5 * inch, f"{company.name}" + (f" · {address}" if address else ""))
        canvas.drawRightString(LETTER[0] - 0.8 * inch, 0.5 * inch, f"Page {doc.page}")
        canvas.restoreState()

    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=LETTER, leftMargin=0.8 * inch, rightMargin=0.8 * inch, topMargin=0.8 * inch,
                            bottomMargin=0.8 * inch, title=f"Proposal for {p.name}", author=company.name)
    doc.build(story, onFirstPage=footer, onLaterPages=footer)
    return buf.getvalue()


# ------------------------------------------------------------------ weekly sales report
def report_data(db: Session, company: Company, start: date) -> dict:
    """Numbers for the week starting on `start` (a Monday)."""
    a, b = datetime.combine(start, datetime.min.time()), datetime.combine(start + timedelta(days=7), datetime.min.time())
    acts = list(db.execute(select(ProspectActivity.kind, ProspectActivity.stage, ProspectActivity.user_id, ProspectActivity.note)
                           .where(ProspectActivity.company_id == company.id, ProspectActivity.created_at >= a, ProspectActivity.created_at < b)).all())
    new = db.scalar(select(func.count()).where(Prospect.company_id == company.id, Prospect.created_at >= a, Prospect.created_at < b)) or 0
    won = list(db.scalars(select(Prospect).join(ProspectActivity, ProspectActivity.prospect_id == Prospect.id).where(
        ProspectActivity.company_id == company.id, ProspectActivity.kind == "stage", ProspectActivity.stage == "won",
        ProspectActivity.created_at >= a, ProspectActivity.created_at < b)).unique())
    people: dict[int, dict] = {}
    for kind, stage, uid, note in acts:
        if uid is None:
            continue
        r = people.setdefault(uid, {"contacts": 0, "emails": 0, "meetings": 0, "won": 0})
        if kind in CONTACT_KINDS:
            r["contacts"] += 1
        if kind == "email" and (note or "").startswith("Sent from the portal"):
            r["emails"] += 1
        if kind == "stage" and stage == "meeting":
            r["meetings"] += 1
        if kind == "stage" and stage == "won":
            r["won"] += 1
    names = {u.id: u.full_name for u in db.scalars(select(User).where(User.id.in_(list(people) or [0])))}
    team = sorted(({"name": names.get(uid, "Someone"), **r} for uid, r in people.items()), key=lambda r: (-r["contacts"], r["name"]))
    pipeline = dict(db.execute(select(Prospect.stage, func.count()).where(Prospect.company_id == company.id).group_by(Prospect.stage)).all())
    return {
        "start": start, "end": start + timedelta(days=6), "new": new,
        "contacts": sum(1 for k, *_ in acts if k in CONTACT_KINDS),
        "emails": sum(1 for k, _, _, n in acts if k == "email" and (n or "").startswith("Sent from the portal")),
        "meetings": sum(1 for k, s, *_ in acts if k == "stage" and s == "meeting"),
        "proposals": sum(1 for k, s, *_ in acts if k == "stage" and s == "proposal"),
        "won": [{"name": p.name, "value": p.value} for p in won], "won_value": sum(p.value or 0 for p in won),
        "team": team, "pipeline": {s: pipeline.get(s, 0) for s in ("found", "contacted", "meeting", "proposal", "won", "lost")},
        "opted_out": db.scalar(select(func.count()).where(Prospect.company_id == company.id, Prospect.opted_out_at >= a, Prospect.opted_out_at < b)) or 0,
    }


def report_html(company: Company, d: dict) -> tuple[str, str]:
    brand = company.primary_color or "#1F3A5F"
    span = f"{d['start']:%b} {d['start'].day} to {d['end']:%b} {d['end'].day}"
    subject = f"{company.name} sales: week of {span}"
    tiles = [("New prospects", d["new"]), ("Contacts made", d["contacts"]), ("Emails sent", d["emails"]),
             ("Meetings booked", d["meetings"]), ("Proposals", d["proposals"]), ("Clients won", len(d["won"]))]
    cell = ('<td style="width:33%;padding:6px"><div style="background:#f5f6f8;border-radius:10px;padding:12px 14px">'
            '<div style="font-size:22px;font-weight:700;color:{c}">{v}</div><div style="font-size:12px;color:#5b6470">{l}</div></div></td>')
    grid = "".join("<tr>" + "".join(cell.format(c=brand, v=v, l=escape(l)) for l, v in tiles[i:i + 3]) + "</tr>" for i in (0, 3))
    won = "".join(f"<li>{escape(w['name'])}" + (f" (${w['value']:,.0f}/month)" if w["value"] else "") + "</li>" for w in d["won"])
    team = "".join(f'<tr><td style="padding:6px 8px;border-top:1px solid #eee">{escape(r["name"])}</td>'
                   f'<td style="padding:6px 8px;border-top:1px solid #eee;text-align:right">{r["contacts"]}</td>'
                   f'<td style="padding:6px 8px;border-top:1px solid #eee;text-align:right">{r["emails"]}</td>'
                   f'<td style="padding:6px 8px;border-top:1px solid #eee;text-align:right">{r["meetings"]}</td>'
                   f'<td style="padding:6px 8px;border-top:1px solid #eee;text-align:right">{r["won"]}</td></tr>' for r in d["team"])
    pipe = " · ".join(f"{k.title()} {v}" for k, v in d["pipeline"].items())
    link = f"{integrations.public_url()}/c/{company.id}/prospects"
    html = (
        f'<div style="font-family:Arial,Helvetica,sans-serif;color:#1f2328;max-width:620px">'
        f'<div style="height:5px;background:{brand};border-radius:3px"></div>'
        f'<h2 style="margin:18px 0 2px;color:{brand}">Weekly sales report</h2>'
        f'<div style="color:#5b6470;font-size:13px">{escape(company.name)} · {span}</div>'
        f'<table style="width:100%;border-collapse:collapse;margin:14px -6px">{grid}</table>'
        + (f'<h3 style="margin:16px 0 6px">New clients</h3><ul style="margin:0;padding-left:20px">{won}</ul>'
           + (f'<p style="margin:6px 0 0;color:#5b6470;font-size:13px">${d["won_value"]:,.0f}/month in new business.</p>' if d["won_value"] else "")
           if d["won"] else "")
        + ('<h3 style="margin:18px 0 6px">Team</h3><table style="width:100%;border-collapse:collapse;font-size:13px">'
           '<tr style="color:#5b6470"><td style="padding:6px 8px">Person</td><td style="padding:6px 8px;text-align:right">Contacts</td>'
           '<td style="padding:6px 8px;text-align:right">Emails</td><td style="padding:6px 8px;text-align:right">Meetings</td>'
           f'<td style="padding:6px 8px;text-align:right">Won</td></tr>{team}</table>' if d["team"] else
           '<p style="color:#5b6470">No calls, visits or emails were logged this week.</p>')
        + f'<p style="margin:18px 0 4px;font-size:13px;color:#5b6470">Pipeline now: {pipe}</p>'
        + (f'<p style="margin:0;font-size:13px;color:#5b6470">{d["opted_out"]} business(es) unsubscribed from emails.</p>' if d["opted_out"] else "")
        + f'<p style="margin:18px 0"><a href="{escape(link)}" style="background:{brand};color:#fff;padding:10px 16px;border-radius:8px;'
          'text-decoration:none;font-weight:600">Open Prospects</a></p></div>'
    )
    return subject, html


def report_recipients(db: Session, company_id: int) -> list[User]:
    out = []
    for m in db.scalars(select(Membership).where(Membership.company_id == company_id, Membership.is_active.is_(True))):
        if m.user.is_active and "sales.report" in permissions_for(m.role, False, m.features):
            out.append(m.user)
    return out


def send_report(db: Session, company: Company, start: date, to: list[User]) -> int:
    subject, html = report_html(company, report_data(db, company, start))
    for u in to:
        db.add(EmailOutbox(company_id=company.id, to_email=u.email, subject=subject, html=html))
    return len(to)


def run_weekly_reports(db: Session) -> int:
    """Worker: on Monday (after the configured hour, UTC), email last week's report once per company."""
    now = utcnow()
    if now.weekday() != 0 or now.hour < get_settings().weekly_report_hour_utc:
        return 0
    last_monday = now.date() - timedelta(days=7)
    sent = 0
    for company in db.scalars(select(Company).where(Company.is_active.is_(True))):
        key = f"sales_report:{company.id}"
        row = db.get(AppSetting, key)
        if row and row.value.get("week") == last_monday.isoformat():
            continue
        if not db.scalar(select(func.count()).where(Prospect.company_id == company.id)):
            continue  # not using Prospects
        sent += send_report(db, company, last_monday, report_recipients(db, company.id))
        if row:
            row.value, row.updated_at = {"week": last_monday.isoformat()}, now
        else:
            db.add(AppSetting(key=key, value={"week": last_monday.isoformat()}, updated_at=now))
        audit.record(db, "prospect.weekly_report", actor_id=None, company_id=company.id, entity_type="company", entity_id=company.id,
                     summary=f"Weekly sales report for {last_monday:%b %d} sent")
        db.commit()
    return sent
