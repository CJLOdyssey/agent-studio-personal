# D08 · 接口契约（总则）

> 机器可读定义见同目录 `openapi.yaml`（OpenAPI 3.1）。本文件定义 OpenAPI 难以完整表达的通用约定、SSE 事件、幂等、错误与授权规则；两者冲突时以本文件为准并同步修订 YAML。

## 1. 基础约定

- Base URL：`https://<domain>/v1`；请求与响应 `Content-Type: application/json; charset=utf-8`（上传 `multipart/form-data`，流式 `text/event-stream`）。
- 认证：`Authorization: Bearer <access_token>`；除 `/v1/auth/*` 与 `/v1/oauth/mcp/callback` 外均需 Bearer。OAuth 回调由一次性 `state`（10 分钟、绑定用户/资源/PKCE verifier）保护，不使用 Bearer、不返回 token。刷新令牌仅通过 `HttpOnly; Secure; SameSite=Lax` Cookie 在 `/v1/auth/refresh`、`/v1/auth/logout` 使用。
- 字段命名 `snake_case`；ID 为 UUIDv7 字符串；时间 ISO 8601 UTC（`2026-12-21T08:30:00.000Z`）；`due_date` 为 `YYYY-MM-DD`。
- 所有响应带 `X-Request-Id`（UUID）；错误响应体见第 3 节。
- 请求体最大 1 MB（除上传与导入）；未知字段默认拒绝（`additionalProperties: false`）或忽略并在日志记录，二者在实现中统一为**拒绝**以避免拼写错误静默丢失。
- 分页：列表统一游标分页 `?cursor=<opaque>&limit=<1..100 默认 20/50>`，响应 `{items, next_cursor}`；不支持随机跳页（审计/用量导出走异步任务）。
- 排序参数 `sort=updated_at:desc` 等，仅允许白名单字段。
- 幂等：以下接口必须携带 `Idempotency-Key: <UUID/随机串，≤64>`：`POST /v1/chat/stream`、`POST /v1/conversations/{id}/messages/{message_id}/retry`、`POST /v1/scheduled-tasks/{id}/run`、`POST /v1/task-runs/{id}/retry`、`POST /v1/exports`、`POST /v1/imports`、`POST /v1/knowledge-bases/{id}/documents`、`POST /v1/knowledge-bases/{id}/documents/import-csv`、`POST /v1/usage/export`、`POST /v1/audit-logs/export`。同一用户同一路径同一 key 24 小时内返回首次响应（或进行中状态 `409 REQUEST_IN_PROGRESS`）。
- 乐观锁：PATCH 请求可带 `If-Match: <version>` 或 body `version`；不匹配返回 `409 CONFLICT` 并附 `details.current`。

## 2. 端点总表

### 2.1 认证与账号

| 方法 | 路径 | 说明 | 成功 |
|---|---|---|---|
| POST | `/auth/email/send` | 发送登录验证码；body `{email, captcha_token?}` | `200 {expires_in:300, retry_after:60}` |
| POST | `/auth/email/verify` | 校验并登录/注册；body `{email, code, agree_terms, terms_version, privacy_version, ai_notice_version}` | `200 {access_token, token_type:"bearer", expires_in:900, user}` + 设置刷新 Cookie |
| POST | `/auth/refresh` | 刷新访问令牌（Cookie） | `200 {access_token, expires_in}` + 轮换 Cookie |
| POST | `/auth/logout` | 退出当前会话 | `204` |
| GET | `/me` | 当前用户（冷静期可查看状态与 `deletion_due_at`） | `200 User` |
| POST | `/me/cancel-deletion` | 撤销注销申请；body `{confirm:true}` 二次确认，缺失或 `false` 返回 `400 CONFIRMATION_REQUIRED`；冷静期允许调用 | `200 User` |
| DELETE | `/me` | 申请注销；body `{code}`（6 位验证码）；立即吊销全部会话、进入 15 天冷静期并清除刷新 Cookie | `202 {deletion_due_at}` |

- 冷静期权限：`pending_deletion` 状态仅允许 `GET /me`、`POST /me/cancel-deletion`、`POST /auth/refresh`、`POST /auth/logout`、`POST /exports`、`GET /jobs/{id}`、`POST /audit-logs/export`（查看状态与导出数据）；其余需认证接口（含写操作、`POST /imports`、`GET /audit-logs`、AI 调用与记忆读写）返回 `403 ACCOUNT_PENDING_DELETION`；验证码重新登录不自动恢复账号，必须在冷静期内显式调用撤销注销并 `confirm=true`。

### 2.2 设置、导出与数据权利

| 方法 | 路径 | 说明 |
|---|---|---|
| GET / PATCH | `/settings` | 读取/更新设置（白名单字段：`theme, default_model_id, global_instructions, memory_enabled, sensitive_filter_enabled, auto_cleanup_enabled, auto_cleanup_days, monthly_token_budget, budget_hard_limit, audit_retention_days`，另可传 `confirm`；返回 `version,updated_at`；可选 `If-Match` 版本冲突返回 `409 CONFLICT`）；预算/硬限制变更需 `confirm=true`，否则 `400 CONFIRMATION_REQUIRED`；预算为 0 时硬限制禁止设为 true |
| GET / POST | `/settings/memories` | 列表 / 新增 `{content}`（3–120 字，≤20 条） |
| DELETE | `/settings/memories/{id}` | 删除记忆 |
| POST | `/settings/reset` | 恢复默认偏好设置（`theme/global_instructions/memory_enabled/sensitive_filter_enabled/auto_cleanup_*`；`default_model_id、monthly_token_budget、budget_hard_limit、audit_retention_days` 保留；长期记忆清空；不动业务数据） |
| DELETE | `/data/business` | 清空业务数据；body `{confirmation:"清空", code}` → `202 {job_id}` |
| POST | `/exports` | 创建导出任务；必带 `Idempotency-Key`；body `{types:["user_data"/"knowledge_base"], include_original_files?:false, knowledge_base_ids?:[]}` → `202 Job`（每用户 24 小时最多 3 次，超限 `429 RATE_LIMITED`；当前仅开放 `user_data`，`knowledge_base` 待知识库上线） |
| POST | `/imports` | 提交备份导入；必带 `Idempotency-Key`；body `{file_id}`（本人 `purpose=backup` 且 `status=ready` 的文件）→ `202 Job`；冷静期返回 `403 ACCOUNT_PENDING_DELETION` |
| POST | `/feedback` | 提交用户反馈 `{content(1–2000 字), page?, contact?}` → `201 {id, created_at}`；每用户每小时最多 5 条，写审计 |
| GET | `/jobs/{id}` | 查询异步任务（解析/重建/导出/导入/清空）状态与进度；导出任务成功且文件未过期时返回/刷新 600 秒签名 `result.download_url`，过期后移除链接并置 `result.expired=true`；本人任务隔离，不存在/他人任务返回 `404 NOT_FOUND` |

### 2.3 文件、模型服务

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/files` | `multipart/form-data`：`file`、`purpose`（`kb_document/project_file/chat_attachment/backup`）。服务端校验类型/大小/归属，返回 `File`；导出文件与系统生成的备份由服务端创建，不由该接口上传 |
| POST | `/providers` | 添加供应商：`{vendor_option, alias?, base_url?, api_key, verify?:true, model?:{name, model_key, type, embedding_dim?}}`；`verify=true`（默认）真实校验后再落库 |
| GET | `/providers` | 列表（含 `key_hint,key_status,verified_at,model_count`，绝不含密钥） |
| PATCH | `/providers/{id}` | 修改别名/Base URL（`base_url` 修改重新走 SSRF 校验）；修改后 `key_status` 保持 |
| PATCH | `/providers/{id}/credential` | 更新/停用密钥：`{api_key?, key_status?}`（二选一）；新密钥先真实校验，失败保留旧密钥并返回 `502 PROVIDER_AUTH_FAILED`；`disabled` 受 D03 2.6 保护，响应 `Provider` 附带 `affected_count/default_model_id/affected_knowledge_bases` |
| POST | `/providers/{id}/verify` | 校验现有密钥（或 body 临时 `{api_key?}` 仅校验不保存） |
| GET | `/providers/{id}/remote-models` | 真实拉取供应商模型列表（发现），不落库；每项返回 `{model_key,display_name,suggested_type,embedding_dim}`；`invalid` 返回 `502 PROVIDER_AUTH_FAILED`，`disabled` 返回 `503 MODEL_UNAVAILABLE`，均不发起上游请求 |
| DELETE | `/providers/{id}` | 删除（受 D03 2.6 保护）：仅剩可用对话模型返回 `409 LAST_CHAT_MODEL_REQUIRED`，嵌入/重排模型被知识库引用返回 `409 MODEL_IN_USE`；成功返回 `200 {deleted,affected_count,default_model_id,affected_knowledge_bases}` |
| GET / POST | `/models` | 列出（`type`/`provider_id`/`q` 筛选）/ 添加（`{name, provider_id, model_key, type, embedding_dim?, capabilities?, status?}`） |
| PATCH / DELETE | `/models/{id}` | 更新（类型不可改；被引用嵌入维度不可改）/ 删除 |
| POST | `/models/{id}/test` | 连接测试：chat 发送固定极短消息或 embedding 生成一次向量；返回 `{ok,duration_ms,error_code?}`，不返回模型原文 |

### 2.4 知识库与文档

| 方法 | 路径 | 说明 |
|---|---|---|
| GET / POST | `/kb-folders` | 文件夹列表 / 新建 `{name, description?}` |
| PATCH / DELETE | `/kb-folders/{id}` | 编辑 / 删除（内含知识库移回根目录） |
| GET / POST | `/knowledge-bases` | 列表（`folder_id, q, sort`）/ 创建 `{name, description?, folder_id?, embedding_model_id, agent_model_id?, vlm_model_id?}` |
| GET / PATCH / DELETE | `/knowledge-bases/{id}` | 详情 / 更新信息与模型 / 删除 |
| POST | `/knowledge-bases/{id}/reindex` | 更换嵌入模型并全量重建：`{embedding_model_id}`（有文档时要求 `confirm=true`）；返回 `202 Job`；无文档可即时生效返回 `200` |
| GET / PATCH | `/knowledge-bases/{id}/search-config` | 读取 / 更新 `SearchConfig`（字段：`search_mode=embedding/full_text/mixed`、`embedding_weight 0.1–0.9`、`using_rerank`、`rerank_model_id?`、`rerank_candidate_num 10–100 的 10 倍数`、`rerank_weight 0.1–1`、`limit 100–20000`、`similarity 0–1`、`query_extension`、`query_extension_model_id?`、`query_extension_prompt?`；以 D07/D12 为准） |
| POST | `/knowledge-bases/{id}/search-test` | 真实检索测试 `{query}` → `{duration_ms, items:[{chunk_id,doc_id,doc_name,seq,score,score_detail,content}]}`；记录历史 |
| GET | `/knowledge-bases/{id}/test-history` | 最近 20 条测试历史 |
| GET / POST | `/knowledge-bases/{id}/documents` | 文档列表 / 创建文档 `{file_id, name?, chunk_mode?=auto/custom/qa, chunk_size? 200–4000, chunk_overlap? 0–min(500,size/2)}` → `202 Document(pending)` |
| POST | `/knowledge-bases/{id}/documents/blank` | 新建空白文档 `{name?, content}`（≤200000 字）→ `202 Document` |
| POST | `/knowledge-bases/{id}/documents/import-csv` | 模板导入 `{file_id}`（CSV 列：`question,answer,source?`，UTF-8，≤10 MB）→ `202 Job` |
| GET / PATCH / DELETE | `/documents/{id}` | 详情 / 重命名、启停（`enabled`，仅 `indexed` 可改）或修改分段参数（`chunk_mode/chunk_size/chunk_overlap`，需 `rebuild=true` 触发重建） / 删除 |
| POST | `/documents/{id}/retry` | 重试解析/嵌入（`failed` 或 `indexed` 重建分段）→ `202 Document(processing)` |
| GET | `/documents/{id}/chunks` | 分块列表（游标分页，仅 `indexed`） |
| POST | `/documents/{id}/chunks` | 插入分块 `{after_seq?, content}` → `200 Chunk`（同步重算嵌入；失败不保存） |
| PATCH / DELETE | `/chunks/{id}` | 编辑分块（`200 Chunk`，同步重算嵌入，失败不修改旧内容）/ 删除分块（重排 `seq`） |
| GET | `/knowledge-bases/{id}/agents` | 引用该知识库的智能体摘要列表 |

### 2.5 智能体、资源、项目

| 方法 | 路径 | 说明 |
|---|---|---|
| GET / POST | `/agents` | 列表 / 创建 `{name, description?, prompt_id?}` |
| GET / PATCH / DELETE | `/agents/{id}` | 详情 / 更新（白名单：`name, description, system_prompt, model_id, model_params, history_turns, kb_ids, skill_ids, tool_ids, mcp_ids, prompt_id`）/ 删除；`tool_ids` ≤20、`mcp_ids` ≤10；绑定启用工具且当前解析模型不支持工具调用时返回 `400 MODEL_TOOL_UNSUPPORTED`（保存与运行时均校验；运行时覆盖默认模型变更），提示更换模型或移除工具 |
| POST | `/agents/{id}/trial` | 真实试运行，SSE；body `{message}`，返回事件同 4.2（`meta` 含 `trial_id`，不创建正式对话；工具确认与正式对话一致，`call_id` 同样调用确认接口） |
| GET / POST | `/resources` | 列表（`type=skill/prompt/tool/mcp`, `q`, `status`；列表省略 `openapi_schema`）/ 创建：按 `type` 区分——`skill/prompt` 传 `name,description?,content`；`tool` 传 `tool_kind/source_type/base_url/auth/tools` 或 OpenAPI `schema_text/source_url`；`mcp` 传 `transport/url/auth`（创建后为 `pending`，需测试连接/授权） |
| GET / PATCH / DELETE | `/resources/{id}` | 详情（tool/mcp 返回专属配置，永不返回凭据）/ 更新（名称、描述、状态、内容及类型专属配置；MCP 可更新工具启用状态，但不接受 `status`，传入返回 `VALIDATION_ERROR`）/ 删除（解绑智能体并级联清理凭据与缓存，MCP 尽力撤销授权） |
| GET | `/resources/{id}/references` | 引用该资源的智能体列表 |
| POST | `/resources/bulk` | 批量操作 `{action:"enable"/"disable"/"delete", ids:[]}`；包含 `mcp` 时 `enable/disable` 返回 `VALIDATION_ERROR` |
| POST | `/resources/{id}/tools/test` | 测试/调试工具资源（仅 `type=tool`）；body 可空或 `{tool_name?, arguments?}`；带 `tool_name` 时执行真实调试调用，仍受 SSRF/沙箱/输出上限/审计/配额约束 |
| POST | `/resources/{id}/test` | 测试 MCP 连接（仅 `type=mcp`）；真实 `initialize + tools/list`，更新 `tools_cache` 与 `connection_status` |
| POST | `/resources/{id}/mcp/refresh-tools` | 刷新 MCP 工具列表（保留已有工具启用状态，新工具默认 `enabled=false`） |
| POST | `/resources/{id}/mcp/oauth/start` | 发起 MCP OAuth 2.0 授权（授权码 + PKCE S256），返回 `{authorization_url, expires_at}` |
| GET | `/oauth/mcp/callback` | 公开 OAuth 回调（state 一次性校验）；换取 token 后 302 回前端，不向浏览器返回 token |
| POST | `/tool-calls/{call_id}/confirm` | 确认/拒绝副作用工具调用，body `{decision:"approve"\|"deny"}`；仅本人、`pending`、120 秒内；首次决定生效，重复相同决定幂等，冲突返回 409 |
| GET / POST | `/projects` | 列表（`status, q, sort`）/ 创建 `{name, description?, instructions?}`；`icon/tone` 由服务端生成 |
| GET / PATCH / DELETE | `/projects/{id}` | 详情（含只读 `kb_ids` 与 `counts` 计数）/ 更新 `{name?, description?, instructions?}`（不接受 `icon/tone/status`）/ 删除（解绑） |
| POST | `/projects/{id}/archive` / `restore` | 归档 / 恢复；返回 `{project, affected_task_count}` |
| GET | `/projects/{id}/conversations` | 项目对话分页 |
| GET / POST | `/projects/{id}/files` | 资料列表 / 关联已上传文件 `{file_id, name?}`（≤10 份，服务端生成 excerpt） |
| DELETE | `/projects/{id}/files/{file_id}` | 移除资料并删除对象 |
| GET / POST | `/projects/{id}/memories` | 记忆列表 / 新增 `{content}`（3–160 字，≤20） |
| DELETE | `/projects/{id}/memories/{memory_id}` | 删除记忆 |
| PUT | `/projects/{id}/knowledge-bases` | 设置关联 `{kb_ids:[]}`（≤10，全部属于本人） |

### 2.6 待办、定时任务、成果

| 方法 | 路径 | 说明 |
|---|---|---|
| GET / POST | `/todos` | 列表（`scope=all/today/7d/overdue/done`, `project_id`, `q`, `sort`）/ 创建 `{title,notes?,project_id?,priority?,due_date?,repeat?,subtasks?}` |
| GET / PATCH / DELETE | `/todos/{id}` | 详情 / 更新（含 `status`、`subtasks` 整表替换）/ 删除 |
| POST | `/todos/{id}/complete` | 标记完成并返回 `{todo, next_todo: Todo 或 null}`（幂等） |
| POST | `/todos/{id}/reopen` | 取消完成（不撤回已生成下一实例） |
| GET / POST | `/scheduled-tasks` | 列表 / 创建 `{name, project_id?, agent_id?, schedule_preset, prompt}`；服务端由 preset 派生 `schedule_kind/schedule_time/schedule_weekday/schedule_day` |
| GET / PATCH / DELETE | `/scheduled-tasks/{id}` | 详情 / 更新（可改 preset）/ 删除 |
| POST | `/scheduled-tasks/{id}/pause` / `resume` | 暂停 / 启用 |
| POST | `/scheduled-tasks/{id}/run` | 立即运行 → `202 TaskRun(queued/running)`；已有进行中运行 `409 TASK_ALREADY_RUNNING` |
| GET | `/scheduled-tasks/{id}/runs` | 最近 10 条运行历史（`?limit=10`，最大 50 仅内部运维） |
| POST | `/task-runs/{id}/retry` | 对失败运行手动重试，创建新运行记录 → `202 TaskRun` |
| GET / POST | `/artifacts` | 列表（`project_id, q`）/ 创建 `{name, content, project_id?, source_conversation_id?, source_todo_id?, source_task_id?, agent_id?}` |
| GET / PATCH / DELETE | `/artifacts/{id}` | 详情 / 编辑 `{name?, content?, project_id?}`（`summary` 由服务端按正文前 200 字生成）/ 删除 |
| GET | `/artifacts/{id}/download` | 下载 `.md`（`Content-Disposition: attachment`） |
| GET | `/artifacts/{id}/versions` | 历史版本列表（不含全文或可带 `include_content=true`） |
| POST | `/artifacts/{id}/versions/{revision}/restore` | 恢复版本 → 返回新 `artifact` |

### 2.7 对话、用量、通知、审计

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/conversations` | 列表（`project_id?, q?, scope=all/project`，按 `updated_at desc`，游标分页） |
| GET / PATCH / DELETE | `/conversations/{id}` | 详情 / 重命名 `{title}` / 删除 |
| GET | `/conversations/{id}/messages` | 消息历史（游标向前分页，时间升序返回当页；`before` 游标） |
| POST | `/chat/stream` | **SSE** 发起对话；body `{conversation_id?, project_id?, agent_id?, model_id?, content, attachment_file_ids?:[]}`；`conversation_id` 空则创建；响应 `text/event-stream` |
| POST | `/conversations/{id}/stop` | 停止生成 `{message_id}` → `204`（对非 streaming 幂等） |
| POST | `/conversations/{id}/messages/{message_id}/retry` | 对失败的助手消息重试，SSE |
| GET | `/usage/summary` | `range=month/7d/30d&model&source` → `{totals,by_model,by_day,budget}`；`budget` 含 `monthly_token_budget/used_tokens/hard_limit/ratio/status(normal|warning|exceeded_hard|exceeded_soft)/remaining_tokens` |
| GET | `/usage/events` | 调用明细游标分页（`range,model,source`） |
| POST | `/usage/export` | 导出当前筛选 CSV → `202 Job`（`result.download_url`） |
| GET | `/notifications` | 列表（`filter=all/unread/success/info/warning/danger`） |
| GET | `/notifications/unread-count` | `{count}` |
| POST | `/notifications/{id}/read` / `/notifications/read-all` | 标记已读 |
| GET | `/audit-logs` | 列表（`range=7d/30d/90d/180d/365d`, `category`, `q`）；只读；超过当前审计留存期的范围返回 `400 VALIDATION_ERROR` |
| POST | `/audit-logs/export` | 按筛选（`range/category/q`）异步导出 CSV；必带 `Idempotency-Key` → `202 Job`；超过审计留存期返回 `400 VALIDATION_ERROR`；冷静期允许 |

## 3. 错误响应

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "项目名称不能为空",
    "details": [{"field": "name", "reason": "required"}],
    "request_id": "0193c2f0-..."
  }
}
```

| HTTP | `code` | 使用场景 |
|---|---|---|
| 400 | `VALIDATION_ERROR` | 字段缺失/长度/格式/枚举非法；`details[].field` |
| 400 | `CONFIRMATION_REQUIRED` | 需要 `confirm=true` 的敏感设置变更未确认 |
| 400 | `UNSUPPORTED_FILE_TYPE` | 上传类型不在白名单 |
| 400 | `SENSITIVE_CONTENT_BLOCKED` | 开启“发送前隐私保护”时输入或附件命中敏感规则，不调用模型 |
| 401 | `UNAUTHENTICATED` | 未登录/令牌过期（前端尝试刷新后再跳登录） |
| 400 | `MODEL_TOOL_UNSUPPORTED` / `TOOL_DEFINITION_LIMIT_EXCEEDED` / `MCP_TOOLS_EMPTY` | 模型不支持工具调用、暴露工具定义超限、MCP 无可用工具 |
| 403 | `FEATURE_DISABLED` / `ACCOUNT_DISABLED` / `ACCOUNT_PENDING_DELETION` / `FORBIDDEN` / `CONTENT_POLICY_BLOCKED` | 非工具类功能开关关闭（tool/mcp 不存在默认关闭开关）、账号停用、账号处于注销冷静期仅可查看状态/导出/撤销注销、禁止操作、内容安全策略拒绝 |
| 404 | `NOT_FOUND` / `TOOL_NOT_FOUND` | 对象不存在或不属于当前用户；工具被删除 |
| 409 | `CONFLICT` / `REQUEST_IN_PROGRESS` / `PROJECT_ARCHIVED` / `KB_REINDEXING` / `TASK_ALREADY_RUNNING` / `MODEL_IN_USE` / `LAST_CHAT_MODEL_REQUIRED` / `TOOL_DISABLED` / `TOOL_CONFIRM_EXPIRED` / `TOOL_CONFIRM_ALREADY_DECIDED` | 业务冲突、工具已停用/MCP 未连接、确认过期或已有相反决定 |
| 413 | `FILE_TOO_LARGE` / `PAYLOAD_TOO_LARGE` | 文件或请求体超限 |
| 422 | `UNPROCESSABLE_FILE` | 文件无法解析（可重试） |
| 429 | `RATE_LIMITED` / `QUOTA_EXCEEDED` / `TOOL_RATE_LIMITED` | 频控/预算硬限制/工具调用配额；带 `Retry-After` 或 `details.budget` |
| 500 | `INTERNAL_ERROR` | 未预期错误；不泄露内部信息 |
| 502/503/504 | `PROVIDER_AUTH_FAILED` / `PROVIDER_RATE_LIMITED` / `PROVIDER_TIMEOUT` / `PROVIDER_UNAVAILABLE` / `MODEL_UNAVAILABLE` / `TOOL_AUTH_FAILED` / `MCP_AUTH_FAILED` / `MCP_CONNECT_FAILED` / `SANDBOX_FAILED` / `SANDBOX_TIMEOUT` / `TOOL_EXECUTION_DISABLED` | 上游模型/工具/MCP/沙箱错误映射；`TOOL_EXECUTION_DISABLED` 仅运维紧急断路器；前端按 D05 文案展示 |

- 上游错误响应体 `details.provider_status` 可含 HTTP 状态码与脱敏错误码，不含原始响应正文（可能包含账号信息）。
- 429/503 带 `Retry-After` 秒数。

## 4. 流式协议（SSE）

### 4.1 传输

- 端点：`POST /v1/chat/stream`、`POST /v1/conversations/{id}/messages/{message_id}/retry`、`POST /v1/agents/{id}/trial`。
- 请求头：`Accept: text/event-stream`、`Authorization`、`Idempotency-Key`（trial 可选）；响应头：`Content-Type: text/event-stream; charset=utf-8`、`Cache-Control: no-cache, no-transform`、`X-Accel-Buffering: no`。
- 事件格式：`event: <name>\ndata: <JSON>\n\n`；每 15 秒发送注释心跳 `: ping\n\n`；同一连接内 `seq` 从 1 递增，客户端按 `seq` 去重/排序。
- 客户端使用 `fetch` + `ReadableStream`；用户点击停止时先调用 `/stop` 再 `AbortController.abort()`；网络中断时已接收的 delta 保留在内存并标记“已中断”，不自动重连；用户可对失败消息手动重试（新 attempt，按实际调用单独计量）。停止生成/断开 SSE 会取消等待中的副作用工具确认（不执行）并尽量取消正在运行的 HTTP/MCP 请求，沙箱由 60 秒硬超时终止。
- 超时：首个事件 30 秒；无工具调用总时长 300 秒；含工具调用总时长 600 秒（确认等待计入）。等待确认期间每 15 秒心跳继续，客户端不得自动重连 SSE。

### 4.2 事件序列

| 顺序 | `event` | `data` 示例与说明 |
|---|---|---|
| 1 | `meta` | `{"seq":1,"conversation_id":"uuid","message_id":"uuid","model":"deepseek-chat","agent_id":null}`；新建对话时 `conversation_id` 为服务端生成 |
| 2..n | `run_step` | `{"seq":2,"step":"retrieve_knowledge","status":"done","duration_ms":320,"hit_count":5}`；步骤枚举 `query_rewrite/retrieve_knowledge/rerank/generate`，只报告真实发生的步骤 |
| 3..n | `citations` | `{"seq":3,"items":[{"index":1,"kb_id":"…","kb_name":"产品知识库","doc_id":"…","doc_name":"产品手册.pdf","chunk_id":"…","seq":12,"score":0.8231,"excerpt":"……"}]}`；无命中时 `items:[]` |
| 任意 | `tool_call_pending` | `{"seq":5,"call_id":"uuid","tool_name":"send_email","source":"mcp","risk_level":"side_effect","arguments_summary":"to=…, subject=…","confirmation_required":true,"expires_at":"…"}`；只读工具同样先发此事件且 `confirmation_required=false`；不泄露敏感参数 |
| 任意 | `tool_call_started` | `{"seq":6,"call_id":"uuid","tool_name":"send_email","status":"running"}`；仅在只读直执行或副作用调用获用户批准后发送 |
| 任意 | `tool_call_result` | `{"seq":7,"call_id":"uuid","tool_name":"send_email","status":"succeeded","duration_ms":820,"truncated":false,"summary":"已发送"}`；`status ∈ succeeded/denied/expired/failed/blocked`；不向前端发送原始大结果或密钥 |
| 4..n | `delta` | `{"seq":8,"text":"你好"}`；增量文本，按到达顺序拼接 |
| n-1 | `usage` | `{"seq":20,"input_tokens":1234,"output_tokens":56,"usage_estimated":false,"cost_estimate":0.012345}`；失败/停止时按实际已发生调用发送 |
| n | `done` | `{"seq":21,"message_id":"uuid","finish_reason":"stop","duration_ms":2400}`；`finish_reason ∈ stop/length/stopped` |
| 任意 | `error` | `{"seq":21,"code":"PROVIDER_RATE_LIMITED","message":"供应商当前限流，请稍后再试。","retryable":true,"request_id":"…"}`；发送后连接关闭，不再发 `done` |

- 工具确认流程：`side_effect` 工具发出 `tool_call_pending`（`confirmation_required=true`，TTL 120 秒）后服务端暂停该工具调用，等待前端调用 `POST /v1/tool-calls/{call_id}/confirm`；批准后发 `tool_call_started` 并执行；拒绝/超时则不执行并发送 `tool_call_result`（`denied/expired`）作为工具结果让模型继续；断开 SSE/停止生成则不执行并置 `canceled`（连接已断开，不再发送事件）；后台任务副作用工具不执行并置 `blocked`。`run_step` 仅用于检索/生成步骤；工具调用由上述 3 个事件表达，重载消息从 `messages.tool_calls` 与 `run_steps(step=tool_call)` 还原。`seq` 按实际发送顺序递增，示例中序号仅示意。确认接口返回 409 表示过期或已决策，客户端停止等待并刷新消息。
- 错误发生前若已输出部分内容，后端保留已输出内容并将消息保存为 `status=failed`、`finish_reason=error`，同时发送 `error` 事件（带 `retryable` 与 `code`）后关闭连接，不抹除用户已看到内容；用户可对失败消息重试。
- 非流式接口不使用 SSE。

## 5. 契约一致性检查

- CI 中用 Spectral/Redocly 校验 `openapi.yaml`；生成前端类型并与后端契约测试比对。
- 修改契约必须同步：`api_contract.md`、`openapi.yaml`、`data_dictionary.md` 相关字段、`acceptance_criteria.md`（若行为变化）与 `traceability_matrix.md`。
