# Prompt：为 Filmstein 大 App 制作 Snapflare 子应用（iOS）

你是资深 iOS 工程师。请在一个已有的 **Filmstein 大 App** 内实现一个 **Snapflare 相册子应用**，使用 SwiftUI（iOS 17+，async/await，无第三方依赖）。

## 1. 背景

- Snapflare 是一个摄影工作室的相册系统，后端已经存在并且**不要修改**：`https://snapflare.filmstein.com`
- 子应用第一次进入时要求输入 **一次密码**，之后**永久免密**（除非 token 过期或被服务端吊销）。
- 完整 API 契约见 `docs/ios-subapp-api.md`（服务端仓库 `fkunde/Filmstein_album`）。**以该文件为准**，下面是摘要。

## 2. 认证流程（最重要）

1. 冷启动读 Keychain 中的 `snapflare.app.token`。
2. 有 token → 调 `GET /api/auth/app-session`。
   - 200 → 直接进入相册列表。
   - **401** → 删除 Keychain token，显示密码页。
   - 网络错误/超时 → **不要删除 token**，进入离线态并提示重试。
3. 无 token → 显示"输入密码"页（用户名 + 密码）。提交：
   ```
   POST /api/auth/app-login
   Content-Type: application/json
   { "username": "...", "password": "..." }
   ```
   - 200 → 取 `data.token` 存入 **Keychain**（`kSecAttrAccessibleAfterFirstUnlock`），进入相册列表。
   - 401 → "账号或密码不正确"（服务端不区分错误类型，不要自己猜测）。
   - 429 → "尝试次数过多，请稍后再试"（同一 IP 10 分钟 8 次）。
4. 所有后续请求加 header：
   ```
   Authorization: Bearer <token>
   ```
   不需要 Cookie，不要使用 WKWebView 自带的登录态。

**硬性要求**
- 密码只在登录请求中使用一次，**绝对不能**写入 UserDefaults、文件、日志、崩溃上报、剪贴板。
- token 只能存 Keychain，不能出现在日志里（打印时打码）。
- 401 是唯一"需要重新输入密码"的信号。

## 3. 页面与功能

### A. 密码页
- 用户名输入框、密码输入框（SecureField）、登录按钮、loading、错误提示。
- 键盘"下一步/完成"直接提交；提交中禁用按钮。

### B. 相册列表（首页）
- `GET /api/projects` → `data: [ ... ]`
- 卡片展示：封面（`cover_url`，为空时用占位渐变）、`name`、`clientName`、`photoCount`、`type`、分享密码是否开启（`visual_settings.share_access.enabled`）。
- 下拉刷新；空列表显示空态；搜索框按名称本地过滤。

### C. 相册详情（照片网格）
- `GET /api/projects/{id}` → `data.project` + `data.photos[]`
- 网格按 `folderId` 分组（可选）；每张显示 `url` 缩略图，异步加载 + 内存缓存（`NSCache`）+ 占位。
- 照片未发布（`isPublished == false`）显示"未发布"角标。
- 支持按 `status`/`colorLabel` 简单筛选（可选）。

### D. 大图浏览
- 左右滑动切换（上一张/当前/下一张预加载），双击缩放，下拉关闭。
- 图片地址优先 `file_url`，加载失败回退 `url`。

### E. 分享
- 分享链接：`https://snapflare.filmstein.com/share/{projectId}`
- 用 `ShareLink`/`UIActivityViewController` 分享；**不要把 token 拼进 URL**。
- （可选）开启/修改分享密码：`PATCH /api/projects/{id}`，body `{ "visual_settings": { "share_access": { "enabled": true, "password": "..." } } }`。密码留空表示保留原密码。

### F. 设置
- 显示当前账号 `username` / `role`（来自 app-session）。
- "退出登录"：清 Keychain + 调 `POST /api/auth/app-logout` + 回到密码页。
- 显示版本号。

## 4. 工程要求

- SwiftUI + MVVM（或 Observable + @Observable），模块划分：`Auth`、`Networking`、`Albums`、`Gallery`、`Settings`。
- 一个统一的 `APIClient`：baseURL、Bearer 注入、统一解析 `{ success, data, error }`、401 自动广播到 AuthStore、超时 30s、可重试（幂等 GET）。
- 图片下载独立于 API 层（URLSession + 缓存，避免大图阻塞列表）。
- 错误文案中文；网络失败要可重试，不能白屏。
- 不要引入第三方网络库/图片库（除非有强理由并说明）。

## 5. 验收清单

1. 错误密码 → 提示"账号或密码不正确"，可再试。
2. 正确密码 → 进入相册列表；**杀掉 App 重启 → 不需要再输密码**。
3. 手动把 Keychain token 改成垃圾值 → 打开 App 回到密码页（401 处理正确）。
4. 断网启动 → 保留登录态，显示网络错误与重试，不清 token。
5. 相册列表能显示真实相册与照片数。
6. 打开相册能滚动加载 500+ 张缩略图不卡顿。
7. 大图左右滑动流畅，首尾不越界。
8. 分享能调起系统分享面板，链接可直接在浏览器打开。
9. 退出登录后回到密码页，且 Keychain 已清空。
10. 全流程日志中**不出现**密码或完整 token。

## 6. 不要做

- 不要改后端、不要新建后端接口、不要直连 Supabase/R2。
- 不要在客户端硬编码任何账号密码或 token。
- 不要把 token/password 写进日志、分析事件、崩溃报告。
- 不要用 WebView 套壳网页来代替原生界面。

## 7. 交付

- Xcode 工程（可编译，iOS 17+）。
- 上述验收清单的自测结果（截图/录屏）。
- 一份 `README.md`：如何配置 baseURL、如何测试登录、已知限制。
- 测试账号：由项目 owner 私下提供，不要写进仓库。
