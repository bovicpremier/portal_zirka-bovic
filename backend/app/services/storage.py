"""File storage abstraction: local disk for development, any S3-compatible
object store (AWS S3, MinIO, Cloudflare R2, Wasabi…) in production.

Uploads are streamed in chunks, size-limited, extension-allowlisted and hashed.
Files are never served from a public path: downloads go through an
authorised endpoint (or a short-lived presigned URL on S3).
"""
from __future__ import annotations

import hashlib
import os
import re
import uuid
from pathlib import Path
from typing import BinaryIO, Iterator

from fastapi import HTTPException, UploadFile

from ..config import get_settings

ALLOWED_EXTENSIONS = {
    # video
    ".mp4", ".mov", ".m4v", ".avi", ".mkv", ".webm", ".wmv",
    # images
    ".jpg", ".jpeg", ".png", ".gif", ".webp", ".svg", ".heic", ".psd", ".ai",
    # audio
    ".mp3", ".wav", ".aac", ".m4a",
    # documents
    ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".csv", ".ppt", ".pptx", ".txt", ".md", ".rtf", ".odt", ".ods",
    # archives / code
    ".zip", ".rar", ".7z", ".tar", ".gz", ".tgz",
    # design
    ".fig", ".sketch", ".xd", ".prproj", ".aep", ".srt",
}
CHUNK = 1024 * 1024


def safe_filename(name: str) -> str:
    name = os.path.basename(name or "file").strip().replace("\x00", "")
    name = re.sub(r"[^A-Za-z0-9._\- ()]+", "_", name)
    return (name or "file")[:200]


def check_extension(filename: str) -> str:
    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_EXTENSIONS:
        raise HTTPException(400, f"File type '{ext or 'unknown'}' is not allowed")
    return ext


class LocalStorage:
    def __init__(self, root: str):
        self.root = Path(root).resolve()
        self.root.mkdir(parents=True, exist_ok=True)

    def _path(self, key: str) -> Path:
        p = (self.root / key).resolve()
        if self.root not in p.parents:
            raise HTTPException(400, "Invalid storage key")
        return p

    def save(self, key: str, stream: BinaryIO, max_bytes: int) -> tuple[int, str]:
        path = self._path(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        digest, size = hashlib.sha256(), 0
        try:
            with open(path, "wb") as out:
                while chunk := stream.read(CHUNK):
                    size += len(chunk)
                    if size > max_bytes:
                        raise HTTPException(413, "File exceeds the maximum upload size")
                    digest.update(chunk)
                    out.write(chunk)
        except BaseException:
            path.unlink(missing_ok=True)
            raise
        return size, digest.hexdigest()

    def open(self, key: str) -> Iterator[bytes]:
        with open(self._path(key), "rb") as f:
            while chunk := f.read(CHUNK):
                yield chunk

    def delete(self, key: str) -> None:
        self._path(key).unlink(missing_ok=True)

    def presigned_url(self, key: str, filename: str) -> str | None:
        return None


class S3Storage:
    def __init__(self, settings):
        import boto3  # optional dependency, only needed when STORAGE_BACKEND=s3

        self.bucket = settings.s3_bucket
        self.client = boto3.client(
            "s3",
            endpoint_url=settings.s3_endpoint_url or None,
            region_name=settings.s3_region or None,
            aws_access_key_id=settings.s3_access_key or None,
            aws_secret_access_key=settings.s3_secret_key or None,
        )

    def save(self, key: str, stream: BinaryIO, max_bytes: int) -> tuple[int, str]:
        digest = hashlib.sha256()
        counter = {"size": 0}

        class _Reader:
            def read(_self, n=-1):
                chunk = stream.read(n if n and n > 0 else CHUNK)
                counter["size"] += len(chunk)
                if counter["size"] > max_bytes:
                    raise HTTPException(413, "File exceeds the maximum upload size")
                digest.update(chunk)
                return chunk

        self.client.upload_fileobj(_Reader(), self.bucket, key, ExtraArgs={"ServerSideEncryption": "AES256"})
        return counter["size"], digest.hexdigest()

    def open(self, key: str) -> Iterator[bytes]:
        body = self.client.get_object(Bucket=self.bucket, Key=key)["Body"]
        yield from body.iter_chunks(CHUNK)

    def delete(self, key: str) -> None:
        self.client.delete_object(Bucket=self.bucket, Key=key)

    def presigned_url(self, key: str, filename: str) -> str | None:
        return self.client.generate_presigned_url(
            "get_object",
            Params={"Bucket": self.bucket, "Key": key, "ResponseContentDisposition": f'attachment; filename="{filename}"'},
            ExpiresIn=300,
        )


_storage = None


def get_storage():
    global _storage
    if _storage is None:
        s = get_settings()
        _storage = S3Storage(s) if s.storage_backend == "s3" else LocalStorage(s.storage_local_path)
    return _storage


def store_upload(company_id: int, upload: UploadFile) -> dict:
    filename = safe_filename(upload.filename or "file")
    ext = check_extension(filename)
    key = f"company-{company_id}/{uuid.uuid4().hex}{ext}"
    max_bytes = get_settings().max_upload_mb * 1024 * 1024
    size, sha = get_storage().save(key, upload.file, max_bytes)
    if size == 0:
        get_storage().delete(key)
        raise HTTPException(400, f"'{filename}' is empty")
    return {
        "storage_key": key,
        "filename": filename,
        "content_type": upload.content_type or "application/octet-stream",
        "size_bytes": size,
        "sha256": sha,
    }
