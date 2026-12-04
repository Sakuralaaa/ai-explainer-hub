# AI Explainer Hub · 成片库

配合 [`ai-explainer-skill`](https://github.com/Sakuralaaa/ai-explainer-skill) 使用的个人工作台，只做两件事：

1. **你看片、审片**：打开就是所有成片的封面墙，点进去直接播放；边看边在时间点留言；逐张审镜头图；随时翻看全部素材和历史版本。
2. **助手接着干活**：Claude Code、Codex 等通过 MCP 或命令行接入，一次调用就能知道某一期做到哪、被打回了什么、你留了哪些意见，然后继续做、上传新版本。

生图、配音、动画渲染都在助手自己的机器上完成，服务端只存文件和进度：单进程、SQLite、本地磁盘，空闲内存约 35 MB。

---

## 一、部署（VPS + Docker）

镜像由 GitHub Actions 自动构建（amd64 / arm64），推送到 GHCR。

```bash
mkdir -p ~/ai-explainer-hub && cd ~/ai-explainer-hub
curl -fsSLO https://raw.githubusercontent.com/Sakuralaaa/ai-explainer-hub/main/docker-compose.yml
curl -fsSLO https://raw.githubusercontent.com/Sakuralaaa/ai-explainer-hub/main/.env.example
cp .env.example .env && nano .env      # 必改 HUB_PASSWORD
docker compose pull && docker compose up -d
```

建议放在 HTTPS 反代后面。Caddy 一行搞定：

```caddyfile
hub.yourdomain.com {
    reverse_proxy 127.0.0.1:8787
}
```

用 Nginx 时记得 `client_max_body_size 512M;`，并转发 `Host`、`X-Forwarded-Proto`。

常用环境变量（都在 `.env` 里）：

| 变量 | 说明 |
| --- | --- |
| `HUB_PASSWORD` | 网页登录密码，必填 |
| `HUB_API_TOKEN` | 可选，一把固定的助手钥匙；也可以在网页「设置 → 连接助手」随时生成/停用 |
| `HUB_PUBLIC_URL` | 可选，对外访问地址（如 `https://hub.yourdomain.com`）。给助手生成上传/下载链接时用；不填则按请求地址推断 |
| `HUB_MAX_UPLOAD_MB` | 单文件上限，默认 512 |

**升级**：`docker compose pull && docker compose up -d`。数据库结构只做增量变更，启动时自动迁移，老数据不用动。

**备份**：整个 `./data` 目录就是全部数据（`hub.db` 元数据 + `blobs/` 原文件 + `thumbs/` 缩略图缓存，缩略图删了会自动重建）。

---

## 二、网页怎么用

- **首页 = 成片库**：所有系列的每一期按封面排列，可按系列筛选、搜标题。有等你确认的，会在顶部单独列出来。
- **每一期**：最上面是播放器（默认最终成片，可切样片或历史版本），右边是封面、章节、你的留言。
  - 看到问题点「在这里留言」，会记下当前时间点。留言在进度条上显示为小圆点，点一下跳过去。没处理的留言会自动变成助手的返工待办。
  - 下面四个页签：**镜头**（逐张通过/打回，大图里可用 J/K 翻页、A 通过、R 写原因打回）、**素材**（这一期所有文件，按类型/状态筛选，可预览、听、看、下载、切换版本）、**文稿**、**进度**（做到哪一步、谁在做、交接说明、最近动态）。
  - 等你确认时，播放器下方会出现「通过，继续 / 需要修改」。
- **系列页**：系列共享素材（风格锚点、角色设定、角色姿势、背景音乐等）、风格说明、分集列表。
- 页面每 10 秒检查一次有没有变化，助手上传后不用手动刷新；地址栏会记住你在看哪一期、哪个页签。

---

## 三、接入助手（MCP）

网页「设置 → 连接助手」填个名字生成钥匙，把给出的配置填进助手即可，格式如下：

```json
{
  "mcpServers": {
    "ai-explainer-hub": {
      "url": "https://hub.yourdomain.com/mcp",
      "headers": {
        "Authorization": "Bearer ehub_xxxxxxxx",
        "X-Agent-Name": "mac-claude"
      }
    }
  }
}
```

Claude Code 也可以一行添加：

```bash
claude mcp add --transport http ai-explainer-hub https://hub.yourdomain.com/mcp \
  --header "Authorization: Bearer ehub_xxxxxxxx" --header "X-Agent-Name: mac-claude"
```

### 推荐的接力流程

1. `hub_resume(episode_id)` —— 一次拿到：当前阶段、确认点状态、交接说明、被打回的镜头和意见、成片上没处理的时间点留言、待办清单、建议的下一步。
2. `hub_claim_episode` 认领（防止两个助手同时改一期）。
3. 干活：用 `hub_download_file` 取素材，用 `hub_upload_file` 传新文件（同一路径再传会自动成为新版本，旧版本保留）。
4. 每处理完一条留言调 `hub_resolve_comment`（写一句怎么改的）。
5. `hub_release_episode` 写交接说明，需要你确认时把 `checkpoint_status` 设为 `waiting_review`。

### 文件上传/下载（只用 MCP 也能完整干活）

- **小文件（≤4MB）**：`hub_upload_file` 直接传 `content_base64`；`hub_download_file` 加 `mode: "base64"` 直接拿内容。
- **大文件**：`hub_upload_file` 不传内容，会返回一个 30 分钟有效的 `upload_url`，执行 `curl -T 本地文件 "upload_url"` 即可；`hub_download_file` 默认返回 1 小时有效的 `download_url`，`curl -o 文件名 "download_url"`。链接自带签名，不需要再带钥匙。

### 全部工具

| 工具 | 作用 |
| --- | --- |
| `hub_resume` | 接手前先调：进度 + 待办 + 下一步建议 |
| `hub_upload_file` / `hub_download_file` | 上传 / 下载文件（base64 或签名链接） |
| `hub_list_comments` / `hub_resolve_comment` / `hub_add_comment` | 成片时间点留言 |
| `hub_get_docs` | 只读指定文稿（如 `script.md`、`shots.json`） |
| `hub_list_series` / `hub_get_series` / `hub_upsert_series` | 系列与系列配置、风格说明 |
| `hub_list_episodes` / `hub_get_episode` / `hub_create_episode` / `hub_update_episode` | 分集与文稿 |
| `hub_claim_episode` / `hub_release_episode` | 认领 / 交接 |
| `hub_list_assets` / `hub_activate_asset_version` | 素材清单 / 切回历史版本 |
| `hub_list_activity` | 动态记录 |

另外还提供 MCP 资源（`resources/list`、`resources/read`）：

- `hub://episode/{分集ID}/doc/{文稿名}`，如 `hub://episode/ai-dabaihua__ep01/doc/script.md`
- `hub://episode/{分集ID}/resume`
- `hub://series/{系列ID}/config`（系列配置）、`hub://series/{系列ID}/style`（风格说明）

---

## 四、命令行同步（可选，仅需 Python 3.10+）

适合在本地有完整项目目录、要批量同步的情况。

```bash
export EXPLAINER_HUB_URL="https://hub.yourdomain.com"
export EXPLAINER_HUB_TOKEN="ehub_xxxxxxxx"
export EXPLAINER_HUB_AGENT="vps-codex"

curl -fsSL -H "Authorization: Bearer $EXPLAINER_HUB_TOKEN" "$EXPLAINER_HUB_URL/cli/explainer_hub.py" -o explainer_hub.py

python3 explainer_hub.py status                                   # 所有系列和分集进度
python3 explainer_hub.py resume   --episode ep01-llm-vs-agent      # 接手前看进度、待办、下一步
python3 explainer_hub.py comments --episode ep01-llm-vs-agent      # 主人留的时间点意见
python3 explainer_hub.py resolve-comment <留言ID> --note "已重新对齐字幕"
python3 explainer_hub.py pull --series ai-dabaihua --episode ep01-llm-vs-agent --dir ./ep01 --claim
python3 explainer_hub.py push --dir ./ep01 --stage 4 --checkpoint 4 --status waiting_review --release \
  --handoff "镜头图已全部上传，请审核。"
python3 explainer_hub.py upload --scope episode --series ai-dabaihua --episode ep01-llm-vs-agent \
  --file out/final.mp4 --logical-path out/final.mp4             # 大文件边读边传，不占内存
```

---

## 五、本地开发

```bash
# 后端
python3 -m venv .venv && .venv/bin/pip install -r backend/requirements.txt
HUB_PASSWORD=dev HUB_DATA_DIR=./data .venv/bin/uvicorn backend.app.main:app --port 8787

# 前端（另一个终端，自动代理到 8787）
cd web && npm ci && npm run dev
```

`npm run build` 会输出到 `web/dist`，并为每个静态文件预先生成 `.br`/`.gz` 压缩版本，后端直接发送。

## License

MIT
