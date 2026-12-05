"""Per-platform publish kits (抖音 / 小红书 / B站), cover set and publish records.

A kit lives as a markdown doc on the episode, one per platform, in a fixed shape that both agents
and the web page read and write:

    publish/douyin.md · publish/xiaohongshu.md · publish/bilibili.md

    # 抖音发布文案
    ## 标题
    大模型和Agent到底差在哪？订张火车票就懂了
    ## 备选标题
    - 另一个标题
    ## 简介
    正文……
    ## 话题
    #AI科普 #大模型
    ## 章节
    00:00 开场
    ## 置顶评论
    ……

Older episodes keep everything in one publish/bilibili.md (B站 sections plus 「抖音发布文案」「小红书
发布文案」sections). Those are still read: the kit is extracted from the legacy layout until a
canonical doc is saved.
"""
from __future__ import annotations

import json
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import HTTPException

from . import covers, service
from .db import db_tx, log_activity, now_iso, parse_json_col
from .storage import blob_path, store_bytes

PLATFORMS: list[dict[str, Any]] = [
    {
        "id": "douyin",
        "name": "抖音",
        "doc": "publish/douyin.md",
        "title_max": 30,
        "desc_max": 1000,
        "tags_max": 5,
        "chapters": True,
        "covers": ["4:3", "3:4"],
        "declaration": "自主声明选「内容由AI生成」",
    },
    {
        "id": "xiaohongshu",
        "name": "小红书",
        "doc": "publish/xiaohongshu.md",
        "title_max": 20,
        "desc_max": 1000,
        "tags_max": 10,
        "chapters": False,
        "covers": ["3:4"],
        "declaration": "勾选「笔记含AI合成内容」",
    },
    {
        "id": "bilibili",
        "name": "B站",
        "doc": "publish/bilibili.md",
        "title_max": 80,
        "desc_max": 2000,
        "tags_max": 10,
        "chapters": True,
        "covers": ["16:9", "4:3"],
        "declaration": "勾选「AI 生成内容」声明",
    },
]
PLATFORM_BY_ID = {p["id"]: p for p in PLATFORMS}

COVER_SLOTS: list[dict[str, Any]] = [
    {"ratio": "16:9", "label": "横版 16:9", "paths": ["publish/cover.jpg", "out/cover.png", "out/cover.jpg"], "target": "publish/cover.jpg"},
    {"ratio": "4:3", "label": "横版 4:3", "paths": ["publish/cover-4x3.jpg"], "target": "publish/cover-4x3.jpg"},
    {"ratio": "3:4", "label": "竖版 3:4", "paths": ["publish/cover-3x4.jpg"], "target": "publish/cover-3x4.jpg"},
]
PUBLISH_DOCS = [p["doc"] for p in PLATFORMS]
PUBLISH_FILES = ["publish/cover.jpg", "publish/cover-4x3.jpg", "publish/cover-3x4.jpg"]

SECTION_ALIASES = {
    "title": ("标题",),
    "alt_titles": ("备选标题", "标题候选", "候选标题"),
    "description": ("简介", "正文", "文案", "描述"),
    "tags": ("话题", "标签"),
    "chapters": ("章节", "分段章节"),
    "pinned_comment": ("置顶评论",),
}
TIME_RE = re.compile(r"^\s*(\d{1,2}:\d{2}(?::\d{2})?)\s+(.+?)\s*$")
TAG_RE = re.compile(r"#([^\s#`*，,。]+)")
LINK_RE = re.compile(r"(https?://|www\.)\S+", re.I)


def _empty_kit() -> dict[str, Any]:
    return {"title": "", "alt_titles": [], "description": "", "tags": [], "chapters": "", "pinned_comment": ""}


def _clean_title(s: str) -> str:
    s = re.sub(r"^[-*•\s]+", "", s.strip())
    s = s.replace("★", "").replace("**", "").strip()
    return s


def _split_sections(md: str, level: str = "## ") -> list[tuple[str, str]]:
    out: list[tuple[str, list[str]]] = []
    for line in md.splitlines():
        if line.startswith(level):
            out.append((line[len(level):].strip(), []))
        elif re.match(r"^#{1,%d} " % (len(level) - 2), line):
            out.append(("", []))  # a higher-level heading closes the current section
        elif out:
            out[-1][1].append(line)
    return [(h, re.sub(r"(\n\s*-{3,}\s*)+$", "", "\n".join(body).strip()).strip()) for h, body in out if h]


def _field_for(heading: str) -> str | None:
    h = heading.replace(" ", "")
    # order matters: 「备选标题」 must not be read as 「标题」
    for key in ("alt_titles", "pinned_comment", "chapters", "tags", "description", "title"):
        if any(a in h for a in SECTION_ALIASES[key]):
            return key
    return None


def _list_items(body: str) -> list[str]:
    items = [_clean_title(ln) for ln in body.splitlines() if ln.strip()]
    return [i for i in items if i]


def _tags_from(text: str) -> list[str]:
    tags = TAG_RE.findall(text)
    if not tags:
        tags = re.findall(r"`([^`]+)`", text)
    if not tags:
        tags = [t for t in re.split(r"[\s,，、]+", text) if t]
    seen: list[str] = []
    for t in tags:
        t = t.strip().lstrip("#")
        if t and t not in seen:
            seen.append(t)
    return seen


def _chapters_from(text: str) -> str:
    return "\n".join(f"{m.group(1)} {m.group(2)}" for ln in text.splitlines() if (m := TIME_RE.match(ln)))


def parse_kit(md: str) -> dict[str, Any]:
    """Canonical doc → kit."""
    kit = _empty_kit()
    for heading, body in _split_sections(md):
        key = _field_for(heading)
        if not key or not body:
            continue
        if key == "title":
            first = _list_items(body)
            kit["title"] = first[0] if first else ""
        elif key == "alt_titles":
            items = _list_items(body)
            starred = [_clean_title(ln) for ln in body.splitlines() if "★" in ln]
            if not kit["title"] and items:
                kit["title"] = starred[0] if starred else items[0]
            kit["alt_titles"] = [i for i in items if i != kit["title"]]
        elif key == "tags":
            kit["tags"] = _tags_from(body)
        elif key == "chapters":
            kit["chapters"] = _chapters_from(body)
        else:
            kit[key] = body
    return kit


def render_kit(platform: dict[str, Any], kit: dict[str, Any]) -> str:
    lines = [f"# {platform['name']}发布文案", "", "## 标题", (kit.get("title") or "").strip(), ""]
    alts = [a.strip() for a in kit.get("alt_titles") or [] if a and a.strip()]
    if alts:
        lines += ["## 备选标题", *[f"- {a}" for a in alts], ""]
    lines += ["## 简介", (kit.get("description") or "").strip(), ""]
    tags = [t.strip().lstrip("#") for t in kit.get("tags") or [] if t and t.strip()]
    lines += ["## 话题", " ".join(f"#{t}" for t in tags), ""]
    if platform["chapters"] and (kit.get("chapters") or "").strip():
        lines += ["## 章节", _chapters_from(kit["chapters"]) or kit["chapters"].strip(), ""]
    if (kit.get("pinned_comment") or "").strip():
        lines += ["## 置顶评论", kit["pinned_comment"].strip(), ""]
    return "\n".join(lines).rstrip() + "\n"


def is_canonical(md: str) -> bool:
    heads = [h for h, _ in _split_sections(md)]
    return bool(heads) and any(h.replace(" ", "") == "标题" for h in heads)


def _legacy_platform_body(md: str, keyword: str) -> str:
    for heading, body in _split_sections(md):
        if keyword in heading:
            return body
    return ""


def _legacy_bilibili(md: str) -> dict[str, Any]:
    kit = _empty_kit()
    for heading, body in _split_sections(md):
        if "抖音" in heading or "小红书" in heading:
            continue
        key = _field_for(heading)
        if key in ("title", "alt_titles"):
            items = _list_items(body)
            starred = [_clean_title(ln) for ln in body.splitlines() if "★" in ln]
            if items:
                kit["title"] = starred[0] if starred else items[0]
                kit["alt_titles"] = [i for i in items if i != kit["title"]]
        elif key == "description":
            kit["description"] = body
        elif key == "chapters":
            kit["chapters"] = _chapters_from(body)
        elif key == "tags":
            kit["tags"] = _tags_from(body)
        elif key == "pinned_comment":
            kit["pinned_comment"] = body
    return kit


def _legacy_short(body: str) -> dict[str, Any]:
    """抖音 / 小红书 section of the old combined doc: optional **标题候选** list, **正文**, hashtags."""
    kit = _empty_kit()
    titles: list[str] = []
    desc: list[str] = []
    tags: list[str] = []
    mode = "desc"
    for raw in body.splitlines():
        ln = raw.strip()
        plain = ln.replace("*", "").replace("：", ":").strip()
        if plain.startswith(">"):
            continue
        if plain.startswith("标题") and plain.endswith(":"):
            mode = "titles"
            continue
        if plain.startswith("正文") and plain.endswith(":"):
            mode = "desc"
            continue
        if ln and all(tok.startswith("#") for tok in ln.split()):
            tags += _tags_from(ln)
            continue
        if mode == "titles":
            if ln:
                titles.append(ln)
            else:
                mode = "desc"
            continue
        desc.append(raw.rstrip())
    starred = [_clean_title(t) for t in titles if "★" in t]
    items = [_clean_title(t) for t in titles if _clean_title(t)]
    if items:
        kit["title"] = starred[0] if starred else items[0]
        kit["alt_titles"] = [i for i in items if i != kit["title"]]
    kit["description"] = "\n".join(desc).strip()
    kit["tags"] = list(dict.fromkeys(tags))
    return kit


def kit_for(platform_id: str, docs: dict[str, str]) -> tuple[dict[str, Any], str]:
    """Returns (kit, source) where source is doc | legacy | empty."""
    p = PLATFORM_BY_ID[platform_id]
    own = docs.get(p["doc"]) or ""
    if own and is_canonical(own):
        return parse_kit(own), "doc"
    combined = docs.get("publish/bilibili.md") or ""
    if not combined:
        return _empty_kit(), "empty"
    bili = _legacy_bilibili(combined)
    if platform_id == "bilibili":
        return bili, "legacy"
    keyword = "抖音" if platform_id == "douyin" else "小红书"
    body = _legacy_platform_body(combined, keyword)
    if not body:
        return _empty_kit(), "empty"
    kit = _legacy_short(body)
    # The old douyin section had no title: offer the B站 pick and candidates that fit.
    if not kit["title"]:
        fits = [t for t in [bili["title"], *bili["alt_titles"]] if t and len(t) <= p["title_max"]]
        kit["alt_titles"] = fits or [t for t in [bili["title"], *bili["alt_titles"]] if t][:3]
    if p["chapters"] and not kit["chapters"]:
        kit["chapters"] = bili["chapters"]
    if not kit["pinned_comment"]:
        kit["pinned_comment"] = bili["pinned_comment"]
    return kit, "legacy"


def _issues(p: dict[str, Any], kit: dict[str, Any], cover_ratios: set[str], duration: float | None) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    t = kit["title"]
    if not t:
        out.append({"level": "error", "field": "title", "text": "还没有标题"})
    elif len(t) > p["title_max"]:
        out.append({"level": "error", "field": "title", "text": f"标题 {len(t)} 字，超过 {p['title_max']} 字上限"})
    if not kit["description"]:
        out.append({"level": "warn", "field": "description", "text": "还没有简介"})
    elif len(kit["description"]) > p["desc_max"]:
        out.append({"level": "error", "field": "description", "text": f"简介 {len(kit['description'])} 字，超过 {p['desc_max']} 字上限"})
    if LINK_RE.search(kit["description"] or ""):
        out.append({"level": "warn", "field": "description", "text": "简介里有链接，平台可能限流"})
    if not kit["tags"]:
        out.append({"level": "warn", "field": "tags", "text": "还没有话题"})
    elif len(kit["tags"]) > p["tags_max"]:
        out.append({"level": "warn", "field": "tags", "text": f"话题 {len(kit['tags'])} 个，建议不超过 {p['tags_max']} 个"})
    if p["chapters"] and not kit["chapters"] and (duration or 0) >= 60:
        out.append({"level": "warn", "field": "chapters", "text": "还没有章节"})
    for r in p["covers"]:
        if r not in cover_ratios:
            out.append({"level": "error", "field": "covers", "text": f"缺 {r} 封面"})
    return out


def _active_map(detail: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {a["logical_path"]: a for a in detail["assets"] if a["is_active"]}


def _cover_set(active: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    out = []
    for slot in COVER_SLOTS:
        a = next((active[p] for p in slot["paths"] if p in active), None)
        out.append(
            {
                "ratio": slot["ratio"],
                "label": slot["label"],
                "asset": None
                if not a
                else {
                    "id": a["id"],
                    "logical_path": a["logical_path"],
                    "url": a["url"],
                    "version": a["version"],
                    "size_bytes": a["size_bytes"],
                    "auto": (a.get("meta") or {}).get("auto"),
                    "created_at": a["created_at"],
                },
            }
        )
    return out


def _list_records(episode_id: str) -> list[dict[str, Any]]:
    with db_tx() as conn:
        rows = conn.execute(
            "SELECT * FROM publish_records WHERE episode_id = ? ORDER BY published_at DESC, created_at DESC", (episode_id,)
        ).fetchall()
    return [
        {
            "id": r["id"],
            "platform": r["platform"],
            "platform_name": PLATFORM_BY_ID.get(r["platform"], {}).get("name", r["platform"]),
            "url": r["url"],
            "published_at": r["published_at"],
            "note": r["note"],
            "created_at": r["created_at"],
        }
        for r in rows
    ]


def _duration(active: dict[str, dict[str, Any]]) -> float | None:
    for p in service.VIDEO_PATHS:
        if p in active:
            return (active[p].get("meta") or {}).get("duration_sec")
    return None


def overview(episode_ref: str, series_id: str | None = None) -> dict[str, Any]:
    detail = service.get_episode_detail(episode_ref, series_id=series_id, include_docs=True)
    docs = detail.get("docs") or {}
    active = _active_map(detail)
    cover_set = _cover_set(active)
    ratios = {c["ratio"] for c in cover_set if c["asset"]}
    duration = _duration(active)
    records = _list_records(detail["id"])
    platforms = []
    for p in PLATFORMS:
        kit, source = kit_for(p["id"], docs)
        issues = _issues(p, kit, ratios, duration)
        platforms.append(
            {
                **{k: p[k] for k in ("id", "name", "doc", "title_max", "desc_max", "tags_max", "chapters", "covers", "declaration")},
                "kit": kit,
                "source": source,
                "issues": issues,
                "ready": not any(i["level"] == "error" for i in issues),
                "records": [r for r in records if r["platform"] == p["id"]],
            }
        )
    return {
        "episode_id": detail["id"],
        "series_id": detail["series_id"],
        "title": detail["title"],
        "episode_no": detail["episode_no"],
        "has_video": any(p in active for p in service.VIDEO_PATHS),
        "duration_sec": duration,
        "covers": cover_set,
        "can_layout_3x4": covers.has_font() and _recipe(docs) is not None,
        "platforms": platforms,
        "records": records,
    }


def missing_summary(episode_ref: str, series_id: str | None = None) -> list[str]:
    """Short to-do lines for agents (used by resume once a final video exists)."""
    ov = overview(episode_ref, series_id)
    if not ov["has_video"]:
        return []
    out = []
    for c in ov["covers"]:
        if not c["asset"]:
            out.append(f"缺 {c['label']} 封面（publish/cover{'' if c['ratio'] == '16:9' else '-' + c['ratio'].replace(':', 'x')}.jpg）")
        elif c["asset"]["auto"] == "stacked":
            out.append(f"{c['label']} 封面是临时拼版，最好按封面配方重新出一张")
    for p in ov["platforms"]:
        if p["source"] != "doc":
            out.append(f"{p['name']}文案还没按固定格式写进 {p['doc']}")
        for i in p["issues"]:
            if i["field"] != "covers" and i["level"] == "error":
                out.append(f"{p['name']}：{i['text']}")
    return out


def save_kit(episode_ref: str, platform_id: str, kit_in: dict[str, Any], *, series_id: str | None = None, actor: str = "owner") -> dict[str, Any]:
    p = PLATFORM_BY_ID.get(platform_id)
    if not p:
        raise HTTPException(status_code=404, detail=f"不支持的平台：{platform_id}")
    detail = service.get_episode_detail(episode_ref, series_id=series_id, include_docs=True)
    current, source = kit_for(platform_id, detail.get("docs") or {})
    kit = {**current}
    for k in _empty_kit().keys():
        if k in kit_in and kit_in[k] is not None:
            v = kit_in[k]
            if k in ("alt_titles", "tags"):
                if isinstance(v, str):
                    v = _tags_from(v) if k == "tags" else _list_items(v)
                v = [str(x).strip() for x in v if str(x).strip()]
            else:
                v = str(v)
            kit[k] = v
    docs_patch = {p["doc"]: render_kit(p, kit)}
    if platform_id == "bilibili" and source == "legacy":
        # Keep the old combined doc's 抖音 / 小红书 parts around until they get their own docs.
        legacy = detail["docs"].get("publish/bilibili.md") or ""
        for other in ("douyin", "xiaohongshu"):
            if not is_canonical(detail["docs"].get(PLATFORM_BY_ID[other]["doc"]) or ""):
                okit, osrc = kit_for(other, detail["docs"])
                if osrc == "legacy":
                    docs_patch[PLATFORM_BY_ID[other]["doc"]] = render_kit(PLATFORM_BY_ID[other], okit)
        if legacy:
            docs_patch["publish/legacy-combined.md"] = legacy
    service.update_episode(detail["id"], {"docs": docs_patch}, actor=actor)
    return overview(detail["id"])


def _resolve_asset(active: dict[str, dict[str, Any]], series_active: dict[str, dict[str, Any]], ref: str) -> dict[str, Any] | None:
    ref = ref.strip().lstrip("./")
    for cand in (ref, f"public/{ref}"):
        if cand in active:
            return active[cand]
        if cand in series_active:
            return series_active[cand]
    tail = "/" + ref
    for pool in (active, series_active):
        for k, v in pool.items():
            if k.endswith(tail):
                return v
    return None


def _recipe(docs: dict[str, str]) -> dict[str, Any] | None:
    raw = docs.get("shots.json")
    if not raw:
        return None
    try:
        cover = (json.loads(raw) or {}).get("cover")
    except (ValueError, TypeError):
        return None
    if not isinstance(cover, dict) or not cover.get("background"):
        return None
    return cover


def generate_covers(
    episode_ref: str, ratios: list[str] | None = None, *, force: bool = False, series_id: str | None = None, actor: str = "owner"
) -> dict[str, Any]:
    detail = service.get_episode_detail(episode_ref, series_id=series_id, include_docs=True)
    active = _active_map(detail)
    want = [r for r in (ratios or ["4:3", "3:4"]) if r in ("4:3", "3:4")]
    if not want:
        raise HTTPException(status_code=400, detail="只能自动生成 4:3 和 3:4 封面")
    base = next((active[p] for p in COVER_SLOTS[0]["paths"] if p in active), None)
    done: list[dict[str, Any]] = []
    skipped: list[dict[str, str]] = []
    for ratio in want:
        slot = next(s for s in COVER_SLOTS if s["ratio"] == ratio)
        existing = active.get(slot["target"])
        if existing and not force and not (existing.get("meta") or {}).get("auto"):
            skipped.append({"ratio": ratio, "reason": "已有智能体做的正式封面，没有覆盖"})
            continue
        data: bytes | None = None
        kind = ""
        if ratio == "4:3":
            if not base:
                skipped.append({"ratio": ratio, "reason": "还没有横版封面，没法裁"})
                continue
            data, kind = covers.crop_4x3(blob_path(base["sha256"]).read_bytes()), "crop"
        else:
            recipe = _recipe(detail.get("docs") or {})
            if recipe and covers.has_font():
                series_assets = {
                    a["logical_path"]: a for a in service.list_assets(series_id=detail["series_id"], scope="series", active_only=True)
                }
                bg = _resolve_asset(active, series_assets, str(recipe["background"]))
                chars = []
                ok = bg is not None
                for c in recipe.get("characters") or []:
                    a = _resolve_asset(active, series_assets, str(c.get("src") or ""))
                    if not a:
                        ok = False
                        break
                    chars.append((blob_path(a["sha256"]).read_bytes(), c))
                if ok and bg:
                    series = service.get_series_by_id(detail["series_id"])
                    data = covers.render_3x4(
                        background=blob_path(bg["sha256"]).read_bytes(),
                        characters=chars,
                        title=str(recipe.get("title") or detail["title"]),
                        subtitle=str(recipe.get("subtitle") or ""),
                        brand=series.get("short_name") or series.get("name") or "",
                        episode_no=detail.get("episode_no"),
                    )
                    kind = "layout"
            if data is None:
                if not base:
                    skipped.append({"ratio": ratio, "reason": "没有横版封面也没有封面配方"})
                    continue
                data, kind = covers.stacked_3x4(blob_path(base["sha256"]).read_bytes()), "stacked"
        sha, size = store_bytes(data, max_bytes=64 * 1024 * 1024)
        asset = service.record_uploaded_asset(
            scope="episode",
            series_id=detail["series_id"],
            episode_ref=detail["id"],
            logical_path=slot["target"],
            sha256=sha,
            size_bytes=size,
            mime_type="image/jpeg",
            category="cover",
            meta={"auto": kind, "ratio": ratio},
            review_status="approved",
            actor=actor,
        )
        done.append({"ratio": ratio, "auto": kind, "asset_id": asset["id"]})
    return {"generated": done, "skipped": skipped, "overview": overview(detail["id"])}


def add_record(
    episode_ref: str,
    platform_id: str,
    *,
    url: str = "",
    published_at: str | None = None,
    note: str = "",
    series_id: str | None = None,
    actor: str = "owner",
) -> dict[str, Any]:
    p = PLATFORM_BY_ID.get(platform_id)
    if not p:
        raise HTTPException(status_code=404, detail=f"不支持的平台：{platform_id}")
    url = (url or "").strip()
    if url and not re.match(r"^https?://", url):
        m = LINK_RE.search(url)  # 抖音分享文案里夹着链接，直接粘整段也行
        url = m.group(0) if m else ""
    ts = now_iso()
    # Default to today on China time (the owner's clock); the web page always sends its local date.
    day = (published_at or "").strip()[:10] or datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d")
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", day):
        raise HTTPException(status_code=400, detail="发布日期格式应为 YYYY-MM-DD")
    with db_tx() as conn:
        row = service.resolve_episode_row(conn, episode_ref, series_id)
        rid = uuid.uuid4().hex
        conn.execute(
            "INSERT INTO publish_records (id, series_id, episode_id, platform, url, published_at, note, created_by, created_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (rid, row["series_id"], row["id"], platform_id, url, day, note.strip(), actor, ts),
        )
        if row["checkpoint_status"] != "published":
            conn.execute("UPDATE episodes SET checkpoint_status = 'published', updated_at = ? WHERE id = ?", (ts, row["id"]))
        log_activity(conn, row["series_id"], actor, "publish.record", f"已在{p['name']}发布", episode_id=row["id"], details={"platform": platform_id, "url": url})
        ep_id = row["id"]
    return overview(ep_id)


def delete_record(record_id: str, actor: str = "owner") -> dict[str, Any]:
    with db_tx() as conn:
        row = conn.execute("SELECT * FROM publish_records WHERE id = ?", (record_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="找不到这条发布记录")
        conn.execute("DELETE FROM publish_records WHERE id = ?", (record_id,))
        name = PLATFORM_BY_ID.get(row["platform"], {}).get("name", row["platform"])
        log_activity(conn, row["series_id"], actor, "publish.unrecord", f"删除{name}发布记录", episode_id=row["episode_id"])
        ep_id = row["episode_id"]
    return overview(ep_id)


def platform_names() -> dict[str, str]:
    return {p["id"]: p["name"] for p in PLATFORMS}


__all__ = [
    "PLATFORMS",
    "PUBLISH_DOCS",
    "PUBLISH_FILES",
    "overview",
    "save_kit",
    "generate_covers",
    "add_record",
    "delete_record",
    "missing_summary",
    "parse_kit",
    "render_kit",
    "kit_for",
    "parse_json_col",
]
