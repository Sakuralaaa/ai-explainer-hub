#!/usr/bin/env python3
"""AI Explainer Hub 轻量同步客户端（零第三方依赖，仅需 Python 3.10+ 标准库）。

环境变量：
  EXPLAINER_HUB_URL    例如 https://hub.yourdomain.com
  EXPLAINER_HUB_TOKEN  在 Web 端「Agent 接入」生成的 Bearer Token（或 HUB_API_TOKEN）
  EXPLAINER_HUB_AGENT  当前 Agent 标识，例如 vps-antigravity / mac-claude

常用命令：
  python3 explainer_hub.py status
  python3 explainer_hub.py init-series --id ai-dabaihua --name "AI 大白话" --config series.json
  python3 explainer_hub.py push-series --series ai-dabaihua --dir ./series-root
  python3 explainer_hub.py pull --series ai-dabaihua --episode ep01-llm-vs-agent --dir ./ep01 --claim
  python3 explainer_hub.py push --dir ./ep01 --stage 4 --checkpoint 4 --status waiting_review --release --handoff "镜头图已齐，请审片"
  python3 explainer_hub.py resume --episode ep01-llm-vs-agent          # 接手前看进度、待办和下一步
  python3 explainer_hub.py comments --episode ep01-llm-vs-agent        # 主人在成片上留的时间点意见
  python3 explainer_hub.py resolve-comment <留言ID> --note "已重新对齐字幕"
  python3 explainer_hub.py search "GPT-4 是哪年发布的？"                 # 联网搜索（主人在网页上配置的搜索模型）
  python3 explainer_hub.py search --claim "Transformer 论文发表于 2017 年"   # 核实一句说法，返回 成立/部分成立/不成立/无法确认
  python3 explainer_hub.py search-models                                 # 网关当前可用的搜索模型
"""
from __future__ import annotations

import argparse
import hashlib
import json
import mimetypes
import os
import socket
import sys
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any

DOC_FILES = [
    "brief.md",
    "research.md",
    "script.md",
    "storyboard.md",
    "shots.json",
    "src/data/timeline.json",
    "qc/report.md",
    "publish/bilibili.md",
    "publish/douyin.md",
    "publish/xiaohongshu.md",
]

BINARY_EXTS = {
    ".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg",
    ".mp3", ".wav", ".m4a", ".ogg",
    ".mp4", ".webm", ".srt",
    ".ttf", ".otf", ".woff2",
}


def load_dotenv(start: Path) -> None:
    for d in [start, start.parent, Path.cwd()]:
        env_file = d / ".env"
        if not env_file.is_file():
            continue
        for line in env_file.read_text(encoding="utf-8", errors="ignore").splitlines():
            s = line.strip()
            if not s or s.startswith("#") or "=" not in s:
                continue
            k, v = s.split("=", 1)
            k = k.strip()
            v = v.strip().strip('"').strip("'")
            if k and k not in os.environ:
                os.environ[k] = v


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


class HubClient:
    def __init__(self, base_url: str, token: str, agent: str) -> None:
        self.base_url = base_url.rstrip("/")
        self.token = token.strip()
        self.agent = agent.strip() or f"cli-{socket.gethostname()}"
        if not self.base_url:
            sys.exit("缺少 EXPLAINER_HUB_URL（或 --url）")
        if not self.token:
            sys.exit("缺少 EXPLAINER_HUB_TOKEN（或 --token）")

    def _headers(self, extra: dict[str, str] | None = None) -> dict[str, str]:
        h = {
            "Authorization": f"Bearer {self.token}",
            "X-Agent-Name": self.agent,
        }
        if extra:
            h.update(extra)
        return h

    def request_json(self, method: str, path: str, body: dict[str, Any] | None = None, timeout: int = 180) -> Any:
        url = f"{self.base_url}{path}"
        data = None
        headers = self._headers()
        if body is not None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read().decode("utf-8")
                return json.loads(raw) if raw else {}
        except urllib.error.HTTPError as e:
            detail = e.read().decode("utf-8", errors="replace")
            raise SystemExit(f"HTTP {e.code} {method} {path}: {detail}") from None

    def download_to(self, path: str, dest: Path) -> None:
        url = f"{self.base_url}{path}"
        req = urllib.request.Request(url, headers=self._headers(), method="GET")
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_suffix(dest.suffix + ".part")
        try:
            with urllib.request.urlopen(req, timeout=300) as resp, tmp.open("wb") as out:
                while True:
                    chunk = resp.read(1024 * 1024)
                    if not chunk:
                        break
                    out.write(chunk)
            tmp.replace(dest)
        except Exception:
            tmp.unlink(missing_ok=True)
            raise

    def upload_file(
        self,
        *,
        file_path: Path,
        scope: str,
        series_id: str,
        logical_path: str,
        episode_id: str | None = None,
        category: str = "",
        shot_id: str = "",
        meta: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        boundary = f"----ExplainerHub{uuid.uuid4().hex}"
        fields = {
            "scope": scope,
            "series_id": series_id,
            "logical_path": logical_path,
            "shot_id": shot_id,
            "meta_json": json.dumps(meta or {}, ensure_ascii=False),
        }
        if episode_id:
            fields["episode_id"] = episode_id
        if category:
            fields["category"] = category

        chunks: list[bytes] = []
        for k, v in fields.items():
            chunks.append(
                (
                    f"--{boundary}\r\n"
                    f'Content-Disposition: form-data; name="{k}"\r\n\r\n'
                    f"{v}\r\n"
                ).encode("utf-8")
            )
        mime, _ = mimetypes.guess_type(file_path.name)
        mime = mime or "application/octet-stream"
        chunks.append(
            (
                f"--{boundary}\r\n"
                f'Content-Disposition: form-data; name="file"; filename="{file_path.name}"\r\n'
                f"Content-Type: {mime}\r\n\r\n"
            ).encode("utf-8")
        )
        body = _MultipartBody(b"".join(chunks), file_path, f"\r\n--{boundary}--\r\n".encode("utf-8"))

        url = f"{self.base_url}/api/assets/upload"
        headers = self._headers(
            {"Content-Type": f"multipart/form-data; boundary={boundary}", "Content-Length": str(body.length)}
        )
        req = urllib.request.Request(url, data=body, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=300) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            detail = e.read().decode("utf-8", errors="replace")
            raise SystemExit(f"Upload failed HTTP {e.code} ({logical_path}): {detail}") from None


class _MultipartBody:
    """File-like multipart body that streams the file from disk instead of loading it into memory."""

    def __init__(self, head: bytes, file_path: Path, tail: bytes) -> None:
        self._parts = [head, file_path, tail]
        self._idx = 0
        self._fh = None
        self.length = len(head) + file_path.stat().st_size + len(tail)
        self._buf = b""

    def read(self, n: int = -1) -> bytes:
        if n is None or n < 0:
            n = 1 << 62
        out = bytearray()
        while len(out) < n and self._idx < len(self._parts):
            part = self._parts[self._idx]
            if isinstance(part, bytes):
                if not self._buf and part:
                    self._buf = part
                    self._parts[self._idx] = b""
                take = self._buf[: n - len(out)]
                self._buf = self._buf[len(take):]
                out += take
                if not self._buf:
                    self._idx += 1
            else:
                if self._fh is None:
                    self._fh = part.open("rb")
                chunk = self._fh.read(min(n - len(out), 1024 * 1024))
                if chunk:
                    out += chunk
                else:
                    self._fh.close()
                    self._idx += 1
        return bytes(out)


def extract_shot_meta_map(ep_dir: Path) -> dict[str, dict[str, Any]]:
    """Read shots.json (if present) to map asset paths -> {shot_id, prompt, characters, transparent}."""
    shots_file = ep_dir / "shots.json"
    if not shots_file.is_file():
        return {}
    try:
        data = json.loads(shots_file.read_text(encoding="utf-8"))
    except Exception:
        return {}
    mapping: dict[str, dict[str, Any]] = {}
    cover = data.get("cover") or {}
    if isinstance(cover, dict) and cover.get("background"):
        lp = "public/" + str(cover["background"]).lstrip("/")
        mapping[lp] = {"shot_id": "COVER", "prompt": cover.get("backgroundPrompt", "")}
    for shot in data.get("shots") or []:
        sid = str(shot.get("id") or "")
        for img in shot.get("images") or []:
            f = str(img.get("file") or "").lstrip("/")
            if not f:
                continue
            lp = f if f.startswith("public/") else f"public/{f}"
            mapping[lp] = {
                "shot_id": sid,
                "prompt": img.get("prompt", ""),
                "characters": img.get("characters", []),
                "transparent": bool(img.get("transparent", False)),
                "size": img.get("size", ""),
            }
    return mapping


def cmd_status(client: HubClient, args: argparse.Namespace) -> None:
    series_res = client.request_json("GET", "/api/series")
    eps_path = "/api/episodes"
    if args.series:
        eps_path += "?" + urllib.parse.urlencode({"series_id": args.series})
    eps_res = client.request_json("GET", eps_path)

    print("=== 系列列表 ===")
    for s in series_res.get("series", []):
        print(
            f"- {s['id']} ({s['name']}) | 分集 {s.get('episode_count', 0)} | "
            f"共享资产 {s.get('series_asset_count', 0)} | 待审 {s.get('waiting_review_count', 0)}"
        )
    print("\n=== 分集进度 ===")
    for ep in eps_res.get("episodes", []):
        lock = f" | 🔒{ep['locked_by']}" if ep.get("locked_by") else ""
        rej = f" | ❌{ep['rejected_asset_count']}打回" if ep.get("rejected_asset_count") else ""
        note = f" | 意见: {ep['checkpoint_note']}" if ep.get("checkpoint_note") else ""
        print(
            f"- [{ep['series_id']}] EP{ep['episode_no']:02d} {ep['slug']} 《{ep['title']}》 "
            f"阶段 {ep['stage']}/9 · {ep['checkpoint_status']}{lock}{rej}{note}"
        )


def cmd_init_series(client: HubClient, args: argparse.Namespace) -> None:
    cfg: dict[str, Any] | None = None
    if args.config:
        cfg = json.loads(Path(args.config).read_text(encoding="utf-8"))
    style_md: str | None = None
    if args.style:
        style_md = Path(args.style).read_text(encoding="utf-8")
    res = client.request_json(
        "POST",
        "/api/series",
        {
            "id": args.id,
            "name": args.name,
            "short_name": args.short_name or args.name,
            "description": args.description or "",
            "config": cfg,
            "user_style_md": style_md,
        },
    )
    print(f"系列已保存：{res['id']} ({res['name']})")


def cmd_push_series(client: HubClient, args: argparse.Namespace) -> None:
    root = Path(args.dir).resolve()
    series_json_path = root / "series.json"
    style_path = root / "USER_STYLE.md"
    if not style_path.is_file():
        style_path = root / "conventions" / "USER_STYLE.md"

    patch: dict[str, Any] = {}
    if series_json_path.is_file():
        cfg = json.loads(series_json_path.read_text(encoding="utf-8"))
        patch["config"] = cfg
        if cfg.get("name"):
            patch["name"] = cfg["name"]
        if cfg.get("shortName"):
            patch["short_name"] = cfg["shortName"]
    if style_path.is_file():
        patch["user_style_md"] = style_path.read_text(encoding="utf-8")

    if patch:
        client.request_json("PATCH", f"/api/series/{urllib.parse.quote(args.series)}", patch)
        print("已同步系列配置（series.json / USER_STYLE.md）")

    existing = client.request_json(
        "GET",
        "/api/assets?" + urllib.parse.urlencode({"series_id": args.series, "scope": "series", "active_only": "true"}),
    ).get("assets", [])
    remote_sha = {a["logical_path"]: a["sha256"] for a in existing}

    series_assets_dir = root / "public" / "assets" / "series"
    uploaded = skipped = 0
    if series_assets_dir.is_dir():
        for p in sorted(series_assets_dir.rglob("*")):
            if not p.is_file() or p.suffix.lower() not in BINARY_EXTS:
                continue
            rel = p.relative_to(root).as_posix()
            digest = sha256_file(p)
            if remote_sha.get(rel) == digest:
                skipped += 1
                continue
            res = client.upload_file(file_path=p, scope="series", series_id=args.series, logical_path=rel)
            uploaded += 1
            print(f"  ↑ {rel} (v{res['version']})")
    print(f"系列资产同步完成：上传 {uploaded}，跳过未变更 {skipped}。")


def cmd_pull(client: HubClient, args: argparse.Namespace) -> None:
    ep_dir = Path(args.dir).resolve()
    ep_dir.mkdir(parents=True, exist_ok=True)
    series_root = ep_dir.parent

    if args.claim:
        client.request_json(
            "POST",
            f"/api/episodes/{urllib.parse.quote(args.episode)}/claim?series_id={urllib.parse.quote(args.series)}",
            {"agent_name": client.agent, "ttl_minutes": args.ttl, "force": args.force_claim},
        )
        print(f"已认领分集：{args.episode} (agent={client.agent})")

    bundle = client.request_json(
        "GET",
        f"/api/episodes/{urllib.parse.quote(args.episode)}/bundle?series_id={urllib.parse.quote(args.series)}",
    )
    ser = bundle["series"]
    ep = bundle["episode"]

    # 1. Series config files in parent directory
    if ser.get("config"):
        (series_root / "series.json").write_text(
            json.dumps(ser["config"], ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
    if ser.get("user_style_md"):
        (series_root / "USER_STYLE.md").write_text(ser["user_style_md"], encoding="utf-8")

    # 2. Series assets (mirror into both series_root and ep_dir so Remotion template finds public/assets/series/)
    s_down = s_skip = 0
    for a in bundle.get("series_assets", []):
        lp = a["logical_path"]
        dest_ep = ep_dir / lp
        dest_root = series_root / lp
        need_dl = not (dest_ep.is_file() and sha256_file(dest_ep) == a["sha256"])
        if need_dl:
            client.download_to(a["url"], dest_ep)
            s_down += 1
        else:
            s_skip += 1
        if dest_root != dest_ep and (not dest_root.is_file() or sha256_file(dest_root) != a["sha256"]):
            dest_root.parent.mkdir(parents=True, exist_ok=True)
            dest_root.write_bytes(dest_ep.read_bytes())

    # 3. Episode docs
    docs = ep.get("docs") or {}
    for rel, content in docs.items():
        target = ep_dir / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")

    # 4. Episode assets
    e_down = e_skip = 0
    rejected = []
    for a in bundle.get("episode_assets", []):
        if a.get("review_status") == "rejected":
            rejected.append(a)
        dest = ep_dir / a["logical_path"]
        if dest.is_file() and sha256_file(dest) == a["sha256"]:
            e_skip += 1
            continue
        client.download_to(a["url"], dest)
        e_down += 1

    # Save workspace marker for future `push`
    (ep_dir / ".hub.json").write_text(
        json.dumps({"series_id": ser["id"], "episode_id": ep["id"], "slug": ep["slug"]}, indent=2) + "\n",
        encoding="utf-8",
    )

    print(
        f"拉取完成：{ser['name']} / EP{ep['episode_no']:02d} {ep['title']} "
        f"(阶段 {ep['stage']}/9, 状态 {ep['checkpoint_status']})"
    )
    print(f"  系列资产：下载 {s_down}，命中缓存 {s_skip}")
    print(f"  分集文稿：{len(docs)} 份")
    print(f"  分集资产：下载 {e_down}，命中缓存 {e_skip}")
    if ep.get("checkpoint_note"):
        print(f"\n[审片意见] {ep['checkpoint_note']}")
    if rejected:
        print("\n[被打回需重做的资产]")
        for r in rejected:
            print(f"  - {r['logical_path']} (v{r['version']}): {r.get('review_note') or '无备注'}")
    if ep.get("handoff_md"):
        print("\n[上任 Agent 交接说明]\n" + ep["handoff_md"])


def cmd_push(client: HubClient, args: argparse.Namespace) -> None:
    ep_dir = Path(args.dir).resolve()
    marker_file = ep_dir / ".hub.json"
    marker = json.loads(marker_file.read_text(encoding="utf-8")) if marker_file.is_file() else {}

    series_id = args.series or marker.get("series_id")
    episode_slug = args.episode or marker.get("slug") or marker.get("episode_id")
    if not series_id or not episode_slug:
        sys.exit("无法确定 series/episode：请传 --series 和 --episode，或先执行 pull。")

    # Ensure episode exists
    try:
        ep_detail = client.request_json(
            "GET",
            f"/api/episodes/{urllib.parse.quote(episode_slug)}?series_id={urllib.parse.quote(series_id)}&include_docs=false",
        )
    except SystemExit:
        ep_detail = client.request_json(
            "POST",
            "/api/episodes",
            {
                "series_id": series_id,
                "slug": episode_slug,
                "title": args.title or episode_slug,
                "episode_no": args.episode_no,
            },
        )
        print(f"已在云端创建新分集：{ep_detail['id']}")

    ep_id = ep_detail["id"]

    # 1. Collect docs
    docs_payload: dict[str, str] = {}
    for rel in DOC_FILES:
        p = ep_dir / rel
        if p.is_file():
            docs_payload[rel] = p.read_text(encoding="utf-8")
    custom_shots_dir = ep_dir / "src" / "shots" / "custom"
    if custom_shots_dir.is_dir():
        for p in sorted(custom_shots_dir.glob("*.ts*")):
            docs_payload[p.relative_to(ep_dir).as_posix()] = p.read_text(encoding="utf-8")

    handoff_val: str | None = None
    if args.handoff:
        if args.handoff.startswith("@"):
            handoff_val = Path(args.handoff[1:]).read_text(encoding="utf-8")
        else:
            handoff_val = args.handoff

    patch: dict[str, Any] = {}
    if docs_payload:
        patch["docs"] = docs_payload
    if args.stage is not None:
        patch["stage"] = args.stage
    if args.status:
        patch["checkpoint_status"] = args.status
    if args.checkpoint is not None:
        patch["checkpoint_no"] = args.checkpoint
    if handoff_val is not None:
        patch["handoff_md"] = handoff_val
    if patch:
        client.request_json("PATCH", f"/api/episodes/{urllib.parse.quote(ep_id)}", patch)
        print(f"已同步 {len(docs_payload)} 份文稿与分集状态")

    # 2. Optionally sync series assets
    if args.include_series:
        s_args = argparse.Namespace(series=series_id, dir=str(ep_dir.parent))
        cmd_push_series(client, s_args)

    # 3. Sync episode binary assets (deduped by sha256)
    remote_assets = client.request_json(
        "GET",
        "/api/assets?" + urllib.parse.urlencode({"episode_id": ep_id, "scope": "episode", "active_only": "true"}),
    ).get("assets", [])
    remote_sha = {a["logical_path"]: a["sha256"] for a in remote_assets}
    shot_meta_map = extract_shot_meta_map(ep_dir)

    scan_dirs = [
        ep_dir / "public" / "assets" / "shots",
        ep_dir / "audio" / "vo",
        ep_dir / "qc",
    ]
    candidates: list[Path] = []
    for d in scan_dirs:
        if d.is_dir():
            for p in sorted(d.rglob("*")):
                if p.is_file() and p.suffix.lower() in BINARY_EXTS:
                    candidates.append(p)
    out_dir = ep_dir / "out"
    if out_dir.is_dir():
        for p in sorted(out_dir.rglob("*")):
            if not p.is_file() or p.suffix.lower() not in BINARY_EXTS:
                continue
            if p.name in ("video.mp4", "final.mp4") and not args.include_video:
                continue
            candidates.append(p)

    uploaded = skipped = 0
    for p in candidates:
        rel = p.relative_to(ep_dir).as_posix()
        digest = sha256_file(p)
        if remote_sha.get(rel) == digest:
            skipped += 1
            continue
        meta = dict(shot_meta_map.get(rel) or {})
        shot_id = str(meta.pop("shot_id", ""))
        res = client.upload_file(
            file_path=p,
            scope="episode",
            series_id=series_id,
            episode_id=ep_id,
            logical_path=rel,
            shot_id=shot_id,
            meta=meta,
        )
        uploaded += 1
        print(f"  ↑ {rel} (v{res['version']})")

    if args.release:
        client.request_json(
            "POST",
            f"/api/episodes/{urllib.parse.quote(ep_id)}/release",
            {
                "handoff_md": handoff_val,
                "stage": args.stage,
                "checkpoint_status": args.status,
                "checkpoint_no": args.checkpoint,
            },
        )
        print("已释放分集认领锁，等待下一次接力或审片。")

    marker_file.write_text(
        json.dumps({"series_id": series_id, "episode_id": ep_id, "slug": ep_detail["slug"]}, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"推送完成：上传资产 {uploaded}，跳过未变更 {skipped}。")


def cmd_upload(client: HubClient, args: argparse.Namespace) -> None:
    p = Path(args.file).resolve()
    if not p.is_file():
        sys.exit(f"文件不存在：{p}")
    meta = json.loads(args.meta) if args.meta else {}
    if args.prompt:
        meta["prompt"] = args.prompt
    res = client.upload_file(
        file_path=p,
        scope=args.scope,
        series_id=args.series,
        episode_id=args.episode,
        logical_path=args.logical_path,
        category=args.category or "",
        shot_id=args.shot or "",
        meta=meta,
    )
    tag = "（内容相同，复用当前版本）" if res.get("deduplicated") else ""
    print(f"已上传 {res['logical_path']} -> v{res['version']} ({res['id']}){tag}")


def cmd_resume(client: HubClient, args: argparse.Namespace) -> None:
    q = f"?{urllib.parse.urlencode({'series_id': args.series})}" if args.series else ""
    r = client.request_json("GET", f"/api/episodes/{urllib.parse.quote(args.episode)}/resume{q}")
    if args.json:
        print(json.dumps(r, ensure_ascii=False, indent=2))
        return
    print(f"《{r['title']}》第 {r['episode_no']} 期 · {r['episode_id']}")
    print(f"阶段 {r['stage']}：{r['stage_name']} · {r['checkpoint_status_label']}")
    if r.get("locked_by"):
        print(f"占用中：{r['locked_by']}（到 {r['lock_expires_at']}）")
    if r.get("checkpoint_note"):
        print(f"审片意见：{r['checkpoint_note']}")
    if r.get("handoff_md"):
        print("\n--- 交接说明 ---\n" + r["handoff_md"].strip())
    if r.get("todos"):
        print("\n--- 待办 ---")
        for t in r["todos"]:
            print(f"- {t}")
    if r.get("publish_todo"):
        print("\n--- 发布包还差 ---")
        for t in r["publish_todo"]:
            print(f"- {t}")
    print(f"\n下一步：{r['suggested_next_step']}")


def cmd_comments(client: HubClient, args: argparse.Namespace) -> None:
    status = "all" if args.all else "open"
    r = client.request_json("GET", f"/api/episodes/{urllib.parse.quote(args.episode)}/comments?status={status}")
    items = r.get("comments", [])
    if not items:
        print("没有" + ("" if args.all else "未处理的") + "留言")
    for c in items:
        mark = "✓" if c["status"] == "resolved" else "•"
        print(f"{mark} [{c['timecode']}] {c['text']}  ({c['id']})")


def cmd_resolve_comment(client: HubClient, args: argparse.Namespace) -> None:
    body: dict[str, Any] = {"status": "open" if args.reopen else "resolved"}
    if args.note:
        body["resolve_note"] = args.note
    c = client.request_json("PATCH", f"/api/comments/{urllib.parse.quote(args.comment_id)}", body)
    print(f"[{c['timecode']}] {c['text']} -> {'已处理' if c['status'] == 'resolved' else '重新打开'}")


def _detail(e_text: str) -> str:
    try:
        d = json.loads(e_text).get("detail")
        return d if isinstance(d, str) else e_text
    except (ValueError, AttributeError):
        return e_text


def cmd_search(client: HubClient, args: argparse.Namespace) -> None:
    query = " ".join(args.query).strip()
    if not query and not args.claim:
        sys.exit("要搜什么？给一个问题，或者用 --claim 传一句待核实的说法")
    body: dict[str, Any] = {"query": query, "claim": args.claim or "", "context": args.context or ""}
    if args.context and args.context.startswith("@"):
        body["context"] = Path(args.context[1:]).read_text(encoding="utf-8")
    if args.model:
        body["model"] = args.model
    if args.timeout:
        body["timeout_sec"] = args.timeout
    wait = (args.timeout or 1800) + 30
    if not args.json:
        print("搜索中，多智能体模型可能要一两分钟……", file=sys.stderr)
    try:
        r = client.request_json("POST", "/api/search", body, timeout=wait)
    except SystemExit as e:
        msg = str(e)
        if ": " in msg:
            msg = _detail(msg.split(": ", 1)[1])
        sys.exit(msg if msg.startswith("搜索") else f"搜索失败：{msg}")
    if args.json:
        print(json.dumps(r, ensure_ascii=False, indent=2))
        return
    if r.get("verdict") and not r["answer"].lstrip().startswith("判定"):
        print(f"判定：{r['verdict']}\n")
    print(r["answer"].strip())
    if r.get("sources"):
        print("\n--- 来源 ---")
        for i, src in enumerate(r["sources"], 1):
            print(f"[{i}] {src.get('title') or src['url']}" + (f"  {src['url']}" if src.get("title") else ""))
    print(f"\n（{r.get('model')}，用时 {r.get('elapsed_ms', 0) / 1000:.1f} 秒）", file=sys.stderr)


def cmd_search_models(client: HubClient, args: argparse.Namespace) -> None:
    r = client.request_json("POST", "/api/search/models", {})
    if args.json:
        print(json.dumps(r, ensure_ascii=False, indent=2))
        return
    for m in r.get("models", []):
        if not m.get("chat") and not args.all:
            continue
        flag = "★" if m.get("recommended") else " "
        sel = "  ← 当前选用" if m["id"] == r.get("selected") else ""
        print(f"{flag} {m['id']}{sel}")


def cmd_publish(client: HubClient, args: argparse.Namespace) -> None:
    ep = urllib.parse.quote(args.episode)
    q = f"?{urllib.parse.urlencode({'series_id': args.series})}" if args.series else ""
    if args.action == "covers":
        body: dict[str, Any] = {"force": args.force}
        if args.ratio:
            body["ratios"] = args.ratio
        r = client.request_json("POST", f"/api/episodes/{ep}/publish-covers{q}", body)
        names = {"crop": "居中裁切", "layout": "按封面配方排版", "stacked": "临时拼版"}
        for g in r["generated"]:
            print(f"✓ {g['ratio']} 封面：{names.get(g['auto'], g['auto'])}")
        for sk in r["skipped"]:
            print(f"- {sk['ratio']} 跳过：{sk['reason']}")
        return
    if args.action == "record":
        if not args.platform:
            sys.exit("记录发布要给 --platform（douyin / xiaohongshu / bilibili）")
        client.request_json(
            "POST", f"/api/episodes/{ep}/publish-records{q}", {"platform": args.platform, "url": args.link or "", "published_at": args.date}
        )
        print("已记录")
        return
    r = client.request_json("GET", f"/api/episodes/{ep}/publish{q}")
    if args.json:
        print(json.dumps(r, ensure_ascii=False, indent=2))
        return
    print(f"《{r['title']}》发布包")
    print("封面：" + "  ".join(f"{c['ratio']} {'✓' if c['asset'] else '✗'}" for c in r["covers"]))
    for p in r["platforms"]:
        if args.platform and p["id"] != args.platform:
            continue
        k = p["kit"]
        src = {"doc": "", "legacy": "（从老文稿拆出）", "empty": "（空）"}[p["source"]]
        print(f"\n== {p['name']}{src} ==")
        print(f"标题（{len(k['title'])}/{p['title_max']}）：{k['title']}")
        if k["description"]:
            print("简介：" + k["description"])
        if k["tags"]:
            print("话题：" + " ".join("#" + t for t in k["tags"]))
        if p["chapters"] and k["chapters"]:
            print("章节：\n" + k["chapters"])
        for i in p["issues"]:
            print(("✗ " if i["level"] == "error" else "! ") + i["text"])
        for rec in p["records"]:
            print(f"已发布 {rec['published_at']} {rec['url']}")


def main() -> None:
    load_dotenv(Path.cwd())
    ap = argparse.ArgumentParser(description="AI Explainer Hub 同步 CLI")
    ap.add_argument("--url", default=os.environ.get("EXPLAINER_HUB_URL", ""))
    ap.add_argument("--token", default=os.environ.get("EXPLAINER_HUB_TOKEN", ""))
    ap.add_argument("--agent", default=os.environ.get("EXPLAINER_HUB_AGENT", ""))

    sub = ap.add_subparsers(dest="cmd", required=True)

    p_st = sub.add_parser("status", help="查看系列与分集进度")
    p_st.add_argument("--series")

    p_is = sub.add_parser("init-series", help="创建或更新系列")
    p_is.add_argument("--id", required=True)
    p_is.add_argument("--name", required=True)
    p_is.add_argument("--short-name", default="")
    p_is.add_argument("--description", default="")
    p_is.add_argument("--config", help="本地 series.json 路径")
    p_is.add_argument("--style", help="本地 USER_STYLE.md 路径")

    p_ps = sub.add_parser("push-series", help="推送系列配置与 public/assets/series/ 永久资产")
    p_ps.add_argument("--series", required=True)
    p_ps.add_argument("--dir", required=True)

    p_pull = sub.add_parser("pull", help="拉取系列共享资产 + 分集全部素材到本地")
    p_pull.add_argument("--series", required=True)
    p_pull.add_argument("--episode", required=True)
    p_pull.add_argument("--dir", required=True)
    p_pull.add_argument("--claim", action="store_true", help="拉取同时认领软锁")
    p_pull.add_argument("--force-claim", action="store_true", help="强制接管已有锁")
    p_pull.add_argument("--ttl", type=int, default=120)

    p_push = sub.add_parser("push", help="增量推送本地分集文稿与素材到云端")
    p_push.add_argument("--dir", required=True)
    p_push.add_argument("--series")
    p_push.add_argument("--episode")
    p_push.add_argument("--title")
    p_push.add_argument("--episode-no", type=int)
    p_push.add_argument("--stage", type=int)
    p_push.add_argument("--checkpoint", type=int)
    p_push.add_argument(
        "--status",
        choices=["working", "waiting_review", "approved", "changes_requested", "published"],
    )
    p_push.add_argument("--handoff", help="交接说明正文，或 @路径 读取 Markdown 文件")
    p_push.add_argument("--release", action="store_true", help="推送后释放认领锁")
    p_push.add_argument("--include-series", action="store_true", help="顺带同步父目录系列资产")
    p_push.add_argument("--include-video", action="store_true", help="顺带上传 out/video.mp4 和 out/final.mp4")

    p_up = sub.add_parser("upload", help="单文件上传资产")
    p_up.add_argument("--scope", required=True, choices=["series", "episode"])
    p_up.add_argument("--series", required=True)
    p_up.add_argument("--episode")
    p_up.add_argument("--file", required=True)
    p_up.add_argument("--logical-path", required=True)
    p_up.add_argument("--category", default="")
    p_up.add_argument("--shot", default="")
    p_up.add_argument("--prompt", default="")
    p_up.add_argument("--meta", default="")

    p_rs = sub.add_parser("resume", help="接手前查看某一期的进度、待办和建议的下一步")
    p_rs.add_argument("--episode", required=True)
    p_rs.add_argument("--series")
    p_rs.add_argument("--json", action="store_true", help="输出原始 JSON")

    p_cm = sub.add_parser("comments", help="列出主人在成片上留的时间点意见（默认只看未处理）")
    p_cm.add_argument("--episode", required=True)
    p_cm.add_argument("--all", action="store_true")

    p_rc = sub.add_parser("resolve-comment", help="把一条时间点留言标为已处理")
    p_rc.add_argument("comment_id")
    p_rc.add_argument("--note", default="", help="怎么改的，一句话")
    p_rc.add_argument("--reopen", action="store_true")

    p_se = sub.add_parser("search", help="联网搜索 / 核实事实（用主人在网页上配置的搜索模型）")
    p_se.add_argument("query", nargs="*", help="要搜索的问题")
    p_se.add_argument("--claim", default="", help="待核实的说法；传了就返回 成立/部分成立/不成立/无法确认")
    p_se.add_argument("--context", default="", help="补充背景，或 @路径 读取文件")
    p_se.add_argument("--model", default="", help="临时换一个模型（默认用主人选好的）")
    p_se.add_argument("--timeout", type=int, default=0, help="最长等待秒数（默认用主人设置的）")
    p_se.add_argument("--json", action="store_true", help="输出原始 JSON")

    p_sm = sub.add_parser("search-models", help="列出网关当前可用的搜索模型（★ 为推荐）")
    p_sm.add_argument("--all", action="store_true", help="连画图、语音等非对话模型也列出")
    p_sm.add_argument("--json", action="store_true")

    p_pb = sub.add_parser("publish", help="发布包：查看各平台文案与封面 / 自动补封面 / 记录已发布")
    p_pb.add_argument("action", nargs="?", choices=["show", "covers", "record"], default="show")
    p_pb.add_argument("--episode", required=True)
    p_pb.add_argument("--series")
    p_pb.add_argument("--platform", choices=["douyin", "xiaohongshu", "bilibili"])
    p_pb.add_argument("--ratio", action="append", choices=["4:3", "3:4"], help="covers：只生成指定比例，可重复")
    p_pb.add_argument("--force", action="store_true", help="covers：覆盖已有的正式封面")
    p_pb.add_argument("--link", default="", help="record：作品链接（直接粘抖音分享文案也行）")
    p_pb.add_argument("--date", default=None, help="record：发布日期 YYYY-MM-DD，默认今天")
    p_pb.add_argument("--json", action="store_true")

    args = ap.parse_args()
    client = HubClient(args.url, args.token, args.agent)

    if args.cmd == "status":
        cmd_status(client, args)
    elif args.cmd == "init-series":
        cmd_init_series(client, args)
    elif args.cmd == "push-series":
        cmd_push_series(client, args)
    elif args.cmd == "pull":
        cmd_pull(client, args)
    elif args.cmd == "push":
        cmd_push(client, args)
    elif args.cmd == "upload":
        cmd_upload(client, args)
    elif args.cmd == "resume":
        cmd_resume(client, args)
    elif args.cmd == "comments":
        cmd_comments(client, args)
    elif args.cmd == "resolve-comment":
        cmd_resolve_comment(client, args)
    elif args.cmd == "search":
        cmd_search(client, args)
    elif args.cmd == "search-models":
        cmd_search_models(client, args)
    elif args.cmd == "publish":
        cmd_publish(client, args)


if __name__ == "__main__":
    main()
