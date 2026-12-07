# Snapflare iOS 子应用 API 契约

> 目标：Filmstein 大 App 内的 Snapflare 子应用，首次进入输入一次密码，之后永久免密（除非 token 失效）。
> 服务端版本：Snapflare v1.0.5+（新增 token 认证）
> 基地址：`https://snapflare.filmstein.com`
> 本文件为客户端实现契约，服务端实现见 `src/lib/auth/session.ts`、`app/api/auth/app-*`。

## 1. 认证模型

- 子应用使用 **一个 Snapflare 管理账号**（用户名 + 密码）解锁整个子应用。
- 解锁成功后服务端返回 **长期 Bearer Token**（默认 180 天，可用 `SNAPFLARE_APP_TOKEN_TTL_DAYS` 调整）。
- Token 是 HMAC-SHA256 签名串：`base64url(payload).signature`，payload 为 `{sub, usr, exp}`，服务端无状态校验。
- 客户端必须把 Token 存到 **iOS Keychain**，不要存 UserDefaults / 文件 / 日志。
- 之后所有请求带上：
  ```
  Authorization: Bearer <token>
  ```
- **不需要 Cookie**。所有原有管理 API 都已支持 Bearer（服务端 `requireAdminApiAuth` 同时接受 cookie 与 Bearer）。
- 服务端只会返回 401：代表 token 缺失/过期/签名无效/账号被停用。此时清除 Keychain 并重新显示密码页。

### 失效（kill switch）
轮换服务端 `ADMIN_SESSION_SECRET` 会让**所有** token 立即失效（包括网页端登录）。这是唯一的全局吊销手段。

## 2. 认证接口

### POST /api/auth/app-login
首次进入时调用。

请求：
```json
{ "username": "photo-admin", "password": "******" }
```

成功 200：
```json
{
  "success": true,
  "data": {
    "token": "<base64url>.<signature>",
    "tokenType": "Bearer",
    "expiresAt": "2027-06-05T09:00:00.000Z",
    "ttlSeconds": 15552000,
    "user": { "id": "<uuid>", "shortId": "AB12", "username": "photo-admin", "role": "super_admin" }
  }
}
```

失败：
- `400` `Username and password are required`
- `401` `Invalid username or password`（账号不存在/密码错/账号停用，统一文案）
- `429` `Too many attempts. Try again later.`（同一 IP 10 分钟 8 次）
- `500` `Server error`

### GET /api/auth/app-session
冷启动时校验已存 token（**不要**因为网络失败就清 token）。

成功 200：
```json
{ "success": true, "data": { "user": { "...": "" }, "expiresAt": "2027-06-05T09:00:00.000Z", "expiresInSeconds": 15552000 } }
```

失败：`401 Unauthorized` → 清 token，进密码页。

### POST /api/auth/app-logout
无状态退出：服务端只回 `{ "success": true }`，客户端清 Keychain 即可。

## 3. 相册（项目）列表

### GET /api/projects
返回当前账号可访问的全部相册（按创建时间倒序），元素含：

| 字段 | 说明 |
|---|---|
| `id` | 相册 UUID |
| `name` / `clientName` / `description` | 基本信息 |
| `type` | `Wedding` / `Event` / `Campaign` |
| `status` | 项目状态 |
| `cover_url` | 封面（可能为空） |
| `photoCount` | 照片数 |
| `storage_used_bytes` | 占用空间 |
| `visual_settings.share_access` | `{ enabled, has_password }`（已脱敏，不含 hash） |
| `permissions` | `{ canDelete, canManageAssignments }` |
| `storage_state` | 存储位置（`r2` / `node_local`） |

响应：`{ "success": true, "data": [ ... ] }`

## 4. 单个相册详情（照片列表）

### GET /api/projects/{id}
管理视图（含未发布照片、客户标记等）：

```json
{
  "success": true,
  "data": {
    "project": { "id": "...", "name": "...", "photoCount": 128 },
    "photos": [
      {
        "id": "<photo uuid>",
        "projectId": "...",
        "url": "<缩略图/展示图 URL>",
        "file_url": "<下载用 URL>",
        "status": "1",
        "colorLabel": "none",
        "folderId": "<album id 或 null>",
        "isPublished": true,
        "uploadSource": "admin",
        "clientMarked": false,
        "hasClientMarks": false,
        "isPlaceholder": false,
        "processingMessage": "可选",
        "printCode": "可选",
        "printCount": 0
      }
    ],
    "access": { "requiresProjectPassword": false, "projectUnlocked": true }
  }
}
```

- `?publishedOnly=true` 仅返回已发布照片（客户视角，客户端预览带水印）。
- 照片数组**未分页**，大相册一次返回全量；客户端应做图片懒加载，并对 500+ 张的相册显示进度。

## 5. 相册内子相册（folders）

### GET /api/projects/{id}/folders
返回 folder 列表（`id`、`name`、`access_mode`、`sort_order` 等），用于子相册分组。

### POST /api/projects/{id}/folders
创建子相册。**PATCH** 同路径更新。

### DELETE /api/projects/{id}/folders
删除子相册（body 传 ID，不是 query）：

```json
{ "folderId": "<folder uuid>" }
```

或批量：`{ "folderIds": ["<uuid>", "<uuid>"] }`（会级联处理子目录）。

## 6. 分享

分享链接是纯前端拼的，不需要额外接口：

```
https://snapflare.filmstein.com/share/{projectId}
```

- 相册密码（可选，客户打开分享链接时输入）通过 `PATCH /api/projects/{id}` 设置：
```json
{ "visual_settings": { "share_access": { "enabled": true, "password": "客户密码" } } }
```
  - `password` 留空 = 保留原密码；`enabled: false` = 关闭密码。
  - 服务端返回 `400 Project password is required when password protection is enabled` 表示首次开启但没给密码。
- 分享卡片文案：`{ "visual_settings": { "share_card": { "title": "...", "subtitle": "..." } } }`。
- iOS 侧用 `UIActivityViewController` 分享该 URL；不要把 token 拼进分享链接。

## 7. 照片操作

| 接口 | 请求 | 作用 |
|---|---|---|
| `PATCH /api/photos/{photoId}` | `{ "isPublished": true }` | 单张发布/取消发布（只支持这个字段） |
| `PATCH /api/photos` | `{ "photoIds": [...], "isPublished": true, "folderId": "<uuid>" \| null }` | 批量发布 / 移动分组 |
| `DELETE /api/photos/{photoId}?mode=current-version&versionNo=N` | — | 删除单张（`mode=all-versions` 删全部版本） |
| `DELETE /api/photos` | `{ "photoIds": [...], "mode": "current-version" \| "all-versions", "versionNoByPhotoId": { "<id>": 1 } }` | 批量删除 |
| `GET /api/photos/{photoId}/download` | `?mode=...` | 单张下载 |
| `POST /api/photos/download-zip` | `{ "photoIds": [...], "clientSafe": true }` | 批量打包（一次最多 50 张） |
| `GET /api/photos/{photoId}/client-render` | — | 客户端水印预览图 |

注意：目前**没有**通过 API 修改色彩标签的接口，标签只在网页端编辑。

## 8. 上传（第二阶段）

- `POST /api/upload/analyze`：分析文件、去重。
- `POST /api/upload/direct/init` → 直传 R2 → `POST /api/upload/direct/complete`。
- 大文件请用直传，不要走 `/api/upload` 表单上传。

## 9. 通用约定

- 所有响应都是 `{ "success": boolean, "data"?: any, "error"?: string }`。
- 除 auth 外，所有接口都要求 `Authorization: Bearer <token>`。
- 写操作应做幂等/重试保护；客户端超时后先查状态再重试。
- 时间统一 ISO-8601 UTC 字符串。
- 不要在客户端缓存密码；只在首次登录时传输一次。

## 10. 已知限制

- 照片列表无分页、无 `?cursor`。
- Token 无单设备吊销接口（只能全局轮换 secret）。
- 删除接口是硬删除，客户端必须二次确认。

## 11. 自测清单

1. 错密码 → 401，且提示不区分"用户不存在/密码错"。
2. 正确密码 → 拿到 token，重启 App 后 `/api/auth/app-session` 仍通过。
3. 无 token 调 `/api/projects` → 401，UI 回到密码页。
4. 有 token 调 `/api/projects` → 相册列表。
5. 打开相册 → 照片网格 → 大图 → 下载单张。
6. 生成分享链接 → 系统分享面板。
7. 关闭网络后再打开 App → 不得清除 token。
