# Snapflare AI 自动修图与连拍优选 — iOS App 对接文档

> **核心安全原则**：iOS App **不要直接连接服务器的 `8787` Python 端口**！  
> 所有请求统一走线上 HTTPS 域名 **`https://snapflare.filmstein.com/api/...`**，直接复用 iOS 端现有的管理员长效 Token（`Authorization: Bearer <app_token>` 或 `X-Snapflare-App-Token`）。Web 仅接收受限任务元数据，Mac Worker 使用短期签名直接读写 R2。仅适用于 r2-v2 候选版，不代表线上已升级。

---

## 一、鉴权 Header（与现有 iOS 上传/相册接口完全一致）

```http
Authorization: Bearer <你的长效 App Token>
```
（也兼容 `X-Snapflare-App-Token: <token>`）

---

## 二、两种接入方式（按业务场景自由组合）

### 方式 1：即拍即传全自动（最推荐，iOS 几乎零改动）
1. 在项目里打开 `ai_retouch.enabled = true` 与 `auto_on_upload = true`（通过下方接口或网页端开关开启）。
2. iOS 端照常调用现有上传接口（`/api/upload` 或 `/api/upload/direct/*`）传原图即可。
3. Mac Worker 领取任务后生成全尺寸精修、展示图和缩略图，原子注册新版本，**初始原图 `v1` 100% 保留不覆盖**。
4. iOS 刷新项目照片列表（`GET /api/projects/{projectId}`）时，每张照片会返回：
   - `originalUrl`：初始原图（v1）
   - `displayUrl`：当前精修展示图（v2）
   - `aiRetouch`：`{ engineVersion, route, intensity, cropApplied, cropDeg, moireApplied, qcPassed, timingMs, versionNo }`
   - `aiCull`：`{ status, reason, burstId, burstScore, eyeOpenScore, faceSharpness, blinkState }`

---

### 方式 2：iOS 内操作「AI 修图开关 / 连拍剔闭眼优选 / 单张精修与还原」

**接口地址**：`https://snapflare.filmstein.com/api/projects/{projectId}/ai-retouch`

#### 2.1 查询引擎在线状态、项目设置与统计
```http
GET /api/projects/{projectId}/ai-retouch
Authorization: Bearer <token>
```
返回示例：
```json
{
  "success": true,
  "serviceHealth": { "online": true, "engineVersion": "v5.1.2" },
  "config": {
    "enabled": true,
    "auto_on_upload": true,
    "cull_on_upload": true,
    "preset": "clean_tech_cool",
    "intensity": 1.0,
    "enable_crop_2a": true,
    "enable_screen_moire": true,
    "skin_smooth_strength": 0.54
  },
  "stats": {
    "total": 120,
    "retouched": 42,
    "selectedBest": 42,
    "culledBlink": 9,
    "culledBlur": 2,
    "culledDuplicate": 67
  }
}
```

#### 2.2 修改项目 AI 修图设置（开启/关闭、切力度 1.0 或 1.35）
```http
POST /api/projects/{projectId}/ai-retouch
Authorization: Bearer <token>
Content-Type: application/json

{
  "action": "save_config",
  "config": {
    "enabled": true,
    "auto_on_upload": true,
    "intensity": 1.0,
    "enable_crop_2a": true,
    "enable_screen_moire": true,
    "skin_smooth_strength": 0.54
  }
}
```

若 `serviceHealth.disabled` 为 true，运维已暂停服务。暂停期间新修图、筛选和参数变更请求返回 503，客户端应暂时禁用这些按钮。普通离线状态仍可排队。

#### 2.3 一键连拍剔闭眼优选 + 仅精修优胜张（推荐用于每批传完图后）
- 闭眼（`CULLED_BLINK`）、失焦（`CULLED_BLUR`）、重复（`CULLED_DUPLICATE`）会自动设置 `is_published = false`（客户相册不可见，摄影师端保留原图可见并显示角标）；
- 优胜张（`SELECTED_BEST`）自动跑 V5.1.2 精修 + 同场景色彩同步。
```http
POST /api/projects/{projectId}/ai-retouch
Authorization: Bearer <token>
Content-Type: application/json

{
  "action": "cull_and_retouch",
  "photoIds": ["GP-XXXX1", "GP-XXXX2"],
  "autoRetouchWinners": true
}
```
省略 `photoIds` 时，后台会分批处理项目内所有尚未筛选的有效照片。传入非空数组可指定选片范围。空数组会返回 400，避免意外处理整个项目。

批量任务保存后返回 HTTP 202，响应包含 `runId`、本次加入队列的 `queued` 和跳过的 `ignored` 数量。没有可新增的照片时返回 HTTP 200、`queued: 0` 和 `runId: null`。处理服务离线时也能提交，恢复后自动继续。

通过 `GET /api/projects/{projectId}/ai-retouch?progress=1` 读取 `runs`。按 `id` 匹配提交时的 `runId`，用 `total - remaining` 显示进度。`remaining` 为零表示本批已结束，成功数为 `total - skipped - failed`。接口保留进行中的批次和最近一次完成结果。读取项目完整统计时省略 `progress=1`。

#### 2.4 单张 / 批量 AI 精修（不剔图）
单张也必须走异步队列，202 只表示任务已保存。多张照片、未指定 ID 的项目待处理照片，或显式传入 `"background": true` 的修图请求均使用 2.3 的后台队列。手动任务使用提交时的修图设置，不受新上传照片自动处理开关影响。
```json
{
  "action": "retouch_photos",
  "photoIds": ["GP-XXXX1"]
}
```

#### 2.5 无损还原为初始原图（将 AI 版本移到回收站，恢复剩余版本）
```json
{
  "action": "revert_photos",
  "photoIds": ["GP-XXXX1"]
}
```

#### 2.6 一键恢复被 AI 隐藏的闭眼/重复图（重新对客户可见）
```json
{
  "action": "restore_culled",
  "photoId": "GP-XXXX2"
}
```

---

### 旧客户端兼容

不再接受上传本地照片到 AI 预览代理。旧预览接口鉴权后返回 410，客户端应隐藏入口、先用直传接口将照片入库，再提交相册任务。不要将图片或 Base64 放入 AI 请求，不得将 Mac Worker 密钥发往 iOS。离线时显示排队中，禁用时提示暂停；不要把排队成功显示为修图成功。

## 三、Swift 调用参考片段

```swift
func runAiRetouch(projectId: String, photoIds: [String], token: String) async throws {
    let url = URL(string: "https://snapflare.filmstein.com/api/projects/\(projectId)/ai-retouch")!
    var req = URLRequest(url: url)
    req.httpMethod = "POST"
    req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    let payload: [String: Any] = [
        "action": "cull_and_retouch",
        "photoIds": photoIds,
        "autoRetouchWinners": true
    ]
    req.httpBody = try JSONSerialization.data(withJSONObject: payload)
    let (data, resp) = try await URLSession.shared.data(for: req)
    guard let http = resp as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
        throw NSError(domain: "SnapflareAI", code: -1, userInfo: [NSLocalizedDescriptionKey: String(data: data, encoding: .utf8) ?? "Error"])
    }
}

```

### iOS UI 建议
- **前后对比**：当 `photo.originalUrl != photo.displayUrl` 时，大图页长按或点击「对比原图」直接切换显示 `originalUrl`；
- **状态角标**：摄影师端按 `photo.aiCull?.status` 显示 `剔除·闭眼`（红）/ `剔除·重复`（橙）/ `连拍优选`（绿），按 `photo.aiRetouch != nil` 显示 `AI 精修`（蓝）；客户相册接口 `publishedOnly=true` 已自动过滤未发布项，iOS 客户视图无需额外过滤逻辑。
