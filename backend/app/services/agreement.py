"""Company work agreement that members must sign before using the workspace.

Company administrators write it (they are exempt), and so is the super
administrator. Editing the title or text bumps the version, so everyone
signs again.
"""
from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import AgreementAcceptance, Company, Membership, Role, User

DEFAULT_TITLE = "Work & confidentiality agreement"
DEFAULT_BODY = """By using this portal you agree to the following:

1. Confidentiality. Client files, footage, briefs, designs, credentials and any other information you receive through this portal are confidential. Do not share, copy, screenshot, publish or reuse them outside your assigned work.

2. Ownership. Work you create for assigned jobs, including drafts and source files, belongs to the company and its clients once delivered.

3. Quality & deadlines. Read each brief carefully, keep your manager informed, and submit work through the portal by the agreed deadline. Tell your manager early if a deadline is at risk.

4. Communication. Keep work communication about jobs inside the portal so feedback and decisions are recorded.

5. Conduct. Treat clients and colleagues with respect. Do not contact clients directly unless your manager asks you to.

6. Breaches. Breaking this agreement can lead to removal from jobs, suspension of portal access, or termination of the working relationship.

Your administrator can update this agreement; you will be asked to sign again when it changes."""


def settings(company: Company) -> dict:
    a = company.agreement or {}
    return {"enabled": bool(a.get("enabled")), "title": a.get("title") or DEFAULT_TITLE, "body": a.get("body") or DEFAULT_BODY,
            "version": int(a.get("version") or 1), "updated_at": a.get("updated_at")}


def exempt(user: User, membership: Membership | None) -> bool:
    return user.is_super_admin or membership is None or membership.role == Role.company_admin


def accepted(db: Session, company: Company, user: User, version: int) -> AgreementAcceptance | None:
    return db.scalar(select(AgreementAcceptance).where(AgreementAcceptance.company_id == company.id,
                                                       AgreementAcceptance.user_id == user.id, AgreementAcceptance.version == version))


def pending_for(db: Session, company: Company, user: User, membership: Membership | None) -> dict | None:
    """The agreement this user still has to sign in this company, or None."""
    s = settings(company)
    if not s["enabled"] or exempt(user, membership) or accepted(db, company, user, s["version"]):
        return None
    return {"title": s["title"], "body": s["body"], "version": s["version"]}
