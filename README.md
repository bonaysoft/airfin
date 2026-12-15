<img src="assets/icon.svg" width="64" height="64" alt="Airfin">

# Airfin

运行在 **Cloudflare Workers + D1 + KV** 上的极轻量云原生媒体控制面（纯后端，无网页播放器）。

对外兼容 **Jellyfin Server API** 核心子集，可直接接入 **Infuse、VidHub、SenPlayer、Swiftfin** 等客户端；数据面**仅返回 HTTP 302 重定向直连网盘**，不经 Worker 代理视频流，极低成本且无带宽瓶颈。

## 架构概览

```
Infuse / VidHub / SenPlayer / Swiftfin
                 │
                 ▼  (Jellyfin Server API)
┌─────────────────────────────────────────────────┐
│           Airfin (Cloudflare Workers)           │
│  ┌──────────────┐  ┌──────────┐  ┌───────────┐  │
│  │ Jellyfin API │  │ Admin API│  │ Webhooks  │  │
│  └──────┬───────┘  └────┬─────┘  └─────┬─────┘  │
│         └───────────────┼──────────────┘        │
│                         ▼                       │
│         Sync Engine + Parser + TMDB Client      │
│                         │                       │
│         ┌───────────────┼───────────────┐       │
│         ▼               ▼               ▼       │
│   D1 (SQLite)       KV Cache     StorageProvider│
│  users/items/      GDrive Token  GDrive / Mock  │
│  files/playback    TMDB Cache                   │
└─────────────────────────┬───────────────────────┘
                          │
       302 Redirect ──────┴─────▶ Google Drive 直连播放
       302 Redirect ────────────▶ TMDB CDN 海报/背景图
```

### 核心特性

- **纯 302 DirectPlay**：`/Videos/:itemId/stream` 直接 `302 Found` 跳转到网盘直链；图片直接 `302` 跳转到 TMDB CDN；外挂字幕（`.srt`/`.ass`/`.vtt`）实时读取返回。
- **多网盘抽象层（`StorageProvider`）**：核心模型与存储解耦，内置 `GoogleDriveProvider`（Web Crypto 原生 RS256 Service Account JWT + OAuth2 `refresh_token`，Token 缓存在 KV 中）与 `MockStorageProvider`。
- **Push + Pull 混合入库**：支持 Generic / HolyArrs（含 HMAC-SHA256 签名校验）/ Sonarr & Radarr Webhook、原生 Jellyfin `/Library/Refresh` 与 `/Library/Media/Updated`，并配合 Workers Cron 定时增量对账（删除文件自动下架）。
- **多用户与库权限隔离**：PBKDF2 安全密码哈希、按用户配置可访问媒体库，每用户独立播放进度、`Resume`、`NextUp` 与 90% 自动标记已看。

---

## 快速开始（本地开发）

### 1. 安装依赖

```bash
pnpm install
```

### 2. 配置本地环境变量

复制 `apps/worker/.dev.vars.example` 为 `apps/worker/.dev.vars` 并按需修改：

```bash
cp apps/worker/.dev.vars.example apps/worker/.dev.vars
```

### 3. 初始化本地 D1 数据库迁移

```bash
pnpm --filter airfin db:migrate:local
```

### 4. 启动本地开发服务

```bash
pnpm dev
```

服务默认监听 `http://127.0.0.1:8787`，可通过 `curl http://127.0.0.1:8787/health` 验证。

---

## Google Drive 配置指南

### 方式一：Google Service Account（推荐）

1. 在 [Google Cloud Console](https://console.cloud.google.com/) 创建项目并启用 **Google Drive API**。
2. 在 **IAM & Admin → Service Accounts** 创建服务账号，生成 JSON 密钥文件。
3. 将目标 Google Drive 媒体目录（或 Shared Drive）**共享（只读权限 / Viewer）**给该 Service Account 的邮箱（`client_email`）。
4. 在 `STORAGE_CONFIG` 中配置（注意 `privateKey` 中的换行符需转义为 `\\n`）：

```json
[
  {
    "id": "gdrive-main",
    "type": "gdrive",
    "serviceAccountEmail": "airfin@your-project.iam.gserviceaccount.com",
    "privateKey": "-----BEGIN PRIVATE KEY-----\\n...\\n-----END PRIVATE KEY-----\\n"
  }
]
```

> Airfin 使用 Workers 原生 Web Crypto API 签发 RS256 JWT 换取只读 `access_token`，并缓存在 KV（TTL 约 50 分钟）。

### 方式二：OAuth2 `refresh_token`

```json
[
  {
    "id": "gdrive-oauth",
    "type": "gdrive",
    "clientId": "your-client-id.apps.googleusercontent.com",
    "clientSecret": "your-client-secret",
    "refreshToken": "1//0g..."
  }
]
```

---

## TMDB API Key 配置

1. 前往 [TMDB API Settings](https://www.themoviedb.org/settings/api) 获取 **API Key (v3)** 或 **API Read Access Token (v4)**。
2. 设置 `TMDB_API_KEY`（两者均自动识别）与 `TMDB_LANGUAGE`（默认 `zh-CN`，简介缺失时自动 fallback 到 `en-US`）。
3. Airfin 只存储 TMDB 图片相对路径（不下载图片），客户端请求海报/背景图时直接 `302` 跳转到 `image.tmdb.org`。

---

## Cloudflare 部署

以下命令在 `apps/worker` 目录下执行：

```bash
# 1. 创建 D1 数据库与 KV 命名空间，并将返回的 id 填入 wrangler.toml
npx wrangler d1 create airfin-db
npx wrangler kv namespace create KV

# 2. 执行远程 D1 迁移
pnpm db:migrate:remote

# 3. 配置敏感 Secrets
npx wrangler secret put ADMIN_TOKEN
npx wrangler secret put TMDB_API_KEY
npx wrangler secret put STORAGE_CONFIG
# 可选 Webhook 密钥
npx wrangler secret put WEBHOOK_SECRET
npx wrangler secret put HOLYARRS_WEBHOOK_SECRET

# 4. 部署 Worker（含每 15 分钟一次的 Cron 增量同步）
pnpm run deploy
```

---

## Admin API 使用示例

所有 `/api/admin/*` 接口均需携带 `Authorization: Bearer <ADMIN_TOKEN>`：

```bash
# 创建电影与剧集媒体库（rootFolderId 为 Google Drive 目录 ID 或 Mock 根路径）
curl -X POST http://127.0.0.1:8787/api/admin/libraries \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"电影","collectionType":"movies","storageId":"gdrive-main","rootFolderId":"1AbCdEf..."}'

# 创建管理员与普通家人账号（allowedLibraryIds 为 null 表示全部库）
curl -X POST http://127.0.0.1:8787/api/admin/users \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"username":"alice","password":"strong-password","isAdmin":false,"allowedLibraryIds":["<movies-lib-id>"]}'

# 手动触发同步 & 查看同步状态
curl -X POST http://127.0.0.1:8787/api/admin/sync -H "Authorization: Bearer $ADMIN_TOKEN"
curl http://127.0.0.1:8787/api/admin/sync/status -H "Authorization: Bearer $ADMIN_TOKEN"

# 手动修正条目 TMDB ID 并重新刮削
curl -X PATCH http://127.0.0.1:8787/api/admin/items/<itemId>/tmdb \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"tmdbId":27205}'
```

---

## Webhook 与上游通知集成

| 端点 | 用途 | 鉴权方式 |
| --- | --- | --- |
| `POST /api/webhooks/generic` | 标准事件（`media.upsert` / `media.delete` / `storage.sync`） | `X-Webhook-Secret` 或 `Authorization: Bearer` |
| `POST /api/webhooks/holyarrs` | HolyArrs 导入/完成/删除事件适配器 | `X-HolyArrs-Signature: sha256=<hmac>`（可选） |
| `POST /api/webhooks/arr` | Sonarr / Radarr Webhook 适配器 | `X-Api-Key` 或 `Authorization: Bearer` |
| `POST /Library/Refresh` | 原生 Jellyfin 刷新接口 | Jellyfin Token / `?api_key=<ADMIN_TOKEN>` |
| `POST /Library/Media/Updated` | 原生 Jellyfin 媒体变更通知 | Jellyfin Token / `?api_key=<ADMIN_TOKEN>` |

---

## 客户端连接（Infuse / VidHub / SenPlayer / Swiftfin）

1. 在客户端选择添加 **Jellyfin** 服务器。
2. 填入部署好的 Airfin Worker 地址（如 `https://airfin.your-domain.workers.dev`）。
3. 使用通过 Admin API 创建的用户名和密码登录。
4. 播放时客户端将自动使用 DirectPlay 并跟随 `302` 直连网盘播放。

---

## 仓库结构与内核包

| 路径 | 内容 |
| --- | --- |
| `packages/core` | `@tftt/airfin-core`：Jellyfin Server API 内核（路由、DTO、播放进度、收藏、字幕、Live TV、插件、媒体解析与入库） |
| `apps/worker` | 独立版：wrangler 配置、管理后台、用户与登录、Google Drive 存储、Cron 扫库、D1 迁移 |

宿主用 `createJellyfinApp` 挂载内核，并注入 `basePath`、drizzle 数据库、`AuthAdapter`、`StorageRegistry`、缓存与 TMDB 客户端，也可以传入自己的 `PluginRegistry` 决定运行哪些插件及其默认是否安装启用（不传则用内置插件和它们的默认值，见 [`spec/plugins.md`](spec/plugins.md)）；内核不持有用户表；宿主的用户 id 不必是 Guid，内核发给客户端时换成 Jellyfin 的 Guid 形式（本身是 Guid 的只做规范化，其余取 SHA-256 的前 16 字节），客户端发回的 Guid 在交给 `AuthAdapter` 和读写数据表之前换回宿主 id，所以表里存的始终是宿主自己的 id。所有表名以 `jf_` 开头，由 `@tftt/airfin-core/schema` 导出，供宿主纳入自己的 drizzle-kit 迁移；直播电视的三张表单独由 `@tftt/airfin-core/schema/live-tv` 导出，宿主给 `createJellyfinApp` 传 `liveTv: true` 才需要它们。

`jf_media_items` 是全部条目的目录：电影、剧集、季、集、艺人、专辑、音轨、人物、书和有声书都是其中一行，行为见 [`spec/catalog.md`](spec/catalog.md)。宿主通过 `MediaCatalog` 写入：`findOrCreateItem` 按条目在外部来源的 id 找到或建立条目，`refreshItem` 刷新卡片，`addFile` / `removeFile` 挂上或移除存储对象，`removeItem` 移除条目及其下的一切。没有文件的条目是虚拟条目，留在目录里，Jellyfin 客户端的列表不返回它。

`apps/worker` 就是这样一个宿主，可作为接入示例。

推送 `core-v<版本号>` tag 时，GitHub Actions 用 npm 的 trusted publishing（OIDC，无需令牌）把内核发布到 npm：[`@tftt/airfin-core`](https://www.npmjs.com/package/@tftt/airfin-core)。

## 测试与类型检查

```bash
pnpm typecheck
pnpm test
```

## 许可证

[AGPL-3.0-only](LICENSE)。把修改过的 Airfin 通过网络提供给他人使用时，必须向他们提供对应的源代码。

## Preview music checks

从 PR 的 Cloudflare 机器人评论打开预览地址。每次预览构建迁移共享的 `airfin-preview` D1 并补齐 `Preview Music` 音乐库。`preview-music` 存储指向专用 R2 测试桶，包含三段 [CC0 许可的合成音频](apps/worker/fixtures/preview-music/LICENSE)。

将 `PREVIEW` 设为 PR 评论里的预览地址，将 `PREVIEW_TOKEN` 设为该预览的 Jellyfin 管理员会话令牌。扫描限定在测试存储，`fullResync` 让已经扫过的测试曲目重新参与扫描。

```sh
curl -fsS "$PREVIEW/api/setup/status" | jq '{storageCount, libraryCount}'
curl -fsS "$PREVIEW/api/admin/sync" \
  -H "X-Emby-Token: $PREVIEW_TOKEN" -H 'Content-Type: application/json' \
  -d '{"storageId":"preview-music","fullResync":true}'
curl -fsS "$PREVIEW/Items?ParentId=5cdcdb598b954da7a6d3e085f9a72445&Recursive=true&IncludeItemTypes=Audio" \
  -H "X-Emby-Token: $PREVIEW_TOKEN" | jq '.Items[] | {Id, Name, Artists, Album, RunTimeTicks}'
```

确认预览已有存储和媒体库，扫描无错误，曲目 `copper`（FLAC）、`silver`（MP3）、`gold`（M4A）均显示 `Airfin Fixture`、`Preview Signals` 和大约 2、3、4 秒的时长。将 `TRACK_ID` 设为其中一个 ID，响应应为 `206`，且 `Content-Range` 以 `bytes 0-31/` 开头。

```sh
curl -fsS -D - -o /dev/null "$PREVIEW/Audio/$TRACK_ID/stream" \
  -H "X-Emby-Token: $PREVIEW_TOKEN" -H 'Range: bytes=0-31'
```

恢复测试桶时，使用已授权的 Realmroot 身份从仓库根目录运行 `node apps/worker/scripts/upload-preview-music.mjs`。该命令可重复上传清单中的文件。替换音频时更新清单版本和修改时间，先上传新版本，再提交预览使用的新清单。
