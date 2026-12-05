# AI Explainer Hub · 成片库

配合 [`ai-explainer-skill`](https://github.com/Sakuralaaa/ai-explainer-skill) 使用的个人工作台，只做两件事：

1. **你看片、审片**：打开是项目列表，点进项目看各期封面，再点进某一期直接播放成片；边看边在时间点留言；逐张审镜头图；随时翻看全部素材和历史版本。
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
| `HUB_SEARCH_BASE_URL` / `HUB_SEARCH_API_KEY` / `HUB_SEARCH_MODEL` | 可选，联网搜索助手的默认网关地址、密钥、模型（见第五节；更推荐在网页里填） |
| `HUB_SEARCH_TIMEOUT` | 可选，单次搜索最长等待秒数，默认 600（10–1800） |

**升级**：`docker compose pull && docker compose up -d`。数据库结构只做增量变更，启动时自动迁移，老数据不用动。

**备份**：整个 `./data` 目录就是全部数据（`hub.db` 元数据 + `blobs/` 原文件 + `thumbs/` 缩略图缓存，缩略图删了会自动重建）。

---

## 二、网页怎么用

- **三层结构：项目 → 分集 → 成品**，页面顶部的位置栏（项目 / 项目名 / 第N期）随时点回上一层。
  - **首页 = 项目列表**：每个项目（系列）一张卡片，封面取最新一期的封面（还没有分集时用系列风格图），写着名称、简介、共几期，有等你确认的会标「N 期待我确认」。有任何一期在等你时，顶部会多一条「待我确认」，点了直接进那一期。
  - **项目页**：默认是这个项目的分集封面墙，按期数排（可切成最新在前），能按状态筛选、搜标题；另有「系列素材」（风格锚点、角色设定、角色姿势、背景音乐等）和「风格说明」两个页签，最下面「高级设置」可改名称、简介、风格说明和系列配置。
- **每一期**：最上面是播放器（默认最终成片，可切样片或历史版本），右边是封面、章节、你的留言。
  - 看到问题点「在这里留言」，会记下当前时间点。留言在进度条上显示为小圆点，点一下跳过去。没处理的留言会自动变成助手的返工待办。
  - 下面五个页签：**镜头**（逐张通过/打回，大图里可用 J/K 翻页、A 通过、R 写原因打回）、**素材**（这一期所有文件，按类型/状态筛选，可预览、听、看、下载、切换版本）、**发布**（见下）、**文稿**、**进度**（做到哪一步、谁在做、交接说明、最近动态）。
  - **发布**页签：发视频时照着填就行。
    - **封面**：横版 16:9（B站）、横版 4:3（抖音横封面）、竖版 3:4（抖音竖封面、小红书）三张并排，各自下载。缺的点「一键补齐」：4:3 从横版封面居中裁（封面的标题和人物要放在居中 4:3 区域里）；3:4 按这一期的封面配方（背景、角色、标题、副标题）重新排版，配方缺了才退回临时拼版并提示让助手重做。助手自己做的正式封面不会被覆盖。
    - **文案**：抖音 / 小红书 / B站 各一份，标题、简介、话题、章节、置顶评论每项都能一键复制，字数实时对着平台上限（抖音标题 30、小红书标题 20、B站标题 80），超了标红；备选标题点一下就换上。改完点保存。
    - **发布前检查**：标题、简介（不放链接）、话题数量、封面是否齐，外加「AI 生成内容」声明的提醒（自己勾）。
    - **发布记录**：发完点「记为已发布」，作品链接可以直接粘抖音的整段分享文案。项目页的封面卡片会显示「已发 抖音·B站」，筛选里多了「成片待发布」。
  - 等你确认时，播放器下方会出现「通过，继续 / 需要修改」。
- 页面每 10 秒检查一次有没有变化，助手上传后不用手动刷新。地址可以直接收藏：`#/` 是项目列表，`#/s/系列ID` 是项目页，`#/s/系列ID/e/分集slug` 是某一期（还会记住页签、时间点）。旧版的 `#/ep/…`、`#/series/…` 链接会自动跳到新地址。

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
6. 成片做完后：`hub_get_publish_kit` 看发布包还缺什么（`hub_resume` 的 `publish_todo` 也会列出来），`hub_save_publish_kit` 按平台写文案，`hub_make_covers` 补 4:3 / 3:4 封面（能自己渲染正式竖封面就直接传 `publish/cover-3x4.jpg`）。

### 发布文案的固定格式

每个平台一份文稿：`publish/douyin.md`、`publish/xiaohongshu.md`、`publish/bilibili.md`。用 `hub_save_publish_kit` 写就会自动按这个格式存；直接写文稿也行：

```markdown
# 抖音发布文案

## 标题
大模型和Agent到底差在哪？订张火车票就懂了

## 备选标题
- 别再混为一谈！用“订火车票”讲透大模型和 Agent 的区别

## 简介
天天听到“大模型”“Agent”“智能体”……（不要放链接）

## 话题
#AI大白话 #AI科普 #大模型 #AIAgent #智能体

## 章节
00:00 开场
00:09 大模型是什么

## 置顶评论
一句话判断一个产品是不是真 Agent……
```

小红书的「简介」就是正文，不用写章节。老的一份 `publish/bilibili.md` 里塞了三个平台的写法也能读，网页上保存一次就会拆成三份。

封面文件固定放：`publish/cover.jpg`（16:9）、`publish/cover-4x3.jpg`、`publish/cover-3x4.jpg`。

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
| `hub_web_search` / `hub_search_models` | 联网搜索、核实事实 / 查看可用的搜索模型（见第五节） |
| `hub_get_publish_kit` / `hub_save_publish_kit` | 看三平台发布包（文案、问题清单、封面、发布记录）/ 按平台写文案 |
| `hub_make_covers` | 自动补齐 4:3、3:4 封面 |
| `hub_record_publish` | 记一笔已发布（平台、链接、日期） |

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
python3 explainer_hub.py publish --episode ep01-llm-vs-agent                 # 三平台发布包和缺的东西
python3 explainer_hub.py publish covers --episode ep01-llm-vs-agent          # 自动补 4:3 / 3:4 封面
python3 explainer_hub.py publish record --episode ep01-llm-vs-agent --platform douyin --link "抖音分享文案或链接"
```

---

## 五、联网搜索助手（可选）

让助手们能联网查资料、互相核对事实：Hub 把问题转给一个 **OpenAI 兼容的网关**（例如 [grok2api](https://github.com/Sakuralaaa/grok2api-chenyme)），由网关里的模型实时联网搜索，返回带来源链接的中文回答。Agent 通过 MCP 或命令行调用，不需要各自去配网关密钥。

### 配置（网页上点几下）

1. 在网关里准备一把客户端密钥（grok2api 管理端「客户端密钥」里生成的 `g2a_…`），并确认网关接入了 Console 账号。
2. 打开 Hub 网页 → 右上角齿轮「设置」→「搜索助手」：
   - **接口地址**：网关的地址，例如 `https://g2a.yourdomain.com`（带不带 `/v1` 都行）。Hub 在 Docker 里时，不能写 `127.0.0.1`，要写 Hub 容器能访问到的地址（同一台机器可以给 Hub 的 compose 加 `extra_hosts: ["host.docker.internal:host-gateway"]` 后写 `http://host.docker.internal:网关端口`，或者把两个容器放进同一个 Docker 网络、直接写网关的服务名）。
   - **密钥**：粘贴网关密钥。只保存在服务器上，网页和接口只显示打码后的样子。
   - 点 **「获取模型」**：从网关实时拉取模型列表（不写死模型名，网关以后换模型重新点一下即可）。名字里带 `multi-agent` 的会排在「推荐」组，例如 grok2api Console 链路的 `grok-4.20-multi-agent-0309`。画图、视频、语音模型不会出现在下拉框里。
   - 选好模型 → **「保存」** → **「测试」** 看是否连通、模型是否可用。保存后下面会出现「试一试」，可以直接搜一句看效果。
3. 也可以用环境变量给默认值：`HUB_SEARCH_BASE_URL`、`HUB_SEARCH_API_KEY`、`HUB_SEARCH_MODEL`、`HUB_SEARCH_TIMEOUT`。网页里保存过的值优先。

> grok2api 的 Console 链路会给每次对话自动打开网页搜索和 X 搜索；多智能体模型会多个子代理并行查证，比较慢，一次可能要一到几分钟。如果 Hub 前面有 Nginx / Cloudflare 等反向代理，记得把读超时调大（例如 `proxy_read_timeout 600s;`），否则长搜索会被代理掐断。

### Agent 怎么用

**MCP 工具 `hub_web_search`**（已在 `/mcp` 里，连上 Hub 的助手直接能看到）：

| 参数 | 说明 |
| --- | --- |
| `query` | 要搜索的问题 |
| `claim` | 可选，待核实的一句说法。传了就进入核实模式，返回 `verdict`：成立 / 部分成立 / 不成立 / 无法确认 |
| `context` | 可选，补充背景（对方会独立搜索，不会照单全收） |
| `model` | 可选，临时换一个模型（以 `hub_search_models` 返回的名字为准），不传用主人选好的 |
| `timeout_sec` | 可选，最长等待秒数 |

`query` 和 `claim` 至少传一个。返回：`answer`（回答正文，第一行是「结论：」或「判定：」）、`sources`（来源列表 `[{url, title}]`）、`model`、`elapsed_ms`，核实模式另有 `claim`、`verdict`。

`hub_search_models` 列出网关当前可用的模型（`recommended` 为推荐）和主人当前选用的 `selected`。

**命令行**：

```bash
python3 explainer_hub.py search "Transformer 是哪年由谁提出的？"
python3 explainer_hub.py search --claim "Transformer 论文发表于 2018 年"      # 核实一句说法
python3 explainer_hub.py search --claim "…" --context @notes.md --json       # 带背景文件，输出 JSON
python3 explainer_hub.py search "…" --model grok-4.20-multi-agent-0309       # 临时换模型
python3 explainer_hub.py search-models                                      # ★ 为推荐，← 为当前选用
```

**HTTP**（带 `Authorization: Bearer <Hub 钥匙>`）：`POST /api/search`，body `{"query": "...", "claim": "...", "context": "...", "model": "..."}`。

助手用的 Hub 钥匙只能用搜索，不能查看或修改网关密钥；搜索设置只有主人在网页上能改。

---

## 六、本地开发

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
