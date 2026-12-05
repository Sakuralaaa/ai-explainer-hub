from __future__ import annotations

import base64
import json
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, Response

from .auth import AuthPrincipal, require_auth
from . import publish, search, service
from .config import get_settings
from .signing import sign
from .storage import blob_path, guess_mime, store_bytes

INLINE_MAX_BYTES = 4 * 1024 * 1024  # base64 in/out cap; bigger files go through signed links
UPLOAD_LINK_TTL = 30 * 60
DOWNLOAD_LINK_TTL = 60 * 60

router = APIRouter()

SLOW_TOOLS = {"hub_web_search", "hub_search_models"}

MCP_PROTOCOL_VERSION = "2025-03-26"

TOOLS: list[dict[str, Any]] = [
    {
        "name": "hub_web_search",
        "description": (
            "联网搜索 / 交叉核实事实。把问题交给主人配置的搜索模型（例如网关里的多智能体模型），"
            "它会实时联网搜索，返回带来源链接的回答。适合：写稿、做调研时核对数据、日期、引语、最新进展，"
            "或者用另一个模型独立复核你自己的结论。\n"
            "- 只问问题：传 query。\n"
            "- 核实一句说法：传 claim（可再加 query 说明关注点），结果里 verdict 为 成立/部分成立/不成立/无法确认。\n"
            "- context 可放你已知的背景，帮助对方理解，但对方会独立搜索、不会照单全收。\n"
            "返回 answer（中文回答）、sources（来源 url/title 列表）、model、elapsed_ms。"
            "多智能体模型较慢，可能要一到几分钟，请耐心等待，不要重复调用。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "要搜索的问题"},
                "claim": {"type": "string", "description": "可选：待核实的说法，传了就进入核实模式并返回 verdict"},
                "context": {"type": "string", "description": "可选：补充背景"},
                "model": {"type": "string", "description": "可选：临时换一个模型（名字以 hub_search_models 返回的为准），不传用主人选好的"},
                "timeout_sec": {"type": "integer", "description": "可选：最长等待秒数（10–1800），默认用主人设置的"},
            },
        },
    },
    {
        "name": "hub_search_models",
        "description": "列出搜索网关当前可用的模型（recommended=true 的是推荐用来联网搜索的多智能体模型）以及主人当前选用的 selected。",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "hub_resume",
        "description": "接着做某一期之前先调这个：一次返回当前阶段、确认点状态、交接说明、被打回的镜头（含意见）、成片上未处理的时间点留言、待办清单 todos 和一句建议的下一步。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "episode_id": {"type": "string", "description": "分集 ID 或 slug"},
                "series_id": {"type": "string"},
            },
            "required": ["episode_id"],
        },
    },
    {
        "name": "hub_upload_file",
        "description": (
            "上传一个文件到资产库（同一路径再次上传会自动成为新版本，旧版本保留）。"
            "小文件（≤4MB）可直接传 content_base64；大文件不传内容，会返回一个 30 分钟有效的 upload_url，"
            "用 `curl -T 本地文件 \"upload_url\"`（HTTP PUT 原始内容，无需请求头）上传即可。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "scope": {"type": "string", "enum": ["episode", "series"], "default": "episode"},
                "series_id": {"type": "string"},
                "episode_id": {"type": "string", "description": "scope=episode 时必填"},
                "logical_path": {"type": "string", "description": "如 public/assets/shots/s01.png、out/final.mp4"},
                "content_base64": {"type": "string", "description": "可选：文件内容 base64（≤4MB）"},
                "category": {"type": "string"},
                "shot_id": {"type": "string"},
                "meta": {"type": "object", "description": "可选元数据，如 prompt"},
            },
            "required": ["series_id", "logical_path"],
        },
    },
    {
        "name": "hub_download_file",
        "description": (
            "下载资产库里的文件。用 asset_id，或 episode_id/series_id + logical_path（默认当前版本，可指定 version）。"
            "默认返回 1 小时有效的 download_url（`curl -o 文件名 \"download_url\"`）；mode=base64 时直接返回内容（≤4MB）。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "asset_id": {"type": "string"},
                "series_id": {"type": "string"},
                "episode_id": {"type": "string"},
                "logical_path": {"type": "string"},
                "version": {"type": "integer"},
                "mode": {"type": "string", "enum": ["url", "base64"], "default": "url"},
            },
        },
    },
    {
        "name": "hub_list_comments",
        "description": "列出主人看片时在某个时间点留下的意见。默认只看未处理的（open），这些就是返工待办。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "episode_id": {"type": "string"},
                "series_id": {"type": "string"},
                "status": {"type": "string", "enum": ["open", "resolved", "all"], "default": "open"},
            },
            "required": ["episode_id"],
        },
    },
    {
        "name": "hub_resolve_comment",
        "description": "把一条时间点留言标记为已处理，并写一句怎么改的（resolve_note）。reopen=true 可重新打开。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "comment_id": {"type": "string"},
                "resolve_note": {"type": "string"},
                "reopen": {"type": "boolean", "default": False},
            },
            "required": ["comment_id"],
        },
    },
    {
        "name": "hub_add_comment",
        "description": "在成片某个时间点添加一条留言（秒）。一般由主人在网页上留，Agent 也可以用来标记自查发现的问题。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "episode_id": {"type": "string"},
                "series_id": {"type": "string"},
                "t_seconds": {"type": "number"},
                "text": {"type": "string"},
            },
            "required": ["episode_id", "t_seconds", "text"],
        },
    },
    {
        "name": "hub_get_docs",
        "description": "只读取某一期指定的文稿正文（如 script.md、shots.json、publish/bilibili.md），比 hub_get_episode 省流量。不传 keys 则返回全部文稿。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "episode_id": {"type": "string"},
                "series_id": {"type": "string"},
                "keys": {"type": "array", "items": {"type": "string"}},
            },
            "required": ["episode_id"],
        },
    },
    {
        "name": "hub_list_series",
        "description": "列出云端所有科普视频系列（含分集数、待审核数、共享资产数）。",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "hub_get_series",
        "description": "获取指定系列的完整配置（series.json、USER_STYLE.md 以及已冻结的系列共享资产列表）。",
        "inputSchema": {
            "type": "object",
            "properties": {"series_id": {"type": "string", "description": "系列 ID slug"}},
            "required": ["series_id"],
        },
    },
    {
        "name": "hub_upsert_series",
        "description": "创建或更新一个系列的配置（series.json 和 USER_STYLE.md）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "series_id": {"type": "string"},
                "name": {"type": "string"},
                "short_name": {"type": "string"},
                "description": {"type": "string"},
                "config": {"type": "object", "description": "完整的 series.json 对象"},
                "user_style_md": {"type": "string", "description": "USER_STYLE.md 正文"},
            },
            "required": ["series_id", "name"],
        },
    },
    {
        "name": "hub_list_episodes",
        "description": "列出分集（可按 series_id 过滤），返回当前阶段、确认点状态、审核意见、认领锁与打回资产数。",
        "inputSchema": {
            "type": "object",
            "properties": {"series_id": {"type": "string"}},
        },
    },
    {
        "name": "hub_get_episode",
        "description": "获取某分集的完整接力上下文：阶段、审片意见、handoff_md、所有文稿键名与当前资产列表（可选返回全部 docs 正文）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "episode_id": {"type": "string", "description": "分集 ID 或 slug"},
                "series_id": {"type": "string"},
                "include_docs": {"type": "boolean", "default": True},
            },
            "required": ["episode_id"],
        },
    },
    {
        "name": "hub_create_episode",
        "description": "在指定系列下创建新一期分集。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "series_id": {"type": "string"},
                "slug": {"type": "string", "description": "如 ep02-rag"},
                "title": {"type": "string"},
                "episode_no": {"type": "integer"},
                "topic": {"type": "string"},
                "handoff_md": {"type": "string"},
            },
            "required": ["series_id", "slug", "title"],
        },
    },
    {
        "name": "hub_update_episode",
        "description": "更新分集的阶段(0-9)、确认点状态、交接备注 handoff_md，或批量写入文稿（brief.md/research.md/script.md/storyboard.md/shots.json 等）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "episode_id": {"type": "string"},
                "series_id": {"type": "string"},
                "title": {"type": "string"},
                "topic": {"type": "string"},
                "stage": {"type": "integer", "minimum": 0, "maximum": 9},
                "checkpoint_status": {
                    "type": "string",
                    "enum": ["working", "waiting_review", "approved", "changes_requested", "published"],
                },
                "checkpoint_no": {"type": ["integer", "null"]},
                "checkpoint_note": {"type": "string"},
                "handoff_md": {"type": "string"},
                "docs": {"type": "object", "description": "相对路径 -> 文本内容 映射"},
            },
            "required": ["episode_id"],
        },
    },
    {
        "name": "hub_claim_episode",
        "description": "认领分集软锁，避免多个 Agent 同时修改同一期导致覆盖。开工前调用。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "episode_id": {"type": "string"},
                "series_id": {"type": "string"},
                "agent_name": {"type": "string"},
                "ttl_minutes": {"type": "integer", "default": 120},
                "force": {"type": "boolean", "default": False},
            },
            "required": ["episode_id"],
        },
    },
    {
        "name": "hub_release_episode",
        "description": "释放分集锁，并同时写入 handoff_md / 阶段 / 等待审片状态，方便下一个 Agent 接力。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "episode_id": {"type": "string"},
                "series_id": {"type": "string"},
                "handoff_md": {"type": "string"},
                "stage": {"type": "integer"},
                "checkpoint_status": {
                    "type": "string",
                    "enum": ["working", "waiting_review", "approved", "changes_requested", "published"],
                },
                "checkpoint_no": {"type": ["integer", "null"]},
            },
            "required": ["episode_id"],
        },
    },
    {
        "name": "hub_list_assets",
        "description": "列出系列或分集的资产清单（含版本、审核状态、打回原因、prompt 元数据与下载 URL）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "series_id": {"type": "string"},
                "episode_id": {"type": "string"},
                "scope": {"type": "string", "enum": ["series", "episode"]},
                "active_only": {"type": "boolean", "default": True},
                "category": {"type": "string"},
            },
        },
    },
    {
        "name": "hub_activate_asset_version",
        "description": "将某个历史版本的资产切回当前生效版本（所有版本永久保留，不删除）。",
        "inputSchema": {
            "type": "object",
            "properties": {"asset_id": {"type": "string"}},
            "required": ["asset_id"],
        },
    },
    {
        "name": "hub_list_activity",
        "description": "查看最近的接力与审片流水记录。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "series_id": {"type": "string"},
                "episode_id": {"type": "string"},
                "limit": {"type": "integer", "default": 30},
            },
        },
    },
    {
        "name": "hub_get_publish_kit",
        "description": (
            "看某一期的发布包：抖音 / 小红书 / B站 三个平台各自的标题、备选标题、简介、话题、章节、置顶评论，"
            "每个平台的问题清单 issues（标题超字数、缺封面等）、三种比例封面（16:9 / 4:3 / 3:4）是否齐全，以及已发布记录。"
            "source=doc 表示已按固定格式写好，legacy 表示还是从老的合并文稿里拆出来的，empty 表示没有。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {"episode_id": {"type": "string"}, "series_id": {"type": "string"}},
            "required": ["episode_id"],
        },
    },
    {
        "name": "hub_save_publish_kit",
        "description": (
            "按平台写发布文案（写进 publish/douyin.md、publish/xiaohongshu.md、publish/bilibili.md 的固定格式，主人在网页上直接复制）。"
            "只传要改的字段，没传的保留。字数上限：抖音标题 30、小红书标题 20、B站标题 80；简介 抖音/小红书 1000、B站 2000；"
            "话题建议 抖音 ≤5、其余 ≤10；简介里不要放链接。chapters 每行「00:00 章节名」，只有抖音和 B站用。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "episode_id": {"type": "string"},
                "series_id": {"type": "string"},
                "platform": {"type": "string", "enum": ["douyin", "xiaohongshu", "bilibili"]},
                "title": {"type": "string"},
                "alt_titles": {"type": "array", "items": {"type": "string"}},
                "description": {"type": "string"},
                "tags": {"type": "array", "items": {"type": "string"}, "description": "不带 # 也行"},
                "chapters": {"type": "string"},
                "pinned_comment": {"type": "string"},
            },
            "required": ["episode_id", "platform"],
        },
    },
    {
        "name": "hub_make_covers",
        "description": (
            "自动补齐 4:3 和 3:4 封面：4:3 从 16:9 封面居中裁（封面核心内容要放在居中 4:3 安全区）；"
            "3:4 按 shots.json 里的 cover 配方（background、characters、title、subtitle）重新排版，配方或图缺了就退回临时拼版（auto=stacked）。"
            "你自己渲染了正式封面就直接用 hub_upload_file 传到 publish/cover-4x3.jpg / publish/cover-3x4.jpg，自动生成不会覆盖它，除非 force=true。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "episode_id": {"type": "string"},
                "series_id": {"type": "string"},
                "ratios": {"type": "array", "items": {"type": "string", "enum": ["4:3", "3:4"]}},
                "force": {"type": "boolean", "default": False},
            },
            "required": ["episode_id"],
        },
    },
    {
        "name": "hub_record_publish",
        "description": "记一笔已发布：哪个平台、作品链接（可空）、日期（默认今天）。第一次记录会把这一期状态改成已发布。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "episode_id": {"type": "string"},
                "series_id": {"type": "string"},
                "platform": {"type": "string", "enum": ["douyin", "xiaohongshu", "bilibili"]},
                "url": {"type": "string"},
                "published_at": {"type": "string", "description": "YYYY-MM-DD"},
                "note": {"type": "string"},
            },
            "required": ["episode_id", "platform"],
        },
    },
]


def _base_url(request: Request) -> str:
    return get_settings().public_url or str(request.base_url).rstrip("/")


def _upload_file(args: dict[str, Any], actor: str, request: Request) -> Any:
    scope = args.get("scope") or ("episode" if args.get("episode_id") else "series")
    series_id = args["series_id"]
    logical_path = args["logical_path"]
    content = args.get("content_base64")
    if content:
        try:
            data = base64.b64decode(content, validate=False)
        except (ValueError, TypeError):
            raise HTTPException(status_code=400, detail="content_base64 不是合法的 base64")
        if len(data) > INLINE_MAX_BYTES:
            raise HTTPException(status_code=413, detail="内容超过 4MB，请不传 content_base64，改用返回的 upload_url 上传")
        sha256, size_bytes = store_bytes(data, max_bytes=get_settings().max_upload_mb * 1024 * 1024)
        return service.record_uploaded_asset(
            scope=scope,
            series_id=series_id,
            episode_ref=args.get("episode_id"),
            logical_path=logical_path,
            sha256=sha256,
            size_bytes=size_bytes,
            mime_type=guess_mime(logical_path),
            category=args.get("category"),
            shot_id=args.get("shot_id", ""),
            meta=args.get("meta") or {},
            actor=actor,
        )
    # Validate target first so the agent hears about a typo now, not after a 2 GB upload.
    if scope == "episode":
        if not args.get("episode_id"):
            raise HTTPException(status_code=400, detail="scope=episode 时必须提供 episode_id")
        ep = service.get_episode_detail(args["episode_id"], series_id=series_id, include_docs=False)
        episode_id = ep["id"]
    else:
        service.get_series_by_id(series_id)
        episode_id = None
    token = sign(
        {
            "k": "up",
            "scope": scope,
            "series_id": series_id,
            "episode_id": episode_id,
            "logical_path": logical_path,
            "category": args.get("category") or "",
            "shot_id": args.get("shot_id", ""),
            "meta": args.get("meta") or {},
            "actor": actor,
        },
        UPLOAD_LINK_TTL,
    )
    url = f"{_base_url(request)}/api/signed/upload/{quote(token)}"
    return {
        "upload_url": url,
        "method": "PUT",
        "expires_in_seconds": UPLOAD_LINK_TTL,
        "max_mb": get_settings().max_upload_mb,
        "how": f'curl -sS -T ./本地文件 "{url}"',
        "note": "上传成功会返回新资产的 JSON（含版本号）。",
    }


def _download_file(args: dict[str, Any], request: Request) -> Any:
    asset = service.find_asset(
        asset_id=args.get("asset_id"),
        series_id=args.get("series_id"),
        episode_ref=args.get("episode_id"),
        logical_path=args.get("logical_path"),
        version=args.get("version"),
    )
    info = {k: asset[k] for k in ("id", "logical_path", "version", "is_active", "size_bytes", "mime_type", "sha256")}
    if args.get("mode") == "base64":
        if asset["size_bytes"] > INLINE_MAX_BYTES:
            raise HTTPException(status_code=413, detail="文件超过 4MB，请用默认的 url 模式下载")
        info["content_base64"] = base64.b64encode(blob_path(asset["sha256"]).read_bytes()).decode("ascii")
        return info
    token = sign({"k": "down", "asset_id": asset["id"]}, DOWNLOAD_LINK_TTL)
    url = f"{_base_url(request)}/api/signed/download/{quote(token)}"
    info.update({"download_url": url, "expires_in_seconds": DOWNLOAD_LINK_TTL, "how": f'curl -sS -o "{info["logical_path"].split("/")[-1]}" "{url}"'})
    return info


def _dispatch_tool(name: str, args: dict[str, Any], actor: str, request: Request) -> Any:
    if name == "hub_web_search":
        return search.run_search(
            str(args.get("query") or ""),
            claim=str(args.get("claim") or ""),
            context=str(args.get("context") or ""),
            model=args.get("model") or None,
            timeout_sec=args.get("timeout_sec") or None,
        )
    if name == "hub_search_models":
        return search.list_models()
    if name == "hub_resume":
        return service.resume_episode(args["episode_id"], series_id=args.get("series_id"))
    if name == "hub_upload_file":
        return _upload_file(args, actor, request)
    if name == "hub_download_file":
        return _download_file(args, request)
    if name == "hub_list_comments":
        return {
            "comments": service.list_comments(
                args["episode_id"], status=args.get("status", "open"), series_id=args.get("series_id")
            )
        }
    if name == "hub_resolve_comment":
        return service.update_comment(
            args["comment_id"],
            status="open" if args.get("reopen") else "resolved",
            resolve_note=args.get("resolve_note"),
            actor=actor,
        )
    if name == "hub_add_comment":
        return service.add_comment(
            args["episode_id"],
            t_seconds=float(args.get("t_seconds", 0)),
            text=args.get("text", ""),
            actor=actor,
            series_id=args.get("series_id"),
        )
    if name == "hub_get_docs":
        return service.get_episode_docs(args["episode_id"], args.get("keys"), series_id=args.get("series_id"))
    if name == "hub_list_series":
        return {"series": service.list_series_all()}
    if name == "hub_get_series":
        sid = args["series_id"]
        s = service.get_series_by_id(sid)
        s["assets"] = service.list_assets(series_id=sid, scope="series", active_only=True)
        return s
    if name == "hub_upsert_series":
        return service.upsert_series(
            series_id=args["series_id"],
            name=args["name"],
            short_name=args.get("short_name", ""),
            description=args.get("description", ""),
            config=args.get("config"),
            user_style_md=args.get("user_style_md"),
            actor=actor,
        )
    if name == "hub_list_episodes":
        return {"episodes": service.list_episodes(series_id=args.get("series_id"))}
    if name == "hub_get_episode":
        return service.get_episode_detail(
            args["episode_id"],
            series_id=args.get("series_id"),
            include_docs=bool(args.get("include_docs", True)),
        )
    if name == "hub_create_episode":
        return service.create_episode(
            series_id=args["series_id"],
            slug=args["slug"],
            title=args["title"],
            episode_no=args.get("episode_no"),
            topic=args.get("topic", ""),
            handoff_md=args.get("handoff_md", ""),
            actor=actor,
        )
    if name == "hub_update_episode":
        patch = {k: v for k, v in args.items() if k not in ("episode_id", "series_id")}
        return service.update_episode(
            args["episode_id"],
            patch,
            series_id=args.get("series_id"),
            actor=actor,
        )
    if name == "hub_claim_episode":
        return service.claim_episode(
            args["episode_id"],
            agent_name=args.get("agent_name") or actor,
            ttl_minutes=int(args.get("ttl_minutes", 120)),
            force=bool(args.get("force", False)),
            series_id=args.get("series_id"),
        )
    if name == "hub_release_episode":
        return service.release_episode(
            args["episode_id"],
            actor=actor,
            handoff_md=args.get("handoff_md"),
            stage=args.get("stage"),
            checkpoint_status=args.get("checkpoint_status"),
            checkpoint_no=args.get("checkpoint_no"),
            series_id=args.get("series_id"),
        )
    if name == "hub_list_assets":
        return {
            "assets": service.list_assets(
                series_id=args.get("series_id"),
                episode_ref=args.get("episode_id"),
                scope=args.get("scope"),
                active_only=bool(args.get("active_only", True)),
                category=args.get("category"),
            )
        }
    if name == "hub_activate_asset_version":
        return service.activate_asset_version(args["asset_id"], actor=actor)
    if name == "hub_list_activity":
        return {
            "activity": service.list_activity(
                series_id=args.get("series_id"),
                episode_ref=args.get("episode_id"),
                limit=int(args.get("limit", 30)),
            )
        }
    if name == "hub_get_publish_kit":
        return publish.overview(args["episode_id"], series_id=args.get("series_id"))
    if name == "hub_save_publish_kit":
        fields = {k: args[k] for k in ("title", "alt_titles", "description", "tags", "chapters", "pinned_comment") if k in args}
        return publish.save_kit(args["episode_id"], args["platform"], fields, series_id=args.get("series_id"), actor=actor)
    if name == "hub_make_covers":
        return publish.generate_covers(
            args["episode_id"], args.get("ratios"), force=bool(args.get("force")), series_id=args.get("series_id"), actor=actor
        )
    if name == "hub_record_publish":
        return publish.add_record(
            args["episode_id"],
            args["platform"],
            url=args.get("url", ""),
            published_at=args.get("published_at"),
            note=args.get("note", ""),
            series_id=args.get("series_id"),
            actor=actor,
        )
    raise KeyError(f"Unknown tool: {name}")


# ---------- Resources: docs and series config, readable by URI ----------

RESOURCE_TEMPLATES = [
    {
        "uriTemplate": "hub://episode/{episode_id}/doc/{doc_key}",
        "name": "分集文稿",
        "description": "某一期的文稿正文，doc_key 如 script.md、shots.json、storyboard.md、publish/douyin.md、publish/xiaohongshu.md、publish/bilibili.md",
    },
    {"uriTemplate": "hub://series/{series_id}/config", "name": "系列配置", "description": "系列 series.json", "mimeType": "application/json"},
    {"uriTemplate": "hub://series/{series_id}/style", "name": "系列风格说明", "description": "USER_STYLE.md", "mimeType": "text/markdown"},
    {"uriTemplate": "hub://episode/{episode_id}/resume", "name": "接力摘要", "description": "等同 hub_resume 的结果", "mimeType": "application/json"},
]


def _doc_mime(key: str) -> str:
    return "application/json" if key.endswith(".json") else "text/markdown" if key.endswith(".md") else "text/plain"


def _list_resources() -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for s in service.list_series_all():
        out.append({"uri": f"hub://series/{s['id']}/config", "name": f"{s['name']} · 系列配置", "mimeType": "application/json"})
        out.append({"uri": f"hub://series/{s['id']}/style", "name": f"{s['name']} · 风格说明", "mimeType": "text/markdown"})
    # Docs for the most recently touched episodes only; everything else is reachable via the templates.
    from .db import db_tx

    with db_tx() as conn:
        rows = conn.execute(
            """
            SELECT e.id, e.title, j.key AS doc_key
            FROM (SELECT id, title, docs_json FROM episodes ORDER BY updated_at DESC LIMIT 20) e,
                 json_each(e.docs_json) j
            """
        ).fetchall()
    for r in rows:
        out.append({"uri": f"hub://episode/{r['id']}/doc/{r['doc_key']}", "name": f"{r['title']} · {r['doc_key']}", "mimeType": _doc_mime(r["doc_key"])})
    return out


def _read_resource(uri: str) -> dict[str, Any]:
    if not uri.startswith("hub://"):
        raise KeyError(uri)
    parts = uri[len("hub://"):].split("/")
    if parts[0] == "series" and len(parts) == 3:
        s = service.get_series_by_id(parts[1])
        if parts[2] == "config":
            return {"uri": uri, "mimeType": "application/json", "text": json.dumps(s["config"], ensure_ascii=False, indent=2)}
        if parts[2] == "style":
            return {"uri": uri, "mimeType": "text/markdown", "text": s["user_style_md"]}
    if parts[0] == "episode" and len(parts) >= 3:
        ep_id = parts[1]
        if parts[2] == "resume":
            return {"uri": uri, "mimeType": "application/json", "text": json.dumps(service.resume_episode(ep_id), ensure_ascii=False, indent=2)}
        if parts[2] == "doc" and len(parts) >= 4:
            key = "/".join(parts[3:])
            docs = service.get_episode_docs(ep_id, [key])["docs"]
            if key not in docs:
                raise HTTPException(status_code=404, detail=f"文稿不存在：{key}")
            return {"uri": uri, "mimeType": _doc_mime(key), "text": docs[key]}
    raise KeyError(uri)


def _rpc_result(req_id: Any, result: Any) -> JSONResponse:
    return JSONResponse({"jsonrpc": "2.0", "id": req_id, "result": result})


def _rpc_error(req_id: Any, code: int, message: str) -> JSONResponse:
    return JSONResponse({"jsonrpc": "2.0", "id": req_id, "error": {"code": code, "message": message}})


@router.get("/mcp")
async def mcp_get() -> Response:
    # No server-initiated stream; streamable-HTTP clients accept 405 here.
    return Response(status_code=405, headers={"Allow": "POST"})


@router.post("/mcp")
async def mcp_endpoint(request: Request, principal: AuthPrincipal = Depends(require_auth)) -> JSONResponse:
    try:
        payload = await request.json()
    except Exception:
        return JSONResponse(
            {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Invalid JSON"}},
            status_code=400,
        )

    req_id = payload.get("id")
    method = payload.get("method", "")
    params = payload.get("params") or {}

    if not isinstance(payload, dict):
        return _rpc_error(None, -32600, "批量请求暂不支持")

    if "id" not in payload or method.startswith("notifications/"):
        return Response(status_code=202)

    if method == "ping":
        return JSONResponse({"jsonrpc": "2.0", "id": req_id, "result": {}})

    if method == "initialize":
        return JSONResponse(
            {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "protocolVersion": MCP_PROTOCOL_VERSION,
                    "capabilities": {"tools": {"listChanged": False}, "resources": {"listChanged": False}},
                    "serverInfo": {"name": "ai-explainer-hub", "version": "0.3.6"},
                    "instructions": "接手某一期前先调用 hub_resume；开工前 hub_claim_episode，收工时 hub_release_episode 写交接说明。需要联网查证事实时用 hub_web_search。成片做完后用 hub_get_publish_kit 看发布包还缺什么，按平台用 hub_save_publish_kit 写文案、hub_make_covers 补封面。",
                },
            }
        )

    if method == "tools/list":
        return JSONResponse({"jsonrpc": "2.0", "id": req_id, "result": {"tools": TOOLS}})

    if method == "resources/list":
        return _rpc_result(req_id, {"resources": _list_resources()})

    if method == "resources/templates/list":
        return _rpc_result(req_id, {"resourceTemplates": RESOURCE_TEMPLATES})

    if method == "resources/read":
        uri = params.get("uri", "")
        try:
            return _rpc_result(req_id, {"contents": [_read_resource(uri)]})
        except KeyError:
            return _rpc_error(req_id, -32002, f"Resource not found: {uri}")
        except HTTPException as exc:
            return _rpc_error(req_id, -32002, str(exc.detail))

    if method == "tools/call":
        tool_name = params.get("name", "")
        tool_args = params.get("arguments") or {}
        try:
            if tool_name in SLOW_TOOLS:
                # Network-bound (can take minutes): keep the event loop free for everyone else.
                result = await run_in_threadpool(_dispatch_tool, tool_name, tool_args, principal.actor, request)
            else:
                result = _dispatch_tool(tool_name, tool_args, principal.actor, request)
            return JSONResponse(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(result, ensure_ascii=False, indent=2)}],
                        "isError": False,
                    },
                }
            )
        except Exception as exc:
            detail = getattr(exc, "detail", str(exc))
            return JSONResponse(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": f"Error: {detail}"}],
                        "isError": True,
                    },
                }
            )

    return JSONResponse(
        {"jsonrpc": "2.0", "id": req_id, "error": {"code": -32601, "message": f"Method not found: {method}"}},
        status_code=200,
    )
