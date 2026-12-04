# AI Explainer Hub

配合 [`ai-explainer-skill`](https://github.com/Sakuralaaa/ai-explainer-skill) 使用的**轻量云端资产库与多 Agent 接力工作台**。

云端只做两件事：**永久版本化保存资产 + 维护分集状态机与审片接力**。所有生图、配音、Remotion 渲染与 ffmpeg 后期继续在本地或任意 Agent 机器完成，因此服务端极轻（单容器 ~50 MB 内存、SQLite + 本地磁盘去重存储、零外部数据库依赖）。

## 核心能力

- **永久系列资产库**：风格锚点、角色设定图、透明底角色姿势库、通用 BGM、`series.json`、`USER_STYLE.md` 永久存档，跨期直接复用，保证角色与画风一致。
- **不可变版本管理**：同一逻辑路径重新出图自动追加 `v1 / v2 / v3`，按 SHA-256 去重、永不覆盖旧图，随时切回任意历史版本，并保留生成 `prompt` 元数据。
- **Web 审片看板（适配手机/电脑）**：覆盖 `ai-explainer-skill` 的 9 个阶段和 5 个确认点——在线看透明底 PNG、播放 30 秒样片与成片、逐张点选「通过 / 打回 + 意见」、编辑文稿与一键复制 B 站发布包。
- **多 Agent 接力（MCP + 零依赖 CLI）**：
  - 内置 **Streamable HTTP MCP**（`POST /mcp`），Claude Code / Codex / Antigravity 配一个 Bearer Token 就能读写状态、文稿、认领锁与交接说明；
  - 提供单文件零依赖 Python 同步 CLI（`cli/explainer_hub.py`），`pull` / `push` 自动按 SHA-256 增量同步图片/音频/视频与 `shots.json`。
- **公网安全访问**：强密码登录（`HttpOnly` 签名 Cookie + IP 失败限流），所有 API、文件流与 `/mcp` 均需鉴权。

---

## 快速部署（VPS + Docker）

GitHub Actions 会自动构建 `linux/amd64` 和 `linux/arm64` 双架构镜像并推送至 GHCR。

```bash
mkdir -p ~/ai-explainer-hub && cd ~/ai-explainer-hub
curl -fsSLO https://raw.githubusercontent.com/Sakuralaaa/ai-explainer-hub/main/docker-compose.yml
curl -fsSLO https://raw.githubusercontent.com/Sakuralaaa/ai-explainer-hub/main/.env.example
cp .env.example .env
# 编辑 .env，务必修改 HUB_PASSWORD（可选填 HUB_API_TOKEN）
nano .env

docker compose pull
docker compose up -d
```

### 反向代理示例（HTTPS）

**Caddy（最省事，自动签发证书）：**

```caddyfile
hub.yourdomain.com {
    reverse_proxy 127.0.0.1:8787
}
```

**Nginx：**

```nginx
server {
    listen 443 ssl http2;
    server_name hub.yourdomain.com;
    client_max_body_size 512M;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

---

## 多 Agent 接入

登录 Web 端后点击右上角 **「Agent 接入 / Token」**，生成一个专属令牌（例如 `vps-antigravity`、`mac-claude`）。

### 1. MCP 接入

```json
{
  "mcpServers": {
    "ai-explainer-hub": {
      "url": "https://hub.yourdomain.com/mcp",
      "headers": {
        "Authorization": "Bearer ehub_xxxxxxxx",
        "X-Agent-Name": "claude-code-mac"
      }
    }
  }
}
```

暴露工具：`hub_list_series`、`hub_get_series`、`hub_upsert_series`、`hub_list_episodes`、`hub_get_episode`、`hub_create_episode`、`hub_update_episode`、`hub_claim_episode`、`hub_release_episode`、`hub_list_assets`、`hub_activate_asset_version`、`hub_list_activity`。

### 2. CLI 增量同步（仅需 Python 3.10+）

```bash
export EXPLAINER_HUB_URL="https://hub.yourdomain.com"
export EXPLAINER_HUB_TOKEN="ehub_xxxxxxxx"
export EXPLAINER_HUB_AGENT="vps-antigravity"

# 从服务端直接下载单文件 CLI
curl -fsSL -H "Authorization: Bearer $EXPLAINER_HUB_TOKEN" \
  "$EXPLAINER_HUB_URL/cli/explainer_hub.py" -o explainer_hub.py

# 查看全系列与分集进度
python3 explainer_hub.py status

# 拉取系列永久资产 + 分集素材并认领锁
python3 explainer_hub.py pull --series ai-dabaihua --episode ep01-llm-vs-agent --dir ./ep01 --claim

# 干完一个阶段后增量推送 + 释放锁 + 等待你审片
python3 explainer_hub.py push --dir ./ep01 \
  --stage 4 --checkpoint 4 --status waiting_review --release \
  --handoff "S01-S23 镜头图已全部上传，请进 Web 端逐张审核。"
```

---

## 数据持久化与备份

所有数据都在容器挂载的 `./data` 目录中：
- `./data/hub.db`：SQLite 元数据（系列、分集、文稿、资产版本与审核记录、Token）
- `./data/blobs/`：按 SHA-256 分片存储的不可变图片/音频/视频原文件

整站备份只需定时同步 `./data` 目录即可。

## License

MIT
