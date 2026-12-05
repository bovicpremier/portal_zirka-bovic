"""Explicit output shaping. Keeping this in one place makes it easy to audit
which fields leave the API (e.g. budgets only for authorised users)."""
from __future__ import annotations

from .models import Company, Job, Membership, Project, StoredFile, Submission, User
from .permissions import ROLE_LABELS


def user_brief(u: User | None) -> dict | None:
    if not u:
        return None
    return {"id": u.id, "full_name": u.full_name, "email": u.email, "job_title": u.job_title, "avatar_url": avatar_url(u)}


def avatar_url(u: User) -> str | None:
    return f"/api/avatars/{u.avatar_key.split('/', 1)[1]}" if u.avatar_key else None


def company(c: Company) -> dict:
    return {
        "id": c.id, "slug": c.slug, "name": c.name, "tagline": c.tagline, "logo_url": c.logo_url,
        "primary_color": c.primary_color, "accent_color": c.accent_color, "is_active": c.is_active,
    }


def member(m: Membership) -> dict:
    return {
        "membership_id": m.id,
        "user": {**user_brief(m.user), "phone": m.user.phone, "is_active": m.user.is_active,
                 "last_login_at": m.user.last_login_at, "totp_enabled": m.user.totp_enabled},
        "role": m.role.value,
        "role_label": ROLE_LABELS[m.role],
        "department": {"id": m.department.id, "name": m.department.name} if m.department else None,
        "is_active": m.is_active,
        "features": m.features or [],
        "joined_at": m.created_at,
    }


def file(f: StoredFile) -> dict:
    return {
        "id": f.id, "filename": f.filename, "content_type": f.content_type, "size_bytes": f.size_bytes,
        "purpose": f.purpose, "created_at": f.created_at, "uploaded_by_id": f.uploaded_by_id,
    }


def submission(s: Submission) -> dict:
    return {
        "id": s.id, "job_id": s.job_id, "version": s.version, "stage": s.stage.value, "description": s.description,
        "links": s.links or [], "status": s.status.value, "review_note": s.review_note, "rating": s.rating,
        "submitted_by": user_brief(s.submitted_by), "reviewed_by": user_brief(s.reviewed_by),
        "reviewed_at": s.reviewed_at, "created_at": s.created_at, "files": [file(f) for f in s.files],
    }


def job(j: Job, *, detail: bool = False) -> dict:
    out = {
        "id": j.id, "reference": j.reference, "title": j.title, "job_type": j.job_type.value,
        "priority": j.priority.value, "status": j.status.value, "deadline": j.deadline, "start_date": j.start_date,
        "estimated_hours": j.estimated_hours, "created_at": j.created_at, "updated_at": j.updated_at,
        "project": {"id": j.project.id, "name": j.project.name} if j.project else None,
        "client": {"id": j.client.id, "name": j.client.name} if j.client else None,
        "department": {"id": j.department.id, "name": j.department.name} if j.department else None,
        "manager": user_brief(j.manager),
        "assignees": [{**user_brief(a.user), "acknowledged_at": a.acknowledged_at} for a in j.assignments],
        "requires_publish_authorization": j.requires_publish_authorization,
        "publish_authorized_at": j.publish_authorized_at,
    }
    if detail:
        out.update({
            "description": j.description, "deliverables": j.deliverables,
            "special_instructions": j.special_instructions, "platforms": j.platforms or [],
            "acknowledged_at": j.acknowledged_at, "started_at": j.started_at, "approved_at": j.approved_at,
            "completed_at": j.completed_at, "published_url": j.published_url,
            "publish_authorized_by_id": j.publish_authorized_by_id,
        })
    return out


def project(p: Project, *, show_budget: bool, progress: dict | None = None) -> dict:
    out = {
        "id": p.id, "name": p.name, "description": p.description, "status": p.status.value,
        "start_date": p.start_date, "end_date": p.end_date, "created_at": p.created_at,
        "client": {"id": p.client.id, "name": p.client.name} if p.client else None,
        "department_id": p.department_id,
        "manager": user_brief(p.manager),
        "members": [user_brief(m.user) for m in p.members],
        "milestones": [{"id": m.id, "title": m.title, "due_date": m.due_date, "completed_at": m.completed_at} for m in p.milestones],
        "progress": progress or {},
    }
    if show_budget:
        out["budget"] = float(p.budget) if p.budget is not None else None
        out["currency"] = p.currency
    return out
