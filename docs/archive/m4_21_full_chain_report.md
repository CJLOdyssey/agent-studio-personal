# M4-21 前后端全链路联调与失败恢复验收报告

> 注（2026-12-29）：文中历史里程碑截图与采集结果已退出视觉基线库（现行基线只保留页面锚层、组件层与 scope 内横切组），正文证据路径已降为文件名，需要时从 git 历史取回。

- 日期：2026-12-23
- 范围：`M4-21`（依赖 `M4-16`、`M4-20`）
- 结论：**通过**。真实浏览器走通「资源创建 → 工具/MCP 真实测试与启用 → 智能体绑定 → 对话/试运行 → 工具事件 SSE → 确认卡片 → 结果/审计 → 定时任务 Worker → 服务重启恢复」；真实依赖集成 14/14、浏览器全链路 E2E 72/72 checks、23 张 1440 宽截图；`FIX-M4-08-01` 与 `FIX-M4-11-01` 均已闭环。

## 1. 本轮实现

### 1.1 试运行真实工具循环与确认

- `apps/web/src/features/agents/use_agent_trial.ts`：
  - 接入 `tool_call_pending` / `tool_call_started` / `tool_call_result` SSE 事件，工具摘要复用对话 `LiveToolCall` 结构并持久化到 `sessionStorage`（含归一化），刷新后不再丢失或半渲染；
  - 新增 `confirmToolCall(callId, decision)`，真实调用 `POST /v1/tool-calls/{id}/confirm`，处理 `submitting` 防抖、同决定幂等、`409 TOOL_CONFIRM_TIMEOUT/EXPIRED` 本地过期态与冲突提示；
  - 停止/失败收尾时把未决 `pending/approved/running` 试运行工具调用标记为 `canceled + TOOL_CANCELED`，不再保留可点击的确认操作。
- `apps/web/src/features/agents/agent_trial_panel.tsx`：
  - 试运行消息接入 `ToolCallCards`，支持工具名/来源/风险徽标/脱敏参数/结果摘要/耗时与「允许一次/拒绝」；实时试运行透传 `onConfirm`；
  - 上游失败展示可读错误与「重试」按钮，重试发送同一输入并追加新一条交换记录；历史/已停止交换不提供确认按钮。
- `apps/web/src/features/chat/message_item.tsx`：确认操作仅在提供 `onConfirm` 时渲染，避免历史或已中断消息残留可操作按钮。

### 1.2 智能体绑定 UI 与工具弹窗沙箱测试参数

- `apps/web/src/features/agents/agents_utils.ts`、`agent_detail_page.tsx`：
  - 智能体详情新增「技能绑定」「工具与 MCP 绑定」卡片，真实加载资源库并回填 `skill_ids/tool_ids/mcp_ids`，上限 20/20/10；仅 `enabled` 工具可用；MCP 必须已连接且存在**已启用工具**才可勾选，未启用任何工具时给出明确原因；模型不支持工具时展示校验错误并走既有自动保存 PATCH；
  - 同步更新 `apps/web/src/api/endpoints.ts`：`ResourceQuery` 直接派生自 OpenAPI `GET /resources` 契约（含 `tool/mcp`）。
- `apps/web/src/features/resources/tool_editor_modal.tsx`：工具编辑弹窗新增沙箱测试参数区（语言 `python3.12`/`node26` + 测试代码），测试调用不再发送空 `{}`；空代码前置提示。

### 1.3 测试与联调脚本

- `apps/api/src/chat/chat_tool_loop.integration.test.ts`：新增 3 个试运行真实依赖用例（只读工具 SSE/用量来源/记录隔离；副作用批准一次与重复/冲突确认；拒绝/超时/断连不执行且无 pending 残留与审计 `blocked`），全文件 14/14。
- `apps/web/src/features/agents/agents_pages.test.tsx`：补充智能体绑定技能/工具/MCP 的 UI 回填与 PATCH 用例；`tool_call_cards.test.tsx` 新增历史/已停止消息不渲染确认按钮断言。
- `scripts/tools_mcp_browser_e2e.mjs`：在原 M4-18 资源/对话链路基础上扩展为 M4-21 全链路（72 checks、23 截图）：
  - 真实 MCP 工具默认关闭，通过编辑弹窗勾选 `echo` 并保存启用；
  - 智能体详情 UI 绑定沙箱工具 + MCP 并等待 PATCH 落库；
  - 试运行覆盖：只读 SSE 摘要、记录隔离、确认待定/拒绝/批准一次/重复确认幂等 200/冲突 409、停止、刷新断连、TTL 过期 409 恢复、MCP `tools/call` 真实调用、上游失败与重试恢复、无孤立 `pending/approved/running` 行；
  - 定时任务通过「立即运行」排队后由真实 Worker 执行：只读工具自动执行并在「查看对话」还原；副作用工具 `blocked + TOOL_CONFIRM_REQUIRED` 零外部写入、对话可读；
  - 关闭并重建 API 服务实例后重新加载对话，持久化消息与阻断工具卡片/错误仍正确还原，无确认按钮。

## 2. 验收证据

### 2.1 真实依赖后端集成

执行命令：

```bash
RUN_INTEGRATION=1 node --env-file=.env.test \
  ./node_modules/vitest/vitest.mjs run apps/api/src/chat/chat_tool_loop.integration.test.ts
```

结果：**14/14 通过**（真实 PG19 + Redis + Vault + 本地真实 HTTP 边界）。覆盖试运行只读自动执行、副作用确认/拒绝/超时/停止/断连、MCP/工具参数校验、untrusted 边界、配额/断路器与审计摘要脱敏。

### 2.2 前端定向测试

```bash
pnpm exec vitest run apps/web/src/features/agents/agents_pages.test.tsx \
  apps/web/src/features/chat/tool_call_cards.test.tsx
```

结果：**2 文件 16/16 通过**。

### 2.3 浏览器全链路 E2E

执行命令（本地 API 127.0.0.1:18082、Web preview 127.0.0.1:14173、真实 PG/Redis/Vault/MinIO、真实 ECS gVisor 沙箱经 mTLS 隧道）：

```bash
TOOLS_MCP_E2E_OUT="/tmp/agentstudio_visual/full_chain_e2e" \
  node --env-file=.env.test scripts/tools_mcp_browser_e2e.mjs
```

结果：**72/72 checks 通过**，23 张 1440×900 截图与 `results.json`（`ok:true`；历史归档，已退出基线库），0 页面错误、0 非预期 console 错误、0 意外弹窗。关键证据：

- 沙箱工具编辑弹窗真实测试调用：HTTP 200，`exit_code=0`，摘要“代码执行完成（退出码 0；标准输出 16 字节；标准错误 0 字节）”，UI 显示“测试结果：通过”；
- 智能体绑定 UI 保存后 DB `tools=2, mcp=1`；
- 试运行：只读 `succeeded` 且 `conversation_id/message_id=NULL`；拒绝/停止/断连/超时分别落 `denied/canceled/expired` 且外部写入为 0；批准写入仅 1 次、重复确认 200、冲突 409；MCP echo 确认后真实 `tools/call` 仅 1 次；上游失败展示错误并可重试恢复；最终无任何 `pending/approved/running` 工具调用；
- 定时任务：只读工具 `succeeded` 并在对话页展示“执行成功”；副作用写工具 `blocked` + `TOOL_CONFIRM_REQUIRED`，外部写入 0 次，运行成功且对话展示阻断原因，不声称已执行；
- API 服务重建后对话页重新加载：`SCHED_WRITE` 对话、`write_item` 已阻断卡片与 `TOOL_CONFIRM_REQUIRED` 正确还原且无「允许一次」按钮。

### 2.4 FIX 闭环复验

- **FIX-M4-08-01（试运行工具/MCP 真实调用与确认）**：已闭环。试运行真实加载绑定工具/MCP 目录、SSE 输出工具生命周期、副作用确认卡片/幂等/冲突/超时/停止/断连全部通过浏览器实测；旧 `TOOL_RUNTIME_UNAVAILABLE` interim 口径已从代码与现行契约文档移除。
- **FIX-M4-11-01（定时任务工具只读/副作用语义）**：已闭环。Worker 真实只读自动执行、副作用 `blocked + TOOL_CONFIRM_REQUIRED`、零写入、对话展示与重启恢复全部通过浏览器实测；现行 `api_contract.md` / `business_rules.md` / `data_dictionary.md` / `scheduled_jobs_async_spec.md` 已同步为最终行为。

### 2.5 静态检查

- `pnpm run format:check`、`pnpm run lint`（0 error）、`pnpm run typecheck`（api/web/worker）、`pnpm run api:types:check`、`node scripts/check_process_references.mjs`、`git diff --check` 全部通过；
- `pnpm --filter @agentstudio/web build` 通过（E2E 使用该产物）；
- 本轮最终提交与远程 CI 结果见 `docs/execution_progress.md` 执行日志。

## 3. E2E 过程中发现并修复的问题

| 问题 | 根因 | 修复 |
| --- | --- | --- |
| 试运行 MCP echo 调用直接完成、不出现确认卡片 | 新发现 MCP 工具默认 `enabled=false` 符合 AC-56，但 E2E 未显式启用；同时智能体绑定 UI 只判断 `tools.length>0`，允许选择没有任何已启用工具的 MCP | E2E 通过编辑弹窗重新打开（刷新后需重读资源）勾选 `echo` 并保存；智能体详情改为仅当存在已启用工具才可绑定并提示原因 |
| 停止试运行后页面仍保留可点击的「允许一次」导致下一轮断连用例误命中旧按钮并遗留 pending 调用 | 停止 abort 后试运行 hook 未把未决工具标记为终态；`ToolCallCards` 对无 `onConfirm` 的历史卡片仍渲染按钮 | hook 收尾将未决调用置 `canceled + TOOL_CANCELED`；确认操作仅在提供 `onConfirm` 时渲染；补齐单测与 E2E 无孤立调用断言 |
| 定时任务副作用用例查到旧的试运行 canceled 行 | E2E 上游桩未把 `SCHED_WRITE` 映射为写工具调用 | 补齐测试桩 `SCHED_WRITE` 分支并重跑，真实 Worker 断言通过 |

## 4. V-01 视觉证据与差异清单

截图目录（历史归档，已退出基线库）：23 张，1440×900 亮色：

- 资源与 MCP：`resources_tools_created`、`resources_openapi_edit`、`resources_mcp_connected`、`resources_mcp_oauth_authorized`、`resources_tool_limit_error`、`resources_tool_breaker`；
- 沙箱与智能体绑定：`resources_sandbox_test_call`、`agent_bindings`；
- 对话确认：`chat_tool_confirm_pending`、`chat_tool_denied`、`chat_tool_approved`；
- 试运行：`trial_readonly_done`、`trial_confirm_pending`、`trial_denied`、`trial_approved`、`trial_stopped`、`trial_timeout`、`trial_mcp_done`、`trial_failure_retry`；
- 定时任务与重启恢复：`scheduled_read_history`、`scheduled_read_conversation`、`scheduled_blocked_conversation`、`api_restart_recovered_conversation`。

对照高保真原型与既有资源/对话基线，差异清单：

- **复用既有样式**：试运行确认卡片复用对话 `ToolCallCards` 的 `.toolCard/.toolConfirmBox` 令牌与布局；智能体绑定卡片复用既有知识库绑定卡片 `.kbBlock/.kbList`；沙箱测试参数区复用工具弹窗 `.field/.input`。未新增页面级视觉改版。
- **预期功能差异**：① 智能体详情新增「技能绑定」「工具与 MCP 绑定」卡片，属于 D13/AC-42 绑定闭环，原型以 AI 配置侧重呈现；② 工具编辑弹窗新增沙箱测试代码输入区，用于真实 `run_code` 测试调用，原型仅展示 JSON 参数区；③ 试运行面板展示完整工具确认卡片与失败重试按钮，为 AC-41/AC-55 要求的真实工具交互，原型试运行为本地模拟。
- **说明**：本轮完成交互 E2E 截图采集与基线归档，未重新计算整站像素 diff；新增绑定卡片、试运行确认卡片的正式像素基线与全量 V-01 回归纳入 M5-02，本任务未发现布局溢出、截断或空白/半渲染状态。

## 5. 边界与后续

- 真实第三方 OAuth、生产 KMS/托管对象存储、测试域名/HTTPS、法务/备案/供应商合同/go-no-go、D14 人工抽检、真实 Tavily 公网 Key 等外部阻塞不变，不阻塞 M4 代码任务。
- 本轮未新增人类阻塞；ECS 安全卫生动作仍需用户执行：轮换曾在聊天暴露的 root 密码、禁用密码登录、收紧安全组（SSH 仅运维来源、9443 不暴露公网，后续改同地域私网/隧道）。
- 下一可领取任务：`M4-22` 工具/MCP/沙箱安全验收与缺陷清零（依赖 M4-16、M4-20 均已满足）。

## 6. 代码与文档变更

- `apps/web/src/features/agents/{use_agent_trial.ts,agent_trial_panel.tsx,agent_trial_panel.module.css,agents_utils.ts,agent_detail_page.tsx}`：试运行工具生命周期/确认/重试、智能体绑定 UI；
- `apps/web/src/features/resources/tool_editor_modal.tsx`、`apps/web/src/features/chat/message_item.tsx`、`apps/web/src/api/endpoints.ts`、`apps/web/src/api/api_types.ts`；
- `apps/web/src/features/agents/agents_pages.test.tsx`、`apps/web/src/features/chat/tool_call_cards.test.tsx`、`apps/api/src/chat/chat_tool_loop.integration.test.ts`；
- `scripts/tools_mcp_browser_e2e.mjs`（默认写到 `/tmp/agentstudio_visual/tools_mcp_e2e`）与当时归档的 23 张全链路截图；
- `docs/api_contract.md`、`docs/business_rules.md`、`docs/data_dictionary.md`、`docs/scheduled_jobs_async_spec.md`、`docs/archive/m4_11_integration_test_report.md` 同步最终工具语义；
- `docs/archive/m4_21_full_chain_report.md`：本报告；`docs/execution_progress.md`：进度与执行日志更新。
