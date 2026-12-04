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


async def store_async_iter(chunks, max_bytes: int) -> tuple[str, int]:
    """Async twin of store_stream for raw request bodies (signed PUT uploads)."""
    blobs_dir = get_settings().blobs_dir
    blobs_dir.mkdir(parents=True, exist_ok=True)
    h = hashlib.sha256()
    total = 0
    fd, tmp_name = tempfile.mkstemp(prefix=".upload-", dir=str(blobs_dir))
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as out:
            async for chunk in chunks:
                if not chunk:
                    continue
                total += len(chunk)
                if total > max_bytes:
                    raise ValueError(f"文件超过 {max_bytes // (1024 * 1024)} MB 上限")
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


def store_bytes(data: bytes, max_bytes: int) -> tuple[str, int]:
    import io

    return store_stream(io.BytesIO(data), max_bytes=max_bytes)


def probe_mp4_duration(path: Path) -> float | None:
    """Read duration from an MP4/MOV 'moov/mvhd' box without loading the file. Returns seconds or None."""
    import struct

    try:
        size_total = path.stat().st_size
    except OSError:
        return None
    with path.open("rb") as f:

        def walk(start: int, end: int, want: list[bytes]) -> float | None:
            pos = start
            while pos + 8 <= end:
                f.seek(pos)
                hdr = f.read(8)
                if len(hdr) < 8:
                    return None
                size, kind = struct.unpack(">I4s", hdr)
                header_len = 8
                if size == 1:
                    size = struct.unpack(">Q", f.read(8))[0]
                    header_len = 16
                elif size == 0:
                    size = end - pos
                if size < header_len:
                    return None
                if kind == want[0]:
                    if len(want) > 1:
                        return walk(pos + header_len, pos + size, want[1:])
                    body = f.read(min(size - header_len, 32))
                    version = body[0]
                    if version == 1:
                        timescale, duration = struct.unpack(">IQ", body[20:32])
                    else:
                        timescale, duration = struct.unpack(">II", body[12:20])
                    if timescale:
                        return round(duration / timescale, 2)
                    return None
                pos += size
            return None

        return walk(0, size_total, [b"moov", b"mvhd"])
