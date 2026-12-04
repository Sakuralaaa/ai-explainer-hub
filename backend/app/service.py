from __future__ import annotations

import json
import re
import sqlite3
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import HTTPException, status

from .db import db_tx, log_activity, now_iso, parse_json_col
from .storage import infer_category, normalize_logical_path

STAGES = [
    {"stage": 0, "name": "选题与系列定位", "checkpoint": 1},
    {"stage": 1, "name": "联网调研", "checkpoint": None},
    {"stage": 2, "name": "口播稿", "checkpoint": 2},
    {"stage": 3, "name": "分镜与 shots.json", "checkpoint": 3},
    {"stage": 4, "name": "风格锚 / 角色 / 镜头图", "checkpoint": 4},
    {"stage": 5, "name": "配音与逐字对齐", "checkpoint": None},
    {"stage": 6, "name": "Remotion 动画", "checkpoint": None},
    {"stage": 7, "name": "样片 / 封面 / 成片", "checkpoint": 5},
    {"stage": 8, "name": "质检与返工", "checkpoint": None},
    {"stage": 9, "name": "B 站发布包", "checkpoint": None},
]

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
        exp = datetime.fromisoformat(row["lock_expires_at"].replace("Z", "+00:00"))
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
    docs = parse_json_col(row["docs_json"], {})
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
        "doc_keys": sorted(docs.keys()),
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
        rows = conn.execute("SELECT * FROM series ORDER BY updated_at DESC").fetchall()
        out = []
        for r in rows:
            ep_cnt = conn.execute(
                "SELECT COUNT(*) FROM episodes WHERE series_id = ?", (r["id"],)
            ).fetchone()[0]
            waiting_cnt = conn.execute(
                "SELECT COUNT(*) FROM episodes WHERE series_id = ? AND checkpoint_status = 'waiting_review'",
                (r["id"],),
            ).fetchone()[0]
            asset_cnt = conn.execute(
                "SELECT COUNT(*) FROM assets WHERE series_id = ? AND scope = 'series' AND is_active = 1",
                (r["id"],),
            ).fetchone()[0]
            out.append(
                serialize_series(
                    r,
                    {
                        "episode_count": ep_cnt,
                        "waiting_review_count": waiting_cnt,
                        "series_asset_count": asset_cnt,
                    },
                )
            )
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
) -> dict[str, Any]:
    sid = validate_slug(series_id, "series_id")
    ts = now_iso()
    with db_tx() as conn:
        existing = conn.execute("SELECT * FROM series WHERE id = ?", (sid,)).fetchone()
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


def delete_series_by_id(series_id: str) -> None:
    with db_tx() as conn:
        cur = conn.execute("DELETE FROM series WHERE id = ?", (series_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail=f"系列不存在：{series_id}")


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


def list_episodes(series_id: str | None = None) -> list[dict[str, Any]]:
    with db_tx() as conn:
        if series_id:
            rows = conn.execute(
                "SELECT * FROM episodes WHERE series_id = ? ORDER BY episode_no DESC, updated_at DESC",
                (series_id,),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM episodes ORDER BY updated_at DESC"
            ).fetchall()
        out = []
        for r in rows:
            item = serialize_episode(r, include_docs=False)
            asset_cnt = conn.execute(
                "SELECT COUNT(*) FROM assets WHERE episode_id = ? AND is_active = 1",
                (r["id"],),
            ).fetchone()[0]
            rejected_cnt = conn.execute(
                "SELECT COUNT(*) FROM assets WHERE episode_id = ? AND is_active = 1 AND review_status = 'rejected'",
                (r["id"],),
            ).fetchone()[0]
            cover_row = conn.execute(
                """
                SELECT id FROM assets
                WHERE episode_id = ? AND is_active = 1
                  AND logical_path IN ('publish/cover.jpg', 'out/cover.png', 'public/assets/shots/cover-bg.png')
                ORDER BY CASE logical_path
                    WHEN 'publish/cover.jpg' THEN 1
                    WHEN 'out/cover.png' THEN 2
                    ELSE 3 END
                LIMIT 1
                """,
                (r["id"],),
            ).fetchone()
            final_row = conn.execute(
                """
                SELECT id, size_bytes FROM assets
                WHERE episode_id = ? AND is_active = 1
                  AND logical_path IN ('out/final.mp4', 'out/shots/sample.mp4', 'out/video.mp4')
                ORDER BY CASE logical_path
                    WHEN 'out/final.mp4' THEN 1
                    WHEN 'out/shots/sample.mp4' THEN 2
                    ELSE 3 END
                LIMIT 1
                """,
                (r["id"],),
            ).fetchone()
            item["asset_count"] = asset_cnt
            item["rejected_asset_count"] = rejected_cnt
            item["cover_url"] = f"/files/{cover_row['id']}" if cover_row else None
            item["has_final_video"] = bool(final_row)
            item["final_video_url"] = f"/files/{final_row['id']}" if final_row else None
            out.append(item)
        return out


def get_episode_detail(episode_ref: str, series_id: str | None = None, include_docs: bool = True) -> dict[str, Any]:
    with db_tx() as conn:
        row = resolve_episode_row(conn, episode_ref, series_id)
        item = serialize_episode(row, include_docs=include_docs)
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
                summary_parts.append(f"阶段→{patch['stage']}")
            if "checkpoint_status" in patch:
                summary_parts.append(f"状态→{patch['checkpoint_status']}")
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


def delete_episode_by_id(episode_ref: str, series_id: str | None = None) -> None:
    with db_tx() as conn:
        row = resolve_episode_row(conn, episode_ref, series_id)
        conn.execute("DELETE FROM episodes WHERE id = ?", (row["id"],))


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
                now.isoformat().replace("+00:00", "Z"),
                exp.isoformat().replace("+00:00", "Z"),
                now.isoformat().replace("+00:00", "Z"),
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
