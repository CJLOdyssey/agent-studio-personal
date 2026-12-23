# D20 · 定时任务与异步执行规范

> 覆盖四类异步工作：① 用户定时任务的调度与执行；② 知识库文档解析/嵌入/重建；③ 导出/导入/清空/注销等数据任务；④ 系统维护任务（清理、保留期、预算提醒）。统一要求：任务可重试、幂等、有界、可观测、不阻塞请求。

## 1. 队列与优先级

| 队列 | 任务类型 | 默认并发（全局） | 单用户并发 | 任务超时 | 最大尝试次数 |
|---|---|---|---|---|---|
| `interactive` | 对话辅助（问题改写可同步，不入队）、导出（用户等待反馈） | 低 | — | 5 min | 1 |
| `ingest` | 文档解析/分块/嵌入、CSV 导入、重建索引 | 按 Worker 资源（建议 CPU 数×2） | 2 | 单文档 30 min；CSV 10 min | 3 |
| `scheduled` | 定时任务运行、重试（只读工具可自动执行；副作用工具 blocked） | 可配置（默认 10） | 3（工具执行另受单用户 2 并发与 120 次/小时共享配额） | 无工具 300s/次；含工具调用 600s/次 | 1 + 自动重试 1（含已执行工具调用时不自动重试） |
| `maintenance` | 导出/导入/清空/注销、通知/审计/对话/任务清理、预算提醒、对象补偿删除 | 2–4 | — | 按任务 | 3–5 |

- 队列实现锁定为 **BullMQ 6.9 + Redis 8.12**（`ioredis 6.2`）；BullMQ 6 虽支持 PostgreSQL backend，本项目不使用，避免队列轮询与主库事务争用。**事实来源必须是数据库 `async_jobs`/`task_runs` 表**：入队前先落库，消费者按 ID 读取；进程崩溃后由恢复扫描重启未完成任务。
- 队列满载时：`ingest` 与 `maintenance` 可排队等待；`scheduled` 任务若延迟超过 5 分钟，仍执行但记录 `delayed=true`，不丢弃；同一任务不并发执行。
- 同一用户所有任务可用总并发默认 5，防止一个用户占满 Worker。

## 2. 定时任务调度

### 2.1 计划模型

- 首发支持 5 个预设（与原型一致）：
  | preset | kind | time（Asia/Shanghai） | weekday/day |
  |---|---|---|---|
  | `daily_0830` | daily | 08:30 | — |
  | `weekdays_0900` | weekdays（周一至周五） | 09:00 | — |
  | `weekly_mon_0900` | weekly | 09:00 | 1（周一） |
  | `weekly_fri_1700` | weekly | 17:00 | 5（周五） |
  | `monthly_1_0900` | monthly | 09:00 | 1 |
- 在 5 个预设之外，创建/更新接口与页面同时支持**自定义计划**：`schedule_kind` 为 `daily/weekdays/weekly/monthly`，`schedule_time` 为 `Asia/Shanghai` 的 `HH:mm`；`weekly` 必填 `schedule_weekday`（1–7，周一至周日），`monthly` 必填 `schedule_day`（1–28），`daily/weekdays` 不得携带星期或日期。自定义计划落库 `schedule_preset='custom'`，其余派生字段与预设一致；预设字段与自定义字段互斥，部分更新计划字段必须提交完整规则。
- 计算下次运行时间 `next_run_at(now)`（`Asia/Shanghai`，无夏令时）：
  - daily：今天 `time` > now 则今天，否则明天；
  - weekdays：从今天起找到下一个周一至周五且时间 > now；
  - weekly：从今天起找到下一个目标 weekday 且时间 > now（今天目标日且时间已过则 +7 天）；
  - monthly：本月 `day` 日 `time` > now 则本月，否则下月同日；`day` 固定 1–28，避免月末不存在问题。
- `next_run_at` 在创建、编辑、启用、恢复、每次成功派发后更新；暂停时置 NULL。计算必须写单元测试覆盖跨月、跨年、周末、当天时间已过/未到边界。

### 2.2 派发器（Scheduler）

- 单进程/多副本均可，使用数据库原子领取：每 30 秒执行：
  ```sql
  UPDATE scheduled_tasks
  SET next_run_at = :new_next, updated_at = now()
  WHERE id IN (
    SELECT id FROM scheduled_tasks
    WHERE status = 'active' AND next_run_at <= now()
    ORDER BY next_run_at
    FOR UPDATE SKIP LOCKED
    LIMIT 100
  )
  RETURNING *;
  ```
  在同一事务为每个任务创建 `task_runs(status=queued, trigger='schedule', scheduled_for=原 next_run_at, idempotency_key=task_id||':'||原next_run_at)` 并写 outbox；唯一索引冲突则跳过（已被兄弟副本派发）。
- 停机恢复：派发器启动时检查 `next_run_at <= now()` 的任务；若 `now − next_run_at ≤ 60 分钟` 则按上述流程补跑一次；更早的则直接把 `next_run_at` 推进到下一个未来时刻，不补跑全部历史并写审计/日志。
- 系统时钟：所有节点 NTP 同步；时间比较以数据库 `now()`（UTC）为准，计划换算用 `Asia/Shanghai` 时区库（如 Temporal/Luxon/zoneinfo），禁止用服务器本地时区（原型使用浏览器本机时区，生产固定）。

### 2.3 执行 Worker

1. 领取 `task_runs(queued)` → 事务置 `running`、`started_at=now()`，校验：
   - 任务仍存在且 `status=active`（若暂停/删除则置 `canceled`，不执行）；
   - 所属项目为空或 `active`（若归档则运行 `failed`，`error_code=PROJECT_ARCHIVED`，不自动重试）；
   - 使用的智能体/模型/嵌入/重排可用；若智能体绑定启用工具/MCP，模型必须 `supports_tools=true`，工具/MCP 必须仍启用/已连接；
   - 预算硬限制未触发；
   - 用户账号为 `active`（`pending_deletion`/`disabled` 置 `canceled` 或 `failed`）。
2. 执行：以任务 `prompt` 为当前用户消息，装配上下文（所选智能体或默认助手；项目上下文；知识库；绑定工具定义），调用模型网关（非流式或流式但内部收集）。**后台工具约束**：只读工具可自动执行；副作用工具（代码执行、MCP 任意工具、HTTP 写方法）一律不执行，写 `tool_calls(status=blocked, error_code=TOOL_CONFIRM_REQUIRED, conversation_id/task_run_id 关联)` 与 `messages.run_steps(step=tool_call)`，作为工具错误结果让模型继续；模型不得声称已执行。成功则在同一事务：
   - 创建对话（`title="[定时] " + task.name`，`task_id` 关联，`project_id`、`agent_id`、模型快照），写用户消息与助手消息（含引用、用量、`tool_calls` 摘要）；
   - 创建成果（Markdown，`name=task.name + "（" + 计划日期 + ").md"` 规范化 ≤60 字，`source_task_id`、`source_conversation_id`、`project_id`、`agent_id` 关联）；
   - 更新 `task_runs(succeeded, duration_ms, summary≤300, conversation_id, artifact_id)`；更新任务 `last_run_at/last_run_status`；
   - 写站内通知（成功，link 到成果/任务，带 `idempotency_key` 防重复）。
3. 失败：写 `task_runs(failed, error_code, error_message 脱敏 ≤300)`、任务 `last_run_status=failed`、站内失败通知；不创建成果；已写入的对话、`tool_calls` 与用量按实际保留（若有）；已执行的只读工具不回滚。
4. 自动重试：仅 `PROVIDER_TIMEOUT`、`PROVIDER_UNAVAILABLE`、`PROVIDER_RATE_LIMITED` 且 `attempt=1` 且本次运行**尚未发起任何工具调用**时，创建一个新的 `task_runs`（`trigger=retry`，`attempt=2`，`idempotency_key=原key + ":retry1"`），`run_after=now+30s`；第二次失败即终态。业务/校验类错误（含 `MODEL_TOOL_UNSUPPORTED`、`TOOL_RATE_LIMITED`、`TOOL_CONFIRM_REQUIRED`）不自动重试；手动重试新建运行并重新校验工具，不继承确认/结果。
5. 超时：单次运行无工具 300s、含工具调用 600s，超时中止上游请求并标记 `failed(PROVIDER_TIMEOUT)`；工具执行本身受 30s/沙箱 60s 限制；Worker 进程崩溃：由恢复扫描把 `running` 超过 10 分钟的记录置失败并允许下一次计划正常执行（同一计划时间不重复成功）；中断时所有待确认/未完成 `tool_calls` 置 `canceled/expired` 且不执行副作用。
6. 手动“立即运行”：`POST /scheduled-tasks/{id}/run`（必带 `Idempotency-Key`）；若同任务存在 `queued/running` 返回 `409 TASK_ALREADY_RUNNING`；否则创建 `manual` 运行并返回 202；同一 `Idempotency-Key` 重放返回同一运行记录。
7. 手动重试：`POST /task-runs/{id}/retry` 仅允许原运行 `failed`；创建新运行（`manual`），不修改原记录；若已有进行中运行返回 409。
8. 删除任务：有进行中运行时返回 `409 TASK_ALREADY_RUNNING` 或先取消并等待；删除任务同时删除其全部运行记录与关联通知（ID 引用置空/删除），已生成对话与成果保留（`source_task_id` 置空）。

### 2.4 并发与幂等测试

- 两个调度器实例同时扫描同一到期任务 → 只产生一条 `task_runs`、一条对话、一个成果、一条通知。
- 同一计划时间队列重复投递 → 唯一索引拦截，第二次直接 ACK。
- 同一任务“立即运行”双击 → 仅一个进行中运行。
- 任务在运行中项目被归档/任务被暂停 → 运行开始前校验失败不执行；若运行已开始，允许完成（不中途丢弃），完成后不再排下一次。

## 3. 文档处理与重建任务

- 创建文档写入 `documents(pending)` + `async_jobs(type=kb_ingest)` + outbox；Worker 加文档级分布式锁（Redis 锁 `doc:{id}:ingest`，TTL 35 分钟并续期；数据库 `generation` 校验）；同一文档同时只能一个处理任务。
- 重试：仅 `EMBEDDING_MODEL_UNAVAILABLE`、`EMBEDDING_FAILED`、`INGEST_TIMEOUT`、`STORAGE_ERROR` 自动重试最多 3 次（退避 5s/30s/2min）；解析类错误（`PARSE_EMPTY_TEXT`、`PARSE_CORRUPTED`）不自动重试。用户点击“重试”重置尝试计数并重新入队。
- 重建索引任务（`kb_reindex`）：KB 级分布式锁；按文档逐个处理（可并发 2），每个文档 generation+1；全部结束（成功或失败）后 `kb.status=ready`；若有失败文档，知识库仍 `ready` 但界面列出失败文档可重试；重建过程中新上传文档排队等待重建结束后处理（或直接按新模型处理，统一为：新上传使用新模型入库，重建任务只处理标记为旧 generation 的文档）。
- 取消：删除文档/知识库设置取消标记并递增 generation，Worker 每次批量写前检查，不一致则丢弃结果；已写临时数据按 generation 清理。

## 4. 数据任务

| 任务 | 机制 | 完成结果 |
|---|---|---|
| 用户数据导出 | 异步任务打包 JSON/CSV/Markdown 到对象存储；必要时含原始文件；单任务 10 min 超时 | `async_jobs.result={download_url, expires_at}`，通知用户；ZIP 24h 后删除；每用户 24h 最多 3 次 |
| 知识库导出 | 单知识库导出 JSON（知识库信息、搜索配置、文档、分段文本；可选原始文件） | 同上，签名链接 10 min |
| 备份导入 | 流式解压校验条目（拒绝 `..`、绝对路径、符号链接、超大解压比 >100:1）、JSON Schema 校验、分批事务写入 staging；失败整体回滚；限流 | 返回导入统计（新增各对象数量、跳过项）；同名追加“（导入）” |
| 清空业务数据 | 取消该用户所有排队任务 → 事务删除业务表 → 清理对象与向量补偿 → 写审计与完成通知 | 页面刷新后为空态 |
| 账号注销 | 冷静期满定时扫描 `pending_deletion` 且 `deletion_due_at<=now()` → 同清空 + 删除设置/记忆/账号（邮箱密文置空、哈希保留） | 完成记录；不可登录 |
| 过期数据清理 | 每日 03:30（Asia/Shanghai）：过期对话（按各用户 `auto_cleanup_days`，仅启用者）、通知（>200 条或 >90 天）、任务运行（>90 天）、导出包（>24h）、失败上传临时文件（>24h）、过期 idempotency 记录、试运行孤立 `tool_calls`（`conversation_id/message_id` 均空，按审计留存期清理） | 每步分批（每批 500）避免长事务，记录清理计数与耗时；Redis 中过期的工具确认（120s）、OAuth state（10min）、MCP 会话（30min）由 TTL 自动失效 |
| 审计留存清理 | 每日按各用户 `audit_retention_days` 分批删除过期 `audit_logs`，写一条系统审计“清理过期操作记录”（不属于个人可删范围） | 保留期内可查 |
| 预算提醒 | 每次计费调用后检查当月累计，达到 80% 且当日未提醒过 → 写站内 `warning` 通知；达到 100% 且硬限制开 → 写 `danger` 通知 | 每日每阈值最多一次 |

### 4.1 对话与试运行审计清理实现（M4-08）

- 自动清理：维护 Worker 每日 03:30（Asia/Shanghai）按每个用户 `user_settings.auto_cleanup_enabled=true` 与 `auto_cleanup_days ∈ {90,180,365}` 扫描 `status <> 'replying'` 且 `updated_at < now() - make_interval(days => auto_cleanup_days)` 的对话；事务内 `FOR UPDATE OF c SKIP LOCKED` 领取，删除对话后由外键级联 `messages`、`message_citations`、`tool_calls`，`artifacts.source_conversation_id` 与 `usage_events.conversation_id` 置空，`notifications.link` 中对应 `conversation_id` 置 JSON `null`，写审计 `conversations_auto_cleaned`（category `助手`，metadata `{deleted_count, retention_days, mode:'auto'}`）。成果与用量账本不删除。
- 手工清理：`GET /v1/settings/cleanup-preview` 只读统计符合当前用户阈值的非生成中对话；`POST /v1/settings/cleanup` 在事务中执行同样清理，写 `conversations_cleaned`（metadata 含 `deleted_count/retention_days/mode:'manual'`）；再次调用返回 `deleted_count=0`。
- 试运行 `tool_calls`：`POST /v1/agents/{id}/trial` 不创建对话/消息，`usage_events.source='agent_trial'` 且 `conversation_id=NULL`；若产生工具调用则 `tool_calls.conversation_id/message_id` 均为空。维护任务按用户 `COALESCE(user_settings.audit_retention_days,180)` 删除超期孤立调用（保留审计）；正式对话调用随对话/消息级联清理。
- 试运行工具/MCP 执行与副作用确认依赖工具执行器（M4-13～M4-18）；接入前绑定 `tool_ids/mcp_ids` 的试运行显式返回 409 `TOOL_RUNTIME_UNAVAILABLE`，不写伪造调用记录。

### 4.2 定时任务工具执行边界（M4-11 接口契约）

- 工具/MCP 执行器接入前，已绑定 `tool_ids/mcp_ids` 的定时任务在调用模型前显式以非重试失败 `TOOL_RUNTIME_UNAVAILABLE` 结束（不发起上游请求、不创建对话/成果、不写伪造 `tool_calls`，写失败通知）；`tool_call_status` 保留 `blocked/canceled/expired` 等枚举，`tool_calls.error_code` 保留 `TOOL_CONFIRM_REQUIRED` 契约。
- 工具执行器与确认链路（M4-16～M4-21）接入后，按第 1 节“后台工具约束”实现只读工具自动执行与副作用工具 `blocked + TOOL_CONFIRM_REQUIRED`，并补充 `FIX-M4-11-01` 复验；本 interim 不冒充 AC-58 已关闭。

## 5. 可靠性与死信

- 每个消费者都做幂等；任务状态迁移用条件更新（`WHERE status='queued'`），避免重复消费者重复执行。
- 重试退避：指数 + 随机抖动（如 5s、30s、2min、10min，按任务类型上限不同）；超过最大次数 → `failed` + 告警指标 + 用户可见错误（知识库文档/导出通知）。
- 毒消息（payload 无法解析、对象不存在）直接 `failed`，不重试，记录 error_code。
- 死信队列/失败任务保留 30 天供运维排查；提供内部重放命令（需审计，不开放用户端）。
- Worker 优雅停机：收到 SIGTERM 停止拉取新任务，最多等待 30s 完成当前短任务，长任务（文档处理）释放锁并标记回 `queued` 重新入队。

## 6. 观测与告警

- 指标：各队列 `queued/running/failed` 数量、任务耗时直方图、重试次数、死信数量、调度延迟（`started_at - scheduled_for`）、定时任务成功率、知识库处理成功率、定时任务中副作用工具 blocked 次数（`tool_blocked_total{reason="scheduled_side_effect"}`）。
- 告警（初始阈值）：调度延迟 P95 > 60s 持续 5 分钟；`scheduled` 队列积压 >100 或最老任务 >5 分钟；文档/重建失败率 15 分钟 >10%；清理任务连续 2 次失败；对象存储/向量补偿失败 >0。
- 日志带 `job_id/task_id/run_id/user_id_hash/attempt`，不打印文档正文与提示词。

## 7. 验收关联

AC-25～AC-28、AC-32、AC-33、AC-36、AC-44、AC-52、AC-58；监控指标见 D22，发布演练见 D24。