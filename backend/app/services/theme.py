"""Seasonal theme, controlled only by the super administrator.

mode: "off" (default, until the admin switches it on), "on", or "auto" (on 1 Dec – 6 Jan)."""
from __future__ import annotations

from datetime import date

from sqlalchemy.orm import Session

from ..models import AppSetting

KEY = "seasonal_theme"
MODES = ("auto", "on", "off")


def get_mode(db: Session) -> str:
    row = db.get(AppSetting, KEY)
    mode = (row.value or {}).get("mode") if row else None
    return mode if mode in MODES else "off"


def in_season(today: date | None = None) -> bool:
    d = today or date.today()
    return (d.month == 12) or (d.month == 1 and d.day <= 6)


def current(db: Session, today: date | None = None) -> dict:
    mode = get_mode(db)
    active = mode == "on" or (mode == "auto" and in_season(today))
    return {"mode": mode, "season": "christmas" if active else None}


def set_mode(db: Session, mode: str, user_id: int) -> dict:
    row = db.get(AppSetting, KEY)
    if row:
        row.value = {"mode": mode}
        row.updated_by_id = user_id
    else:
        db.add(AppSetting(key=KEY, value={"mode": mode}, updated_by_id=user_id))
    db.flush()
    return current(db)
