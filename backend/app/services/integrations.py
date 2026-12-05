"""Keys and settings the super admin enters in Admin → System, stored encrypted in the database.

A value saved in the portal wins over the same setting in backend/.env, so keys can be changed
without editing files or restarting. Secret values are encrypted with a key derived from
SECRET_KEY and are never sent back to the browser, only "saved, ends in …abcd".
"""
from __future__ import annotations

import base64
import hashlib
import logging
import time

from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import SessionLocal
from ..models import AppSetting, utcnow

log = logging.getLogger("portal.integrations")
KEY = "integrations"

# name -> (label, secret?, the .env setting it overrides)
FIELDS = {
    "gemini_api_key": ("Gemini API key", True, "gemini_api_key"),
    "anthropic_api_key": ("Claude API key", True, "anthropic_api_key"),
    "smtp_password": ("Email sending key (Resend / SMTP password)", True, "smtp_password"),
    "outreach_postal_address": ("Business mailing address for sales emails", False, "outreach_postal_address"),
    "public_url": ("Portal's public web address", False, "frontend_url"),
}

_cache: dict = {"at": 0.0, "values": None}
TTL = 15  # seconds; the worker is a separate process, so it re-reads every so often


def _fernet() -> Fernet:
    digest = hashlib.sha256(("integrations:" + get_settings().secret_key).encode()).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def _stored(db: Session) -> dict:
    row = db.get(AppSetting, KEY)
    return dict(row.value) if row and isinstance(row.value, dict) else {}


def _decrypt(name: str, raw: str | None) -> str:
    if not raw:
        return ""
    if not FIELDS[name][1]:
        return raw
    try:
        return _fernet().decrypt(raw.encode()).decode()
    except InvalidToken:
        log.warning("Saved %s can't be read (SECRET_KEY changed?); enter it again in Admin → System.", name)
        return ""


def _load() -> dict:
    now = time.monotonic()
    if _cache["values"] is not None and now - _cache["at"] < TTL:
        return _cache["values"]
    try:
        with SessionLocal() as db:
            stored = _stored(db)
    except Exception:  # table missing during first migration, etc.
        stored = {}
    values = {n: _decrypt(n, stored.get(n)) for n in FIELDS}
    _cache.update(at=now, values=values)
    return values


def clear_cache():
    _cache.update(at=0.0, values=None)


def get(name: str) -> str:
    """The value saved in the portal, else the .env setting."""
    saved = _load().get(name) or ""
    if saved:
        return saved
    return str(getattr(get_settings(), FIELDS[name][2], "") or "")


def public_url() -> str:
    return get("public_url").rstrip("/")


def status(db: Session) -> dict:
    stored = _stored(db)
    out = {}
    for name, (label, secret, env) in FIELDS.items():
        saved = _decrypt(name, stored.get(name))
        env_val = str(getattr(get_settings(), env, "") or "")
        val = saved or env_val
        out[name] = {
            "label": label, "secret": secret, "set": bool(val), "source": "portal" if saved else ("env" if env_val else None),
            "value": None if secret else val,
            "hint": f"…{val[-4:]}" if secret and len(val) >= 8 else None,
        }
    return out


def save(db: Session, values: dict, user_id: int) -> list[str]:
    """Save the given fields ("" clears one). Returns the names that changed."""
    row = db.get(AppSetting, KEY)
    stored = dict(row.value) if row and isinstance(row.value, dict) else {}
    changed = []
    for name, v in values.items():
        if name not in FIELDS or v is None:
            continue
        v = v.strip()
        if not v:
            if stored.pop(name, None) is not None:
                changed.append(name)
            continue
        stored[name] = _fernet().encrypt(v.encode()).decode() if FIELDS[name][1] else v
        changed.append(name)
    if row:
        row.value, row.updated_by_id, row.updated_at = stored, user_id, utcnow()
    else:
        db.add(AppSetting(key=KEY, value=stored, updated_by_id=user_id, updated_at=utcnow()))
    db.flush()
    clear_cache()
    return changed
