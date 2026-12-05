"""Profile photos.

The upload is decoded with Pillow and re-encoded as a 512x512 centre-cropped
JPEG. Re-encoding throws away anything that isn't pixels (EXIF/GPS location,
embedded scripts in crafted files) and keeps every photo small and uniform.
"""
from __future__ import annotations

import io
import re
import uuid

from fastapi import HTTPException, UploadFile
from PIL import Image, ImageOps, UnidentifiedImageError

from .storage import get_storage

ALLOWED = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".heic"}
MAX_UPLOAD = 8 * 1024 * 1024          # raw upload limit
SIZE = 512                            # stored square size in px
Image.MAX_IMAGE_PIXELS = 40_000_000   # refuse decompression bombs
NAME_RE = re.compile(r"^[0-9a-f]{32}\.jpg$")


def process(upload: UploadFile) -> bytes:
    name = (upload.filename or "").lower()
    ext = name[name.rfind("."):] if "." in name else ""
    if ext not in ALLOWED:
        raise HTTPException(400, "Please choose a JPG, PNG or WebP photo")
    raw = upload.file.read(MAX_UPLOAD + 1)
    if len(raw) > MAX_UPLOAD:
        raise HTTPException(413, "Photo is too large (max 8 MB)")
    try:
        img = Image.open(io.BytesIO(raw))
        img = ImageOps.exif_transpose(img)  # respect phone camera rotation
        img = img.convert("RGB")
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError):
        raise HTTPException(400, "That file isn't a photo we can read. Try a JPG or PNG.")
    if min(img.size) < 64:
        raise HTTPException(400, "Photo is too small. Use one at least 64×64 pixels.")
    img = ImageOps.fit(img, (SIZE, SIZE), Image.LANCZOS, centering=(0.5, 0.4))
    out = io.BytesIO()
    img.save(out, "JPEG", quality=86, optimize=True, progressive=True)
    return out.getvalue()


def save(data: bytes) -> str:
    key = f"avatars/{uuid.uuid4().hex}.jpg"
    get_storage().save(key, io.BytesIO(data), max_bytes=len(data) + 1)
    return key


def delete(key: str | None) -> None:
    if key:
        try:
            get_storage().delete(key)
        except Exception:  # a missing old file must never block a new photo
            pass
