from __future__ import annotations

import json
import os
import tempfile
import uuid
import zipfile
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, File, Form, HTTPException, Query, Request, Response, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, PlainTextResponse, StreamingResponse
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask
from starlette.middleware.gzip import GZipMiddleware

from . import mcp, publish, search, service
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
from .signing import verify as verify_signed
from .storage import blob_path, guess_mime, store_async_iter, store_stream
from .thumbs import THUMBABLE_MIMES, get_or_create_thumb


@asynccontextmanager
async def lifespan(_: FastAPI):
    settings = get_settings()
    settings.validate_startup()
    init_db()
    yield


app = FastAPI(title="AI Explainer Hub", version="0.3.6", lifespan=lifespan, docs_url=None, redoc_url=None)
app.include_router(mcp.router)


class SelectiveGZip:
    """Gzip JSON (API + MCP) only. Media, thumbnails and zips are already compressed, and
    compressing /files would break Range requests for video seeking. Static bundles are
    precompressed at build time (see _serve_static_asset)."""

    def __init__(self, app_):
        self.app = app_
        self.gzip = GZipMiddleware(app_, minimum_size=1024, compresslevel=5)

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http":
            path = scope.get("path", "")
            if (path.startswith("/api/") or path == "/mcp") and not (
                path.startswith("/api/signed/") or path.endswith("/export-zip")
            ):
                return await self.gzip(scope, receive, send)
        return await self.app(scope, receive, send)


app.add_middleware(SelectiveGZip)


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
    # Web "新建项目" sets this so an id clash never silently overwrites an existing project.
    create_only: bool = False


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
    return {"ok": True, "service": "ai-explainer-hub", "version": "0.3.6"}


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


# ---------- Search assistant (联网搜索助手, OpenAI-compatible gateway) ----------

class SearchSettingsBody(BaseModel):
    base_url: str | None = None
    api_key: str | None = None
    clear_key: bool = False
    model: str | None = None
    system_prompt: str | None = None
    timeout_sec: int | None = None


class SearchProbeBody(BaseModel):
    # Optional: try a URL/key before saving them. Empty -> use the saved ones.
    base_url: str | None = None
    api_key: str | None = None
    model: str | None = None


class SearchBody(BaseModel):
    query: str = ""
    claim: str = ""
    context: str = ""
    model: str | None = None
    timeout_sec: int | None = None


def _require_owner(principal: AuthPrincipal) -> None:
    if principal.kind == "api_token":
        raise HTTPException(status_code=403, detail="搜索助手的设置只能由主人在网页上修改")


@app.get("/api/search/settings")
def api_search_settings(_: AuthPrincipal = Depends(require_auth)) -> dict[str, Any]:
    return search.public_settings()


@app.put("/api/search/settings")
def api_update_search_settings(body: SearchSettingsBody, principal: AuthPrincipal = Depends(require_auth)) -> dict[str, Any]:
    _require_owner(principal)
    return search.update_settings(body.model_dump())


@app.post("/api/search/models")
def api_search_models(body: SearchProbeBody | None = None, principal: AuthPrincipal = Depends(require_auth)) -> dict[str, Any]:
    body = body or SearchProbeBody()
    if body.base_url or body.api_key:
        _require_owner(principal)
    return search.list_models(body.base_url, body.api_key)


@app.post("/api/search/test")
def api_search_test(body: SearchProbeBody | None = None, principal: AuthPrincipal = Depends(require_auth)) -> dict[str, Any]:
    body = body or SearchProbeBody()
    if body.base_url or body.api_key:
        _require_owner(principal)
    return search.test_connection(body.base_url, body.api_key, body.model)


@app.post("/api/search")
def api_search(body: SearchBody, _: AuthPrincipal = Depends(require_auth)) -> dict[str, Any]:
    return search.run_search(body.query, claim=body.claim, context=body.context, model=body.model, timeout_sec=body.timeout_sec)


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
        create_only=body.create_only,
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
    return service.patch_series(series_id, body.model_dump(exclude_unset=True), actor=principal.actor)


@app.delete("/api/series/{series_id}")
def api_delete_series(series_id: str, principal: AuthPrincipal = Depends(require_auth)) -> dict[str, Any]:
    removed = service.delete_series_by_id(series_id, actor=principal.actor)
    return {"ok": True, **removed}


# ---------- Episodes ----------

@app.get("/api/episodes")
def api_list_episodes(
    series_id: str | None = None, status: str | None = None, _: AuthPrincipal = Depends(require_auth)
) -> dict[str, Any]:
    return {"episodes": service.list_episodes(series_id=series_id, status=status)}


@app.get("/api/changes")
def api_changes(since: int | None = None, _: AuthPrincipal = Depends(require_auth)) -> dict[str, Any]:
    """Tiny poll target for the web UI: tells it whether (and which episodes) changed since rev."""
    return service.get_changes(since)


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


@app.get("/api/episodes/{episode_ref}/docs")
def api_get_episode_docs(
    episode_ref: str,
    keys: str | None = None,
    series_id: str | None = None,
    _: AuthPrincipal = Depends(require_auth),
) -> dict[str, Any]:
    key_list = [k for k in (keys or "").split(",") if k] or None
    return service.get_episode_docs(episode_ref, key_list, series_id=series_id)


@app.get("/api/episodes/{episode_ref}/resume")
def api_resume_episode(
    episode_ref: str, series_id: str | None = None, _: AuthPrincipal = Depends(require_auth)
) -> dict[str, Any]:
    return service.resume_episode(episode_ref, series_id=series_id)


class CommentCreateBody(BaseModel):
    t_seconds: float = 0
    text: str
    video_asset_id: str | None = None
    video_label: str = ""


class CommentPatchBody(BaseModel):
    status: str | None = None
    text: str | None = None
    resolve_note: str | None = None


@app.get("/api/episodes/{episode_ref}/comments")
def api_list_comments(
    episode_ref: str, status: str = "all", series_id: str | None = None, _: AuthPrincipal = Depends(require_auth)
) -> dict[str, Any]:
    return {"comments": service.list_comments(episode_ref, status=status, series_id=series_id)}


@app.post("/api/episodes/{episode_ref}/comments")
def api_add_comment(
    episode_ref: str,
    body: CommentCreateBody,
    series_id: str | None = None,
    principal: AuthPrincipal = Depends(require_auth),
) -> dict[str, Any]:
    return service.add_comment(
        episode_ref,
        t_seconds=body.t_seconds,
        text=body.text,
        video_asset_id=body.video_asset_id,
        video_label=body.video_label,
        actor=principal.actor,
        series_id=series_id,
    )


@app.patch("/api/comments/{comment_id}")
def api_patch_comment(
    comment_id: str, body: CommentPatchBody, principal: AuthPrincipal = Depends(require_auth)
) -> dict[str, Any]:
    return service.update_comment(
        comment_id, status=body.status, text=body.text, resolve_note=body.resolve_note, actor=principal.actor
    )


@app.delete("/api/comments/{comment_id}")
def api_delete_comment(comment_id: str, principal: AuthPrincipal = Depends(require_auth)) -> dict[str, Any]:
    return service.delete_comment(comment_id, actor=principal.actor)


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
    episode_ref: str, series_id: str | None = None, principal: AuthPrincipal = Depends(require_auth)
) -> dict[str, Any]:
    removed = service.delete_episode_by_id(episode_ref, series_id=series_id, actor=principal.actor)
    return {"ok": True, **removed}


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
    """Publish kit (cover, subtitles, publish text, QC report, optional final.mp4).

    Built into a temp file on disk (never in memory) and streamed back; media is stored
    uncompressed in the zip because it is already compressed."""
    ep = service.get_episode_detail(episode_ref, series_id=series_id, include_docs=True)
    active_map = {a["logical_path"]: a for a in ep["assets"] if a["is_active"]}
    tmp_dir = get_settings().data_dir / "tmp"
    tmp_dir.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix="export-", suffix=".zip", dir=str(tmp_dir))
    os.close(fd)
    try:
        with zipfile.ZipFile(tmp_name, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            for doc_key in (*publish.PUBLISH_DOCS, "qc/report.md", "script.md"):
                if ep.get("docs", {}).get(doc_key):
                    zf.writestr(doc_key, ep["docs"][doc_key])
            wanted = [*publish.PUBLISH_FILES, "out/cover.png", "out/subtitles.srt"]
            if include_video:
                wanted.append("out/final.mp4")
            for lp in wanted:
                a = active_map.get(lp)
                if not a:
                    continue
                bp = blob_path(a["sha256"])
                if bp.exists():
                    already_compressed = lp.endswith((".mp4", ".jpg", ".png"))
                    zf.write(
                        bp,
                        arcname=lp,
                        compress_type=zipfile.ZIP_STORED if already_compressed else zipfile.ZIP_DEFLATED,
                    )
    except Exception:
        Path(tmp_name).unlink(missing_ok=True)
        raise
    fname = f"{ep['slug']}-publish-kit.zip"
    return FileResponse(
        tmp_name,
        media_type="application/zip",
        filename=fname,
        background=BackgroundTask(lambda: Path(tmp_name).unlink(missing_ok=True)),
    )


class PublishKitBody(BaseModel):
    title: str | None = None
    alt_titles: list[str] | None = None
    description: str | None = None
    tags: list[str] | None = None
    chapters: str | None = None
    pinned_comment: str | None = None


class CoverGenBody(BaseModel):
    ratios: list[str] | None = None
    force: bool = False


class PublishRecordBody(BaseModel):
    platform: str
    url: str = ""
    published_at: str | None = None
    note: str = ""


@app.get("/api/episodes/{episode_ref}/publish")
def api_publish_overview(episode_ref: str, series_id: str | None = None, _: AuthPrincipal = Depends(require_auth)) -> dict[str, Any]:
    return publish.overview(episode_ref, series_id=series_id)


@app.put("/api/episodes/{episode_ref}/publish/{platform}")
def api_publish_save(
    episode_ref: str,
    platform: str,
    body: PublishKitBody,
    series_id: str | None = None,
    principal: AuthPrincipal = Depends(require_auth),
) -> dict[str, Any]:
    return publish.save_kit(episode_ref, platform, body.model_dump(exclude_unset=True), series_id=series_id, actor=principal.actor)


@app.post("/api/episodes/{episode_ref}/publish-covers")
def api_publish_covers(
    episode_ref: str, body: CoverGenBody, series_id: str | None = None, principal: AuthPrincipal = Depends(require_auth)
) -> dict[str, Any]:
    return publish.generate_covers(episode_ref, body.ratios, force=body.force, series_id=series_id, actor=principal.actor)


@app.post("/api/episodes/{episode_ref}/publish-records")
def api_publish_record(
    episode_ref: str, body: PublishRecordBody, series_id: str | None = None, principal: AuthPrincipal = Depends(require_auth)
) -> dict[str, Any]:
    return publish.add_record(
        episode_ref, body.platform, url=body.url, published_at=body.published_at, note=body.note, series_id=series_id, actor=principal.actor
    )


@app.delete("/api/publish-records/{record_id}")
def api_publish_record_delete(record_id: str, principal: AuthPrincipal = Depends(require_auth)) -> dict[str, Any]:
    return publish.delete_record(record_id, actor=principal.actor)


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


@app.get("/files/{asset_id}/thumb")
def serve_asset_thumb(
    asset_id: str,
    w: int = Query(480, ge=16, le=4096),
    _: AuthPrincipal = Depends(require_auth),
):
    """Small cached WebP preview for grids. Never sends the full-size original."""
    with db_tx() as conn:
        row = conn.execute("SELECT sha256, mime_type FROM assets WHERE id = ?", (asset_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="文件不存在")
    headers = {"Cache-Control": "private, max-age=31536000, immutable"}
    mime = (row["mime_type"] or "").split(";")[0].strip()
    if mime == "image/svg+xml":
        return FileResponse(str(blob_path(row["sha256"])), media_type=mime, headers=headers)
    if mime not in THUMBABLE_MIMES:
        raise HTTPException(status_code=415, detail="这种文件没有缩略图")
    if not blob_path(row["sha256"]).exists():
        raise HTTPException(status_code=404, detail="底层存储文件丢失")
    try:
        path = get_or_create_thumb(row["sha256"], w)
    except Exception as exc:  # corrupt / unsupported image
        raise HTTPException(status_code=415, detail=f"无法生成缩略图：{exc}")
    headers["ETag"] = f'"{path.name}"'
    return FileResponse(str(path), media_type="image/webp", headers=headers)


# ---------- Signed links (for MCP-only agents: plain HTTP PUT/GET, no headers needed) ----------

@app.put("/api/signed/upload/{token}")
async def api_signed_upload(token: str, request: Request) -> dict[str, Any]:
    claims = verify_signed(token, "up")
    if not claims:
        raise HTTPException(status_code=403, detail="上传链接无效或已过期，请重新申请")
    max_bytes = get_settings().max_upload_mb * 1024 * 1024
    try:
        sha256, size_bytes = await store_async_iter(request.stream(), max_bytes=max_bytes)
    except ValueError as e:
        raise HTTPException(status_code=413, detail=str(e))
    if size_bytes == 0:
        raise HTTPException(status_code=400, detail="上传内容为空")
    from starlette.concurrency import run_in_threadpool

    return await run_in_threadpool(
        service.record_uploaded_asset,
        scope=claims["scope"],
        series_id=claims["series_id"],
        episode_ref=claims.get("episode_id"),
        logical_path=claims["logical_path"],
        sha256=sha256,
        size_bytes=size_bytes,
        mime_type=guess_mime(claims["logical_path"], request.headers.get("content-type")),
        category=claims.get("category"),
        shot_id=claims.get("shot_id", ""),
        meta=claims.get("meta") or {},
        actor=claims.get("actor", "agent"),
    )


@app.get("/api/signed/download/{token}")
def api_signed_download(token: str):
    claims = verify_signed(token, "down")
    if not claims:
        raise HTTPException(status_code=403, detail="下载链接无效或已过期，请重新申请")
    with db_tx() as conn:
        row = conn.execute("SELECT * FROM assets WHERE id = ?", (claims["asset_id"],)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="文件不存在")
    path = blob_path(row["sha256"])
    if not path.exists():
        raise HTTPException(status_code=404, detail="底层存储文件丢失")
    return FileResponse(str(path), media_type=row["mime_type"], filename=Path(row["logical_path"]).name)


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

_STATIC_TYPES = {
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".woff2": "font/woff2",
    ".png": "image/png",
    ".json": "application/json",
}


@app.get("/assets/{file_path:path}", include_in_schema=False)
def _serve_static_asset(file_path: str, request: Request):
    """Hashed build output: cache forever, serve the .br/.gz twin made at build time when the browser accepts it."""
    static_dir = get_settings().static_dir / "assets"
    candidate = (static_dir / file_path).resolve()
    if not str(candidate).startswith(str(static_dir.resolve())) or not candidate.is_file():
        return JSONResponse({"detail": "Not Found"}, status_code=404)
    media_type = _STATIC_TYPES.get(candidate.suffix) or guess_mime(candidate.name)
    headers = {"Cache-Control": "public, max-age=31536000, immutable", "Vary": "Accept-Encoding"}
    accept = request.headers.get("accept-encoding", "")
    for enc, ext in (("br", ".br"), ("gzip", ".gz")):
        twin = candidate.with_name(candidate.name + ext)
        if enc in accept and twin.is_file():
            headers["Content-Encoding"] = enc
            return FileResponse(str(twin), media_type=media_type, headers=headers)
    return FileResponse(str(candidate), media_type=media_type, headers=headers)


@app.get("/{full_path:path}", include_in_schema=False)
def spa_fallback(full_path: str):
    if full_path.startswith(("api/", "files/", "mcp", "cli/")):
        return JSONResponse({"detail": "Not Found"}, status_code=404)
    static_dir = get_settings().static_dir
    candidate = (static_dir / full_path).resolve()
    if full_path and candidate.is_file() and str(candidate).startswith(str(static_dir)):
        return FileResponse(str(candidate), headers={"Cache-Control": "public, max-age=86400"})
    index_file = static_dir / "index.html"
    if index_file.exists():
        return HTMLResponse(index_file.read_text(encoding="utf-8"), headers={"Cache-Control": "no-cache"})
    return HTMLResponse(
        "<h1>服务已启动</h1><p>还没有构建网页界面（web/dist）。</p>",
        status_code=200,
    )
