# Snapflare AI 自动修图与连拍优选 — iOS App 对接文档

> **核心安全原则**：iOS App **不要直接连接服务器的 `8787` Python 端口**！  
> 所有请求统一走线上 HTTPS 域名 **`https://snapflare.filmstein.com/api/...`**，直接复用 iOS 端现有的管理员长效 Token（`Authorization: Bearer <app_token>` 或 `X-Snapflare-App-Token`）。Next.js 鉴权通过后在内网 `127.0.0.1:8787` 零延迟转发给 Python 引擎，并自动完成 R2 存取、水印与原图保护。

---

## 一、鉴权 Header（与现有 iOS 上传/相册接口完全一致）

```http
Authorization: Bearer <你的长效 App Token>
```
（也兼容 `X-Snapflare-App-Token: <token>`）

---

## 二、三种接入方式（按业务场景自由组合）

### 方式 1：即拍即传全自动（最推荐，iOS 几乎零改动）
1. 在项目里打开 `ai_retouch.enabled = true` 与 `auto_on_upload = true`（通过下方接口或网页端开关开启）。
2. iOS 端照常调用现有上传接口（`/api/upload` 或 `/api/upload/direct/*`）传原图即可。
3. 服务端自动在后台调用 V5.1.2 引擎生成 1920px 精修图并存为新版本（`v2`），**初始原图 `v1` 100% 保留不覆盖**。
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
    "auto_cull_bursts": true,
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
只传一个 ID 默认同步返回修图结果。多张照片、未指定 ID 的项目待处理照片，或显式传入 `"background": true` 的修图请求均使用 2.3 的后台队列。手动任务使用提交时的修图设置，不受新上传照片自动处理开关影响。
```json
{
  "action": "retouch_photos",
  "photoIds": ["GP-XXXX1"]
}
```

#### 2.5 无损还原为初始原图（删除 AI 生成的 v2，恢复 v1）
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

### 方式 3：本地照片入库前「即时单张试修预览」（不入库不占 R2）

如果 iOS 想在上传前先预览单张本地照片的 AI 修图效果，可直接传 JPEG 二进制流：

```http
POST https://snapflare.filmstein.com/api/ai/retouch/preview?intensity=1.0&enable_crop_2a=true&enable_screen_moire=true&return_mode=jpeg
Authorization: Bearer <token>
Content-Type: image/jpeg
<JPEG 二进制数据>
```
- 直接返回 `Content-Type: image/jpeg`（1920px 精修预览图，可直接 `UIImage(data: data)` 渲染）；
- 响应头附带：`X-Snapflare-Engine: v5.1.2`、`X-Snapflare-Timing-Ms`、`X-Snapflare-QC-Passed: true`。
- 若需要同时拿到可解释 JSON 参数，把 `return_mode=json_b64` 即可。

---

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

func previewLocalPhoto(jpegData: Data, token: String, intensity: Double = 1.0) async throws -> Data {
    let url = URL(string: "https://snapflare.filmstein.com/api/ai/retouch/preview?intensity=\(intensity)&return_mode=jpeg")!
    var req = URLRequest(url: url)
    req.httpMethod = "POST"
    req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    req.setValue("image/jpeg", forHTTPHeaderField: "Content-Type")
    req.httpBody = jpegData
    let (data, _) = try await URLSession.shared.data(for: req)
    return data
}
```

### iOS UI 建议
- **前后对比**：当 `photo.originalUrl != photo.displayUrl` 时，大图页长按或点击「对比原图」直接切换显示 `originalUrl`；
- **状态角标**：摄影师端按 `photo.aiCull?.status` 显示 `剔除·闭眼`（红）/ `剔除·重复`（橙）/ `连拍优选`（绿），按 `photo.aiRetouch != nil` 显示 `AI 精修`（蓝）；客户相册接口 `publishedOnly=true` 已自动过滤未发布项，iOS 客户视图无需额外过滤逻辑。
