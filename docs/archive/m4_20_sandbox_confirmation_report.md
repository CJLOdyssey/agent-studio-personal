# M4-20 沙箱工具接入、确认与超时恢复验收报告

- 日期：2026-12-23
- 范围：`M4-20`（依赖 `M4-19`、`M4-16`）
- 结论：**通过**。沙箱工具只在人工确认 `approve` 后执行一次；未批准、拒绝、TTL 过期、用户停止、连接断开均不会触发 `tool-runner` 实例；超时映射为 `SANDBOX_TIMEOUT` 并恢复工具循环；输出超过预算时按 UTF-8 边界截断并显式告知模型；代码与输出原文不进入数据库摘要、消息快照、SSE 摘要或审计元数据；真实阿里云 ECS gVisor 节点复验后无残留实例与 bundle。

## 1. 关键实现

### 1.1 人工确认与单次执行

- `ToolLoopRuntime.confirmToolCall` 以 `confirmation_status` 判定确认决定：
  - 同一决定的重复确认返回 `200`（含进入 `running` / `succeeded` / `failed` / `blocked` 后的重复 `approve`），且不再触发执行；
  - 不同决定返回 `409 TOOL_CONFIRM_ALREADY_DECIDED`；
  - TTL 到期返回 `409 TOOL_CONFIRM_EXPIRED` 并写 `TOOL_CONFIRM_TIMEOUT`；
  - 已取消调用上的确认返回 `409 TOOL_CONFIRM_ALREADY_DECIDED`。
- `ToolLoopRuntime.markCallStarted` 由无返回值更新改为原子条件领取并返回布尔值：
  - `read_only` 仅允许 `pending -> running`；
  - `side_effect` 仅允许 `approved -> running`；
  - 任何未领取成功的调用在 `chat.service` 中不会进入 `executeCall`，只记录冲突结果并把 `TOOL_CANCELED` 错误回传模型。
- `cancelPendingCalls` 与 `finalizeNonExecution('canceled')` 覆盖 `pending` 与 `approved` 状态，消除“已批准但尚未开始执行时停止/断连”遗留 `approved` 行的窗口。

### 1.2 参数脱敏与审计

- `summarizeToolArguments` / `redactToolArgumentsForStorage` 增加 `maskCode` 选项：
  - 仅对 `source === 'sandbox'` 的调用启用；
  - 顶层 `code` 字符串替换为 `[代码已隐藏，共 N 字节]`，保留 `language` 与参数 SHA-256 哈希；
  - `arguments_summary`（SSE `tool_call_pending`）、`tool_calls.arguments_redacted`、`messages.tool_calls` 摘要与 `tool_calls.stored` 行均不含原始代码；
  - 非沙箱工具保持既有摘要与敏感键掩码行为。
- 审计 `tool.call` 仅记录 `call_id`、`source`、`risk_level`、`status`、`duration_ms`、`error_code`、`arguments_hash`、`result_bytes` 等脱敏元数据；失败/超时审计结果改为 `failed`（此前统一写成 `blocked`）。
- 沙箱结果摘要只含退出码与 stdout/stderr 字节数，不写输出原文。

### 1.3 超时恢复与结果截断

- `executeSandboxTool` 在 `result.timed_out === true` 或客户端超时时抛出 `ToolExecutionError('SANDBOX_TIMEOUT')`；`executeCall` 将调用行写为 `failed + SANDBOX_TIMEOUT`，记录耗时与审计；`chat.service` 把结构化错误传给模型并继续工具循环，消息正常完成，不把整轮对话标失败；后续新一轮调用可重新确认并成功执行。
- `fitSandboxResult` 在结果 JSON 超预算或 runner 输出已达 32 KB 上限时：
  - 在 32 KB 字节预算内按 UTF-8 边界二分裁剪 `stdout`/`stderr`；
  - 在 JSON 中附加 `truncated: true`，并在工具摘要追加“输出已截断”；
  - `ToolCallSummary.truncated` 从摘要派生出 `true`，SSE `tool_call_result` 与持久化 `messages.tool_calls` 均可见截断标记；
  - 模型收到的 `<untrusted_…>` 工具内容为合法 JSON，包含 `exit_code`、`stdout`、`stderr`、`timed_out`、`truncated`。
- 非零退出码继续作为已执行结果返回（`status=succeeded`，带 `exit_code`），不误判为基础设施异常。

### 1.4 一次性实例清理

- `tool-runner` 每次执行使用一次性 OCI bundle（`config.json` 仅写一次），代码经 stdin 传入解释器；超时/结束执行 `runsc kill` 与 `runsc delete -force` 并删除 bundle；`runsc list` 保持为空。
- Worker 对 `side_effect` 沙箱工具保持 `blocked + TOOL_CONFIRM_REQUIRED`，不自动执行，不绕过人工确认。

## 2. 验收证据

### 2.1 定向单元测试

| 测试文件 | 结果 | 覆盖点 |
| --- | --- | --- |
| `apps/api/src/tools/tool_loop_runtime.test.ts` | 3/3 | 沙箱 `code` 完全隐藏并保留 `language`；非沙箱摘要兼容；超存储预算回退到有界摘要 |
| `apps/api/src/tools/tool_runner_sandbox.test.ts` | 10/10 | runner 注入与请求形状、`SANDBOX_TIMEOUT` 映射、32 KB 拒绝、截断 JSON `truncated:true`、摘要“输出已截断”、runner 错误脱敏 |
| `apps/api/src/tools/tool_executor.test.ts` | 16/16 | 工具执行既有回归 |

执行命令：

```bash
pnpm exec vitest run apps/api/src/tools/tool_loop_runtime.test.ts \
  apps/api/src/tools/tool_runner_sandbox.test.ts \
  apps/api/src/tools/tool_executor.test.ts
```

### 2.2 真实依赖集成（PG19 + Redis 8.12 + Vault Transit + 注入沙箱 runner 替身）

`chat_tool_loop.integration.test.ts`：**11/11 通过**（约 4.5 秒），新增 5 个用例与既有 6 个用例共同覆盖：

- 只读工具自动执行、untrusted 边界转义与持久化脱敏；
- HTTP 副作用工具确认、重复确认幂等、冲突 409、拒绝、120 秒 TTL 过期；
- 沙箱工具未批准前 runner 调用为 0；批准后仅调用一次；重复 `approve` 返回 200 且不重复执行；不同决定 409；
- 沙箱 `arguments_summary`、`tool_calls.arguments_redacted`、`messages.tool_calls`、`run_steps`、审计元数据均不含原始代码或输出标记；`result_summary` 不含输出原文；
- 模型收到带 `<untrusted_…>` 边界的真实输出内容，后续流式回答正常完成；
- 沙箱拒绝、TTL 过期、用户停止、连接断开四种路径 runner 调用均保持 0；调用行分别为 `denied`、`expired + TOOL_CONFIRM_TIMEOUT`、`canceled + TOOL_CANCELED`，审计均为 `blocked`；
- 沙箱超时返回 `status=failed + error_code=SANDBOX_TIMEOUT`，模型收到错误并完成回答，消息 `status=complete`，审计 `failed`；随后重新确认可成功运行；
- 输出超长时 SSE `truncated=true`、摘要与持久化消息含“输出已截断”，模型收到 JSON 含 `truncated:true` 且字节数 ≤ 32 KB；
- `ToolLoopRuntime` 原子领取：未批准的 `side_effect` `markCallStarted=false`；批准后 `cancelPendingCalls` 可取消 `approved` 行，随后 `markCallStarted=false`，重复确认 409。

执行命令：

```bash
RUN_INTEGRATION=1 node --env-file=.env.test \
  ./node_modules/vitest/vitest.mjs run apps/api/src/chat/chat_tool_loop.integration.test.ts
```

### 2.3 真实 API → 阿里云 ECS gVisor 联调

`tool_runner.integration.test.ts`（`RUN_INTEGRATION=1 TOOL_RUNNER_E2E=1 TOOL_RUNNER_E2E_FULL=1`，经 mTLS SSH 隧道 `127.0.0.1:19443 -> ECS 127.0.0.1:9443`）：**5/5 通过**（约 64 秒），含：

- `POST /v1/resources/:id/tools/test` 空参数经真实 runner `/health/ready` 校验；
- 真实 Python 3.12 与 Node.js 26.15.1 执行（gVisor `runsc`）；
- 真实 60 秒超时（`sleep(120)`）映射 `SANDBOX_TIMEOUT` 且审计 `result=failed`、`error_code=SANDBOX_TIMEOUT`；
- 跨用户访问沙箱资源 404；
- 审计元数据不含代码与输出标记。

联调结束后在 ECS 核查：

```text
/usr/local/bin/runsc list        -> 无任何实例
/var/lib/agentstudio/tool-runner/bundles -> 无残留目录
systemctl is-active agentstudio-tool-runner -> active
```

### 2.4 静态检查

- `pnpm run typecheck`：全部 workspace 通过；
- `pnpm run format:check`、`pnpm run lint`、`pnpm run build`、`node scripts/check_process_references.mjs`、`git diff --check`：结果见 E02 执行日志与远程 CI。

## 3. 边界与后续联调项

- 本任务验收聚焦后端沙箱工具确认、超时恢复、截断回传与脱敏审计；浏览器端确认卡片/沙箱标签/试运行面板与弹出工具窗口的真实 `run_code` 测试参数输入属于 `M4-21` 前后端全链路联调范围（当前工具配置弹窗的“测试调用”仍发送空参数，API 调试接口与真实 runner 已由集成测试验证）。
- 真实第三方 OAuth、生产 KMS/对象存储、测试域名/HTTPS、法务与发布审批等外部阻塞不变，由 `M5` 人类门禁承接。
- ECS root 密码曾在聊天暴露：需用户轮换密码、禁用密码登录，并将安全组收紧为仅 API 主机访问隧道端口；本仓库不保存密码与私钥。

## 4. 代码与文档变更

- `apps/api/src/tools/tool_loop_runtime.ts`：沙箱代码掩码、确认幂等、原子领取、`approved` 取消、截断标记派生、失败审计结果修正。
- `apps/api/src/chat/chat.service.ts`：`markCallStarted` 领取失败不执行并回传 `TOOL_CANCELED`。
- `apps/api/src/tools/tool_executor.ts`：截断结果 JSON `truncated:true` 与摘要“输出已截断”。
- `apps/api/src/tools/tool_loop_runtime.test.ts`：新增脱敏单元测试。
- `apps/api/src/tools/tool_runner_sandbox.test.ts`：补充截断标记断言。
- `apps/api/src/chat/chat_tool_loop.integration.test.ts`：新增沙箱确认、拒绝/过期/停止/断连、超时恢复、截断与原子领取集成用例。
- `docs/archive/m4_20_sandbox_confirmation_report.md`：本报告。
- `docs/execution_progress.md`：进度账本、技术决策与执行日志更新。