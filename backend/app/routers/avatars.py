"""Serves profile photos. <img> tags can't send the Bearer token, so photos are
served by an unguessable random name (a new one on every upload) instead of
behind auth. Only names that belong to a current user's photo are served."""
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import User
from ..services.avatar import NAME_RE
from ..services.storage import get_storage

router = APIRouter(prefix="/api/avatars", tags=["avatars"])


@router.get("/{name}")
def get_avatar(name: str, db: Session = Depends(get_db)):
    if not NAME_RE.match(name):
        raise HTTPException(404, "Not found")
    key = f"avatars/{name}"
    if not db.scalar(select(User.id).where(User.avatar_key == key)):
        raise HTTPException(404, "Not found")
    data = b"".join(get_storage().open(key))
    return Response(data, media_type="image/jpeg", headers={
        "Cache-Control": "private, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
    })
