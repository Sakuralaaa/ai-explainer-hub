"""Publish cover set: 16:9 (B站), 4:3 (抖音横), 3:4 (抖音竖 / 小红书).

- 4:3 is a centre crop of the 16:9 cover. Episode covers keep their title and characters inside
  the centre 4:3 safe area, so the crop loses nothing.
- 3:4 is re-laid out from the cover recipe in shots.json (background, characters, title, subtitle):
  brand chip and episode badge on top, title bubble, characters standing at the bottom.
  When the recipe or its pictures are missing it falls back to a stacked layout (the 4:3 crop on a
  blurred copy of itself) and says so, so the owner knows to ask the agent for a proper one.

Only Pillow is used; decoding is bounded by the same semaphore as thumbnails.
"""
from __future__ import annotations

import io
import os
from functools import lru_cache
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageOps

from .thumbs import _DECODE_SLOTS

INK = (31, 36, 48)
PAPER = (255, 253, 248)
ACCENT = (242, 106, 61)
HIGHLIGHT = (249, 196, 64)

FONT_CANDIDATES = [
    os.environ.get("HUB_COVER_FONT", ""),
    "/app/fonts/NotoSansSC-Black.otf",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Black.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
    str(Path.home() / ".fonts/NotoSansSC.ttf"),
]


@lru_cache(maxsize=1)
def _font_path() -> str | None:
    for p in FONT_CANDIDATES:
        if p and Path(p).is_file():
            return p
    return None


def has_font() -> bool:
    return _font_path() is not None


@lru_cache(maxsize=32)
def _font(size: int) -> ImageFont.FreeTypeFont:
    path = _font_path()
    if not path:
        raise RuntimeError("no CJK font")
    f = ImageFont.truetype(path, size)
    try:  # variable fonts: pick the heaviest named instance
        names = [n.decode() if isinstance(n, bytes) else n for n in f.get_variation_names()]
        for want in ("Black", "ExtraBold", "Bold"):
            if want in names:
                f.set_variation_by_name(want)
                break
    except (OSError, AttributeError):
        pass
    return f


def _open(data: bytes) -> Image.Image:
    im = Image.open(io.BytesIO(data))
    im = ImageOps.exif_transpose(im)
    return im


def _jpeg(im: Image.Image, quality: int = 90) -> bytes:
    buf = io.BytesIO()
    im.convert("RGB").save(buf, "JPEG", quality=quality, optimize=True, progressive=True)
    return buf.getvalue()


def crop_4x3(cover: bytes) -> bytes:
    with _DECODE_SLOTS:
        im = _open(cover).convert("RGB")
        w, h = im.size
        tw = min(w, round(h * 4 / 3))
        th = min(h, round(tw * 3 / 4))
        left = (w - tw) // 2
        top = (h - th) // 2
        out = im.crop((left, top, left + tw, top + th))
        if out.width > 1440:
            out = out.resize((1440, round(1440 * out.height / out.width)), Image.Resampling.LANCZOS)
        return _jpeg(out)


def stacked_3x4(cover: bytes) -> bytes:
    """Fallback: 4:3 crop in the middle of a blurred, zoomed copy of itself."""
    with _DECODE_SLOTS:
        im = _open(cover).convert("RGB")
        w, h = im.size
        tw = min(w, round(h * 4 / 3))
        c43 = im.crop(((w - tw) // 2, 0, (w - tw) // 2 + tw, h))
        W, H = 1080, 1440
        bg = ImageOps.fit(c43, (W, H), Image.Resampling.LANCZOS).filter(ImageFilter.GaussianBlur(36))
        bg = Image.blend(bg, Image.new("RGB", (W, H), PAPER), 0.25)
        fg = c43.resize((W, round(W * c43.height / c43.width)), Image.Resampling.LANCZOS)
        bg.paste(fg, (0, (H - fg.height) // 2))
        return _jpeg(bg)


def _text_w(draw: ImageDraw.ImageDraw, text: str, font: ImageFont.FreeTypeFont, stroke: int = 0) -> int:
    l, _, r, _ = draw.textbbox((0, 0), text, font=font, stroke_width=stroke)
    return r - l


def _fit_size(draw: ImageDraw.ImageDraw, text: str, max_w: int, start: int, floor: int, stroke_ratio: float = 0.0) -> int:
    size = start
    while size > floor and _text_w(draw, text, _font(size), int(size * stroke_ratio)) > max_w:
        size -= 4
    return size


def _shadowed_text(
    canvas: Image.Image, xy: tuple[int, int], text: str, font: ImageFont.FreeTypeFont, fill, stroke: int, stroke_fill, shadow: int
) -> None:
    x, y = xy
    if shadow:
        layer = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
        ImageDraw.Draw(layer).text((x + shadow, y + shadow), text, font=font, fill=(*INK, 70), stroke_width=stroke, stroke_fill=(*INK, 70))
        canvas.alpha_composite(layer.filter(ImageFilter.GaussianBlur(2)))
    ImageDraw.Draw(canvas).text((x, y), text, font=font, fill=fill, stroke_width=stroke, stroke_fill=stroke_fill)


def render_3x4(
    *,
    background: bytes,
    characters: list[tuple[bytes, dict[str, Any]]],
    title: str,
    subtitle: str = "",
    brand: str = "",
    episode_no: int | None = None,
) -> bytes:
    W, H = 1080, 1440
    M = 48
    with _DECODE_SLOTS:
        bg = ImageOps.fit(_open(background).convert("RGB"), (W, H), Image.Resampling.LANCZOS, centering=(0.62, 0.5))
        canvas = bg.convert("RGBA")
        draw = ImageDraw.Draw(canvas)

        # Brand chip (top-left) and episode badge (top-right).
        top = M
        if brand:
            f = _font(44)
            tw = _text_w(draw, brand, f)
            chip_h = 84
            draw.rounded_rectangle((M, top, M + tw + 76, top + chip_h), radius=chip_h // 2, fill=INK)
            draw.ellipse((M + 24, top + chip_h // 2 - 9, M + 42, top + chip_h // 2 + 9), fill=ACCENT)
            draw.text((M + 56, top + chip_h // 2), brand, font=f, fill=PAPER, anchor="lm")
        if episode_no is not None:
            r = 92
            cx, cy = W - M - r, top + r - 10
            draw.ellipse((cx - r, cy - r, cx + r, cy + r), fill=HIGHLIGHT, outline=INK, width=6)
            draw.ellipse((cx - r + 14, cy - r + 14, cx + r - 14, cy + r - 14), outline=(*INK, 120), width=2)
            draw.text((cx, cy - 34), "EP", font=_font(34), fill=INK, anchor="mm")
            draw.text((cx, cy + 22), f"{episode_no:02d}", font=_font(78), fill=INK, anchor="mm")

        # Title bubble.
        lines = [ln.strip() for ln in (title or "").replace("\\n", "\n").split("\n") if ln.strip()] or [" "]
        if len(lines) == 1 and len(lines[0]) > 9:  # split one long line roughly in half for a tall layout
            s = lines[0]
            cut = len(s) // 2
            for i in range(cut, len(s)):
                if s[i] in " ，,：:？?！!、":
                    cut = i + 1
                    break
            lines = [s[:cut].strip(), s[cut:].strip()]
        inner_w = W - 2 * M - 110
        sizes: list[int] = []
        for i, ln in enumerate(lines):
            last = i == len(lines) - 1 and len(lines) > 1
            sizes.append(_fit_size(draw, ln, inner_w, 150 if last else 112, 56, 0.06 if last else 0.0))
        gap = 18
        heights = [int(s * 1.12) for s in sizes]
        sub_size = _fit_size(draw, subtitle, inner_w - 60, 58, 34) if subtitle else 0
        sub_h = sub_size + 40 if subtitle else 0
        bubble_top = top + 84 + 110 if (brand or episode_no is not None) else M
        content_h = sum(heights) + gap * (len(lines) - 1) + (sub_h + 48 if subtitle else 0)
        bubble = (M - 8, bubble_top, W - M + 8, bubble_top + content_h + 120)
        shadow = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
        ImageDraw.Draw(shadow).rounded_rectangle(tuple(v + (10 if i % 2 else 8) for i, v in enumerate(bubble)), radius=88, fill=(*INK, 60))
        canvas.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(10)))
        draw = ImageDraw.Draw(canvas)
        draw.rounded_rectangle(bubble, radius=88, fill=(*PAPER, 246), outline=INK, width=5)
        # little sparkles
        for (sx, sy, sr) in ((bubble[0] + 40, bubble[1] - 8, 20), (bubble[2] - 70, bubble[3] - 6, 16)):
            draw.polygon([(sx, sy - sr), (sx + sr * 0.3, sy - sr * 0.3), (sx + sr, sy), (sx + sr * 0.3, sy + sr * 0.3),
                          (sx, sy + sr), (sx - sr * 0.3, sy + sr * 0.3), (sx - sr, sy), (sx - sr * 0.3, sy - sr * 0.3)], fill=HIGHLIGHT, outline=INK)
        y = bubble_top + 58
        x0 = bubble[0] + 62
        for i, (ln, sz, hh) in enumerate(zip(lines, sizes, heights)):
            last = i == len(lines) - 1 and len(lines) > 1
            f = _font(sz)
            if last:
                _shadowed_text(canvas, (x0, y), ln, f, ACCENT, max(3, int(sz * 0.05)), PAPER, 6)
            else:
                _shadowed_text(canvas, (x0, y), ln, f, INK, 0, None, 3)
            y += hh + gap
        draw = ImageDraw.Draw(canvas)
        if subtitle:
            y += 30
            f = _font(sub_size)
            tw = _text_w(draw, subtitle, f)
            draw.rounded_rectangle((x0 - 6, y, x0 + tw + 34, y + sub_h), radius=14, fill=HIGHLIGHT)
            draw.text((x0 + 14, y + sub_h // 2), subtitle, font=f, fill=INK, anchor="lm")

        # Characters stand on the bottom edge, in recipe order (left to right).
        area_top = bubble[3] + 20
        floor_y = H - 26
        avail = floor_y - area_top
        if characters and avail > 160:
            spec_h = [max(10.0, float(c[1].get("height") or 60)) for c in characters]
            tallest = max(spec_h)
            imgs = []
            for (data, spec), sh in zip(characters, spec_h):
                im = _open(data).convert("RGBA")
                bbox = im.getbbox()
                if bbox:
                    im = im.crop(bbox)
                target_h = int(avail * 0.98 * sh / tallest)
                im = im.resize((max(1, int(im.width * target_h / im.height)), target_h), Image.Resampling.LANCZOS)
                tilt = float(spec.get("tilt") or 0)
                if tilt:
                    im = im.rotate(-tilt, resample=Image.Resampling.BICUBIC, expand=True)
                imgs.append(im)
            total = sum(i.width for i in imgs)
            overlap = int(0.08 * total) if len(imgs) > 1 else 0
            span = total - overlap * (len(imgs) - 1)
            scale = min(1.0, (W - 60) / span) if span else 1.0
            if scale < 1.0:
                imgs = [i.resize((max(1, int(i.width * scale)), max(1, int(i.height * scale))), Image.Resampling.LANCZOS) for i in imgs]
                total = sum(i.width for i in imgs)
                overlap = int(0.08 * total) if len(imgs) > 1 else 0
                span = total - overlap * (len(imgs) - 1)
            x = (W - span) // 2
            shadow = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
            sd = ImageDraw.Draw(shadow)
            for im in imgs:
                sd.ellipse((x + im.width * 0.12, floor_y - 22, x + im.width * 0.88, floor_y + 18), fill=(*INK, 70))
                x += im.width - overlap
            canvas.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(8)))
            x = (W - span) // 2
            for im in imgs:
                canvas.alpha_composite(im, (x, floor_y - im.height))
                x += im.width - overlap
        return _jpeg(canvas)
