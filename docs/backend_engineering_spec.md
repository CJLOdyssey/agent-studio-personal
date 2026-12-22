# D19 · 后端工程与数据规范

> 技术基线（2026-12-21 锁定，完整版本见 D10 第 2 节）：Node.js 26.15 LTS + TypeScript 7.1 + NestJS 12.7（ESM）+ Fastify 5.12 + Zod 4.6（Standard Schema）+ PostgreSQL 19 + pgvector 1.0 + Redis 8.12 + BullMQ 6.9 + S3 兼容对象存储。前后端统一 TypeScript ESM；替换主版本须走 ADR，规范条款必须满足。

## 1. 分层与模块边界

```text
src/
  modules/
    auth/ settings/ providers/ models/ files/ knowledge/ agents/ resources/ tools/ mcp/
    projects/ todos/ scheduled_tasks/ artifacts/ conversations/ usage/ notifications/ audit/ exports/ jobs/
  gateway/            # 模型网关：适配器、重试、SSE、用量采集、工具调用循环（被 conversations/agents/tasks/knowledge 调用）
  tooling/            # 工具执行编排、人工确认、配额、凭据解密、SSRF 校验、MCP 客户端、HTTP/OpenAPI 执行器、沙箱 runner 客户端
  workers/            # 队列消费者入口（与 API 共用领域服务，不直接绕过服务）
  common/             # 错误、校验、鉴权、限流、事务、游标、日志、配置、feature flags
  db/                 # migrations、连接池、repository 基类
```

- 每模块内分层：**Router/Controller（协议层）→ Service（业务规则与事务边界）→ Repository（数据访问）→ Adapter（外部系统）**。控制器不直接写 SQL；Repository 不调用外部 HTTP。
- ESM 约定：`package.json` 声明 `"type": "module"`，相对导入带 `.js` 后缀；禁止新增 CommonJS（`require`、`module.exports`）模块。NestJS 12 核心包与 Fastify 适配器均按 ESM 引入，构建产物用 Node 26 直接运行。
- 模块间只能通过导出的 Service 接口或领域事件协作，不跨模块直接读表（只读统计查询可放独立 Query 服务）。
- 所有公开接口对应 `docs/openapi.yaml`；Controller 输入输出使用共享 Zod 4.6 schema（通过 NestJS 12 Standard Schema 校验管线），类型由 schema 推断；CI 契约测试校验实际路由/请求/响应与 `openapi.yaml` 一致。

## 2. 请求处理管线

`Request-Id 注入 → 访问日志（脱敏）→ CORS/安全头 → 认证 → 请求体大小/结构校验（拒绝未知字段）→ 路由级限流 → 权限/归属校验 → Service（事务）→ 响应序列化`

- 错误统一由异常过滤器转换为 D08 错误包；未知异常记录完整堆栈到内部日志（含 `request_id`），响应仅返回通用信息。
- 所有用户数据访问：Service 方法第一参数为 `auth.user_id`，Repository 强制 `WHERE user_id = :user_id`；同时开启 RLS 作为第二道防线。对象归属校验失败统一 `NOT_FOUND`。
- 校验规则与 D07 一致；所有请求 schema 使用 `.strict()` 拒绝未知字段；校验失败返回 `400 VALIDATION_ERROR`，`details` 最多 20 条字段错误。
- CORS：仅允许生产/预发前端域名；`credentials: true` 仅对 `/v1/auth/*` 需要；CSRF 双提交校验用于 Cookie 接口。
- 安全响应头：`Strict-Transport-Security`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: strict-origin-when-cross-origin`、`X-Frame-Options: DENY`、API 响应 `Cache-Control: no-store`。

## 3. 事务、一致性与并发

1. **事务边界在 Service**：一个用例一个事务；跨对象变更（项目归档 + 任务暂停、待办完成 + 生成下一实例、供应商停用 + 引用清理、删除知识库 + 解绑、成果恢复版本 + 新增版本、工具/MCP 配置 + 凭据写入/清除、删除资源 + 解绑）必须单事务。**等待用户确认、模型流式输出、外部 HTTP/MCP/沙箱执行期间不得持有数据库事务或长锁**；`tool_calls` 状态更新使用短事务。
2. **数据库约束兜底**：唯一索引使用规范化列（如 `name_normalized` 存 `lower(trim(name))`）或函数索引；关键唯一约束：`repeat_of+due_date`、`task_id+idempotency_key`、`artifact_id+revision`、`user_id+type+name`（知识库等）；应用层先检查给出友好错误，数据库冲突映射 `409 CONFLICT`。
3. **乐观锁**：可编辑实体带 `version`；UPDATE `WHERE id=? AND user_id=? AND version=?`，影响行数 0 返回 409 与当前数据；不要用 `SELECT ... FOR UPDATE` 做长事务锁页面编辑。
4. **幂等**：
   - 写接口 `Idempotency-Key` 存 Redis 8.12（`idem:{user_id}:{route}:{key}`，`SET ... NX PX` + Lua 原子状态迁移）24 小时，值包含状态（processing/done）、请求体哈希与响应快照；同 key 不同请求体返回 `409 CONFLICT`；并发同 key 返回 `409 REQUEST_IN_PROGRESS`。
   - 关键业务流程的幂等由数据库唯一约束保证（任务运行、重复待办、成果版本），不能只依赖 Redis。
5. **Outbox**：需要异步入队的状态变更（文档创建、重建、定时任务派发、导出、导入、通知）在同一事务写 `outbox` 表，由投递器至少一次送入队列；消费者按业务幂等键去重。避免“事务提交但消息丢失”或“消息先到事务回滚”。
6. **长任务**不得占用数据库事务或请求线程；请求只创建任务返回 202。
7. **删除**：使用事务删除数据库行；对象存储删除与向量删除走补偿任务（失败重试，记录 `cleanup_jobs`），不允许“对象已删但数据库还在”或反向导致 500。
8. **连接与超时**：请求级数据库 statement_timeout 5s（重查询 30s）、锁等待 3s；连接池按实例限制，Worker 与 API 使用独立池上限。

## 4. 数据访问与迁移

- 数据访问锁定为 `pg 8.23` 连接池 + 手写参数化 SQL（Repository 层封装），不引入 ORM；SQL 迁移文件按序号版本管理（`0001_init.sql` 等），只前进；发布流程：先迁移兼容旧代码（加列/加索引 `CONCURRENTLY`）→ 部署新代码 → 后续清理旧列。
- 迁移脚本需在预发对生产规模快照演练耗时；禁止在事务内对大表建非并发索引。
- 仓储层只使用参数化查询，禁止字符串拼接 SQL；动态排序字段使用白名单映射。
- 主键使用 UUIDv7，由 PostgreSQL 19 内置 `uuidv7()` 生成默认值（`id uuid PRIMARY KEY DEFAULT uuidv7()`）；不为 UUID 引入 `uuid-ossp`/`pgcrypto` 扩展。
- 分页统一游标：`(updated_at, id)` 或 `(created_at, id)` 复合游标，查询 `ORDER BY ... DESC LIMIT n+1` 计算 `next_cursor`；禁止深 OFFSET。
- JSONB 字段（`capabilities/model_params/search_config/citations/run_steps/link/tool_definitions/tools_cache/arguments_redacted`）写入前用 JSON Schema 校验，读取时容忍缺省字段并补默认值；`tool_definitions` 最多 50 项/128 KB，`tools_cache` 最多 100 项，`arguments_redacted` 序列化 ≤2 KB；JSONB 内不放密钥/Token/完整敏感参数。
- 所有时间由数据库或应用 UTC 生成，禁止混用本地时区存储；月预算边界按 `Asia/Shanghai` 计算并写单元测试。
- 全文索引/向量查询必须带 `user_id` 与 `kb_id` 过滤；向量维度与模型 id 匹配校验在查询前完成。

## 5. 领域服务关键规则（必须单测）

- **预算**：调用前以 `usage_monthly_budget_counters` 原子检查/累加或在事务中 `INSERT ... ON CONFLICT DO UPDATE ... WHERE tokens_used + delta <= budget OR hard_limit=false RETURNING`；嵌入批量按估算上限预占，完成后按实际 usage 多退少补；并发 20 个请求不得穿透预算。
- **上下文装配**：纯函数（输入：设置/记忆/智能体/项目/技能/检索结果/历史/当前消息/暴露工具定义；输出：messages + 工具定义 + 裁剪日志），对确定性边界写单元测试（D13 第 4 节）。
- **SSE**：在 Fastify 5 下使用原生响应流或 `reply.raw` 写 `Content-Type: text/event-stream`，禁用压缩与响应缓冲；每 15s 心跳；客户端断开监听 `request.raw.on('close')`，立即中止上游 `AbortController`、取消所有待确认工具并保存已输出内容；`meta` 必须在模型请求前或连接建立后 100ms 内发出；流结束必须 `res.end()` 且释放连接；含工具调用总超时 600 秒、无工具 300 秒。
- **模型网关**：独立模块，统一错误映射、超时、重试、用量采集、密钥解密、工具调用循环；业务模块不得直接调用供应商 HTTP；工具循环中每次模型调用都检查预算并写 `usage_events`。
- **工具/MCP 执行器**：所有 HTTP/OpenAPI/MCP 出站必须经统一 `EgressGuard`（D21 第 4 节），禁止业务代码直接 `fetch`；MCP 用 `@modelcontextprotocol/sdk 1.32.3`，OpenAPI/Swagger 用 `@apidevtools/swagger-parser 13.1.0` + `yaml 2.9.1` 本地解析且禁用外部 `$ref`；凭据由 KMS 解密后只在调用内存注入，日志/错误/SSE 不输出；响应体上限 2 MB、送入模型 ≤32 KB；只读/副作用由服务端判定。
- **人工确认**：Redis `tool_confirm:{call_id}` TTL 120 秒保存 pending 状态与 SSE 等待通道（Pub/Sub 或短轮询），`tool_calls` 落库；确认接口校验归属/状态/TTL，首个决定生效，重复相同决定幂等，冲突 409；拒绝/超时/SSE 断开/取消统一不执行；后台任务遇到副作用调用直接 `blocked/TOOL_CONFIRM_REQUIRED`；`tool_runner` 调用失败不自动重试副作用。
- **代码沙箱**：仅经内部 mTLS 调用 `tool-runner`，请求含一次性任务 ID、语言、≤32 KB 代码；不传凭据/数据库/Redis 配置；60 秒硬超时与 2 并发/用户限制；runner 无网络、非 root、只读根；生产不得配置普通共享 Docker 降级路径。
- **审计**：AOP/中间件或 Service 显式调用 `audit.log(category, action, target, result, metadata)`；审计写入失败不阻断主业务，但必须落入本地补偿日志并告警；审计表应用账号无 UPDATE/DELETE 权限。

## 6. 后台任务与队列

- BullMQ 6.9 队列消费者只做：反序列化 payload（仅 ID）→ 加锁/幂等检查 → 调用 Service → 更新任务状态；不信任 payload 中的用户输入数据，重新查库。
- 队列锁定 BullMQ 6.9 + Redis 8.12（`ioredis 6.2`），任务事实来源为数据库 `async_jobs`/`task_runs`；队列任务携带 `user_id`、`job_id`、`attempt`；重试策略见 D20；毒消息进入死信并告警，不无限重试。
- 优雅停机：停止接收新任务，等待当前任务完成（文档处理超时窗口内可中断并重新入队）。

## 7. 配置、日志与错误

- 配置集中在 `config` 模块，启动时校验必填变量，缺失即失败退出；功能默认值安全但不关闭已定范围能力（工具/MCP 默认开启，生产须配置 `TOOL_RUNNER_URL`/`TOOL_EGRESS_PROXY_URL`/KMS）。
- 配置默认值：`TOOL_EXECUTION_ENABLED=true`（运维故障断路器，默认开启；设为 false 时仅拒绝新工具调用并返回 503，资源管理可用）；`TOOL_CONFIRM_TTL_SECONDS=120`、`TOOL_CALLS_PER_HOUR=120`、`TOOL_MAX_CONCURRENCY=2`、`TOOL_RESULT_MAX_BYTES=32768`。
- 使用 `pino 10.4` 输出结构化 JSON 日志到 stdout（禁止在生产使用 `console.*` 输出业务日志）：`ts, level, service, request_id, user_id_hash, route, method, status, duration_ms, error_code`；**禁止**打印请求正文、响应正文、Authorization、Cookie、API Key、工具/MCP 凭据、OAuth token、验证码、邮箱明文、文档内容、工具参数/结果正文。
- 用户 ID 在日志中用不可逆短哈希（便于排障但降低直接识别）；IP 仅存哈希用于风控，审计记录存哈希。
- 指标埋点见 D22；OpenTelemetry trace 传播 `traceparent`，span 属性不含正文。

## 8. 测试与质量

- 单元测试：Vitest 5.1 覆盖领域规则、校验、纯函数（上下文预算含工具定义、重复日期、递归删除影响、预算、错误映射、工具风险分级、参数 Schema 校验、确认状态机、MCP 工具缓存与限额、OpenAPI 本地解析禁外部 `$ref`、SSRF 校验）；静态检查使用 `tsc --noEmit`（TypeScript 7.1 原生编译器）与 `oxlint 1.98`。
- 集成测试：Testcontainers/CI 服务容器启动真实 PostgreSQL 19 + pgvector 1.0、Redis 8.12，跑迁移、RLS、唯一约束、事务回滚、并发幂等/预算、SSE 断开取消、确认接口 120s/409 幂等、MCP 测试连接/OAuth PKCE state、工具配额并发、沙箱连接与超时、Cron 副作用工具 blocked；HTTP 层用 Fastify `app.inject()`；外部 HTTP/MCP/搜索/OAuth 用本地契约服务模拟正常/401/429/5xx/超时/恶意返回，不得以 mock 替代生产真实执行路径。
- 契约测试：对 `openapi.yaml` 做请求/响应 schema 校验；适配器用契约 mock 服务模拟 401/429/5xx/超时/流式。
- 遵循用户偏好：本地只跑改动相关定向测试；全量测试由推送 `origin/develop` 触发远程 GitHub CI，不在本机跑全量。
- 代码、注释、迁移说明、错误文案与测试须遵守 `code_comment_conventions.md`：只陈述行为、约束与修复动作，非必要不得引入开发过程外部描述/编号；提交信息遵守 `git_conventions.md`。

## 9. 数据迁移与种子

- 生产首次部署只创建空库结构与系统目录配置（供应商目录、价格表版本、敏感词规则、工具/MCP **静态模板元数据**）；**不写入演示种子**（无演示供应商/模型/已连接 MCP/示例知识库/示例对话/示例凭据/预填示例地址）。
- 模板元数据仅含名称、说明、类型、建议授权方式等，不含可连接的假 URL、假 Key 或“已连接”状态；用户必须填写真实配置并完成测试连接/授权。
- 用户模型价格表 `model_price_versions` 由运营配置并经版本审计，未配置价格的模型费用显示“未配置参考价”。
- 不迁移原型 localStorage 数据、工具/MCP 种子、假连接或模拟 OAuth 状态；生产统一从真实工具/MCP 配置与授权开始。