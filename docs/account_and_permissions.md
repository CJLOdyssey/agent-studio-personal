# D06 · 账号与权限规范

> 定位：个人版单用户账号；所有数据归属唯一 `user_id`；无团队、成员、角色与共享。认证、会话、注销、导出、导入与清空规则以本文件为准。

## 1. 账号模型

| 字段 | 说明 |
|---|---|
| `id` | UUIDv7，内部主键，不对外暴露连续序号 |
| `email` | 唯一，主登录凭证，标准化为小写（≤254 字符），应用层加密存储、脱敏展示；数据库唯一索引 |
| `status` | `active / disabled / pending_deletion / deleted` |
| `terms_version` / `privacy_version` / `ai_notice_version` | 首次登录/注册勾选时的协议版本；`agreed_at` 记录最近同意时间；协议更新后再次登录提示重新同意 |
| `password_hash` / `password_updated_at` | 可选；邮箱密码的 `scrypt` 派生哈希及参数（随机盐、N/r/p、哈希）与更新时间；仅内部校验使用，绝不返回接口、日志、审计或导出包；历史验证码账号可为空，可通过找回密码设置 |
| `created_at` / `last_login_at` / `deletion_requested_at` / `deletion_due_at` | UTC 时间 |
| 安全字段 | `failed_attempts`、`locked_until`；登录 IP/设备信息仅在会话与审计中以哈希保存，不长期保存明文 |

- 支持邮箱 + 密码（注册/登录/找回）与邮箱验证码（登录/自动注册）两种方式；密码长度 8–50 位且不裁剪空格，拒绝常见弱密码；服务端仅存 `scrypt` 哈希。密码登录、验证码登录、注册均要求显式勾选同意三份协议（《用户协议》《隐私政策》《AI 生成内容说明》）。
- 不提供手机号/短信验证码登录，不设第三方社交登录（2026-12-21 用户确认变更）。
- 邮箱仅用于登录验证、账号安全通知；不用于营销邮件。
- 邮箱地址标准化：去除首尾空白并转小写；使用 `email_hash`（HMAC-SHA256 + KMS pepper）做唯一查重与风控，`email` 密文用于发送验证码，界面与日志仅展示脱敏值。

## 2. 验证码、密码与登录流程

1. `POST /v1/auth/email/send`：body `{email, purpose?: "login"|"register"|"password_reset", captcha_token?}`，缺省 `purpose=login`；校验邮箱格式与图形/行为验证 token（同一邮箱/IP 高频时强制）；生成 6 位数字验证码，服务端仅存 HMAC 哈希，5 分钟有效，单验证码最多尝试 5 次，验证成功立即作废；60 秒内不可重发。`password_reset` 对未知或不可用邮箱静默返回 `200` 且不发送邮件，统一防枚举文案“如果邮箱已注册，验证码已发送”。
2. **验证码用途隔离**：`login / register / password_reset / account_delete / clear_business` 各自使用独立验证码与失败锁定键，验证码邮件内容按场景区分；任一用途验证码不能通过其它用途校验。`login` 沿用既有验证码与锁定键以兼容旧客户端。面向已登录用户的 `POST /v1/me/email-code`（Bearer）只接受 `account_delete`（申请注销）与 `clear_business`（清空业务数据）。
3. `POST /v1/auth/register`：校验邮箱、密码策略（失败不消费验证码）、`register` 验证码、协议版本（首次必须为 true）；创建账号并写入密码哈希，返回 `201 {user}`，不签发会话；已注册邮箱返回 `409 EMAIL_ALREADY_REGISTERED`。注册成功后前端回到登录页并预填邮箱（邮箱不经 URL 传递）。
4. `POST /v1/auth/login`：校验邮箱、密码、协议版本；账号不存在、未设置密码或密码错误统一返回 `401 INVALID_CREDENTIALS`（“邮箱或密码错误”），不泄露账号是否存在；成功返回访问令牌、用户信息并设置刷新 Cookie。密码失败按账号 10 次 / IP 30 次（15 分钟窗口）限流，超限返回 `429 RATE_LIMITED` 且 `details.scope="password_failed"`。
5. `POST /v1/auth/email/code-login`（`/v1/auth/email/verify` 为等价兼容别名）：仅校验 `login` 验证码；未注册邮箱在同意协议后自动创建账号；成功创建会话并签发会话 Cookie。前端验证码登录页使用规范路由 `/auth/email/code-login`。
6. **找回密码两步流程**：
   - `POST /v1/auth/password/reset/verify`：校验邮箱与 `password_reset` 验证码；未知/停用/已删除账号统一返回 `400 VALIDATION_ERROR`（不泄露状态）；成功签发 32 字节随机 `reset_token`，服务端仅存哈希、600 秒有效、单次使用。
   - `POST /v1/auth/password/reset/confirm`：先校验新密码策略（失败不消费 token），再原子消费 `reset_token` 并更新密码哈希；吊销该账号全部未吊销会话并写审计 `password_reset_completed`；token 失效返回 `400 VALIDATION_ERROR`“重置链接已失效，请重新验证邮箱”。`reset_token` 仅由前端组件内存持有，不写入 URL 或本地存储。
7. 频控（服务端强制，Redis 计数）：
   - 同一邮箱（按用途）：60 秒 1 次；1 小时 5 次；1 天 10 次；
   - 同一 IP：1 小时 20 次；1 天 100 次；
   - 同一设备指纹：1 天 30 次；
   - 触发频控返回 `429 RATE_LIMITED` 与 `retry_after`；不告知“邮箱是否已注册”（统一文案）。
8. 邮件内容不包含敏感信息；邮件服务商回执仅记录消息 ID 与状态，不记录验证码明文；发信域名完成 SPF/DKIM 验证，验证码邮件不得包含营销内容。
9. 前端认证页（`/login`、`/login/code`、`/register`、`/reset-password`）统一引用版本化协议（当前 `AUTH_LEGAL_VERSION=2026-12-01`），显式复选框勾选《用户协议》《隐私政策》《AI 生成内容说明》后方可提交；协议均可通过公开页面 `/legal/terms`、`/legal/privacy`、`/legal/ai-notice` 访问。

## 3. 会话管理

- 访问令牌（JWT/不透明 token）：有效期 15 分钟，仅存前端内存；刷新令牌仅放在 `HttpOnly; Secure; SameSite=Lax` Cookie 中（`Path=/v1/auth`），访问令牌不写 Cookie/localStorage/sessionStorage，页面刷新用 `/v1/auth/refresh` 续期。
- 刷新令牌：30 天滚动有效期，服务端存哈希；每次刷新轮换并吊销旧令牌；检测到已用旧令牌重复使用则吊销该会话族。
- 并发会话：最多 5 个设备会话；超出时淘汰最久未活跃会话。
- 退出登录：吊销当前会话并清除 Cookie（`POST /v1/auth/logout`）；首发不提供“退出所有设备”独立入口。前端仅在收到 `204` 或表示会话已不存在的 `401` 后清除本地登录态并跳转登录页；网络错误、5xx 或 CSRF 校验失败不得吞错或清会话，应提示“退出登录失败”并保留当前登录态供重试。
- CSRF：刷新/退出等 Cookie 接口必须校验 `Origin`/`Referer` 与站点同源，`SameSite=Lax`，并拒绝跨站表单类 `Content-Type`；不引入独立 CSRF 端点。
- 登录后跳转仅允许站内相对路径，禁止开放重定向。

## 4. 权限模型（个人版）

- 认证即可访问本人全部资源；不存在管理员后台对用户内容的常规访问权限。
- 所有 API 必须由认证中间件解析 `user_id`；仓储层方法签名强制带 `user_id`，或使用行级安全策略（PostgreSQL RLS 推荐开启 `user_id = current_setting('app.user_id')::uuid`）。
- 对象不存在与不属于当前用户统一返回 `404 NOT_FOUND`，避免枚举。
- 后台 Worker 以任务所属 `user_id` 执行，并重新校验对象归属与状态。
- 运维/客服如需协助排查，只能查看元数据与日志（正文脱敏），不得读取对话正文、知识库原文或密钥；如确需，须经用户书面授权与双人审批并留审计（上线首期可不提供该能力）。

## 5. 账号状态与注销

| 状态 | 触发 | 能力 |
|---|---|---|
| `active` | 首次登录 | 全部功能 |
| `disabled` | 风控/违法内容处置（人工复核后） | 登录页显示原因类别与申诉渠道；数据不删除 |
| `pending_deletion` | 用户申请注销（需当前账号 `account_delete` 验证码二次确认） | 立即吊销全部会话、禁止发起新的计费调用与写操作（撤销注销除外）；可通过密码或 `login` 验证码重新登录，登录后进入独立冷静期页 `/account/pending-deletion`（不复用业务壳，业务页统一重定向），仅可查看脱敏邮箱与预计删除时间、导出数据、撤销注销并恢复账号、退出登录；登录不自动恢复账号 |
| `deleted` | 冷静期满 15 天由后台执行 | 邮箱密文置空/哈希保留用于防重复注册滥用；业务数据删除或不可逆匿名化；出具最后一份审计记录 |

- 注销申请需二次确认并输入验证码（由 `POST /v1/me/email-code` 以 `purpose=account_delete` 发送到当前账号邮箱）；界面明确列出将被删除的数据与保留项（法定义务留存信息如交易/日志在法定期限内留存，本产品无交易）。注销提交成功后服务端已吊销全部会话并清除刷新 Cookie，前端清除本地登录态并回到登录页提示预计删除日期；用户若在冷静期内重新登录，将进入冷静期专属页。
- 冷静期内允许通过密码或 `login` 验证码重新登录，但账号不因登录自动撤销注销；必须由用户明确点击“撤销注销并恢复账号”并二次确认后才恢复 `active`，撤销成功后进入 `/chat`。
- 冷静期专属页提供“导出数据”入口（复用 `POST /v1/exports`，`types=["user_data"]`，可选是否包含原始文件；异步轮询 `GET /v1/jobs/{id}` 后展示短时下载链接）与退出登录入口。
- 注销删除范围：供应商密钥、模型配置、知识库与文档对象、分段与向量、智能体、资源（含工具/MCP 配置与缓存）、**工具/MCP 凭据与 OAuth token（尽力撤销授权）**、**工具调用记录 `tool_calls`（随对话/试运行清理规则）**、项目、待办、定时任务与运行历史、对话与消息、成果、通知、用量事件、测试历史、文件夹、长期记忆；备份/日志按 D21 生命周期自然过期，不恢复已删除账号。删除资源时同样级联清除对应凭据/缓存/未完成确认并尽力撤销 OAuth。
- 清空业务数据（设置页）不注销账号，删除范围同上但不含账号与设置；审计按当前审计留存期设置保留（默认 180 天，可选 90/180/365），见 D03。

## 6. 数据导出、导入与备份

### 6.1 服务端导出（用户发起）

- `POST /v1/exports` 创建异步任务（类型 `user_data` 或 `knowledge_base`），限每用户 24 小时 3 次；完成后站内通知 + 短时签名下载链接（10 分钟有效），对象 24 小时后删除。
- ZIP 结构：`manifest.json`（导出时间、schema 版本、对象计数）、`settings.json`、`projects.json`、`todos.json`、`scheduled_tasks.json`、`task_runs.json`、`conversations/*.json`、`artifacts/*.md`、`agents.json`、`resources.json`、`knowledge_bases/*.json`（文档清单、分块文本；原始上传文件默认不含，可勾选“包含原始文件”，此时整包解压后总大小仍 ≤200 MB，超出则导出任务失败并提示取消勾选或按知识库分别导出）。
- 工具/MCP 导出范围：`resources.json` 含工具/MCP 的名称、说明、类型、端点、非敏感配置、启用状态与缓存工具元数据；**不包含** API Key、Client Secret、OAuth access/refresh token、`integration_credentials` 密文或 `credential_hint` 之外的值；`conversations/*.json` 含脱敏的 `tool_calls` 摘要（工具名、状态、耗时、参数哈希），不含完整参数/结果明文；导入时不恢复凭据、不恢复已连接状态，需用户重新配置/授权。
- **绝不包含**：供应商 API Key 或密文、工具/MCP API Key/Client Secret/OAuth token 或密文、刷新令牌哈希、验证码记录、内部系统日志、其他用户信息。

### 6.2 备份导入

- 仅接受本产品 `manifest.json.schema_version=1` 且通过 JSON Schema 校验、ZIP 解压后总大小 ≤200 MB、单文件 ≤50 MB、单文件数 ≤2000、路径遍历/符号链接/加密压缩包一律拒绝的导出包。
- 导入始终**新增**对象并生成新 ID；同名资源追加 `（导入）`/`（导入 2）`；不覆盖现有对象；不导入供应商与模型密钥（仅保留模型名称提示，缺失模型置空）；**不导入工具/MCP 凭据与 OAuth token，MCP 重置为 `pending`、工具凭据置未配置**；不导入审计日志、用量账本（按新事件起算）；不导入通知。
- 导入采用后台任务，失败整批回滚（临时 staging 表/事务分区）；防重复：同一导出 `bundle_id` 重复导入提醒但仍允许。
- 导入不适用于原型 `localStorage` 快照（字段结构不同且存在危险 HTML，明确不支持并在界面说明）。

### 6.3 恢复默认设置与清空业务数据

- 恢复默认：仅重置个人偏好设置（`theme=light`、`global_instructions`、`memory_enabled=true`、`sensitive_filter_enabled=true`、`auto_cleanup_enabled=false`、`auto_cleanup_days=180`）；`default_model_id`、`monthly_token_budget`、`budget_hard_limit`、`audit_retention_days` 保持不变；长期记忆清空；写审计。
- 清空业务数据：设置页“账号与帮助”中发起，需通过 `POST /v1/me/email-code`（`purpose=clear_business`）向当前账号邮箱发送验证码，并输入确认词“清空”与 6 位验证码；弹窗展示当前脱敏邮箱，不要求手动输入邮箱；界面明确说明保留项与删除范围。`DELETE /v1/data/business` 不接受 `login` 或 `account_delete` 验证码。
- 清空业务数据：要求输入“清空”并二次验证码；后台删除全部业务数据与对象存储文件；保留账号与当前设置、审计记录；写审计。

## 7. 反滥用与账号安全

- 自助注销/换绑邮箱（首发不做换绑；如邮箱丢失，通过人工申诉处理，需提供邮箱归属证明，上线前在帮助页说明流程）。
- 同一邮箱 24 小时内注册/注销循环超过 2 次进入人工审核。
- 管理后台（如内部运维需要）与用户端网络隔离，独立域名与强认证；不向用户端暴露任何管理端点。
- 会话令牌、验证码、API Key 不得出现在 URL 查询串、日志、埋点、错误上报中。

## 8. 验收关联

AC-01～AC-06、AC-47～AC-50；接口见 D08，表结构见 D07，安全细则见 D21。