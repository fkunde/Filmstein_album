# Snapflare 账号删除申请（两阶段，无新增密钥）与 UGC 说明

> 2026-12-15 最终口径。Snapflare 采用**两阶段**删除申请：iOS 只做本人申请页；管理员后台删除信息的处理功能暂缓（本次不实现、不新增后台删除 UI）。
> 仅在本地隔离合成环境验证；未部署、未推远端、未运行生产 SQL、未新增任何密钥。

## 1. 产品边界

- 第一阶段（本仓库实现）：已登录账号 + 当前密码验证通过后，**立即停用**账号（is_active=false、旧会话全部失效）、写入一条持久删除申请与 14 天后的到期时间。
- **不删除、不修改**账号资料字段（username、short_id、password、password_hash、role 保持原值）；**不删除、不修改**相册、照片、文件夹、协作者指派、项目归属、R2 对象；没有自动清理定时任务。
- 第二阶段（人工，另行负责）：到期后由工作室人员人工核验并删除账号个人资料。**管理员后台删除信息功能本次暂缓，不在 iOS 实现，本次代码也没有新增该功能。**
- 普通封禁与删除申请是不同状态：
  - 普通封禁：is_active=false，无申请记录；可由 super_admin 重新启用。
  - 删除申请：is_active=false，deletion_requested_at 非空 + account_deletion_requests 一行 status='pending'；不可被管理员重新启用/改角色/重置密码/改身份字段（数据库触发器拒绝）。
- 最后一名 active super_admin 不能提交删除申请（RPC 预检 + 既有 admin_users_enforce_active_super_admin 触发器）。
- 14 天文案/到期承诺只有在生产具备可执行的人工处理与跟进责任后才能启用；本代码不提供自动删除或后台处理入口。

## 2. API 契约（Web / iOS 共用，仅本人）

### POST /api/account/deletion-request
- 权限：已登录管理员（Cookie 或 `Authorization: Bearer`）。
- 只能操作当前登录账号本人；请求体中的 `userId` / `adminUserId` / `username` 等字段一律忽略，不提供目标 ID 或批量入口。
- 请求：`{ "password": "<当前密码>", "confirm": "DELETE" }`
- 200：
```json
{
  "success": true,
  "data": {
    "requestId": "<uuid>",
    "status": "pending",
    "requestedAt": "<ISO>",
    "deletionDueAt": "<ISO + 14 days>",
    "alreadyRequested": false,
    "accountDeactivated": true,
    "sessionsInvalidated": true,
    "personalDataDeleted": false,
    "retained": { "projects": true, "photos": true, "albums": true, "collaborators": true, "r2": true }
  }
}
```
  - `personalDataDeleted:false`/`accountDeactivated:true` 明确这是“已停用并记录申请”，不是“已删除”。**不得显示删除完成**。
- 400：`Password is required` / `Confirmation text must be DELETE`
- 401：`Unauthorized`（未登录；或提交后旧 token/旧会话重试）
- 403：`Invalid password`（重验失败，会话保留）
- 409：`Cannot delete the last active super admin account`
- 503：`Account deletion request is not available on this server`（数据库尚未执行新迁移）
- 500：`Server error`
- 重复提交：数据库 RPC 以 admin_user_id 唯一约束防重；并发/重试时返回同一条申请（同一 requestId、requestedAt、deletionDueAt，`alreadyRequested:true`），不重置 14 天期限、不新建行。提交成功后旧会话立即 401，因此之后的 HTTP 重试返回 401 而非再次成功。

### 旧入口（避免旧客户端误报成功）
- `POST /api/account/delete` → **410** `{ "success": false, "code": "ACCOUNT_DELETION_NOT_AVAILABLE", "error": "..." }`
- `GET /api/account/deletion-impact` → **410** 同结构失败响应。
- 旧的 service_role 删号函数（`delete_own_admin_account` / `get_admin_account_deletion_impact`）在新迁移中删除；本版本无需 `SUPABASE_SERVICE_ROLE_KEY`。
- 管理端 `PATCH /api/admin/users/{id}` 对“已申请删除”账号（解封/改角色等）→ **409** `Account deletion has been requested; this account cannot be modified`。

## 3. 数据库（迁移 20261215190000_account_deletion_request.sql）

- `admin_users.deletion_requested_at timestamptz`（与普通封禁区分的状态标记）。
- 新表 `public.account_deletion_requests`：id、admin_user_id（UNIQUE，防重复，外键 admin_users(id)）、status（pending/completed）、requested_at、deletion_due_at（= requested_at + 14 days）。RLS 开启，无 anon/authenticated 策略和表权限。
- 新触发器 `admin_users_guard_deletion_requested`：当 OLD.deletion_requested_at 非空时，任何对 is_active、password、password_hash、role、username、short_id、deletion_requested_at 的 UPDATE 都抛 `ACCOUNT_DELETION_REQUESTED`（覆盖 update_admin_user_for_super_admin、service_role 直写与手工误改）。DELETE 不阻止，留给未来人工第二阶段按流程删除。
- 新 RPC `public.request_own_account_deletion(input_username text, input_password text)`（security definer，返回 outcome 行，不再用异常回滚失败计数）：
  1. 先按规范化用户名哈希取得 advisory xact lock；若该键处于 8 次失败/15 分钟窗口锁定状态（锁定 15 分钟），返回统一的 `invalid_credentials`。
  2. 按用户名（大小写不敏感）行锁读取账号；密码必须是当前 md5 密码（与既有 authenticate_admin_user 一致）。未知用户名、密码错误、普通封禁/停用、锁定账号都返回同一个 `invalid_credentials`（无枚举差异），并把失败次数写入 `public.account_deletion_auth_attempts`（仅存用户名哈希、次数、时间；anon/authenticated 不可读写）。
  3. 已有申请记录 → 清除该用户名失败计数并返回原记录（`already_requested=true`），不改期限、不重复写。
  4. 普通停用/封禁账号（无申请）→ `invalid_credentials`，保持只读。
  5. 最后一名 active super_admin → `last_super_admin`；否则写申请并仅更新 is_active=false、deletion_requested_at=now()。
  6. 失败也必须是正常返回行（不是 RAISE EXCEPTION），否则同事务内记录的失败次数会被回滚——这是本轮加固的关键修复。
  7. 权限：`revoke all ... from public, anon, authenticated` 后 `grant execute ... to anon, service_role`（服务端只用 anon key）；限流辅助函数同样不对 anon/authenticated 开放。
- Next 路由不再先做一次应用层密码校验后短路（那样绕过数据库限流）：登录会话由 Next 校验，当前密码验证、限流和申请写入全部由同一个 DB RPC 事务完成。
- 迁移同时 `drop function if exists` 回收旧的 `get_admin_account_deletion_impact(uuid)` 与 `delete_own_admin_account(uuid)`。
- 依赖：生产已手动执行的 20261215090000（含 admin_users_enforce_active_super_admin 触发器）；无需新 env/密钥。

### 信任边界与已知残余（无新增密钥，本轮加固后）
- 生产无 `SUPABASE_SERVICE_ROLE_KEY`、无数据库直连凭据；服务端只有公开 anon key + 自建会话签名密钥（ADMIN_SESSION_SECRET，仅在应用侧，数据库无法验证该签名，未复制进数据库）。
- 现在 DB RPC 自行校验当前密码，并在同一事务中完成限流计数与申请写入；Next 只校验登录会话，不再用应用层密码校验短路 DB 限流。失败统一返回同一响应（未知用户名/密码错误/普通封禁/锁定均一样），避免账号枚举。公开 anon key 单独无法触发。
- 仍存在且无法在无新密钥前提下消除的边界：DB 无法验证应用签发的会话 token，因此拿到正确密码的调用方仍可绕过 Next 的频率限制/UI 确认框直接调用 RPC（由 DB 自身限流兜底）；且账号维度限流可被恶意失败尝试用作临时锁定（DoS）。若要严格绑定应用会话/限流，需要最小前置之一：
  1. 允许新增一个**仅用于此功能的低权限共享密钥**（应用 env + DB 私有表，HMAC proof；此前被产品口径排除）；或
  2. 允许新增非对称签名密钥（应用持私钥、DB 只存公钥，DB 验证短期 proof）；或
  3. 改造登录会话为数据库可校验：登录时由 DB 生成随机 opaque session token 并存哈希，签发 token 携带该 session 引用；删除申请 RPC 额外要求有效 DB 会话 token + 当前密码。这会改变现有登录/会话流程（旧会话需重新登录或迁移），超出本轮范围。
- **一次性短期授权评估**：如果签发授权的入口仍由公开 anon key 可达且只能靠密码鉴权，则攻击者拿到密码后同样可调用“签发+使用”两步，不能提升信任边界；只有在授权由 DB 可验证的应用会话/密钥绑定时才有意义。因此本轮未引入无根授权 token，只做 DB 侧鉴权事务 + 限流 + 统一失败响应。
- 未验证项：生产 Supabase 的 RLS/GoTrue/真实权限；浏览器 UI 点击；备份/PITR 与日志中的残留；iOS 端真实端到端；14 天到期后的自动化/人工处理流程（未实现）。

## 4. 本地验证（隔离 PG18 + 真实 RPC SQL + 最小 PostgREST shim + Next.js 3007，无 service_role key、无新密钥）

- `npm test` 28/28（删除申请逻辑/错误映射/幂等/最后超管/普通封禁区分用例）；`npx tsc --noEmit`；`npm run build` 通过。
- SQL 回归 `supabase/tests/20261215190000_account_deletion_request.sql` 通过：密码错误/空密码/未知用户名统一 `invalid_credentials`、失败计数提交（正常返回行）、8 次失败锁定且正确密码也拒绝、锁过期后成功并清计数、普通封禁拒绝且可解封、成功写申请 14 天、资料字段与相册/照片保留、重复幂等、触发器阻止解封/改密/改角色、最后超管拒绝且不写行、双超管可申请、anon/authenticated 权限（含限流辅助函数与尝试表不可访问）、旧删号函数已不存在。
- HTTP E2E `deletion-request-e2e.mjs` 51/51：在 43 项基础上增加 DB 限流验证（8 次错误 HTTP 请求在 DB 计数并锁定、锁定期正确密码仍返回同一 403、锁过期后成功、未知用户名直调 RPC 同 outcome 且计数）。
- 手工 SQL 文件：`supabase/manual/20261215190000_account_deletion_request.sql`（供用户自愿在生产 SQL Editor 核对执行；不在本次自动运行）。执行后可用文末语句对齐 schema_migrations version 20261215190000。

## 5. 给 iOS 的契约要点
- 页面只用本人申请页：确认框，文案明确“不可撤销、提交后立即停用、14 天内删除账号个人资料”；提交按钮调用 `POST /api/account/deletion-request`，body 仅 `{password, confirm:"DELETE"}`。
- **不要**调用旧 `/api/account/delete`（会 410）；**不要**显示“已删除/完成”，只能显示“已提交申请，账号已停用，到期日 X（14 天内由工作室人工处理）”。
- 提交成功后旧 Bearer token 立即失效（后续请求 401）；本地应清除登录态。14 天文案只在生产确认有人工处理与跟进责任后启用。
