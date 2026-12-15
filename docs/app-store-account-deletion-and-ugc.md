# App Store 首次上架：账号自助删除（5.1.1）与 UGC 核查（1.2）

分支：`feat/app-store-account-deletion`（worktree，基于 origin/main `ea39336`；未 push / 未合并 / 未部署）
范围：Snapflare Web / 后端。iOS 端由 iOS 会话按本文契约实现；未改动 iOS。

## 1. 5.1.1 账号自助删除（实现）

### 接口契约

**GET /api/account/deletion-impact**
- 权限：当前登录管理员（Cookie 或 `Authorization: Bearer <app token>`），仅当前账户。
- 200：`{ "success": true, "data": { "ownedProjects": 0, "assignedProjects": 0, "activeSuperAdmins": 2, "policy": { "projectsRetained": true, "photosRetained": true } } }`
- 401 `Unauthorized`；500；503 `Account deletion is not configured on this server`（服务端未配置 `SUPABASE_SERVICE_ROLE_KEY`）。

**POST /api/account/delete**
- 权限：当前登录管理员（Cookie 或 Bearer）；**只能删除当前账户**（请求体里的 `userId`/`adminUserId` 等字段被忽略）。
- 请求：`{ "password": "<当前密码>", "confirm": "DELETE" }`
- 200：`{ "success": true, "data": { "deleted": true, "deletedAt": "<ISO>", "releasedProjects": n, "removedAssignments": n, "retained": { "projects": true, "photos": true } } }`
- 400：`Password is required` / `Confirmation text must be DELETE`
- 401：`Unauthorized`（无会话）
- 403：`Invalid password`（重新验证失败）
- 409：`Cannot delete the last super admin account`
- 503：`Account deletion is not configured on this server`
- 500：`Server error`

### 服务端行为
- 重新验证：必须提交当前密码；服务端用 `authenticate_admin_user` + `verifyPassword` 复核，且返回用户 id 必须等于会话用户 id。
- 删除（新迁移 `20261215090000_admin_account_self_delete.sql`）：
  - `admin_users` 行（username、password、short_id、role、is_active）——个人资料全部删除；
  - `project_admin_assignments` 中该用户的记录；`assigned_by` 引用置空；
  - 外键级联/置空：`admin_invite_code_uses`（cascade）、`admin_invite_codes.created_by/used_by`、`upload_sessions.created_by`、`print_queue_items.created_by`、`project_storage_operations.requested_by`（on delete set null）。
- 保留（最小安全行为，待业务确认）：`projects`、`project_folders`、`photos`、`photo_files`、R2 对象**不删除**；`projects.created_by_admin_user_id` 置空（返回 `releasedProjects`）。理由：这些是工作室/客户交付媒体，共享相册和他人照片不能因某个管理员删号而丢失。
- 会话失效：用户行已删除 → 所有 Cookie/Bearer 后续请求在 `findAdminUserById` 处失败返回 401；响应同时清除登录 cookie。
- 限制：最后一名 active `super_admin` 不能删除（409），避免工作室被锁死。数据库层由触发
  器 `admin_users_enforce_active_super_admin`（BEFORE UPDATE OR DELETE ON admin_users）强制，
  覆盖自助删除、`update_admin_user_for_super_admin` RPC、service-role 直接 updates 与手工 SQL；
  并发下用 `pg_advisory_xact_lock` + `SELECT ... FOR SHARE` 重查，保证多事务不会同时移除两名 super_admin。
  `/api/admin/users/[id]` 对 LAST_SUPER_ADMIN 返回 409。
- 安全：删除 RPC 只授权给 `service_role`（不授权 anon/authenticated），路由要求 `SUPABASE_SERVICE_ROLE_KEY`，未配置时返回 503；避免出现「持 anon key 凭 userId 即可删号」的接口。

### 需要的业务确认
1. 团队/工作室媒体留存政策是否为「管理员删号时相册与照片保留、所有权释放」？是否有离职员工/摄影师要求删除其上传作品的情形？
2. 是否需要「先转移所有权再删号」流程（当前不做强制；owner 直接释放为无主，只有 super_admin 可再管理）。
3. 空相册（无照片、无分享、仅本人）是否也保留？当前统一保留。
4. 是否保留注销审计记录（当前不写审计表，只返回计数）。

## 2. 隐私数据、处理方、保留与删除清单

### 个人数据（账号相关）
| 位置 | 数据 | 删除处理 |
|---|---|---|
| Supabase `admin_users` | username、password（md5/scrypt 哈希）、short_id、role、is_active、时间戳 | 自助删除时整行删除 |
| Supabase `project_admin_assignments` | admin_user_id、assigned_by、created_at | 本人行删除；本人作为 assigned_by 置空 |
| Supabase `admin_invite_codes` | created_by / used_by 引用 | FK 置空（保留邀请码本体，不含个人信息） |
| Supabase `admin_invite_code_uses` | 注册使用记录 | FK 级联删除 |
| Supabase `upload_sessions`、`print_queue_items`、`project_storage_operations` | created_by/requested_by 引用 | FK 置空 |

### 业务内容（不属于可注销个人资料，随相册保留）
- `projects`（名称、客户名、描述、`visual_settings`、`project_assets`、`ftp_ingest`）
- `project_folders`（含客户上传 token、print client token、分享密码哈希）
- `photos`、`photo_files`、`photo_file_copies`（含 EXIF/元数据）
- `photo_client_marks`（访客 `viewer_session_id`、标记时间）
- `photo_admin_color_tags`
- `ftp_ingest_import_jobs`、`blink_projects`/`blink_checks` 等作业数据
- R2 对象：`<projectId>/<photoId>/{original,raw,display,thumb,client_preview}/`、`projects/<projectId>/assets/`

### 处理方 / 基础设施
- **Supabase**（托管 Postgres + RPC）——主数据库。
- **Cloudflare R2**（照片/素材对象存储；公开域名 `photo.filmstein.com`）+ Cloudflare DNS。
- **Vultr 德国服务器 45.77.142.193**：Next.js 应用、`sftpgo-buffer`（FTP 接收）、`ftp-buffer-api`（FTP 作业队列）。
- **Mac blink worker**：通过签名 Supabase 请求领取 blink 作业（仅处理 R2 图片）。
- 未发现第三方分析/广告 SDK、邮件发送服务商或第三方客服系统接入（源码与部署 env 均无）。

### 保留与删除清单
- 账号注销：见上（账号行 + 关联 + 会话失效）；媒体保留。
- 相册/照片删除：由管理员在相册中删除（现有 `DELETE /api/photos*`、`DELETE /api/projects/{id}` 会清理 R2 对象与文件引用）。
- 客户访客标记：无自动过期；随照片/相册级联删除。
- 日志/备份：Vultr 部署日志（`/var/log/filmstein-album-deploy.log`）与 Supabase 备份不在应用层删除，需运维侧确认保留周期（未定义）。

## 3. UGC 核查（App Store 1.2）

核查结论：**Snapflare 目前没有公开 UGC 通道**（无公开广场、无公开作品流、无评论/私信/关注/公开主页、无公开注册后发帖）。只有：
1. 相册分享链接 `/share/{projectId}`（只读浏览；可设相册密码与子相册密码；只有已发布照片可见）；
2. 客户端标记 `POST/DELETE /api/photos/{id}/client-mark`（访客用本地生成的 `viewerSessionId` 收藏，不公开展示给其他访客）；
3. 客户上传邀请链接 `/upload/{token}` + `/api/public-upload/[token]*`（带 token 的受限上传；仅往指定母相册/子相册传图，可配置是否允许客户选择公开）；
4. 打印码下载 `/api/print/p/[printCode]/download`（打印流程）。
管理员/员工上传是内部账号行为，不是公开 UGC。

因此**不照搬 Portfolio 广场的举报/拉黑体系**。需要举报/屏蔽的场景与建议：
- 需要（合规文本层）：公开分享页与客户上传页提供「举报/联系」入口（email 或举报链接）与使用条款/隐私政策链接；目前页面没有 —— 建议在 share 页脚与 upload 页加联系入口（纯 UI/文档，不改数据模型）。
- 可选（若客户上传链接被恶意转发滥用）：对 `public-upload` 增加限流/撤销 token 能力（现有 token 可在 folder 设置中轮换，rotateCustomerUploadToken 已存在）；不需要"拉黑用户"。
- 若未来上线任何公开画廊/广场/评论，再按 1.2 补：举报（含处理时限）、屏蔽用户、内容过滤与 24h 内移除承诺。
- 访客标记/客户上传内容如需运营审核，可后续加举报表；当前范围不做。

## 4. 合成验收与未验项

本地验收（合成数据，不接触生产）：
- `tests/accountSelfDelete.test.mts` 12 条：本人删除成功并释放 2 个 owned 项目（项目保留、他人项目/照片不动、他人 assigned_by 置空、本人 assignment 删除）；错密码 403 且状态不变；缺密码/确认文本错 400；未登录/停用 401；最后一名 super_admin 409；存在第二名 super_admin 时允许；请求体夹带 `userId/adminUserId/targetId` 只删会话本人；DB 侧 `LAST_SUPER_ADMIN`/`ACCOUNT_NOT_FOUND`/通用错误映射；super_admin 计数失败时按不安全拒绝。
- `npm test`：28/28；`npx tsc --noEmit` 通过；eslint 改动文件无告警；`npm run build` 通过（临时借用 `.env.local` 后删除）。
- 未做：对生产数据库执行迁移；对真实 Supabase 的 RPC 端到端验证；真实账号注销；iOS 端交互。

未验项 / 上线前置：
1. 迁移 `20261215090000_admin_account_self_delete.sql` 需在 Supabase SQL Editor 手工执行（本地无迁移权限）。
2. 生产 env 需新增 `SUPABASE_SERVICE_ROLE_KEY`，否则接口返回 503（当前服务端只有 anon key）。
3. 生产数据库 RLS 对 service_role 的行为未实测（假定 service_role 绕过 RLS）。
4. 部署后需用一次性合成账号走真实流程验收（注册→登录→删除→旧 token 401→相册保留）。


## 5. 最后超管不变量与手工执行（2026-12-15 增补）

- 迁移文件（仓库）：`supabase/migrations/20261215090000_admin_account_self_delete.sql`（已含触发器）。
- 手工执行文件（给 owner 在 Supabase SQL Editor 粘贴）：`supabase/manual/20261215090000_admin_account_self_delete.sql`（含前置检查、权限、验证与迁移记录对齐 SQL）。
- 前置迁移（需已应用）：20260513001500、20260512184500、20260513003000、20260522113000、20261211153000。
- 手动执行后对齐迁移记录：向 `supabase_migrations.schema_migrations` 插入 (version '20261215090000', name 'admin_account_self_delete')；因 SQL 幂等，即使不插入，重复执行也无害。
- 函数权限：`get_admin_account_deletion_impact`、`delete_own_admin_account` 仅 `service_role`；触发器函数已从 public/anon/authenticated 撤销。
- 本地隔离验证（PG18 + 真实 RPC SQL + 最小 PostgREST shim + Next 3007）：
  - 并发删两个 super：一个成功、另一个 `LAST_SUPER_ADMIN`，最终 active super = 1；
  - 并发降级/停用同理；顺序降级第二名被拒；RPC 正常升降级仍可用；
  - SQL 回归：`supabase/tests/20261215090000_super_admin_invariant.sql`（事务内回滚）；
  - 删号 E2E 回归 20/20 通过。
- 与完整 Supabase 的差别：本地 shim 不含 RLS / GoTrue；service_role 与 RPC 权限是在普通 PG 角色上验证的（anon/service_role 为 NOLOGIN 角色），Supabase 云端 postgres 角色与 schema 权限未实测。
