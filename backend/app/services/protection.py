"""Portal protection: per-company toggles the super administrator controls.

Browsers cannot stop an operating-system screenshot, so the client-side
measures (blur on focus loss, PrintScreen interception, no copy / print) are
deterrents; the watermark makes any capture that does happen traceable, and
``block_downloads`` is enforced on the server.
"""
from __future__ import annotations

from ..models import Company, Membership, User
from ..permissions import MANAGEMENT_ROLES

DEFAULTS: dict = {
    "anti_screenshot": False,      # hide content when the window loses focus / PrintScreen is pressed
    "watermark": False,            # tile the viewer's name, email and time over the portal
    "disable_copy": False,         # no text selection, copy, cut or right-click menu
    "disable_print": False,        # printing renders a blank page
    "block_devtools": False,       # intercept F12 / Ctrl+Shift+I / Ctrl+U / Ctrl+S
    "block_downloads": False,      # staff may preview files in the browser but not download them (server-enforced)
    "idle_timeout_minutes": 0,     # sign out after this many idle minutes; 0 = off
    "apply_to_managers": False,    # also restrict managers and company admins (never the super admin)
}


def settings_for(company: Company) -> dict:
    return {**DEFAULTS, **{k: v for k, v in (company.protection or {}).items() if k in DEFAULTS}}


def is_enabled(settings: dict) -> bool:
    return any(v for k, v in settings.items() if k != "apply_to_managers")


def applies_to(user: User, membership: Membership | None, settings: dict) -> bool:
    if user.is_super_admin or membership is None:
        return False
    if membership.role in MANAGEMENT_ROLES:
        return bool(settings["apply_to_managers"])
    return True


def effective(user: User, membership: Membership | None, company: Company) -> dict | None:
    """The protection settings that bind this user in this company, or None."""
    s = settings_for(company)
    if not is_enabled(s) or not applies_to(user, membership, s):
        return None
    return s


def downloads_blocked(user: User, membership: Membership | None, company: Company) -> bool:
    s = effective(user, membership, company)
    return bool(s and s["block_downloads"])
