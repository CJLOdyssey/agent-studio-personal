# M4-16 实施与验收报告：工具调用循环、人工确认、配额、审计与 UI

- 日期：2026-12-23
- 分支：`develop`
- 范围：模型工具循环、只读自动执行、副作用工具人工确认、脱敏摘要持久化、配额/并发/MCP 限流、定时任务工具执行与副作用阻断、断路器与审计、前端确认卡片和资源测试按钮接线。
- 关联验收：AC-55、AC-58、AC-42 子集。

## 1. 结论

M4-16 的代码、迁移、定向测试、真实依赖集成、静态检查与组件测试已完成。本轮在真实 PG19/Redis 8/Vault 与本地真实 HTTP 上游/工具端点下验证了只读自动执行、写工具确认/幂等/冲突、拒绝不执行、配额 429 + `Retry-After`、摘要持久化、定时任务只读执行与 MCP 副作用 `blocked + TOOL_CONFIRM_REQUIRED`。

**真实浏览器 E2E 与 V-01 截图差异清单**：确认卡片与测试按钮的浏览器逐页 E2E、多视口截图和视觉差异登记按任务拆分由 **M4-18（工具/MCP 浏览器 E2E 与越权）** 与 **M5-02（逐页视觉对照）** 执行；本轮提供组件级交互测试与真实 API SSE 集成证据，不将未执行的浏览器截图记为已完成。

## 2. 实现清单

### 2.1 数据与配置
- 新增迁移 `apps/api/migrations/0020_message_tool_calls.sql`：`messages.tool_calls jsonb NOT NULL DEFAULT '[]'`，CHECK 数组约束；已在本地业务库实际应用（20 个迁移全部生效）。
- `packages/platform/src/config.ts`、`.env.example`：新增 `TOOL_CONFIRM_TTL_SECONDS`（30–600，默认 120）、`TOOL_CALLS_PER_HOUR`（1–10000，默认 120）、`TOOL_MAX_CONCURRENCY`（1–10，默认 2）。

### 2.2 模型适配与工具运行时
- `apps/api/src/models/provider_adapter.ts`：支持流式/非流式 `tools`、`tool_choice: 'auto'`、`tool_call_delta` 分片聚合与 `role: 'tool'` 消息。
- `apps/api/src/tools/tool_quota.ts`：Redis Lua 原子滑动窗口小时配额、单用户并发槽（默认 2，70 秒 TTL 防泄漏）、单 MCP 60 次/分钟；超限抛出 `429 TOOL_RATE_LIMITED` 并带 `retryAfter`；`AllExceptionsFilter` 返回 `Retry-After`。
- `apps/api/src/tools/tool_loop_runtime.ts`：工具目录（最多 20 个工具/10 个 MCP、唯一 ASCII 函数名）、真实工具执行（HTTP/OpenAPI/custom/MCP）、确认状态机（`pending/approved/denied/expired/canceled`，Redis 确认键 + 75ms 轮询 + 恢复/冲突处理）、断路器 `503 TOOL_EXECUTION_DISABLED`、参数脱敏摘要（单值 ≤500、对象 ≤2048）与 `action:'tool.call'` 审计。修复 `ExposedTool` 丢失 `method/path` 导致真实 HTTP 工具全部 `TOOL_FAILED` 的缺陷。
- `apps/api/src/tools/tool_debug_service.ts`：调试工具接入配额与审计；修复配额拒绝后外层 catch 重复写 `failed` 审计的问题（保持一条 `blocked` 审计）。`resources_service.ts` 从运行期 Redis 注入配额。
- `apps/api/src/mcp/mcp_client.ts`：真实 `callMcpTool`（官方 SDK Streamable HTTP/SSE Client，结构化内容拼接、`isError` 映射、耗时统计）。

### 2.3 对话工具循环与确认 API
- `apps/api/src/chat/chat.service.ts`/`chat.controller.ts`/`chat_validation.ts`/`main.ts`：
  - 最多 8 轮模型调用、每轮最多 4 个串行 `tool_calls`；连续 3 次同工具失败终止；第 9 轮拒绝并返回明确错误。
  - 只读工具自动执行；HTTP 写方法/代码执行/任意 MCP 工具显示确认卡片；未确认不触发外部请求；批准只执行一次；拒绝/过期/停止/断连不执行；重复相同决定 200，冲突 `409 TOOL_CONFIRM_ALREADY_DECIDED`，过期 `409 TOOL_CONFIRM_EXPIRED`。
  - SSE 事件 `tool_call_pending/started/result` 与 `run_step(tool_call)`；工具结果以随机 nonce `<untrusted_xxxx>` 包裹回模型。
  - 最终 assistant 消息持久化 `messages.tool_calls` 与 `run_steps`；摘要不含敏感参数与原始大结果。
  - 新增 `POST /v1/tool-calls/:call_id/confirm`。
  - 修复确认更新 SQL 复用同一参数导致 `tool_call_status` 无法转换为 `tool_confirmation_status` 的 500；修复对话仅传 `agent_id` 时未回退使用 `agent.model_id`，导致绑定工具智能体可能误用默认不支持工具的模型。
- 精简接口 `PreparedStream.toolCatalog`，复用工具目录并在模型不支持工具时返回 `MODEL_TOOL_UNSUPPORTED`。

### 2.4 定时任务 Worker
- `apps/worker/src/scheduled_tasks_executor.ts`：
  - 装配绑定的工具/MCP；非流式模型调用支持 `tools` 与 `tool_calls`；最多 8 轮、每轮 4 个串行工具调用。
  - 只读工具真实自动执行并以 `<untrusted_xxxx>` 包裹结果；副作用工具一律不执行，写 `tool_calls.status='blocked'`、`error_code='TOOL_CONFIRM_REQUIRED'`，工具结果提示“不得声称已执行”。
  - 写 `tool_calls`、`audit_logs(action='tool.call')`、assistant 消息 `tool_calls`/`run_steps`；修复只读调用确认状态应为 `not_required`，修复成功持久化遗漏 `tool_calls/run_steps`。
  - 新增 `apps/worker/src/worker_tool_quota.ts` 并接入 `scheduled_worker.ts` 共享 Redis：定时任务工具调用计入同一每小时配额与单用户并发（键空间与脚本和 API 一致）；超限时该次调用记录 `blocked/TOOL_RATE_LIMITED` 且不执行。
  - 边界：Worker 出站仅允许 HTTPS 并阻止私网字面量；DNS 解析与重定向逐跳校验需在 M4-22 安全验收前补强。Worker “不得声称已执行”依赖工具结果与系统提示约束，未对最终回答文本做二次语义校验。

### 2.5 前端
- `apps/web/src/api/endpoints.ts`、`use_chat_stream.ts`、`message_item.tsx`、`chat_page.tsx`、`chat_format.ts`、`chat_page.module.css`：工具事件处理、待确认卡片（工具名、来源、风险、脱敏参数、120 秒倒计时、允许一次/拒绝）、`409` 冲突与过期状态处理、重载还原已持久化工具摘要。
- `tool_editor_modal.tsx`/`mcp_editor_modal.tsx`：测试连接、测试调用、刷新工具、OAuth 授权入口调用真实 API，不伪造成功状态。

## 3. 缺陷修复记录

| 编号 | 现象 | 根因 | 修复 |
|---|---|---|---|
| D-16-01 | 真实 HTTP 工具调用全部 `TOOL_FAILED` | 工具目录 `ExposedTool` 未保留 `method/path`，`toDefinition` 写死 null | 保留并使用定义中的 `method/path` |
| D-16-02 | 确认接口 500 | 同一 SQL 参数被两次 cast 为不同枚举类型 | 使用独立占位符 `$3/$4` |
| D-16-03 | 调试工具配额 429 后审计出现重复且最新为 `failed` | 配额分支写 `blocked` 后外层 catch 再写 `failed` | 增加 `quotaRejected` 标记跳过重复审计 |
| D-16-04 | 写工具确认测试误用只读模型 | 请求只传 `agent_id` 时模型解析忽略 `agent.model_id` | 模型解析顺序：显式 `model_id` → 智能体绑定模型 → 会话模型 → 默认模型 |
| D-16-05 | Worker 定时只读调用确认状态错误 | 误写 `approved` | 改为 `not_required` |
| D-16-06 | Worker 成功消息缺工具摘要 | 未持久化 `tool_calls`/`run_steps` | 成功持久化同时写入 |

## 4. 验收证据

### 4.1 真实依赖集成测试（本地 PG19/Redis 8/Vault，本地真实 HTTP 上游与工具端点）
- `apps/api/src/chat/chat_tool_loop.integration.test.ts`：**4/4 通过**
  1. 只读工具自动执行：真实 GET 工具端点收到请求；SSE 含 `tool_call_pending/started/result` 与 `run_step`；工具输出以 `<untrusted_...>` 回传上游；`messages.tool_calls`、`run_steps`、`audit_logs(tool.call)` 持久化；Worker 集成用例另行断言含 `token` 的敏感参数写库脱敏为 `***`。
  2. 写工具确认：未批准前工具端点请求数为 0；`approve` 后仅执行 1 次；重复 `approve` 返回 200；再 `deny` 返回 `409 TOOL_CONFIRM_ALREADY_DECIDED`；最终消息与 `tool_calls` 表一致。
  3. 拒绝：`deny` 后工具端点请求数不变，`tool_calls.status='denied'`、`confirmation_status='denied'`、`result_summary='用户拒绝执行'`。
  4. 配额：调试调用耗尽 120 次/小时后返回 `429 TOOL_RATE_LIMITED` 与 `Retry-After`，审计仅保留 `blocked` 一条且无重复 `failed`。
- `apps/worker/src/m4_07_scheduled_tasks.integration.test.ts`：**10/10 通过**（含新增定时任务工具场景：只读工具真实执行、MCP 副作用 `blocked/TOOL_CONFIRM_REQUIRED`、参数 token 脱敏、`audit_logs` success/blocked、assistant `messages.tool_calls` 两条）。
- 回归：`apps/api/src/chat/m4_08_agent_trial_notifications_cleanup.integration.test.ts` 5/5、`apps/api/src/agents/m4_01_agents.integration.test.ts` 3/3，合计 **18/18 通过**（含新集成测试）。

### 4.2 前端组件交互测试
- `apps/web/src/features/chat/tool_call_cards.test.tsx` **2/2**：确认卡片展示工具名/来源/风险/脱敏参数与倒计时；批准/拒绝回调携带 `(callId, decision)`；本地过期隐藏按钮并显示“确认已超时，工具调用不会执行”；已完成卡片展示结果摘要与耗时且无操作按钮。
- `apps/web/src/features/resources/tool_mcp_actions.test.tsx` **2/2**：工具弹窗“测试连接/测试调用”调用真实 `resourcesApi.test/testTool` 并展示结果；MCP 弹窗“测试连接/刷新工具/OAuth 授权”调用真实 `resourcesApi.test/refreshMcpTools/startMcpOAuth` 并展示结果。

### 4.3 静态检查与构建
- Prettier `format:check`：通过。
- `pnpm run lint`：各包 0 error（既有 warning 10 条：web 1、api 6、worker 3）。
- TypeScript：`@agentstudio/contracts`、`@agentstudio/platform`、`@agentstudio/api`、`@agentstudio/worker`、`@agentstudio/web` 逐个 typecheck 通过（根 `pnpm run typecheck` 并行时 web 进程被 SIGTERM，已逐个补跑通过）。
- `pnpm --filter @agentstudio/api build`、`@agentstudio/worker build`、`@agentstudio/web build`：通过。
- `pnpm --filter @agentstudio/api run migrate`：`0020_message_tool_calls.sql` 已应用，无待执行迁移。
- `node scripts/check_process_references.mjs`：241 个运行时文件通过；`git diff --check` 无空白问题。
- 新集成测试已加入根 `package.json` `test:integration:m4` 与 `.github/workflows/ci.yml` 的 M4 集成步骤，推送后由远程 CI 全量执行。

## 5. 未完成边界与后续

- 真实浏览器 E2E（确认卡片/测试按钮/超时/断连/停止、工具与 MCP 全链路、越权）及 V-01 多视口截图差异清单：按下述任务拆分归 **M4-18** 与 **M5-02**；本轮不声称已完成。
- 确认 120 秒真实等待超时、断连/点击停止取消、单用户并发第 3 个 429、单 MCP 60 次/分钟：代码路径已实现，本轮未被独立集成用例覆盖，纳入 **M4-17 契约与安全测试 / M4-18 浏览器 E2E** 补充。
- 代码沙箱执行依赖 M4-19 的 gVisor/Firecracker 节点池，仍为外部阻塞；当前返回 `SANDBOX_FAILED`，不伪造成功。
- `FIX-M4-08-01`（试运行绑定工具/MCP 的真实调用与确认）与 `FIX-M4-11-01`（定时任务只读/副作用）本轮已完成后端工具循环与 Worker 场景验证；试运行面板接入工具循环仍待 M4-21 复验闭环。
- 外部阻塞不变：测试域名/HTTPS、M4-19 起沙箱节点池、M5 生产 KMS/托管对象存储/法务/备案/渗透/供应商合同/go-no-go、真实第三方 OAuth、D14 人工盲评、M3-04 产品确认。
