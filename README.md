# bodian-mcp

把**波点音乐**封装成 [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) 服务，让 AI 客户端可以直接搜索歌曲、浏览曲库、获取音频直链、扫码登录并管理个人红心/歌单。项目还额外实现了一个**本地播放工具**：把搜到的歌曲通过 DLNA 推流到局域网里的小爱音箱，真正实现「说一句歌名就出声」。

- **传输协议**：Streamable HTTP（默认）/ stdio
- **运行环境**：Node.js **24+**；实测部署在跑 Debian 12 (aarch64) 的小米 Note 3 上
- **工具数量**：28 个（27 个来自上游库的已登记操作 + 1 个本项目新增的 `bodian_play`）
- **鉴权**：可选静态 API Key，通过 `x-api-key` 请求头传递
- **上游依赖**：[`bodian-music-api@0.1.2`](https://github.com/Mintcolour/bodian-music-api)，AGPL-3.0

---

## 目录

1. [参考与致谢](#参考与致谢)
2. [整体架构](#整体架构)
3. [功能特性](#功能特性)
4. [快速开始](#快速开始)
5. [扫码登录](#扫码登录)
6. [接入 AI 客户端](#接入-ai-客户端)
7. [一键播放与 DLNA 推流](#一键播放与-dlna-推流)
8. [工具列表（28 个）](#工具列表28-个)
9. [环境变量](#环境变量)
10. [已知限制](#已知限制)
11. [安全说明](#安全说明)

---

## 参考与致谢

本项目**不是从零逆向波点音乐接口**，而是站在现成开源库的肩膀上：

| 项目 | 作者 | 许可证 | 本项目用到的部分 |
| --- | --- | --- | --- |
| [bodian-music-api](https://github.com/Mintcolour/bodian-music-api) | Mintcolour | **AGPL-3.0** | 请求签名、扫码登录、搜索、歌曲/歌单/专辑/歌手详情、音源直链、歌词、个人曲库、红心与自建歌单写入等 27 个已登记操作 |
| [@modelcontextprotocol/sdk](https://github.com/modelcontextprotocol/typescript-sdk) | Model Context Protocol | MIT | `McpServer`、Streamable HTTP / stdio 传输、工具注册与 JSON-RPC 处理 |
| [Express](https://expressjs.com/) | OpenJS Foundation | MIT | HTTP 路由与鉴权中间件 |

本项目**自行实现**的部分：

- 把库的 `request()` 调用映射成 MCP 工具，用 zod 做参数白名单校验；
- 会话与 deviceId 的文件持久化（`src/session.js`，原子写 + `0600` 权限）；
- HTTP 层的静态密钥鉴权、`/health`、`/qr.png`；
- 对只发 `Accept: application/json` 的宽松客户端做兼容（避免新版 SDK 直接返回 406）；
- `bodian_play` 播放工具与配套的 DLNA 推流脚本（上游库不提供任何播放能力）；
- 部署脚本与一键播放命令。

> 遵守上游 AGPL-3.0 许可证：若分发或公开运行本项目，请一并遵守上游库的开源义务。本项目仅用于个人合法用途，请遵守波点音乐的服务条款。

---

## 整体架构

```mermaid
flowchart LR
    U[用户 / AI 客户端] -->|MCP over HTTP| S[bodian-mcp<br/>Node.js 服务]
    S -->|request| L[bodian-music-api<br/>请求签名 + 接口封装]
    L -->|HTTPS| B[波点音乐服务端]
    S -->|本地文件| F[(session.json<br/>device.json)]
    S -->|execFileSync| P[dlna_push.py]
    P -->|SSDP + AVTransport| X[小爱音箱]
    B -->|音频直链| P
```

分层说明：

1. **接入层**：`src/index.js` 里的 Express 服务。负责鉴权、Accept 头兼容、健康检查、二维码图片路由，以及把每个 HTTP 请求转成独立的 MCP server + transport（**无状态模式**，天然支持并发，不需要会话粘滞）。
2. **工具层**：`TOOLS` 数组定义 28 个工具。除 `bodian_play` 外，每个工具都直接映射到库的 `operation`，参数用 zod schema 做白名单。
3. **能力层**：`bodian-music-api` 负责签名、登录态、请求构造和响应解析，返回统一的 `{ ok: true, data }` / `{ ok: false, error }`。
4. **状态层**：`src/session.js` 把 deviceId 和登录 token 持久化到数据目录；写入采用「临时文件 + rename」的原子方式，避免磁盘写满时把原会话清零。
5. **播放层**：`bodian_play`（shell）→ `bodian_play.js`（Node）→ `dlna_push.py`（Python）。Python 脚本通过 SSDP 发现局域网 MediaRenderer，优先匹配小爱音箱，再用 UPnP AVTransport 的 `SetAVTransportURI` + `Play` 推流。

---

## 功能特性

- **搜索与发现**：关键词搜索（分页）、首页推荐、发现页模块、AI 歌单、私人电台。
- **曲库浏览**：歌曲详情、歌单/专辑详情与曲目、歌手详情/热门歌曲/专辑。
- **播放资源**：获取 4 档音质（standard / high / lossless / hires）的音频直链，以及行歌词与逐字歌词。
- **扫码登录**：三步式二维码登录，会话落盘，重启免重复扫码。
- **个人曲库**：已登录用户的歌单、收藏专辑、红心歌曲；收藏/取消红心；自建歌单批量增删歌曲。
- **语音播放**：`bodian_play` 工具一句话完成「搜索 → 智能选原版 → 拿完整直链 → DLNA 推小爱音箱」。
- **客户端兼容**：鉴权/健康检查分离；自动补全 `Accept` 头，兼容超级小爱等不发全 Accept 的客户端。
- **跨平台**：HTTP 模式供任意 MCP 客户端跨设备接入；stdio 模式供本机直连。

---

## 快速开始

### 1. 准备环境

需要 **Node.js 24 或更高版本**。`deploy.sh` 会自动检测架构（aarch64 / x86_64）并在必要时下载官方 Node 24 二进制到 `/opt/node24`。

### 2. 安装

```bash
git clone https://github.com/huanghaoqin/bodian-mcp.git
cd bodian-mcp
npm install --omit=dev
```

### 3. 启动

```bash
# HTTP 模式（跨设备，推荐）
BODIAN_HOST=0.0.0.0 BODIAN_PORT=3117 node src/index.js

# 或 stdio 模式（本机直连）
MCP_TRANSPORT=stdio node src/index.js
```

一键部署（会自动装 Node、装依赖、尝试注册 systemd 服务）：

```bash
bash deploy.sh
```

### 4. 验证

```bash
curl http://127.0.0.1:3117/health
# {"ok":true,"service":"bodian-music-mcp","transport":"streamable-http","tools":28}
```

### 5. 设置鉴权（跨设备时强烈建议）

```bash
export BODIAN_API_KEY="$(openssl rand -base64 24 | tr -d '/+=')"
```

设置后，除 `/health` 外的所有路由都需要带 header：

```bash
curl -H "x-api-key: $BODIAN_API_KEY" http://127.0.0.1:3117/mcp
```

也支持 `Authorization: Bearer <key>`。密钥请自己妥善保存，**不要提交到 Git**。

---

## 扫码登录

搜索、曲库详情、歌词、音频直链等接口**不需要登录**；个人曲库、红心与歌单写入需要先登录。按顺序调用三个工具：

1. `bodian_login_qr_key` → 返回 `key`（有效期 5 分钟）
2. `bodian_login_qr_create`（传 `key`）→ 返回 `imageUrl` 与 `dataUrl`
3. `bodian_login_qr_check`（传 `key`，间隔 ≥ 2 秒轮询）→ 状态变为 `confirmed` 即成功

HTTP 模式下服务会把二维码落盘为 `login-qr.png`，可通过 `GET /qr.png` 打开（同样需要鉴权）。如果客户端在另一台设备上，`imageUrl` 里的 `127.0.0.1` 通常不可用，更稳妥的做法是从工具返回的 `dataUrl` 解出 PNG 后本地显示。

登录态保存在数据目录（默认 `~/.bodian-mcp/`）：

| 文件 | 内容 | 权限 |
| --- | --- | --- |
| `device.json` | 随机生成的 32 位十六进制 deviceId | `0600` |
| `session.json` | uid / token / 用户信息 / revision | `0600` |
| `login-qr.png` | 最近一次扫码图片 | 默认 |

未登录时 `bodian_audio` 只能拿到约 29 秒试听片段；登录后才能拿到完整版直链。

---

## 接入 AI 客户端

### HTTP（推荐）

在客户端的 MCP 配置里加入：

```json
{
  "mcpServers": {
    "bodian": {
      "url": "http://<服务所在机器的IP>:3117/mcp",
      "headers": {
        "x-api-key": "<你设置的 BODIAN_API_KEY>"
      }
    }
  }
}
```

若未设置 `BODIAN_API_KEY`，可省略 `headers`。添加后需在客户端里信任/启用该 server 才会生效。

> **客户端兼容提示**：新版 MCP SDK 的 Streamable HTTP 要求 `Accept` 同时含 `application/json` 和 `text/event-stream`，否则返回 406。本项目已在 `/mcp` 前加兼容中间件，自动补全缺失的 Accept 值，因此只发 `application/json` 的客户端也能连接。

### stdio

```bash
MCP_TRANSPORT=stdio node src/index.js
```

### 在超级小爱里使用

超级小爱 → 设置 → MCP 服务 → `+`，填写服务 URL 和 Auth Token（即 API Key）。注意：

- 对话需切到**专家模式**才会走 MCP 服务，普通模式可能不触发；
- 若曾添加过旧版本，先删除再重新添加，避免客户端缓存旧工具列表（看不到新增的 `bodian_play`）；
- 超级小爱是云端 LLM，是否调用 `bodian_play` 取决于它的工具选择能力；工具本身已保证「调用即播放」。

---

## 一键播放与 DLNA 推流

上游库只提供音频直链，**不提供播放能力**。本项目新增了 `bodian_play` 工具，把播放闭环补上：

```
"播放晴天"
  → bodian_play(query="晴天", quality="high")
      → api.request('search')        搜索
      → 过滤 伴奏/翻唱/DJ/Live/Remix 等，优先歌名完全匹配 + 原唱
      → api.request('audio')         拿完整版直链（有时效，现取现用）
      → execFileSync(dlna_push.py)   UPnP 推流
          → SSDP 发现 MediaRenderer（优先小爱音箱，结果缓存 1 小时）
          → SetAVTransportURI + Play
          → 音箱开始播放
```

配套的命令行入口（部署在 Debian 机器上）：

```bash
# 一条命令完成搜歌+选歌+拿直链+播放
/usr/local/bin/bodian_play "周杰伦 晴天"
/usr/local/bin/bodian_play "晴天" lossless

# 直接推一个已有直链
/usr/local/bin/dlna_push.py "<音频直链>" "周杰伦 - 晴天"
/usr/local/bin/dlna_push.py --discover              # 列出发现的渲染器
/usr/local/bin/dlna_push.py --set 192.168.x.x:9999  # 手动指定渲染器
/usr/local/bin/dlna_push.py x stop                   # 停止播放
```

`bodian_play.sh` 是 shell 包装层：从 Windows 用 PuTTY/plink 传中文参数时，参数会是 GBK 字节，它会自动检测并转成 UTF-8，避免远端 Python/Node 报编码错误。正常通过 MCP/HTTP 调用不会有这个问题。

Windows 端另附 `bodian-play.bat`（可选），通过 SSH 触发上面的命令。使用前设置环境变量 `BODIAN_SSH_HOST` / `BODIAN_SSH_USER` / `BODIAN_SSH_PASS`（密码留空则走密钥认证），不要把密码写进脚本或提交到 Git。

---

## 工具列表（28 个）

调用方式均为 MCP `tools/call`；表里列出的是工具名与主要参数。

### 发现与搜索（6）

| 工具 | 参数 | 说明 |
| --- | --- | --- |
| `bodian_search` | `query`, `limit?`, `offset?` | 搜索歌曲/歌手/专辑。返回 `resultList` 和含 `nextOffset` 的 `bodianPagination`，用于翻页。 |
| `bodian_song_detail` | `id` | 按歌曲 ID 查询详情。 |
| `bodian_recommendations` | — | 首页推荐歌单，无需登录。 |
| `bodian_home_module` | `moduleId?` | 发现页某模块内容，`moduleId=1` 是首页主模块。 |
| `bodian_ai_playlist_detail` | `index?` | AI 推荐歌单详情，完整曲目在 `musicList`。 |
| `bodian_personal_fm` | — | 个性化推荐（私人电台）歌曲列表，无需登录。 |

### 曲库详情（7）

| 工具 | 参数 | 说明 |
| --- | --- | --- |
| `bodian_playlist_detail` | `id`, `source?` | 歌单信息。`source` 为 1–6，默认 4。 |
| `bodian_playlist_tracks` | `id`, `source?`, `limit?`, `offset?` | 分页获取歌单歌曲。 |
| `bodian_album_detail` | `id` | 专辑信息。 |
| `bodian_album_tracks` | `id`, `limit?`, `offset?` | 分页获取专辑曲目。 |
| `bodian_artist_detail` | `id` | 歌手信息。 |
| `bodian_artist_songs` | `id`, `limit?`, `offset?` | 分页获取歌手热门歌曲。 |
| `bodian_artist_albums` | `id`, `limit?`, `offset?` | 分页获取歌手专辑。 |

### 播放与歌词（2）

| 工具 | 参数 | 说明 |
| --- | --- | --- |
| `bodian_audio` | `id`, `quality?`, `freeSign?` | 获取音频直链。`quality`：`standard` / `high` / `lossless` / `hires`，默认 `high`。**仅限中国大陆网络**。 |
| `bodian_lyrics` | `id` | 歌词。返回 `mainText`（行歌词）与 `wordByWordText`（逐字 AWLRC 或 null）。 |

### 登录与账号（6）

| 工具 | 参数 | 说明 |
| --- | --- | --- |
| `bodian_login_qr_key` | — | ① 申请扫码密钥，有效期 5 分钟。 |
| `bodian_login_qr_create` | `key` | ② 生成二维码，返回 `imageUrl` / `dataUrl`。 |
| `bodian_login_qr_check` | `key` | ③ 轮询扫码状态：`waiting` / `scanned` / `confirmed` / `expired`。 |
| `bodian_login_qr_cancel` | `key` | 取消一次扫码登录。 |
| `bodian_login_status` | — | 查看本地已登录用户信息（不做实时鉴权）。 |
| `bodian_logout` | — | 退出登录，清除本地会话。 |

### 个人曲库（需登录，3）

| 工具 | 参数 | 说明 |
| --- | --- | --- |
| `bodian_user_playlists` | `limit?`, `offset?` | 当前账号歌单：自建 `owned`、红心 `liked`、收藏 `collected`。 |
| `bodian_user_albums` | `limit?`, `offset?` | 当前账号收藏的专辑。 |
| `bodian_liked_songs` | `limit?`, `offset?` | 当前账号红心歌曲列表。 |

### 写入操作（需登录，3）

| 工具 | 参数 | 说明 |
| --- | --- | --- |
| `bodian_like_song` | `id`, `liked` | `liked=true` 收藏到红心，`false` 取消。 |
| `bodian_playlist_tracks_add` | `id`, `trackIds` | 向自建歌单批量加歌；`trackIds` 为英文逗号分隔，最多 100 个。 |
| `bodian_playlist_tracks_del` | `id`, `trackIds` | 从自建歌单批量移除歌曲。 |

### 本地播放（本项目新增，1）

| 工具 | 参数 | 说明 |
| --- | --- | --- |
| `bodian_play` | `query`, `quality?` | 搜索并**在局域网小爱音箱上播放**：智能选原唱 → 拿完整版直链 → DLNA 推流。要求账号已登录、小爱音箱在线，且部署了 `dlna_push.py`。这是唯一不走 `api.request()` 的工具。 |

通用参数约定：

- `id`：歌曲/歌单/专辑/歌手的数字 ID，以字符串传递；
- `limit`：1–100，默认 50；`offset`：≥0，默认 0；
- `quality`：`standard` | `high` | `lossless` | `hires`；
- 可选参数省略即可，服务层会剥离 `undefined`。

---

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `BODIAN_HOST` | `127.0.0.1` | 监听地址。跨设备访问设 `0.0.0.0`。 |
| `BODIAN_PORT` | `3117` | 监听端口。 |
| `BODIAN_DATA_DIR` | `~/.bodian-mcp` | 会话、deviceId、二维码图片存放目录。 |
| `BODIAN_API_KEY` | 空（不鉴权） | HTTP 端点静态密钥。 |
| `MCP_TRANSPORT` | `http` | `http` 或 `stdio`。 |

HTTP 路由：

| 路由 | 鉴权 | 说明 |
| --- | --- | --- |
| `GET /health` | 否 | 健康检查，返回工具数量。 |
| `POST /mcp` | 是 | MCP JSON-RPC 入口（initialize / tools/list / tools/call 等）。 |
| `GET /qr.png` | 是 | 最近一次登录二维码。 |

---

## 已知限制

- **地区限制**：波点音乐的接口仅限中国大陆网络；海外网络会返回 `region-restricted`。
- `hires` 音质目前回退到普通 FLAC，并非真正的高解析度音源。
- `bodian_audio` 返回的是**音频直链**，直链有时效（几分钟量级），不能存死；播放时现取现用。
- 未登录只能拿试听片段；完整版需先扫码登录。
- `bodian_play` 依赖部署环境里存在 `/usr/local/bin/dlna_push.py` 和 `/opt/homeassistant/bin/python`，以及一台在线的 DLNA 渲染器（小爱音箱）。其他环境可直接用 `bodian_audio` 拿直链自行播放。
- 超级小爱等云端 LLM 是否调用 `bodian_play`，取决于其工具选择能力；本项目只保证工具可用。
- 依赖版本固定为 `bodian-music-api@0.1.2`；平台协议变化时升级该依赖即可。

---

## 安全说明

- **不要提交密钥**：`.api-key`、`session.json`、`device.json`、二维码图片等均已加入 `.gitignore`。公开运行前请确认没有把 token 打进日志。
- 跨设备 HTTP 访问务必设置 `BODIAN_API_KEY`；`BODIAN_HOST=0.0.0.0` 会暴露到局域网，建议仅在内网使用或配合防火墙。
- 会话文件权限为 `0600`，写入采用临时文件 + `rename` 的原子方式，避免磁盘写满时把原会话清零。
- 本项目调用的是第三方非官方接口，请仅用于个人合法用途，并遵守上游 AGPL-3.0 许可证与波点音乐服务条款。
