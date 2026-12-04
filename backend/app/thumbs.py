"""On-disk thumbnail cache. Thumbs are keyed by blob sha + width, so they never go stale."""
from __future__ import annotations

import os
import tempfile
import threading
from pathlib import Path

from .config import get_settings
from .storage import blob_path

ALLOWED_WIDTHS = (160, 320, 480, 640, 960, 1280)
THUMBABLE_MIMES = ("image/png", "image/jpeg", "image/webp", "image/gif", "image/bmp")
# Decoding a huge PNG costs w*h*4 bytes; bound concurrency so a burst of grid requests can't spike RSS.
_DECODE_SLOTS = threading.BoundedSemaphore(2)


def snap_width(w: int) -> int:
    for allowed in ALLOWED_WIDTHS:
        if w <= allowed:
            return allowed
    return ALLOWED_WIDTHS[-1]


def thumb_path(sha256: str, width: int) -> Path:
    return get_settings().data_dir / "thumbs" / sha256[:2] / f"{sha256}_{width}.webp"


def get_or_create_thumb(sha256: str, width: int) -> Path:
    width = snap_width(width)
    out = thumb_path(sha256, width)
    if out.exists():
        return out
    from PIL import Image, ImageOps

    Image.MAX_IMAGE_PIXELS = 80_000_000
    src = blob_path(sha256)
    with _DECODE_SLOTS:
        if out.exists():
            return out
        with Image.open(src) as im:
            if im.format == "JPEG":
                im.draft("RGB", (width, width))  # let libjpeg downscale while decoding
            im = ImageOps.exif_transpose(im)
            im.thumbnail((width, width * 4), Image.Resampling.LANCZOS)
            if im.mode not in ("RGB", "RGBA"):
                im = im.convert("RGBA" if "A" in im.getbands() or im.mode == "P" else "RGB")
            out.parent.mkdir(parents=True, exist_ok=True)
            fd, tmp = tempfile.mkstemp(prefix=".thumb-", dir=str(out.parent))
            os.close(fd)
            try:
                im.save(tmp, "WEBP", quality=78, method=4)
                os.replace(tmp, out)
            except Exception:
                Path(tmp).unlink(missing_ok=True)
                raise
    return out
