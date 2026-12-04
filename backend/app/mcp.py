from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse

from .auth import AuthPrincipal, require_auth
from . import service

router = APIRouter()

MCP_PROTOCOL_VERSION = "2025-03-26"

TOOLS: list[dict[str, Any]] = [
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
]


def _dispatch_tool(name: str, args: dict[str, Any], actor: str) -> Any:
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
    raise KeyError(f"Unknown tool: {name}")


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

    if method == "notifications/initialized":
        return JSONResponse({"jsonrpc": "2.0", "id": req_id, "result": {}}, status_code=200)

    if method == "ping":
        return JSONResponse({"jsonrpc": "2.0", "id": req_id, "result": {}})

    if method == "initialize":
        return JSONResponse(
            {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "protocolVersion": MCP_PROTOCOL_VERSION,
                    "capabilities": {"tools": {"listChanged": False}},
                    "serverInfo": {"name": "ai-explainer-hub", "version": "0.1.0"},
                },
            }
        )

    if method == "tools/list":
        return JSONResponse({"jsonrpc": "2.0", "id": req_id, "result": {"tools": TOOLS}})

    if method == "tools/call":
        tool_name = params.get("name", "")
        tool_args = params.get("arguments") or {}
        try:
            result = _dispatch_tool(tool_name, tool_args, principal.actor)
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
