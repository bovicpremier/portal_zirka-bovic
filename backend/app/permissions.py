"""Role-based access control.

Permissions are granted per *company membership*. The super administrator
implicitly holds every permission in every company.
"""
from .models import Role

ALL_PERMISSIONS = {
    "company.settings",        # branding, email templates, performance weights
    "users.view",
    "users.manage",            # invite, change roles, deactivate
    "departments.manage",
    "clients.view",
    "clients.manage",
    "projects.view_all",
    "projects.manage",
    "projects.budget",         # see / edit budgets
    "jobs.view_all",
    "jobs.create",
    "jobs.assign",
    "jobs.review",             # approve / reject / request revisions
    "jobs.publish",            # publishing authorization
    "jobs.work",               # acknowledge, start, submit on own jobs
    "performance.view_all",
    "performance.review",
    "reports.view",
    "reports.export",
    "announcements.create",
    "growth.manage",           # big pages, daily tasks and targets
    "audit.view",
    # sales features: only people the super admin (portal owner) switches them on for
    "sales.use",               # Prospects page: pipeline, calls, notes, proposals
    "sales.ai",                # AI helper: find businesses, write outreach, website mockups
    "sales.email",             # send sales emails from the portal
    "sales.report",            # receive the weekly sales report
}

# What the super admin can switch on for each person (Admin → Sales access).
GRANTABLE = {
    "sales.use": "Prospects",
    "sales.ai": "AI helper",
    "sales.email": "Send emails",
    "sales.report": "Weekly report",
}

_STAFF = {"jobs.work", "clients.view"}
_MANAGER = _STAFF | {
    "users.view",
    "clients.manage",
    "projects.view_all",
    "projects.manage",
    "jobs.view_all",
    "jobs.create",
    "jobs.assign",
    "jobs.review",
    "jobs.publish",
    "performance.view_all",
    "performance.review",
    "reports.view",
    "reports.export",
    "announcements.create",
    "growth.manage",
}

ROLE_PERMISSIONS: dict[Role, set[str]] = {
    Role.company_admin: set(ALL_PERMISSIONS) - set(GRANTABLE),  # sales features are granted per person
    Role.manager: _MANAGER,
    Role.social_media_manager: set(_STAFF),
    Role.video_editor: set(_STAFF),
    Role.virtual_assistant: set(_STAFF),
    Role.web_developer: set(_STAFF),
}

ROLE_LABELS = {
    Role.company_admin: "Company Administrator",
    Role.manager: "Manager",
    Role.social_media_manager: "Social Media Manager",
    Role.video_editor: "Video Editor",
    Role.virtual_assistant: "Virtual Assistant",
    Role.web_developer: "Web Developer",
}

STAFF_ROLES = {Role.social_media_manager, Role.video_editor, Role.virtual_assistant, Role.web_developer}
MANAGEMENT_ROLES = {Role.company_admin, Role.manager}


def clean_features(features) -> list[str]:
    """Only grantable features; the AI helper and email sending need the Prospects page itself."""
    out = {f for f in (features or []) if f in GRANTABLE}
    if out & {"sales.ai", "sales.email"}:
        out.add("sales.use")
    return sorted(out)


def permissions_for(role: Role | None, is_super_admin: bool = False, features=None) -> set[str]:
    if is_super_admin:
        return set(ALL_PERMISSIONS)
    if role is None:
        return set()
    return set(ROLE_PERMISSIONS.get(role, set())) | set(clean_features(features))
