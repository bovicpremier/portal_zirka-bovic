"""Public, non-sensitive site information (used before sign-in, e.g. the login page)."""
from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from ..db import get_db
from ..services import theme

router = APIRouter(prefix="/api", tags=["site"])


@router.get("/theme")
def get_theme(db: Session = Depends(get_db)):
    return {"season": theme.current(db)["season"]}
