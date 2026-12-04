from __future__ import annotations

import hashlib
import mimetypes
import os
import tempfile
from pathlib import Path
from typing import BinaryIO

from .config import get_settings

EXTRA_MIMES = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".m4a": "audio/mp4",
    ".ogg": "audio/ogg",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".srt": "text/plain; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
    ".ttf": "font/ttf",
    ".otf": "font/otf",
    ".woff2": "font/woff2",
}


def guess_mime(filename: str, provided: str | None = None) -> str:
    if provided and provided != "application/octet-stream":
        return provided
    ext = Path(filename).suffix.lower()
    if ext in EXTRA_MIMES:
        return EXTRA_MIMES[ext]
    guessed, _ = mimetypes.guess_type(filename)
    return guessed or "application/octet-stream"


def blob_path(sha256: str) -> Path:
    if len(sha256) != 64 or any(c not in "0123456789abcdef" for c in sha256):
        raise ValueError("Invalid sha256 hash")
    return get_settings().blobs_dir / sha256[:2] / sha256


def store_stream(stream: BinaryIO, max_bytes: int) -> tuple[str, int]:
    """Stream upload to a temp file, compute sha256, and atomically move into content-addressed blobs."""
    blobs_dir = get_settings().blobs_dir
    blobs_dir.mkdir(parents=True, exist_ok=True)
    h = hashlib.sha256()
    total = 0
    fd, tmp_name = tempfile.mkstemp(prefix=".upload-", dir=str(blobs_dir))
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as out:
            while True:
                chunk = stream.read(1024 * 1024)
                if not chunk:
                    break
                total += len(chunk)
                if total > max_bytes:
                    raise ValueError(f"Upload exceeds limit of {max_bytes // (1024 * 1024)} MB")
                h.update(chunk)
                out.write(chunk)
        digest = h.hexdigest()
        dest = blob_path(digest)
        dest.parent.mkdir(parents=True, exist_ok=True)
        if not dest.exists():
            os.replace(tmp_path, dest)
        else:
            tmp_path.unlink(missing_ok=True)
        return digest, total
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise


def normalize_logical_path(raw: str) -> str:
    p = raw.replace("\\", "/").strip().lstrip("/")
    parts = [seg for seg in p.split("/") if seg not in ("", ".")]
    if not parts or any(seg == ".." for seg in parts):
        raise ValueError(f"Invalid logical_path: {raw!r}")
    return "/".join(parts)


def infer_category(logical_path: str, scope: str) -> str:
    p = logical_path.lower()
    if "anchor" in p or "/style/" in p:
        return "style_anchor"
    if "-sheet." in p or "sheet" in p and "character" in p:
        return "character_sheet"
    if scope == "series" and "/characters/" in p:
        return "character_pose"
    if "bgm" in p or p.endswith((".mp3", ".wav", ".m4a", ".ogg")):
        if "bgm" in p:
            return "bgm"
        return "audio"
    if "cover" in p and p.endswith((".png", ".jpg", ".jpeg", ".webp")):
        return "cover"
    if p.startswith("qc/") or "/qc/" in p:
        return "qc"
    if p.endswith((".mp4", ".webm", ".mov")):
        return "video"
    if "/shots/" in p or p.endswith((".png", ".jpg", ".jpeg", ".webp", ".svg")):
        return "shot_image"
    return "other"
