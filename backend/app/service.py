from __future__ import annotations

import json
import re
import sqlite3
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import HTTPException, status

from .db import db_tx, iso_z, log_activity, now_iso, parse_iso_z, parse_json_col
from .storage import infer_category, normalize_logical_path

STAGES = [
    {"stage": 0, "name": "选题与定位", "checkpoint": 1},
    {"stage": 1, "name": "资料调研", "checkpoint": None},
    {"stage": 2, "name": "口播稿", "checkpoint": 2},
    {"stage": 3, "name": "分镜", "checkpoint": 3},
    {"stage": 4, "name": "画风、角色与镜头图", "checkpoint": 4},
    {"stage": 5, "name": "配音与字幕对齐", "checkpoint": None},
    {"stage": 6, "name": "动画制作", "checkpoint": None},
    {"stage": 7, "name": "样片、封面与成片", "checkpoint": 5},
    {"stage": 8, "name": "质检与返工", "checkpoint": None},
    {"stage": 9, "name": "发布准备", "checkpoint": None},
]

STATUS_LABELS = {
    "working": "制作中",
    "waiting_review": "等待确认",
    "approved": "已确认",
    "changes_requested": "需要返工",
    "published": "已发布",
}

# Which file counts as the episode's cover / main video, in priority order.
COVER_PATHS = ["publish/cover.jpg", "out/cover.png", "out/cover.jpg", "public/assets/shots/cover-bg.png"]
VIDEO_PATHS = ["out/final.mp4", "out/shots/sample.mp4", "out/video.mp4"]
VIDEO_KIND = {"out/final.mp4": "final", "out/shots/sample.mp4": "sample", "out/video.mp4": "render"}

SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")


def validate_slug(value: str, label: str = "id") -> str:
    v = value.strip().lower()
    if not SLUG_RE.match(v):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"{label} 仅支持小写字母、数字、连字符和下划线（1–64 字符）：{value!r}",
        )
    return v


def _is_lock_active(row: sqlite3.Row) -> bool:
    if not row["locked_by"] or not row["lock_expires_at"]:
        return False
    try:
        exp = parse_iso_z(row["lock_expires_at"])
        return exp > datetime.now(timezone.utc)
    except ValueError:
        return False


def serialize_series(row: sqlite3.Row, counts: dict[str, int] | None = None) -> dict[str, Any]:
    data = {
        "id": row["id"],
        "name": row["name"],
        "short_name": row["short_name"],
        "description": row["description"],
        "config": parse_json_col(row["config_json"], {}),
        "user_style_md": row["user_style_md"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }
    if counts:
        data.update(counts)
    return data


def serialize_episode(row: sqlite3.Row, include_docs: bool = False) -> dict[str, Any]:
    has_docs = "docs_json" in row.keys()
    docs = parse_json_col(row["docs_json"], {}) if has_docs else {}
    lock_active = _is_lock_active(row)
    data: dict[str, Any] = {
        "id": row["id"],
        "series_id": row["series_id"],
        "slug": row["slug"],
        "episode_no": row["episode_no"],
        "title": row["title"],
        "topic": row["topic"],
        "stage": row["stage"],
        "checkpoint_status": row["checkpoint_status"],
        "checkpoint_no": row["checkpoint_no"],
        "checkpoint_note": row["checkpoint_note"],
        "handoff_md": row["handoff_md"],
        "doc_keys": sorted(docs.keys()) if has_docs else None,
        "locked_by": row["locked_by"] if lock_active else None,
        "locked_at": row["locked_at"] if lock_active else None,
        "lock_expires_at": row["lock_expires_at"] if lock_active else None,
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }
    if include_docs:
        data["docs"] = docs
    return data


def serialize_asset(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "scope": row["scope"],
        "series_id": row["series_id"],
        "episode_id": row["episode_id"],
        "logical_path": row["logical_path"],
        "category": row["category"],
        "shot_id": row["shot_id"],
        "version": row["version"],
        "is_active": bool(row["is_active"]),
        "review_status": row["review_status"],
        "review_note": row["review_note"],
        "sha256": row["sha256"],
        "size_bytes": row["size_bytes"],
        "mime_type": row["mime_type"],
        "meta": parse_json_col(row["meta_json"], {}),
        "created_by": row["created_by"],
        "created_at": row["created_at"],
        "url": f"/files/{row['id']}",
    }


def list_series_all() -> list[dict[str, Any]]:
    with db_tx() as conn:
        rows = conn.execute(
            """
            SELECT s.*,
                   COALESCE(e.n, 0) AS episode_count,
                   COALESCE(e.waiting, 0) AS waiting_review_count,
                   COALESCE(a.n, 0) AS series_asset_count
            FROM series s
            LEFT JOIN (
                SELECT series_id, COUNT(*) AS n, SUM(checkpoint_status = 'waiting_review') AS waiting
                FROM episodes GROUP BY series_id
            ) e ON e.series_id = s.id
            LEFT JOIN (
                SELECT series_id, COUNT(*) AS n FROM assets
                WHERE scope = 'series' AND is_active = 1 GROUP BY series_id
            ) a ON a.series_id = s.id
            ORDER BY s.updated_at DESC
            """
        ).fetchall()
        out = [
            serialize_series(
                r,
                {
                    "episode_count": r["episode_count"],
                    "waiting_review_count": r["waiting_review_count"],
                    "series_asset_count": r["series_asset_count"],
                },
            )
            for r in rows
        ]
        anchors = _series_anchor_ids(conn)
        for item in out:
            item["anchor_id"] = anchors.get(item["id"])
        return out


def _series_anchor_ids(conn: sqlite3.Connection) -> dict[str, str]:
    """One representative image per series: a style anchor first, then any shared image."""
    rows = conn.execute(
        """
        SELECT series_id, id FROM assets
        WHERE scope = 'series' AND is_active = 1 AND mime_type LIKE 'image/%'
        ORDER BY series_id,
                 CASE category WHEN 'style_anchor' THEN 0 WHEN 'character_sheet' THEN 1 ELSE 2 END,
                 logical_path ASC
        """
    ).fetchall()
    out: dict[str, str] = {}
    for r in rows:
        out.setdefault(r["series_id"], r["id"])
    return out


def get_series_by_id(series_id: str) -> dict[str, Any]:
    with db_tx() as conn:
        row = conn.execute("SELECT * FROM series WHERE id = ?", (series_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail=f"系列不存在：{series_id}")
        ep_cnt = conn.execute(
            "SELECT COUNT(*) FROM episodes WHERE series_id = ?", (series_id,)
        ).fetchone()[0]
        asset_cnt = conn.execute(
            "SELECT COUNT(*) FROM assets WHERE series_id = ? AND scope = 'series' AND is_active = 1",
            (series_id,),
        ).fetchone()[0]
        return serialize_series(row, {"episode_count": ep_cnt, "series_asset_count": asset_cnt})


def upsert_series(
    *,
    series_id: str,
    name: str,
    short_name: str = "",
    description: str = "",
    config: dict[str, Any] | None = None,
    user_style_md: str | None = None,
    actor: str = "owner",
    create_only: bool = False,
) -> dict[str, Any]:
    sid = validate_slug(series_id, "series_id")
    ts = now_iso()
    with db_tx() as conn:
        existing = conn.execute("SELECT * FROM series WHERE id = ?", (sid,)).fetchone()
        if existing and create_only:
            raise HTTPException(status_code=409, detail="已经有同名的项目了")
        if existing:
            new_name = name.strip() or existing["name"]
            new_short = short_name if short_name != "" else existing["short_name"]
            new_desc = description if description != "" else existing["description"]
            new_cfg = (
                json.dumps(config, ensure_ascii=False, indent=2)
                if config is not None
                else existing["config_json"]
            )
            new_style = user_style_md if user_style_md is not None else existing["user_style_md"]
            conn.execute(
                """
                UPDATE series
                SET name = ?, short_name = ?, description = ?, config_json = ?, user_style_md = ?, updated_at = ?
                WHERE id = ?
                """,
                (new_name, new_short, new_desc, new_cfg, new_style, ts, sid),
            )
            log_activity(conn, sid, actor, "series.update", f"更新系列配置：{new_name}")
        else:
            if not name.strip():
                raise HTTPException(status_code=400, detail="系列名称 name 不能为空")
            conn.execute(
                """
                INSERT INTO series (id, name, short_name, description, config_json, user_style_md, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    sid,
                    name.strip(),
                    short_name.strip() or name.strip(),
                    description.strip(),
                    json.dumps(config or {}, ensure_ascii=False, indent=2),
                    user_style_md or "",
                    ts,
                    ts,
                ),
            )
            log_activity(conn, sid, actor, "series.create", f"创建系列：{name.strip()}")
        row = conn.execute("SELECT * FROM series WHERE id = ?", (sid,)).fetchone()
        return serialize_series(row)


def patch_series(series_id: str, patch: dict[str, Any], actor: str = "owner") -> dict[str, Any]:
    """Partial update. Unlike upsert, an explicit empty string clears description / style."""
    ts = now_iso()
    with db_tx() as conn:
        row = conn.execute("SELECT * FROM series WHERE id = ?", (series_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail=f"系列不存在：{series_id}")
        updates: dict[str, Any] = {}
        if patch.get("name") is not None:
            name = str(patch["name"]).strip()
            if not name:
                raise HTTPException(status_code=400, detail="项目名称不能为空")
            updates["name"] = name
        for key in ("short_name", "description", "user_style_md"):
            if patch.get(key) is not None:
                updates[key] = str(patch[key]).strip() if key != "user_style_md" else str(patch[key])
        if patch.get("config") is not None:
            updates["config_json"] = json.dumps(patch["config"], ensure_ascii=False, indent=2)
        if updates:
            updates["updated_at"] = ts
            cols = ", ".join(f"{k} = ?" for k in updates)
            conn.execute(f"UPDATE series SET {cols} WHERE id = ?", (*updates.values(), series_id))
            log_activity(conn, series_id, actor, "series.update", f"更新系列：{updates.get('name', row['name'])}")
        row = conn.execute("SELECT * FROM series WHERE id = ?", (series_id,)).fetchone()
        return serialize_series(row)


def _unlink_orphan_blobs(conn: sqlite3.Connection, shas: set[str]) -> list[str]:
    """Of the given blobs, return those no asset row references any more (caller unlinks after commit)."""
    return [sha for sha in shas if not conn.execute("SELECT 1 FROM assets WHERE sha256 = ? LIMIT 1", (sha,)).fetchone()]


def _remove_blobs(shas: list[str]) -> None:
    from .storage import blob_path

    for sha in shas:
        try:
            blob_path(sha).unlink(missing_ok=True)
        except OSError:
            pass


def delete_series_by_id(series_id: str, actor: str = "owner") -> dict[str, Any]:
    """Delete a series with all its episodes, assets and comments (DB cascade) and free unshared files."""
    with db_tx() as conn:
        row = conn.execute("SELECT * FROM series WHERE id = ?", (series_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail=f"系列不存在：{series_id}")
        shas = {r[0] for r in conn.execute("SELECT DISTINCT sha256 FROM assets WHERE series_id = ?", (series_id,))}
        ep_cnt = conn.execute("SELECT COUNT(*) FROM episodes WHERE series_id = ?", (series_id,)).fetchone()[0]
        asset_cnt = conn.execute("SELECT COUNT(*) FROM assets WHERE series_id = ?", (series_id,)).fetchone()[0]
        conn.execute("DELETE FROM series WHERE id = ?", (series_id,))
        orphans = _unlink_orphan_blobs(conn, shas)
        log_activity(conn, series_id, actor, "series.delete", f"删除了系列 {row['name']}（{ep_cnt} 期，{asset_cnt} 个文件）")
    _remove_blobs(orphans)
    return {"deleted_episodes": ep_cnt, "deleted_assets": asset_cnt}


def resolve_episode_row(conn: sqlite3.Connection, episode_ref: str, series_id: str | None = None) -> sqlite3.Row:
    row = conn.execute("SELECT * FROM episodes WHERE id = ?", (episode_ref,)).fetchone()
    if row:
        return row
    if series_id:
        row = conn.execute(
            "SELECT * FROM episodes WHERE series_id = ? AND slug = ?",
            (series_id, episode_ref),
        ).fetchone()
        if row:
            return row
    else:
        rows = conn.execute("SELECT * FROM episodes WHERE slug = ?", (episode_ref,)).fetchall()
        if len(rows) == 1:
            return rows[0]
    raise HTTPException(status_code=404, detail=f"分集不存在：{episode_ref}")


def _case_order(paths: list[str], col: str = "logical_path", default: int = 50) -> str:
    whens = " ".join(f"WHEN '{p}' THEN {i}" for i, p in enumerate(paths, start=1))
    return f"CASE {col} {whens} ELSE {default} END"


_EPISODE_LIST_COLS = """
    e.id, e.series_id, e.slug, e.episode_no, e.title, e.topic, e.stage, e.checkpoint_status,
    e.checkpoint_no, e.checkpoint_note, e.handoff_md, e.locked_by, e.locked_at, e.lock_expires_at,
    e.created_at, e.updated_at
"""


def list_episodes(series_id: str | None = None, status: str | None = None) -> list[dict[str, Any]]:
    """One aggregated query: never touches docs_json, no per-episode round trips."""
    cover_in = ",".join(f"'{p}'" for p in COVER_PATHS)
    video_in = ",".join(f"'{p}'" for p in VIDEO_PATHS)
    where = []
    params: list[Any] = []
    if series_id:
        where.append("e.series_id = ?")
        params.append(series_id)
    if status:
        where.append("e.checkpoint_status = ?")
        params.append(status)
    where_sql = ("WHERE " + " AND ".join(where)) if where else ""
    order = "e.episode_no DESC, e.updated_at DESC" if series_id else "e.updated_at DESC"
    sql = f"""
        WITH act AS (
            SELECT episode_id, COUNT(*) AS n, SUM(review_status = 'rejected') AS rej
            FROM assets WHERE is_active = 1 AND episode_id IS NOT NULL GROUP BY episode_id
        ),
        cov AS (
            SELECT episode_id, id,
                   ROW_NUMBER() OVER (PARTITION BY episode_id ORDER BY {_case_order(COVER_PATHS, default=len(COVER_PATHS))}) AS rn
            FROM assets
            WHERE is_active = 1 AND episode_id IS NOT NULL
              AND (logical_path IN ({cover_in})
                   OR (category = 'cover' AND logical_path NOT LIKE 'qc/%' AND mime_type LIKE 'image/%'))
        ),
        vid AS (
            SELECT episode_id, id, logical_path, meta_json,
                   ROW_NUMBER() OVER (PARTITION BY episode_id ORDER BY {_case_order(VIDEO_PATHS)}) AS rn
            FROM assets
            WHERE is_active = 1 AND episode_id IS NOT NULL AND logical_path IN ({video_in})
        ),
        com AS (
            SELECT episode_id, COUNT(*) AS n FROM comments WHERE status = 'open' GROUP BY episode_id
        ),
        pub AS (
            SELECT episode_id, GROUP_CONCAT(DISTINCT platform) AS platforms FROM publish_records GROUP BY episode_id
        )
        SELECT {_EPISODE_LIST_COLS},
               s.name AS series_name,
               COALESCE(act.n, 0) AS asset_count, COALESCE(act.rej, 0) AS rejected_asset_count,
               cov.id AS cover_id, vid.id AS video_id, vid.logical_path AS video_path, vid.meta_json AS video_meta,
               COALESCE(com.n, 0) AS open_comment_count, pub.platforms AS published_platforms
        FROM episodes e
        JOIN series s ON s.id = e.series_id
        LEFT JOIN act ON act.episode_id = e.id
        LEFT JOIN cov ON cov.episode_id = e.id AND cov.rn = 1
        LEFT JOIN vid ON vid.episode_id = e.id AND vid.rn = 1
        LEFT JOIN com ON com.episode_id = e.id
        LEFT JOIN pub ON pub.episode_id = e.id
        {where_sql}
        ORDER BY {order}
    """
    with db_tx() as conn:
        rows = conn.execute(sql, params).fetchall()
    out = []
    for r in rows:
        item = serialize_episode(r, include_docs=False)
        item.pop("doc_keys", None)
        vmeta = parse_json_col(r["video_meta"], {}) if r["video_id"] else {}
        item.update(
            {
                "series_name": r["series_name"],
                "asset_count": r["asset_count"],
                "rejected_asset_count": r["rejected_asset_count"],
                "open_comment_count": r["open_comment_count"],
                "cover_id": r["cover_id"],
                "cover_url": f"/files/{r['cover_id']}" if r["cover_id"] else None,
                "has_final_video": bool(r["video_id"]),
                "final_video_url": f"/files/{r['video_id']}" if r["video_id"] else None,
                "video_kind": VIDEO_KIND.get(r["video_path"]) if r["video_id"] else None,
                "duration_sec": vmeta.get("duration_sec"),
                "published_platforms": sorted((r["published_platforms"] or "").split(",")) if r["published_platforms"] else [],
            }
        )
        out.append(item)
    return out


def get_episode_detail(episode_ref: str, series_id: str | None = None, include_docs: bool = True) -> dict[str, Any]:
    with db_tx() as conn:
        row = resolve_episode_row(conn, episode_ref, series_id)
        item = serialize_episode(row, include_docs=include_docs)
        ser = conn.execute("SELECT name FROM series WHERE id = ?", (row["series_id"],)).fetchone()
        item["series_name"] = ser["name"] if ser else row["series_id"]
        item["open_comment_count"] = conn.execute(
            "SELECT COUNT(*) FROM comments WHERE episode_id = ? AND status = 'open'", (row["id"],)
        ).fetchone()[0]
        assets = conn.execute(
            """
            SELECT * FROM assets
            WHERE episode_id = ?
            ORDER BY logical_path ASC, version DESC
            """,
            (row["id"],),
        ).fetchall()
        item["assets"] = [serialize_asset(a) for a in assets]
        return item


def create_episode(
    *,
    series_id: str,
    slug: str,
    title: str,
    episode_no: int | None = None,
    topic: str = "",
    handoff_md: str = "",
    actor: str = "owner",
) -> dict[str, Any]:
    ep_slug = validate_slug(slug, "slug")
    ts = now_iso()
    with db_tx() as conn:
        if not conn.execute("SELECT 1 FROM series WHERE id = ?", (series_id,)).fetchone():
            raise HTTPException(status_code=404, detail=f"系列不存在：{series_id}")
        if conn.execute(
            "SELECT 1 FROM episodes WHERE series_id = ? AND slug = ?",
            (series_id, ep_slug),
        ).fetchone():
            raise HTTPException(status_code=409, detail=f"分集 {ep_slug} 已存在")

        if episode_no is None:
            max_no = conn.execute(
                "SELECT COALESCE(MAX(episode_no), 0) FROM episodes WHERE series_id = ?",
                (series_id,),
            ).fetchone()[0]
            episode_no = int(max_no) + 1

        ep_id = f"{series_id}__{ep_slug}"
        conn.execute(
            """
            INSERT INTO episodes (
                id, series_id, slug, episode_no, title, topic, stage,
                checkpoint_status, checkpoint_no, checkpoint_note, handoff_md,
                docs_json, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, 0, 'working', NULL, '', ?, '{}', ?, ?)
            """,
            (ep_id, series_id, ep_slug, episode_no, title.strip() or ep_slug, topic.strip(), handoff_md, ts, ts),
        )
        log_activity(
            conn,
            series_id,
            actor,
            "episode.create",
            f"新建第 {episode_no} 期：{title.strip() or ep_slug} ({ep_slug})",
            episode_id=ep_id,
        )
        row = conn.execute("SELECT * FROM episodes WHERE id = ?", (ep_id,)).fetchone()
        return serialize_episode(row, include_docs=True)


def update_episode(
    episode_ref: str,
    patch: dict[str, Any],
    *,
    series_id: str | None = None,
    actor: str = "owner",
) -> dict[str, Any]:
    ts = now_iso()
    with db_tx() as conn:
        row = resolve_episode_row(conn, episode_ref, series_id)
        ep_id = row["id"]
        sid = row["series_id"]

        allowed = {
            "title",
            "topic",
            "episode_no",
            "stage",
            "checkpoint_status",
            "checkpoint_no",
            "checkpoint_note",
            "handoff_md",
        }
        updates: dict[str, Any] = {}
        for k, v in patch.items():
            if k in allowed:
                updates[k] = v

        if "stage" in updates:
            st = int(updates["stage"])
            if st < 0 or st > 9:
                raise HTTPException(status_code=400, detail="stage 必须在 0–9 之间")
            updates["stage"] = st

        if "checkpoint_status" in updates:
            valid_statuses = {"working", "waiting_review", "approved", "changes_requested", "published"}
            if updates["checkpoint_status"] not in valid_statuses:
                raise HTTPException(status_code=400, detail=f"无效的 checkpoint_status: {updates['checkpoint_status']}")

        if "docs" in patch and isinstance(patch["docs"], dict):
            existing_docs = parse_json_col(row["docs_json"], {})
            for dk, dv in patch["docs"].items():
                norm_k = normalize_logical_path(dk)
                if dv is None:
                    existing_docs.pop(norm_k, None)
                else:
                    existing_docs[norm_k] = str(dv)
            updates["docs_json"] = json.dumps(existing_docs, ensure_ascii=False)

        if updates:
            updates["updated_at"] = ts
            cols = ", ".join(f"{k} = ?" for k in updates.keys())
            conn.execute(
                f"UPDATE episodes SET {cols} WHERE id = ?",
                (*updates.values(), ep_id),
            )
            summary_parts = []
            if "stage" in patch:
                st_name = STAGES[int(patch["stage"])]["name"]
                summary_parts.append(f"进入「{st_name}」")
            if "checkpoint_status" in patch:
                summary_parts.append(f"状态改为「{STATUS_LABELS.get(patch['checkpoint_status'], patch['checkpoint_status'])}」")
            if "handoff_md" in patch:
                summary_parts.append("更新交接说明")
            if "docs" in patch:
                summary_parts.append(f"更新文档({', '.join(sorted(patch['docs'].keys()))})")
            if not summary_parts:
                summary_parts.append("更新分集信息")
            log_activity(
                conn,
                sid,
                actor,
                "episode.update",
                " / ".join(summary_parts),
                episode_id=ep_id,
                details={"fields": sorted(patch.keys())},
            )

        new_row = conn.execute("SELECT * FROM episodes WHERE id = ?", (ep_id,)).fetchone()
        return serialize_episode(new_row, include_docs=True)


def delete_episode_by_id(episode_ref: str, series_id: str | None = None, actor: str = "owner") -> dict[str, Any]:
    with db_tx() as conn:
        row = resolve_episode_row(conn, episode_ref, series_id)
        shas = {r[0] for r in conn.execute("SELECT DISTINCT sha256 FROM assets WHERE episode_id = ?", (row["id"],))}
        asset_cnt = conn.execute("SELECT COUNT(*) FROM assets WHERE episode_id = ?", (row["id"],)).fetchone()[0]
        conn.execute("DELETE FROM episodes WHERE id = ?", (row["id"],))
        orphans = _unlink_orphan_blobs(conn, shas)
        log_activity(conn, row["series_id"], actor, "episode.delete", f"删除了第 {row['episode_no']} 期：{row['title']}")
    _remove_blobs(orphans)
    return {"deleted_assets": asset_cnt}


def claim_episode(
    episode_ref: str,
    *,
    agent_name: str,
    ttl_minutes: int = 120,
    force: bool = False,
    series_id: str | None = None,
) -> dict[str, Any]:
    agent = agent_name.strip()
    if not agent:
        raise HTTPException(status_code=400, detail="agent_name 不能为空")
    ttl = max(5, min(int(ttl_minutes), 24 * 60))
    now = datetime.now(timezone.utc).replace(microsecond=0)
    exp = now + timedelta(minutes=ttl)

    with db_tx() as conn:
        row = resolve_episode_row(conn, episode_ref, series_id)
        if _is_lock_active(row) and row["locked_by"] != agent and not force:
            raise HTTPException(
                status_code=409,
                detail=f"该分集当前正由 {row['locked_by']} 认领中（到期 {row['lock_expires_at']}），如需接管请传 force=true。",
            )
        conn.execute(
            """
            UPDATE episodes
            SET locked_by = ?, locked_at = ?, lock_expires_at = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                agent,
                iso_z(now),
                iso_z(exp),
                iso_z(now),
                row["id"],
            ),
        )
        log_activity(
            conn,
            row["series_id"],
            agent,
            "episode.claim",
            f"{agent} 认领分集（有效期 {ttl} 分钟）" + (" [强制接管]" if force else ""),
            episode_id=row["id"],
        )
        updated = conn.execute("SELECT * FROM episodes WHERE id = ?", (row["id"],)).fetchone()
        return serialize_episode(updated, include_docs=False)


def release_episode(
    episode_ref: str,
    *,
    actor: str,
    handoff_md: str | None = None,
    stage: int | None = None,
    checkpoint_status: str | None = None,
    checkpoint_no: int | None = None,
    series_id: str | None = None,
) -> dict[str, Any]:
    ts = now_iso()
    with db_tx() as conn:
        row = resolve_episode_row(conn, episode_ref, series_id)
        sets = ["locked_by = NULL", "locked_at = NULL", "lock_expires_at = NULL", "updated_at = ?"]
        vals: list[Any] = [ts]
        if handoff_md is not None:
            sets.append("handoff_md = ?")
            vals.append(handoff_md)
        if stage is not None:
            sets.append("stage = ?")
            vals.append(int(stage))
        if checkpoint_status is not None:
            sets.append("checkpoint_status = ?")
            vals.append(checkpoint_status)
        if checkpoint_no is not None:
            sets.append("checkpoint_no = ?")
            vals.append(checkpoint_no)
        vals.append(row["id"])
        conn.execute(f"UPDATE episodes SET {', '.join(sets)} WHERE id = ?", vals)
        log_activity(
            conn,
            row["series_id"],
            actor,
            "episode.release",
            f"{actor} 释放认领并完成交接",
            episode_id=row["id"],
        )
        updated = conn.execute("SELECT * FROM episodes WHERE id = ?", (row["id"],)).fetchone()
        return serialize_episode(updated, include_docs=False)


def record_uploaded_asset(
    *,
    scope: str,
    series_id: str,
    episode_ref: str | None,
    logical_path: str,
    sha256: str,
    size_bytes: int,
    mime_type: str,
    category: str | None = None,
    shot_id: str = "",
    meta: dict[str, Any] | None = None,
    review_status: str = "pending",
    actor: str = "agent",
) -> dict[str, Any]:
    if scope not in ("series", "episode"):
        raise HTTPException(status_code=400, detail="scope 必须是 series 或 episode")
    norm_path = normalize_logical_path(logical_path)
    cat = (category or "").strip() or infer_category(norm_path, scope)
    ts = now_iso()
    if mime_type.startswith("video/") and not (meta or {}).get("duration_sec"):
        from .storage import blob_path, probe_mp4_duration

        try:
            dur = probe_mp4_duration(blob_path(sha256))
        except (OSError, ValueError):
            dur = None
        if dur:
            meta = {**(meta or {}), "duration_sec": dur}

    with db_tx() as conn:
        if not conn.execute("SELECT 1 FROM series WHERE id = ?", (series_id,)).fetchone():
            raise HTTPException(status_code=404, detail=f"系列不存在：{series_id}")
        ep_id: str | None = None
        if scope == "episode":
            if not episode_ref:
                raise HTTPException(status_code=400, detail="scope=episode 时必须提供 episode_id")
            ep_row = resolve_episode_row(conn, episode_ref, series_id)
            ep_id = ep_row["id"]
            series_id = ep_row["series_id"]

        # Check active version: if identical sha256 & meta already active, update metadata in-place without version bump
        if ep_id is None:
            active = conn.execute(
                """
                SELECT * FROM assets
                WHERE scope = 'series' AND series_id = ? AND episode_id IS NULL
                  AND logical_path = ? AND is_active = 1
                """,
                (series_id, norm_path),
            ).fetchone()
            max_ver = conn.execute(
                """
                SELECT COALESCE(MAX(version), 0) FROM assets
                WHERE scope = 'series' AND series_id = ? AND episode_id IS NULL AND logical_path = ?
                """,
                (series_id, norm_path),
            ).fetchone()[0]
        else:
            active = conn.execute(
                """
                SELECT * FROM assets
                WHERE scope = 'episode' AND series_id = ? AND episode_id = ?
                  AND logical_path = ? AND is_active = 1
                """,
                (series_id, ep_id, norm_path),
            ).fetchone()
            max_ver = conn.execute(
                """
                SELECT COALESCE(MAX(version), 0) FROM assets
                WHERE scope = 'episode' AND series_id = ? AND episode_id = ? AND logical_path = ?
                """,
                (series_id, ep_id, norm_path),
            ).fetchone()[0]

        if active and active["sha256"] == sha256:
            merged_meta = parse_json_col(active["meta_json"], {})
            if meta:
                merged_meta.update(meta)
            conn.execute(
                "UPDATE assets SET meta_json = ?, category = ?, shot_id = ? WHERE id = ?",
                (json.dumps(merged_meta, ensure_ascii=False), cat, shot_id or active["shot_id"], active["id"]),
            )
            row = conn.execute("SELECT * FROM assets WHERE id = ?", (active["id"],)).fetchone()
            out = serialize_asset(row)
            out["deduplicated"] = True
            return out

        # Deactivate previous active versions (never delete them!)
        if ep_id is None:
            conn.execute(
                """
                UPDATE assets SET is_active = 0
                WHERE scope = 'series' AND series_id = ? AND episode_id IS NULL AND logical_path = ?
                """,
                (series_id, norm_path),
            )
        else:
            conn.execute(
                """
                UPDATE assets SET is_active = 0
                WHERE scope = 'episode' AND series_id = ? AND episode_id = ? AND logical_path = ?
                """,
                (series_id, ep_id, norm_path),
            )

        asset_id = uuid.uuid4().hex
        new_ver = int(max_ver) + 1
        conn.execute(
            """
            INSERT INTO assets (
                id, scope, series_id, episode_id, logical_path, category, shot_id,
                version, is_active, review_status, review_note, sha256, size_bytes,
                mime_type, meta_json, created_by, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, '', ?, ?, ?, ?, ?, ?)
            """,
            (
                asset_id,
                scope,
                series_id,
                ep_id,
                norm_path,
                cat,
                shot_id,
                new_ver,
                review_status if review_status in ("pending", "approved", "rejected") else "pending",
                sha256,
                size_bytes,
                mime_type,
                json.dumps(meta or {}, ensure_ascii=False),
                actor,
                ts,
            ),
        )
        log_activity(
            conn,
            series_id,
            actor,
            "asset.upload",
            f"上传 {norm_path} (v{new_ver})",
            episode_id=ep_id,
            details={"asset_id": asset_id, "category": cat, "version": new_ver, "size_bytes": size_bytes},
        )
        row = conn.execute("SELECT * FROM assets WHERE id = ?", (asset_id,)).fetchone()
        out = serialize_asset(row)
        out["deduplicated"] = False
        return out


def list_assets(
    *,
    series_id: str | None = None,
    episode_ref: str | None = None,
    scope: str | None = None,
    active_only: bool = True,
    category: str | None = None,
) -> list[dict[str, Any]]:
    with db_tx() as conn:
        clauses = ["1=1"]
        params: list[Any] = []
        if series_id:
            clauses.append("series_id = ?")
            params.append(series_id)
        if episode_ref:
            ep = resolve_episode_row(conn, episode_ref, series_id)
            clauses.append("episode_id = ?")
            params.append(ep["id"])
        if scope:
            clauses.append("scope = ?")
            params.append(scope)
        if active_only:
            clauses.append("is_active = 1")
        if category:
            clauses.append("category = ?")
            params.append(category)

        rows = conn.execute(
            f"SELECT * FROM assets WHERE {' AND '.join(clauses)} ORDER BY logical_path ASC, version DESC",
            params,
        ).fetchall()
        return [serialize_asset(r) for r in rows]


def activate_asset_version(asset_id: str, actor: str = "owner") -> dict[str, Any]:
    with db_tx() as conn:
        row = conn.execute("SELECT * FROM assets WHERE id = ?", (asset_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="资产不存在")
        if row["episode_id"] is None:
            conn.execute(
                """
                UPDATE assets SET is_active = 0
                WHERE scope = ? AND series_id = ? AND episode_id IS NULL AND logical_path = ?
                """,
                (row["scope"], row["series_id"], row["logical_path"]),
            )
        else:
            conn.execute(
                """
                UPDATE assets SET is_active = 0
                WHERE scope = ? AND series_id = ? AND episode_id = ? AND logical_path = ?
                """,
                (row["scope"], row["series_id"], row["episode_id"], row["logical_path"]),
            )
        conn.execute("UPDATE assets SET is_active = 1 WHERE id = ?", (asset_id,))
        log_activity(
            conn,
            row["series_id"],
            actor,
            "asset.activate",
            f"切换 {row['logical_path']} 生效版本为 v{row['version']}",
            episode_id=row["episode_id"],
        )
        updated = conn.execute("SELECT * FROM assets WHERE id = ?", (asset_id,)).fetchone()
        return serialize_asset(updated)


def review_asset(
    asset_id: str,
    review_status: str,
    review_note: str = "",
    actor: str = "owner",
) -> dict[str, Any]:
    if review_status not in ("pending", "approved", "rejected"):
        raise HTTPException(status_code=400, detail="review_status 必须是 pending | approved | rejected")
    with db_tx() as conn:
        row = conn.execute("SELECT * FROM assets WHERE id = ?", (asset_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="资产不存在")
        conn.execute(
            "UPDATE assets SET review_status = ?, review_note = ? WHERE id = ?",
            (review_status, review_note.strip(), asset_id),
        )
        label = {"approved": "通过", "rejected": "打回", "pending": "重置待审"}[review_status]
        msg = f"{label} {row['logical_path']} (v{row['version']})"
        if review_note.strip():
            msg += f"：{review_note.strip()}"
        log_activity(
            conn,
            row["series_id"],
            actor,
            "asset.review",
            msg,
            episode_id=row["episode_id"],
        )
        updated = conn.execute("SELECT * FROM assets WHERE id = ?", (asset_id,)).fetchone()
        return serialize_asset(updated)


def list_activity(series_id: str | None = None, episode_ref: str | None = None, limit: int = 50) -> list[dict[str, Any]]:
    lim = max(1, min(int(limit), 200))
    with db_tx() as conn:
        clauses = ["1=1"]
        params: list[Any] = []
        if series_id:
            clauses.append("series_id = ?")
            params.append(series_id)
        if episode_ref:
            ep = resolve_episode_row(conn, episode_ref, series_id)
            clauses.append("episode_id = ?")
            params.append(ep["id"])
        params.append(lim)
        rows = conn.execute(
            f"SELECT * FROM activity_logs WHERE {' AND '.join(clauses)} ORDER BY id DESC LIMIT ?",
            params,
        ).fetchall()
        return [
            {
                "id": r["id"],
                "series_id": r["series_id"],
                "episode_id": r["episode_id"],
                "actor": r["actor"],
                "action": r["action"],
                "summary": r["summary"],
                "details": parse_json_col(r["details_json"], {}),
                "created_at": r["created_at"],
            }
            for r in rows
        ]


def delete_asset_by_id(asset_id: str, actor: str = "owner") -> dict[str, Any]:
    from .storage import blob_path

    with db_tx() as conn:
        row = conn.execute("SELECT * FROM assets WHERE id = ?", (asset_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="资产不存在")
        sha = row["sha256"]
        was_active = bool(row["is_active"])
        conn.execute("DELETE FROM assets WHERE id = ?", (asset_id,))
        if was_active:
            if row["episode_id"] is None:
                prev = conn.execute(
                    """
                    SELECT id FROM assets
                    WHERE scope = ? AND series_id = ? AND episode_id IS NULL AND logical_path = ?
                    ORDER BY version DESC LIMIT 1
                    """,
                    (row["scope"], row["series_id"], row["logical_path"]),
                ).fetchone()
            else:
                prev = conn.execute(
                    """
                    SELECT id FROM assets
                    WHERE scope = ? AND series_id = ? AND episode_id = ? AND logical_path = ?
                    ORDER BY version DESC LIMIT 1
                    """,
                    (row["scope"], row["series_id"], row["episode_id"], row["logical_path"]),
                ).fetchone()
            if prev:
                conn.execute("UPDATE assets SET is_active = 1 WHERE id = ?", (prev["id"],))
        log_activity(
            conn,
            row["series_id"],
            actor,
            "asset.delete",
            f"删除 {row['logical_path']} (v{row['version']})",
            episode_id=row["episode_id"],
        )
        still_used = conn.execute("SELECT 1 FROM assets WHERE sha256 = ? LIMIT 1", (sha,)).fetchone()
    if not still_used:
        try:
            blob_path(sha).unlink(missing_ok=True)
        except OSError:
            pass
    return {"ok": True, "deleted_id": asset_id}


def batch_review_assets(
    asset_ids: list[str],
    review_status: str,
    review_note: str = "",
    actor: str = "owner",
) -> dict[str, Any]:
    if review_status not in ("pending", "approved", "rejected"):
        raise HTTPException(status_code=400, detail="review_status 必须是 pending | approved | rejected")
    if not asset_ids:
        return {"updated": 0}
    with db_tx() as conn:
        placeholders = ",".join("?" for _ in asset_ids)
        rows = conn.execute(
            f"SELECT id, series_id, episode_id FROM assets WHERE id IN ({placeholders})",
            asset_ids,
        ).fetchall()
        conn.execute(
            f"UPDATE assets SET review_status = ?, review_note = ? WHERE id IN ({placeholders})",
            (review_status, review_note.strip(), *asset_ids),
        )
        if rows:
            label = {"approved": "批量通过", "rejected": "批量打回", "pending": "批量重置"}[review_status]
            log_activity(
                conn,
                rows[0]["series_id"],
                actor,
                "asset.batch_review",
                f"{label} {len(rows)} 项资产",
                episode_id=rows[0]["episode_id"],
            )
    return {"updated": len(rows)}


def get_hub_stats() -> dict[str, Any]:
    with db_tx() as conn:
        series_count = conn.execute("SELECT COUNT(*) FROM series").fetchone()[0]
        episode_count = conn.execute("SELECT COUNT(*) FROM episodes").fetchone()[0]
        waiting_review_count = conn.execute(
            "SELECT COUNT(*) FROM episodes WHERE checkpoint_status = 'waiting_review'"
        ).fetchone()[0]
        published_count = conn.execute(
            "SELECT COUNT(*) FROM episodes WHERE checkpoint_status = 'published'"
        ).fetchone()[0]
        active_assets = conn.execute("SELECT COUNT(*) FROM assets WHERE is_active = 1").fetchone()[0]
        total_versions = conn.execute("SELECT COUNT(*) FROM assets").fetchone()[0]
        logical_bytes = conn.execute("SELECT COALESCE(SUM(size_bytes), 0) FROM assets").fetchone()[0]
        unique_bytes = conn.execute(
            "SELECT COALESCE(SUM(sz), 0) FROM (SELECT MAX(size_bytes) AS sz FROM assets GROUP BY sha256)"
        ).fetchone()[0]
        return {
            "series_count": series_count,
            "episode_count": episode_count,
            "waiting_review_count": waiting_review_count,
            "published_count": published_count,
            "active_assets": active_assets,
            "total_versions": total_versions,
            "logical_bytes": logical_bytes,
            "unique_bytes": unique_bytes,
            "saved_bytes": max(0, logical_bytes - unique_bytes),
        }


# ---------- Docs (fetch only the ones a view needs) ----------

def get_episode_docs(episode_ref: str, keys: list[str] | None = None, series_id: str | None = None) -> dict[str, Any]:
    with db_tx() as conn:
        row = resolve_episode_row(conn, episode_ref, series_id)
        docs = parse_json_col(row["docs_json"], {})
    if keys:
        docs = {k: docs[k] for k in keys if k in docs}
    return {"episode_id": row["id"], "docs": docs}


# ---------- Timecode comments ----------

def _fmt_t(sec: float) -> str:
    sec = max(0, int(round(sec)))
    h, rem = divmod(sec, 3600)
    m, s = divmod(rem, 60)
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m:02d}:{s:02d}"


def serialize_comment(r: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": r["id"],
        "series_id": r["series_id"],
        "episode_id": r["episode_id"],
        "video_asset_id": r["video_asset_id"],
        "video_label": r["video_label"],
        "t_seconds": r["t_seconds"],
        "timecode": _fmt_t(r["t_seconds"]),
        "text": r["text"],
        "status": r["status"],
        "author": r["author"],
        "resolve_note": r["resolve_note"],
        "resolved_by": r["resolved_by"],
        "resolved_at": r["resolved_at"],
        "created_at": r["created_at"],
        "updated_at": r["updated_at"],
    }


def list_comments(episode_ref: str, status: str | None = "all", series_id: str | None = None) -> list[dict[str, Any]]:
    with db_tx() as conn:
        ep = resolve_episode_row(conn, episode_ref, series_id)
        if status in ("open", "resolved"):
            rows = conn.execute(
                "SELECT * FROM comments WHERE episode_id = ? AND status = ? ORDER BY t_seconds, created_at",
                (ep["id"], status),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM comments WHERE episode_id = ? ORDER BY t_seconds, created_at", (ep["id"],)
            ).fetchall()
        return [serialize_comment(r) for r in rows]


def add_comment(
    episode_ref: str,
    *,
    t_seconds: float,
    text: str,
    video_asset_id: str | None = None,
    video_label: str = "",
    actor: str = "owner",
    series_id: str | None = None,
) -> dict[str, Any]:
    body = (text or "").strip()
    if not body:
        raise HTTPException(status_code=400, detail="留言内容不能为空")
    if len(body) > 4000:
        raise HTTPException(status_code=400, detail="留言太长了（最多 4000 字）")
    t = max(0.0, float(t_seconds or 0))
    ts = now_iso()
    cid = uuid.uuid4().hex
    with db_tx() as conn:
        ep = resolve_episode_row(conn, episode_ref, series_id)
        conn.execute(
            """
            INSERT INTO comments (id, series_id, episode_id, video_asset_id, video_label, t_seconds, text,
                                  status, author, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)
            """,
            (cid, ep["series_id"], ep["id"], video_asset_id, video_label, t, body, actor, ts, ts),
        )
        conn.execute("UPDATE episodes SET updated_at = ? WHERE id = ?", (ts, ep["id"]))
        log_activity(conn, ep["series_id"], actor, "comment.add", f"在 {_fmt_t(t)} 留言：{body[:60]}", episode_id=ep["id"],
                     details={"comment_id": cid})
        row = conn.execute("SELECT * FROM comments WHERE id = ?", (cid,)).fetchone()
        return serialize_comment(row)


def update_comment(
    comment_id: str,
    *,
    status: str | None = None,
    text: str | None = None,
    resolve_note: str | None = None,
    actor: str = "owner",
) -> dict[str, Any]:
    ts = now_iso()
    with db_tx() as conn:
        row = conn.execute("SELECT * FROM comments WHERE id = ?", (comment_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="留言不存在")
        sets: list[str] = ["updated_at = ?"]
        vals: list[Any] = [ts]
        if text is not None:
            if not text.strip():
                raise HTTPException(status_code=400, detail="留言内容不能为空")
            sets.append("text = ?")
            vals.append(text.strip())
        if resolve_note is not None:
            sets.append("resolve_note = ?")
            vals.append(resolve_note.strip())
        summary = "修改了留言"
        if status is not None:
            if status not in ("open", "resolved"):
                raise HTTPException(status_code=400, detail="status 只能是 open 或 resolved")
            sets.append("status = ?")
            vals.append(status)
            if status == "resolved":
                sets += ["resolved_by = ?", "resolved_at = ?"]
                vals += [actor, ts]
                summary = f"处理完 {_fmt_t(row['t_seconds'])} 的留言"
            else:
                sets += ["resolved_by = NULL", "resolved_at = NULL"]
                summary = f"重新打开 {_fmt_t(row['t_seconds'])} 的留言"
        vals.append(comment_id)
        conn.execute(f"UPDATE comments SET {', '.join(sets)} WHERE id = ?", vals)
        conn.execute("UPDATE episodes SET updated_at = ? WHERE id = ?", (ts, row["episode_id"]))
        log_activity(conn, row["series_id"], actor, "comment.update", summary, episode_id=row["episode_id"],
                     details={"comment_id": comment_id})
        new_row = conn.execute("SELECT * FROM comments WHERE id = ?", (comment_id,)).fetchone()
        return serialize_comment(new_row)


def delete_comment(comment_id: str, actor: str = "owner") -> dict[str, Any]:
    with db_tx() as conn:
        row = conn.execute("SELECT * FROM comments WHERE id = ?", (comment_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="留言不存在")
        conn.execute("DELETE FROM comments WHERE id = ?", (comment_id,))
        log_activity(conn, row["series_id"], actor, "comment.delete", f"删除了 {_fmt_t(row['t_seconds'])} 的留言",
                     episode_id=row["episode_id"])
    return {"ok": True}


# ---------- Change feed (cheap polling for the web UI) ----------

def get_changes(since: int | None) -> dict[str, Any]:
    """rev is the newest activity id; every meaningful write logs activity, so it moves on every change."""
    with db_tx() as conn:
        rev = conn.execute("SELECT COALESCE(MAX(id), 0) FROM activity_logs").fetchone()[0]
        if since is None or since == rev:
            return {"rev": rev, "changed": False, "episode_ids": [], "series_ids": []}
        if since > rev:
            return {"rev": rev, "changed": True, "full": True, "episode_ids": [], "series_ids": []}
        rows = conn.execute(
            "SELECT DISTINCT series_id, episode_id FROM activity_logs WHERE id > ? LIMIT 500", (since,)
        ).fetchall()
    return {
        "rev": rev,
        "changed": True,
        "episode_ids": sorted({r["episode_id"] for r in rows if r["episode_id"]}),
        "series_ids": sorted({r["series_id"] for r in rows if r["series_id"]}),
    }


# ---------- Resume: everything an agent needs to pick an episode back up ----------

def resume_episode(episode_ref: str, series_id: str | None = None) -> dict[str, Any]:
    with db_tx() as conn:
        row = resolve_episode_row(conn, episode_ref, series_id)
        ep = serialize_episode(row, include_docs=False)
        rejected = conn.execute(
            """
            SELECT id, logical_path, shot_id, version, review_note, category FROM assets
            WHERE episode_id = ? AND is_active = 1 AND review_status = 'rejected'
            ORDER BY logical_path
            """,
            (row["id"],),
        ).fetchall()
        pending_cnt = conn.execute(
            "SELECT COUNT(*) FROM assets WHERE episode_id = ? AND is_active = 1 AND review_status = 'pending'"
            " AND category IN ('shot_image', 'cover', 'character_sheet', 'style_anchor')",
            (row["id"],),
        ).fetchone()[0]
        comments = conn.execute(
            "SELECT * FROM comments WHERE episode_id = ? AND status = 'open' ORDER BY t_seconds", (row["id"],)
        ).fetchall()
        present = {
            r["logical_path"]
            for r in conn.execute(
                "SELECT logical_path FROM assets WHERE episode_id = ? AND is_active = 1 AND logical_path IN (?, ?, ?)",
                (row["id"], *VIDEO_PATHS),
            ).fetchall()
        }
        recent = conn.execute(
            "SELECT actor, summary, created_at FROM activity_logs WHERE episode_id = ? ORDER BY id DESC LIMIT 8",
            (row["id"],),
        ).fetchall()

    stage = int(row["stage"])
    stage_meta = STAGES[stage]
    next_stage = STAGES[stage + 1] if stage + 1 < len(STAGES) else None
    status = row["checkpoint_status"]
    todos: list[str] = []
    if row["checkpoint_note"] and status == "changes_requested":
        todos.append(f"按审片意见返工：{row['checkpoint_note']}")
    for c in comments:
        todos.append(f"[留言 {c['id']}] 成片 {_fmt_t(c['t_seconds'])} 处：{c['text']}")
    for a in rejected:
        label = a["shot_id"] or a["logical_path"]
        todos.append(f"[打回 {a['id']}] 重做 {label}（第 {a['version']} 版）" + (f"：{a['review_note']}" if a["review_note"] else ""))

    if ep["locked_by"]:
        next_step = (
            f"这一期正由 {ep['locked_by']} 占用（到 {ep['lock_expires_at']}）。"
            "如果就是你自己，可以直接继续；否则先等它释放，确实需要接管时再用 hub_claim_episode(force=true)。"
        )
    elif todos:
        next_step = (
            f"先返工：共 {len(todos)} 项（见 todos）。重做的图/视频用 hub_upload_file 传同一路径（会自动成为新版本），"
            "每处理完一条留言调用 hub_resolve_comment，全部完成后用 hub_release_episode 把状态设为 waiting_review 并写清交接说明。"
        )
    elif status == "waiting_review":
        cp = row["checkpoint_no"] or stage_meta["checkpoint"]
        next_step = f"正在等主人确认" + (f"第 {cp} 个确认点" if cp else "") + f"（{stage_meta['name']}）。先不要往下做，等状态变成 approved 或 changes_requested。"
    elif status == "published":
        next_step = "这一期已经发布，制作上没有待办。"
    elif status == "approved":
        if next_stage:
            next_step = f"当前阶段「{stage_meta['name']}」已确认，进入下一阶段「{next_stage['name']}」：先 hub_claim_episode，再把 stage 改为 {stage + 1}。"
        else:
            next_step = "全部阶段已确认，可以整理发布，完成后把状态设为 published。"
    else:
        next_step = f"继续当前阶段「{stage_meta['name']}」。先 hub_claim_episode 认领，再按交接说明接着做。"
        if stage_meta["checkpoint"]:
            next_step += f" 这一阶段做完后需要主人确认（第 {stage_meta['checkpoint']} 个确认点）：release 时设 checkpoint_status=waiting_review。"
    if pending_cnt and status not in ("published",):
        next_step += f"（另有 {pending_cnt} 张图还没被审，不影响继续。）"
    publish_todo: list[str] = []
    if "out/final.mp4" in present:
        from . import publish

        publish_todo = publish.missing_summary(row["id"])
        if publish_todo and not todos and status != "waiting_review":
            next_step += (
                f" 发布包还差 {len(publish_todo)} 项（见 publish_todo）：文案用 hub_save_publish_kit 按平台写，"
                "4:3 / 3:4 封面可以先用 hub_make_covers 自动生成，正式竖封面最好按封面配方渲染后传到 publish/cover-3x4.jpg。"
            )

    return {
        "episode_id": row["id"],
        "series_id": row["series_id"],
        "slug": row["slug"],
        "title": row["title"],
        "episode_no": row["episode_no"],
        "stage": stage,
        "stage_name": stage_meta["name"],
        "next_stage": {"stage": stage + 1, "name": next_stage["name"]} if next_stage else None,
        "checkpoint_status": status,
        "checkpoint_status_label": STATUS_LABELS.get(status, status),
        "checkpoint_no": row["checkpoint_no"],
        "checkpoint_note": row["checkpoint_note"],
        "locked_by": ep["locked_by"],
        "lock_expires_at": ep["lock_expires_at"],
        "handoff_md": row["handoff_md"],
        "doc_keys": ep["doc_keys"],
        "videos": {VIDEO_KIND[p]: (p in present) for p in VIDEO_PATHS},
        "rejected_assets": [
            {
                "asset_id": a["id"],
                "logical_path": a["logical_path"],
                "shot_id": a["shot_id"],
                "version": a["version"],
                "note": a["review_note"],
            }
            for a in rejected
        ],
        "open_comments": [
            {"comment_id": c["id"], "t_seconds": c["t_seconds"], "timecode": _fmt_t(c["t_seconds"]), "text": c["text"],
             "video_label": c["video_label"]}
            for c in comments
        ],
        "todos": todos,
        "publish_todo": publish_todo,
        "recent_activity": [dict(r) for r in recent],
        "suggested_next_step": next_step,
    }


def find_asset(
    *,
    asset_id: str | None = None,
    series_id: str | None = None,
    episode_ref: str | None = None,
    logical_path: str | None = None,
    version: int | None = None,
) -> dict[str, Any]:
    """Locate one asset by id, or by (episode | series) + logical_path (+ optional version; default = current)."""
    with db_tx() as conn:
        if asset_id:
            row = conn.execute("SELECT * FROM assets WHERE id = ?", (asset_id,)).fetchone()
        else:
            if not logical_path:
                raise HTTPException(status_code=400, detail="需要 asset_id，或 logical_path 加 episode_id / series_id")
            lp = normalize_logical_path(logical_path)
            ver_sql = "version = ?" if version else "is_active = 1"
            if episode_ref:
                ep = resolve_episode_row(conn, episode_ref, series_id)
                args: list[Any] = [ep["id"], lp] + ([int(version)] if version else [])
                row = conn.execute(
                    f"SELECT * FROM assets WHERE episode_id = ? AND logical_path = ? AND {ver_sql} ORDER BY version DESC LIMIT 1",
                    args,
                ).fetchone()
            elif series_id:
                args = [series_id, lp] + ([int(version)] if version else [])
                row = conn.execute(
                    f"SELECT * FROM assets WHERE scope = 'series' AND series_id = ? AND episode_id IS NULL"
                    f" AND logical_path = ? AND {ver_sql} ORDER BY version DESC LIMIT 1",
                    args,
                ).fetchone()
            else:
                raise HTTPException(status_code=400, detail="需要 episode_id 或 series_id")
        if not row:
            raise HTTPException(status_code=404, detail="资产不存在")
        return serialize_asset(row)
