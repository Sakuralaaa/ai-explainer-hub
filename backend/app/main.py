from __future__ import annotations

import io
import json
import uuid
import zipfile
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, File, Form, HTTPException, Query, Request, Response, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, PlainTextResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import mcp, service
from .auth import (
    AuthPrincipal,
    authenticate_request,
    check_login_rate_limit,
    clear_login_failures,
    clear_session_cookie,
    generate_api_token,
    record_login_failure,
    require_auth,
    set_session_cookie,
    verify_password,
)
from .config import get_settings
from .db import db_tx, init_db, now_iso
from .storage import blob_path, guess_mime, store_stream


@asynccontextmanager
async def lifespan(_: FastAPI):
    settings = get_settings()
    settings.validate_startup()
    init_db()
    yield


app = FastAPI(title="AI Explainer Hub", version="0.1.0", lifespan=lifespan)
app.include_router(mcp.router)


# ---------- Pydantic payloads ----------

class LoginBody(BaseModel):
    password: str


class CreateTokenBody(BaseModel):
    name: str = Field(..., min_length=1, max_length=64)


class SeriesUpsertBody(BaseModel):
    id: str
    name: str
    short_name: str = ""
    description: str = ""
    config: dict[str, Any] | None = None
    user_style_md: str | None = None


class SeriesPatchBody(BaseModel):
    name: str | None = None
    short_name: str | None = None
    description: str | None = None
    config: dict[str, Any] | None = None
    user_style_md: str | None = None


class EpisodeCreateBody(BaseModel):
    series_id: str
    slug: str
    title: str
    episode_no: int | None = None
    topic: str = ""
    handoff_md: str = ""


class EpisodePatchBody(BaseModel):
    title: str | None = None
    topic: str | None = None
    episode_no: int | None = None
    stage: int | None = None
    checkpoint_status: str | None = None
    checkpoint_no: int | None = None
    checkpoint_note: str | None = None
    handoff_md: str | None = None
    docs: dict[str, str | None] | None = None


class ClaimBody(BaseModel):
    agent_name: str = ""
    ttl_minutes: int = 120
    force: bool = False


class ReleaseBody(BaseModel):
    handoff_md: str | None = None
    stage: int | None = None
    checkpoint_status: str | None = None
    checkpoint_no: int | None = None


class AssetReviewBody(BaseModel):
    review_status: str
    review_note: str = ""


class BatchReviewBody(BaseModel):
    asset_ids: list[str]
    review_status: str
    review_note: str = ""


# ---------- Health & Auth ----------

@app.get("/healthz")
def healthz() -> dict[str, Any]:
    return {"ok": True, "service": "ai-explainer-hub", "version": "0.2.0"}


@app.get("/api/stats")
def api_stats(_: AuthPrincipal = Depends(require_auth)) -> dict[str, Any]:
    return service.get_hub_stats()


@app.get("/api/auth/status")
def auth_status(request: Request) -> dict[str, Any]:
    principal = authenticate_request(request)
    return {
        "authenticated": principal is not None,
        "actor": principal.actor if principal else None,
        "kind": principal.kind if principal else None,
        "stages": service.STAGES,
    }


@app.post("/api/auth/login")
def login(body: LoginBody, request: Request, response: Response) -> dict[str, Any]:
    check_login_rate_limit(request)
    if not verify_password(body.password):
        record_login_failure(request)
        raise HTTPException(status_code=401, detail="访问密码不正确。")
    clear_login_failures(request)
    set_session_cookie(request, response)
    return {"ok": True, "actor": "owner"}


@app.post("/api/auth/logout")
def logout(response: Response) -> dict[str, Any]:
    clear_session_cookie(response)
    return {"ok": True}


# ---------- API Tokens (for CLI & MCP) ----------

@app.get("/api/tokens")
def list_tokens(_: AuthPrincipal = Depends(require_auth)) -> dict[str, Any]:
    with db_tx() as conn:
        rows = conn.execute(
            "SELECT id, name, token_prefix, last_used_at, created_at, revoked_at FROM api_tokens ORDER BY created_at DESC"
        ).fetchall()
        return {
            "tokens": [dict(r) for r in rows],
            "has_env_token": bool(get_settings().env_api_token),
        }


@app.post("/api/tokens")
def create_token(body: CreateTokenBody, _: AuthPrincipal = Depends(require_auth)) -> dict[str, Any]:
    raw, prefix, digest = generate_api_token()
    tid = uuid.uuid4().hex
    ts = now_iso()
    with db_tx() as conn:
        conn.execute(
            "INSERT INTO api_tokens (id, name, token_prefix, token_hash, created_at) VALUES (?, ?, ?, ?, ?)",
            (tid, body.name.strip(), prefix, digest, ts),
        )
    return {"id": tid, "name": body.name.strip(), "token": raw, "token_prefix": prefix, "created_at": ts}


@app.delete("/api/tokens/{token_id}")
def revoke_token(token_id: str, _: AuthPrincipal = Depends(require_auth)) -> dict[str, Any]:
    with db_tx() as conn:
        cur = conn.execute(
            "UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL",
            (now_iso(), token_id),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Token 不存在或已吊销")
    return {"ok": True}


# ---------- Series ----------

@app.get("/api/series")
def api_list_series(_: AuthPrincipal = Depends(require_auth)) -> dict[str, Any]:
    return {"series": service.list_series_all()}


@app.post("/api/series")
def api_create_or_upsert_series(
    body: SeriesUpsertBody, principal: AuthPrincipal = Depends(require_auth)
) -> dict[str, Any]:
    return service.upsert_series(
        series_id=body.id,
        name=body.name,
        short_name=body.short_name,
        description=body.description,
        config=body.config,
        user_style_md=body.user_style_md,
        actor=principal.actor,
    )


@app.get("/api/series/{series_id}")
def api_get_series(series_id: str, _: AuthPrincipal = Depends(require_auth)) -> dict[str, Any]:
    s = service.get_series_by_id(series_id)
    s["assets"] = service.list_assets(series_id=series_id, scope="series", active_only=False)
    return s


@app.patch("/api/series/{series_id}")
def api_patch_series(
    series_id: str, body: SeriesPatchBody, principal: AuthPrincipal = Depends(require_auth)
) -> dict[str, Any]:
    cur = service.get_series_by_id(series_id)
    return service.upsert_series(
        series_id=series_id,
        name=body.name if body.name is not None else cur["name"],
        short_name=body.short_name if body.short_name is not None else cur["short_name"],
        description=body.description if body.description is not None else cur["description"],
        config=body.config,
        user_style_md=body.user_style_md,
        actor=principal.actor,
    )


@app.delete("/api/series/{series_id}")
def api_delete_series(series_id: str, _: AuthPrincipal = Depends(require_auth)) -> dict[str, Any]:
    service.delete_series_by_id(series_id)
    return {"ok": True}


# ---------- Episodes ----------

@app.get("/api/episodes")
def api_list_episodes(
    series_id: str | None = None, _: AuthPrincipal = Depends(require_auth)
) -> dict[str, Any]:
    return {"episodes": service.list_episodes(series_id=series_id)}


@app.post("/api/episodes")
def api_create_episode(
    body: EpisodeCreateBody, principal: AuthPrincipal = Depends(require_auth)
) -> dict[str, Any]:
    return service.create_episode(
        series_id=body.series_id,
        slug=body.slug,
        title=body.title,
        episode_no=body.episode_no,
        topic=body.topic,
        handoff_md=body.handoff_md,
        actor=principal.actor,
    )


@app.get("/api/episodes/{episode_ref}")
def api_get_episode(
    episode_ref: str,
    series_id: str | None = None,
    include_docs: bool = True,
    _: AuthPrincipal = Depends(require_auth),
) -> dict[str, Any]:
    return service.get_episode_detail(episode_ref, series_id=series_id, include_docs=include_docs)


@app.patch("/api/episodes/{episode_ref}")
def api_patch_episode(
    episode_ref: str,
    body: EpisodePatchBody,
    series_id: str | None = None,
    principal: AuthPrincipal = Depends(require_auth),
) -> dict[str, Any]:
    patch = body.model_dump(exclude_unset=True)
    return service.update_episode(episode_ref, patch, series_id=series_id, actor=principal.actor)


@app.delete("/api/episodes/{episode_ref}")
def api_delete_episode(
    episode_ref: str, series_id: str | None = None, _: AuthPrincipal = Depends(require_auth)
) -> dict[str, Any]:
    service.delete_episode_by_id(episode_ref, series_id=series_id)
    return {"ok": True}


@app.post("/api/episodes/{episode_ref}/claim")
def api_claim_episode(
    episode_ref: str,
    body: ClaimBody,
    series_id: str | None = None,
    principal: AuthPrincipal = Depends(require_auth),
) -> dict[str, Any]:
    return service.claim_episode(
        episode_ref,
        agent_name=body.agent_name or principal.actor,
        ttl_minutes=body.ttl_minutes,
        force=body.force,
        series_id=series_id,
    )


@app.post("/api/episodes/{episode_ref}/release")
def api_release_episode(
    episode_ref: str,
    body: ReleaseBody,
    series_id: str | None = None,
    principal: AuthPrincipal = Depends(require_auth),
) -> dict[str, Any]:
    return service.release_episode(
        episode_ref,
        actor=principal.actor,
        handoff_md=body.handoff_md,
        stage=body.stage,
        checkpoint_status=body.checkpoint_status,
        checkpoint_no=body.checkpoint_no,
        series_id=series_id,
    )


@app.get("/api/episodes/{episode_ref}/bundle")
def api_episode_bundle(
    episode_ref: str,
    series_id: str | None = None,
    _: AuthPrincipal = Depends(require_auth),
) -> dict[str, Any]:
    """Full sync manifest for CLI pull: series config + active series assets + episode docs + active episode assets."""
    ep = service.get_episode_detail(episode_ref, series_id=series_id, include_docs=True)
    ser = service.get_series_by_id(ep["series_id"])
    series_assets = service.list_assets(series_id=ep["series_id"], scope="series", active_only=True)
    episode_assets = [a for a in ep["assets"] if a["is_active"]]
    return {
        "series": ser,
        "episode": {k: v for k, v in ep.items() if k != "assets"},
        "series_assets": series_assets,
        "episode_assets": episode_assets,
    }


# ---------- Assets & Authenticated File Streaming ----------

@app.get("/api/assets")
def api_list_assets(
    series_id: str | None = None,
    episode_id: str | None = None,
    scope: str | None = None,
    active_only: bool = True,
    category: str | None = None,
    _: AuthPrincipal = Depends(require_auth),
) -> dict[str, Any]:
    return {
        "assets": service.list_assets(
            series_id=series_id,
            episode_ref=episode_id,
            scope=scope,
            active_only=active_only,
            category=category,
        )
    }


@app.post("/api/assets/upload")
async def api_upload_asset(
    file: UploadFile = File(...),
    scope: str = Form(...),
    series_id: str = Form(...),
    logical_path: str = Form(...),
    episode_id: str | None = Form(None),
    category: str | None = Form(None),
    shot_id: str = Form(""),
    meta_json: str = Form("{}"),
    review_status: str = Form("pending"),
    principal: AuthPrincipal = Depends(require_auth),
) -> dict[str, Any]:
    try:
        meta = json.loads(meta_json) if meta_json else {}
        if not isinstance(meta, dict):
            meta = {}
    except json.JSONDecodeError:
        raise HTTPException(status_code=400, detail="meta_json 必须是合法 JSON 对象")

    max_bytes = get_settings().max_upload_mb * 1024 * 1024
    try:
        sha256, size_bytes = store_stream(file.file, max_bytes=max_bytes)
    except ValueError as e:
        raise HTTPException(status_code=413, detail=str(e))

    mime = guess_mime(logical_path or (file.filename or "file"), file.content_type)
    return service.record_uploaded_asset(
        scope=scope,
        series_id=series_id,
        episode_ref=episode_id,
        logical_path=logical_path,
        sha256=sha256,
        size_bytes=size_bytes,
        mime_type=mime,
        category=category,
        shot_id=shot_id,
        meta=meta,
        review_status=review_status,
        actor=principal.actor,
    )


@app.post("/api/assets/{asset_id}/activate")
def api_activate_asset(
    asset_id: str, principal: AuthPrincipal = Depends(require_auth)
) -> dict[str, Any]:
    return service.activate_asset_version(asset_id, actor=principal.actor)


@app.patch("/api/assets/{asset_id}/review")
def api_review_asset(
    asset_id: str, body: AssetReviewBody, principal: AuthPrincipal = Depends(require_auth)
) -> dict[str, Any]:
    return service.review_asset(
        asset_id,
        review_status=body.review_status,
        review_note=body.review_note,
        actor=principal.actor,
    )


@app.post("/api/assets/batch-review")
def api_batch_review_assets(
    body: BatchReviewBody, principal: AuthPrincipal = Depends(require_auth)
) -> dict[str, Any]:
    return service.batch_review_assets(
        body.asset_ids,
        review_status=body.review_status,
        review_note=body.review_note,
        actor=principal.actor,
    )


@app.delete("/api/assets/{asset_id}")
def api_delete_asset(
    asset_id: str, principal: AuthPrincipal = Depends(require_auth)
) -> dict[str, Any]:
    return service.delete_asset_by_id(asset_id, actor=principal.actor)


@app.get("/api/episodes/{episode_ref}/export-zip")
def api_export_episode_zip(
    episode_ref: str,
    series_id: str | None = None,
    include_video: bool = Query(False),
    _: AuthPrincipal = Depends(require_auth),
):
    """Package ready-to-upload Bilibili publish kit (cover, subtitles, bilibili.md, qc report, optional final.mp4)."""
    ep = service.get_episode_detail(episode_ref, series_id=series_id, include_docs=True)
    active_map = {a["logical_path"]: a for a in ep["assets"] if a["is_active"]}
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for doc_key in ("publish/bilibili.md", "qc/report.md", "script.md"):
            if ep.get("docs", {}).get(doc_key):
                zf.writestr(doc_key, ep["docs"][doc_key])
        wanted = ["publish/cover.jpg", "out/cover.png", "out/subtitles.srt"]
        if include_video:
            wanted.append("out/final.mp4")
        for lp in wanted:
            a = active_map.get(lp)
            if not a:
                continue
            bp = blob_path(a["sha256"])
            if bp.exists():
                zf.write(bp, arcname=lp)
    buf.seek(0)
    fname = f"{ep['slug']}-publish-kit.zip"
    return StreamingResponse(
        buf,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{fname}"'},
    )


@app.get("/files/{asset_id}")
def serve_asset_file(
    asset_id: str,
    download: bool = Query(False),
    _: AuthPrincipal = Depends(require_auth),
):
    with db_tx() as conn:
        row = conn.execute("SELECT * FROM assets WHERE id = ?", (asset_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="文件不存在")
        path = blob_path(row["sha256"])
        if not path.exists():
            raise HTTPException(status_code=404, detail="底层存储文件丢失")
        filename = Path(row["logical_path"]).name
        headers = {
            "Cache-Control": "private, max-age=31536000, immutable",
            "ETag": f'"{row["sha256"]}"',
        }
        return FileResponse(
            path=str(path),
            media_type=row["mime_type"],
            filename=filename if download else None,
            headers=headers,
        )


# ---------- Activity & CLI Download ----------

@app.get("/api/activity")
def api_activity(
    series_id: str | None = None,
    episode_id: str | None = None,
    limit: int = 50,
    _: AuthPrincipal = Depends(require_auth),
) -> dict[str, Any]:
    return {"activity": service.list_activity(series_id=series_id, episode_ref=episode_id, limit=limit)}


@app.get("/cli/explainer_hub.py")
def download_cli(_: AuthPrincipal = Depends(require_auth)):
    cli_file = get_settings().cli_path
    if not cli_file.exists():
        raise HTTPException(status_code=404, detail="CLI script not found")
    return PlainTextResponse(cli_file.read_text(encoding="utf-8"), media_type="text/x-python; charset=utf-8")


# ---------- Static Web UI (SPA Fallback) ----------

def _mount_frontend() -> None:
    static_dir = get_settings().static_dir
    assets_dir = static_dir / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="web-assets")


_mount_frontend()


@app.get("/{full_path:path}", include_in_schema=False)
def spa_fallback(full_path: str):
    if full_path.startswith(("api/", "files/", "mcp", "cli/")):
        return JSONResponse({"detail": "Not Found"}, status_code=404)
    static_dir = get_settings().static_dir
    candidate = (static_dir / full_path).resolve()
    if full_path and candidate.is_file() and str(candidate).startswith(str(static_dir)):
        return FileResponse(str(candidate))
    index_file = static_dir / "index.html"
    if index_file.exists():
        return HTMLResponse(index_file.read_text(encoding="utf-8"))
    return HTMLResponse(
        "<h1>AI Explainer Hub API is running</h1><p>Build web/dist to serve the Web UI.</p>",
        status_code=200,
    )
