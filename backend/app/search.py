"""联网搜索助手：把问题转给一个 OpenAI 兼容网关（例如 grok2api 的 Console 链路 + 多智能体模型），
让模型联网搜索、给出带来源的回答，供 Agent 交叉核实事实。

设计要点
- 模型名不写死：从网关 GET /v1/models 拉列表，由主人在网页上选。
- 密钥只存在服务端（SQLite app_settings 表或环境变量），接口只返回打码后的样子。
- 多智能体模型可能要跑好几分钟：内部用流式读取（避免中间代理空闲断开），总时长有上限。
- 只用标准库（urllib），不增加依赖。
"""
from __future__ import annotations

import json
import os
import re
import socket
import time
import urllib.error
import urllib.request
from typing import Any, Iterator

from fastapi import HTTPException

from .db import db_tx, now_iso

SETTINGS_KEY = "search"

DEFAULT_TIMEOUT_SEC = 600
MIN_TIMEOUT_SEC = 10
MAX_TIMEOUT_SEC = 1800
MODELS_TIMEOUT_SEC = 20

# 推荐（高亮）哪些模型：按名字匹配，不是固定清单。网关以后换了模型名，只要名字里带这些词就会被推荐。
DEFAULT_HIGHLIGHT = r"multi[-_ ]?agent|console/"
# 明显不是对话模型的（画图、视频、语音、转写）默认不放进下拉框。
NON_CHAT_PATTERN = re.compile(
    r"imagine|image|video|voice|tts|stt|whisper|audio|speech|embedding|realtime|transcri", re.I
)

DEFAULT_SYSTEM_PROMPT = (
    "你是一个联网搜索与事实核查助手，回答会被其他 AI 助手拿去交叉核实事实。\n"
    "要求：\n"
    "1. 先联网搜索，优先使用权威、原始、最新的来源（官方网站、论文、标准文档、主流媒体），不要凭记忆作答。\n"
    "2. 第一行用「结论：」开头，用一两句话直接回答。\n"
    "3. 然后分条列出关键依据，每条注明来源链接；不同来源说法不一致时要写出来。\n"
    "4. 拿不准或搜不到的就明说「无法确认」，不要编造来源或数字。\n"
    "5. 用中文回答（专有名词、引用原文可以保留原文）。"
)

VERIFY_SUFFIX = (
    "\n\n这是一次核实请求。第一行改为用「判定：」开头，只能是以下四种之一："
    "成立 / 部分成立 / 不成立 / 无法确认，后面接一句理由；然后再按上面的要求列依据和来源。"
)

VERDICTS = ("部分成立", "不成立", "无法确认", "成立")


# ---------- settings ----------

def _env_defaults() -> dict[str, Any]:
    timeout = os.environ.get("HUB_SEARCH_TIMEOUT", "").strip()
    return {
        "base_url": os.environ.get("HUB_SEARCH_BASE_URL", "").strip(),
        "api_key": os.environ.get("HUB_SEARCH_API_KEY", "").strip(),
        "model": os.environ.get("HUB_SEARCH_MODEL", "").strip(),
        "system_prompt": os.environ.get("HUB_SEARCH_SYSTEM_PROMPT", "").strip(),
        "timeout_sec": int(timeout) if timeout.isdigit() else DEFAULT_TIMEOUT_SEC,
        "highlight": os.environ.get("HUB_SEARCH_HIGHLIGHT", "").strip() or DEFAULT_HIGHLIGHT,
    }


def _load_saved() -> dict[str, Any]:
    with db_tx() as conn:
        row = conn.execute("SELECT value FROM app_settings WHERE key = ?", (SETTINGS_KEY,)).fetchone()
    if not row:
        return {}
    try:
        data = json.loads(row["value"])
        return data if isinstance(data, dict) else {}
    except json.JSONDecodeError:
        return {}


def _save(data: dict[str, Any]) -> None:
    with db_tx() as conn:
        conn.execute(
            """
            INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
            """,
            (SETTINGS_KEY, json.dumps(data, ensure_ascii=False), now_iso()),
        )


def effective_config() -> dict[str, Any]:
    """网页上保存的值优先，没保存的回落到环境变量。"""
    env = _env_defaults()
    saved = _load_saved()
    cfg = dict(env)
    for k in ("base_url", "api_key", "model", "system_prompt"):
        v = saved.get(k)
        if isinstance(v, str) and v.strip():
            cfg[k] = v.strip()
    if isinstance(saved.get("timeout_sec"), int) and saved["timeout_sec"] > 0:
        cfg["timeout_sec"] = saved["timeout_sec"]
    cfg["timeout_sec"] = _clamp_timeout(cfg["timeout_sec"])
    cfg["key_source"] = "saved" if (saved.get("api_key") or "").strip() else ("env" if env["api_key"] else "")
    return cfg


def _clamp_timeout(v: Any) -> int:
    try:
        n = int(v)
    except (TypeError, ValueError):
        return DEFAULT_TIMEOUT_SEC
    return max(MIN_TIMEOUT_SEC, min(MAX_TIMEOUT_SEC, n))


def mask_key(key: str) -> str:
    key = key or ""
    if not key:
        return ""
    if len(key) <= 10:
        return key[:2] + "…" + "*" * 4
    return f"{key[:6]}…{key[-4:]}"


def public_settings() -> dict[str, Any]:
    cfg = effective_config()
    return {
        "base_url": cfg["base_url"],
        "model": cfg["model"],
        "system_prompt": cfg["system_prompt"],
        "default_system_prompt": DEFAULT_SYSTEM_PROMPT,
        "timeout_sec": cfg["timeout_sec"],
        "has_key": bool(cfg["api_key"]),
        "key_masked": mask_key(cfg["api_key"]),
        "key_source": cfg["key_source"],
        "configured": bool(cfg["base_url"] and cfg["api_key"] and cfg["model"]),
    }


def update_settings(patch: dict[str, Any]) -> dict[str, Any]:
    saved = _load_saved()
    if "base_url" in patch and patch["base_url"] is not None:
        url = str(patch["base_url"]).strip()
        if url and not re.match(r"^https?://", url, re.I):
            raise HTTPException(status_code=400, detail="接口地址要以 http:// 或 https:// 开头")
        saved["base_url"] = re.sub(r"/(chat/completions|models|responses)/?$", "", url, flags=re.I).rstrip("/")
    if patch.get("clear_key"):
        saved["api_key"] = ""
    elif patch.get("api_key"):
        saved["api_key"] = str(patch["api_key"]).strip()
    if "model" in patch and patch["model"] is not None:
        saved["model"] = str(patch["model"]).strip()
    if "system_prompt" in patch and patch["system_prompt"] is not None:
        saved["system_prompt"] = str(patch["system_prompt"]).strip()
    if "timeout_sec" in patch and patch["timeout_sec"] is not None:
        saved["timeout_sec"] = _clamp_timeout(patch["timeout_sec"])
    _save(saved)
    return public_settings()


# ---------- HTTP helpers ----------

def api_root(base_url: str) -> str:
    """接受 https://host、https://host/v1、甚至粘贴了 /v1/chat/completions 的地址，统一成 …/v1。"""
    url = (base_url or "").strip().rstrip("/")
    url = re.sub(r"/(chat/completions|models|responses)$", "", url, flags=re.I)
    url = url.rstrip("/")
    if not re.search(r"/v\d+$", url):
        url += "/v1"
    return url


def _resolve(base_url: str | None, api_key: str | None, need_model: bool = False, model: str | None = None) -> dict[str, Any]:
    cfg = effective_config()
    base = (base_url or "").strip() or cfg["base_url"]
    key = (api_key or "").strip() or cfg["api_key"]
    mdl = (model or "").strip() or cfg["model"]
    if not base:
        raise HTTPException(status_code=400, detail="搜索助手还没配置接口地址：请主人在网页「设置 → 搜索助手」里填写。")
    if not key:
        raise HTTPException(status_code=400, detail="搜索助手还没配置密钥：请主人在网页「设置 → 搜索助手」里填写。")
    if need_model and not mdl:
        raise HTTPException(status_code=400, detail="搜索助手还没选模型：请主人在网页「设置 → 搜索助手」里点「获取模型」后选一个。")
    return {**cfg, "base_url": base, "api_key": key, "model": mdl}


def _gateway_error_text(body: bytes) -> str:
    try:
        data = json.loads(body.decode("utf-8", errors="replace"))
    except (json.JSONDecodeError, UnicodeDecodeError):
        text = body.decode("utf-8", errors="replace").strip()
        return text[:300]
    if isinstance(data, dict):
        err = data.get("error")
        if isinstance(err, dict) and err.get("message"):
            return str(err["message"])[:300]
        if isinstance(err, str):
            return err[:300]
        for k in ("message", "detail"):
            if data.get(k):
                return str(data[k])[:300]
    return json.dumps(data, ensure_ascii=False)[:300]


def _http_error(status: int, body: bytes, what: str) -> HTTPException:
    msg = _gateway_error_text(body)
    tail = f"（网关原话：{msg}）" if msg else ""
    if status in (401, 403):
        return HTTPException(status_code=502, detail=f"{what}失败：密钥不对或没有权限{tail}")
    if status == 404:
        return HTTPException(status_code=502, detail=f"{what}失败：找不到这个接口或模型，检查一下接口地址和模型名{tail}")
    if status == 429:
        return HTTPException(status_code=502, detail=f"{what}失败：网关限流或额度用完了，稍后再试{tail}")
    if status == 400:
        return HTTPException(status_code=502, detail=f"{what}失败：网关拒绝了这次请求{tail}")
    if status >= 500:
        return HTTPException(status_code=502, detail=f"{what}失败：网关那边出错了（{status}）{tail}")
    return HTTPException(status_code=502, detail=f"{what}失败：网关返回 {status}{tail}")


def _net_error(exc: BaseException, what: str, timeout: int) -> HTTPException:
    reason = getattr(exc, "reason", exc)
    if isinstance(reason, (socket.timeout, TimeoutError)) or "timed out" in str(reason).lower():
        return HTTPException(status_code=504, detail=f"{what}超时：等了 {timeout} 秒网关还没回完")
    return HTTPException(status_code=502, detail=f"{what}失败：连不上网关（{reason}），检查接口地址是否正确、网关是否在运行")


def _headers(api_key: str, stream: bool = False) -> dict[str, str]:
    h = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
        "User-Agent": "ai-explainer-hub-search",
    }
    h["Accept"] = "text/event-stream" if stream else "application/json"
    return h


# ---------- models ----------

def list_models(base_url: str | None = None, api_key: str | None = None) -> dict[str, Any]:
    cfg = _resolve(base_url, api_key)
    url = api_root(cfg["base_url"]) + "/models"
    req = urllib.request.Request(url, headers=_headers(cfg["api_key"]), method="GET")
    t0 = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=MODELS_TIMEOUT_SEC) as resp:
            raw = resp.read()
    except urllib.error.HTTPError as e:
        raise _http_error(e.code, e.read(), "获取模型") from None
    except (urllib.error.URLError, OSError) as e:
        raise _net_error(e, "获取模型", MODELS_TIMEOUT_SEC) from None
    elapsed = int((time.perf_counter() - t0) * 1000)
    try:
        data = json.loads(raw.decode("utf-8"))
    except (json.JSONDecodeError, UnicodeDecodeError):
        raise HTTPException(status_code=502, detail="获取模型失败：网关返回的不是模型列表，检查接口地址是不是网关的地址") from None
    items = data.get("data") if isinstance(data, dict) else data
    if not isinstance(items, list):
        raise HTTPException(status_code=502, detail="获取模型失败：网关返回的不是模型列表，检查接口地址是不是网关的地址")
    try:
        hl = re.compile(cfg["highlight"], re.I)
    except re.error:
        hl = re.compile(DEFAULT_HIGHLIGHT, re.I)
    models: list[dict[str, Any]] = []
    seen: set[str] = set()
    for it in items:
        mid = (it.get("id") if isinstance(it, dict) else it) or ""
        mid = str(mid).strip()
        if not mid or mid in seen:
            continue
        seen.add(mid)
        chat = not NON_CHAT_PATTERN.search(mid)
        models.append({"id": mid, "recommended": bool(chat and hl.search(mid)), "chat": chat})
    models.sort(key=lambda m: (not m["recommended"], not m["chat"], m["id"]))
    return {"models": models, "count": len(models), "latency_ms": elapsed, "selected": cfg["model"]}


def test_connection(base_url: str | None = None, api_key: str | None = None, model: str | None = None) -> dict[str, Any]:
    res = list_models(base_url, api_key)
    cfg = effective_config()
    target = (model or "").strip() or cfg["model"]
    ids = {m["id"] for m in res["models"]}
    found = bool(target) and target in ids
    if not target:
        msg = f"连上了，网关有 {res['count']} 个模型；还没选用哪个。"
    elif found:
        msg = f"连上了，模型「{target}」可用（{res['latency_ms']} 毫秒）。"
    else:
        msg = f"连上了，但网关现在没有「{target}」这个模型，请重新获取模型后再选。"
    return {
        "ok": not target or found,
        "message": msg,
        "model": target,
        "model_found": found,
        "model_count": res["count"],
        "latency_ms": res["latency_ms"],
    }


# ---------- search ----------

def _build_messages(query: str, claim: str, context: str, system_prompt: str) -> list[dict[str, str]]:
    sys_prompt = system_prompt or DEFAULT_SYSTEM_PROMPT
    if claim:
        sys_prompt += VERIFY_SUFFIX
    parts: list[str] = []
    if claim:
        parts.append(f"请联网核实下面这个说法是否属实：\n{claim}")
        if query and query != claim:
            parts.append(f"关注点：{query}")
    else:
        parts.append(query)
    if context:
        parts.append(f"补充背景（供参考，不一定正确）：\n{context}")
    return [{"role": "system", "content": sys_prompt}, {"role": "user", "content": "\n\n".join(parts)}]


def _iter_sse(resp) -> Iterator[dict[str, Any]]:
    buf: list[str] = []
    for raw_line in resp:
        line = raw_line.decode("utf-8", errors="replace").rstrip("\r\n")
        if not line:
            if buf:
                payload = "\n".join(buf)
                buf = []
                if payload.strip() == "[DONE]":
                    return
                try:
                    yield json.loads(payload)
                except json.JSONDecodeError:
                    continue
            continue
        if line.startswith(":"):
            continue  # keep-alive comment
        if line.startswith("data:"):
            buf.append(line[5:].lstrip())
    if buf:
        payload = "\n".join(buf)
        if payload.strip() != "[DONE]":
            try:
                yield json.loads(payload)
            except json.JSONDecodeError:
                pass


_INLINE_CITE = re.compile(r"\[\[(\d+)\]\]\((https?://[^\s)]+)\)")
_MD_LINK = re.compile(r"\[([^\]\n]{1,200})\]\((https?://[^\s)]+)\)")
_BARE_URL = re.compile(r"(?<![\(\[<])https?://[^\s<>\)\]\"'，。；、]+")


def _add_source(out: list[dict[str, str]], seen: set[str], url: str, title: str = "") -> None:
    url = (url or "").strip().rstrip(".,;")
    if not url or not url.lower().startswith(("http://", "https://")):
        return
    if url in seen:
        if title:
            for s in out:
                if s["url"] == url and not s["title"]:
                    s["title"] = title
        return
    seen.add(url)
    out.append({"url": url, "title": (title or "").strip()})


def _annotation_source(ann: Any) -> tuple[str, str] | None:
    if not isinstance(ann, dict):
        return None
    inner = ann.get("url_citation") if isinstance(ann.get("url_citation"), dict) else ann
    url = inner.get("url") or ""
    if not url:
        return None
    return str(url), str(inner.get("title") or "")


def extract_sources(answer: str, annotations: list[Any], citations: list[Any]) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    seen: set[str] = set()
    for ann in annotations:
        got = _annotation_source(ann)
        if got:
            _add_source(out, seen, *got)
    for c in citations:
        if isinstance(c, str):
            _add_source(out, seen, c)
        elif isinstance(c, dict):
            _add_source(out, seen, str(c.get("url") or ""), str(c.get("title") or ""))
    for _, url in _INLINE_CITE.findall(answer):
        _add_source(out, seen, url)
    for title, url in _MD_LINK.findall(answer):
        t = "" if re.fullmatch(r"\[?\d+\]?", title.strip()) else title
        _add_source(out, seen, url, t)
    for url in _BARE_URL.findall(answer):
        _add_source(out, seen, url)
    return out[:50]


def _verdict(answer: str) -> str | None:
    head = answer.strip()[:200]
    m = re.search(r"判定[：:]\s*\**\s*(部分成立|不成立|无法确认|成立)", head)
    return m.group(1) if m else None


def run_search(
    query: str,
    claim: str = "",
    context: str = "",
    model: str | None = None,
    timeout_sec: int | None = None,
) -> dict[str, Any]:
    query = (query or "").strip()
    claim = (claim or "").strip()
    context = (context or "").strip()
    if not query and not claim:
        raise HTTPException(status_code=400, detail="要搜什么？query（问题）和 claim（待核实的说法）至少填一个")
    if len(query) > 8000 or len(claim) > 8000 or len(context) > 30000:
        raise HTTPException(status_code=400, detail="内容太长了：问题/说法各不超过 8000 字，背景不超过 30000 字")
    cfg = _resolve(None, None, need_model=True, model=model)
    timeout = _clamp_timeout(timeout_sec) if timeout_sec else cfg["timeout_sec"]
    body = {
        "model": cfg["model"],
        "messages": _build_messages(query, claim, context, cfg["system_prompt"]),
        "stream": True,
    }
    req = urllib.request.Request(
        api_root(cfg["base_url"]) + "/chat/completions",
        data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
        headers=_headers(cfg["api_key"], stream=True),
        method="POST",
    )
    t0 = time.monotonic()
    deadline = t0 + timeout
    answer_parts: list[str] = []
    annotations: list[Any] = []
    citations: list[Any] = []
    usage: dict[str, Any] | None = None
    finish: str | None = None
    used_model = cfg["model"]
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            ctype = (resp.headers.get("Content-Type") or "").lower()
            if "text/event-stream" in ctype:
                for chunk in _iter_sse(resp):
                    if time.monotonic() > deadline:
                        raise TimeoutError("deadline")
                    if isinstance(chunk.get("error"), (dict, str)):
                        raise HTTPException(status_code=502, detail=f"搜索失败：网关中途报错（{_gateway_error_text(json.dumps(chunk).encode())}）")
                    used_model = chunk.get("model") or used_model
                    if isinstance(chunk.get("citations"), list):
                        citations = chunk["citations"]
                    if isinstance(chunk.get("usage"), dict):
                        usage = chunk["usage"]
                    for ch in chunk.get("choices") or []:
                        delta = ch.get("delta") or ch.get("message") or {}
                        if isinstance(delta.get("content"), str):
                            answer_parts.append(delta["content"])
                        if isinstance(delta.get("annotations"), list):
                            annotations.extend(delta["annotations"])
                        if ch.get("finish_reason"):
                            finish = ch["finish_reason"]
            else:
                data = json.loads(resp.read().decode("utf-8"))
                used_model = data.get("model") or used_model
                if isinstance(data.get("citations"), list):
                    citations = data["citations"]
                usage = data.get("usage") if isinstance(data.get("usage"), dict) else None
                for ch in data.get("choices") or []:
                    msg = ch.get("message") or {}
                    if isinstance(msg.get("content"), str):
                        answer_parts.append(msg["content"])
                    if isinstance(msg.get("annotations"), list):
                        annotations.extend(msg["annotations"])
                    finish = ch.get("finish_reason") or finish
    except HTTPException:
        raise
    except urllib.error.HTTPError as e:
        raise _http_error(e.code, e.read(), "搜索") from None
    except (TimeoutError, socket.timeout) as e:
        raise _net_error(e, "搜索", timeout) from None
    except (urllib.error.URLError, OSError) as e:
        raise _net_error(e, "搜索", timeout) from None
    except (json.JSONDecodeError, UnicodeDecodeError):
        raise HTTPException(status_code=502, detail="搜索失败：网关返回的内容看不懂（不是 OpenAI 兼容格式）") from None

    answer = "".join(answer_parts).strip()
    if not answer:
        raise HTTPException(status_code=502, detail="搜索失败：网关没有返回任何内容，可以换个模型或稍后再试")
    result: dict[str, Any] = {
        "answer": answer,
        "sources": extract_sources(answer, annotations, citations),
        "model": used_model,
        "elapsed_ms": int((time.monotonic() - t0) * 1000),
        "finish_reason": finish,
    }
    if claim:
        result["claim"] = claim
        result["verdict"] = _verdict(answer)  # 成立/部分成立/不成立/无法确认；模型没按格式写时为 null
    if usage:
        result["usage"] = {
            k: usage[k]
            for k in ("prompt_tokens", "completion_tokens", "total_tokens", "num_sources_used")
            if k in usage
        }
    return result
