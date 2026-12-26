# M4-11 调度/成果/导入导出集成测试与缺陷清单

- 执行时间：2026-12-23
- 范围：`M4-11`（依赖 `M4-07`～`M4-10`），覆盖 AC-20、AC-25～AC-30、AC-41、AC-47～AC-49 中可由真实依赖验证的后端与 Worker 行为。
- 环境：本机真实 PostgreSQL 19 + pgvector、Redis、MinIO、Vault；Worker/API 集成测试通过 `.env.test` 连接真实依赖，Provider HTTP 边界使用本地真实 HTTP 契约服务，无 mock 业务实现、无预置种子或假成功状态。

## 1. 结论

M4-11 的调度/成果/导入导出专项集成测试已补齐并通过定向验证，发现并修复 3 个真实缺陷；另有 2 项边界按诚实口径登记为未关闭项（不冒充已通过）：

1. 修复定时任务 `running` 超时无恢复扫描：超过 10 分钟的运行现在由 sweep 置 `failed(PROVIDER_TIMEOUT)`，中止并过期其 `tool_calls`、写失败通知，并允许下一次计划正常领取。
2. 修复调度领取唯一索引冲突：`ON CONFLICT (task_id, idempotency_key)` 无法覆盖 `task_runs_task_active_uidx`，并发领取或已有活跃运行时会令整个 claim 事务回滚；改为 `ON CONFLICT DO NOTHING` 并先恢复 stale running。
3. 修复已绑定工具/MCP 的定时任务静默忽略工具直接调用模型：工具运行时接入前显式失败为 `TOOL_RUNTIME_UNAVAILABLE`（不重试、不请求上游、不写伪造 `tool_calls`），并登记 `FIX-M4-11-01` 由工具/MCP 执行与确认链路接入后替换为 AC-58 的 `blocked + TOOL_CONFIRM_REQUIRED` 语义。

## 2. 测试结果

| 测试文件                                                         | 结果     | 覆盖点                                                                                                                                                                                                                                                                                    |
| ---------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/worker/src/m4_07_scheduled_tasks.integration.test.ts`      | 10/10    | 调度领取/outbox 去重、queued 恢复与 90 天清理、端到端模型/知识库/成果/通知/用量、首次 30s 自动重试与手动重试、不可重试鉴权失败、暂停/归档取消、stale running 10 分钟恢复与中断工具调用处理、并发领取唯一活跃运行与重复投递只执行一次、绑定工具/MCP 显式阻断与 `tool_call_status` 契约枚举 |
| `apps/api/src/artifacts/m4_09_artifacts.integration.test.ts`     | 5/5      | 名称/正文校验与版本创建、乐观锁与 20 版本裁剪/恢复补存、满 20 版本恢复后裁剪最旧版本与已裁剪版本恢复 404、列表搜索游标与越权隔离、下载隐式 AI 标识、删除级联与来源保留                                                                                                                    |
| `apps/api/src/data_rights/m4_10_data_rights.integration.test.ts` | 4/4      | 完整导出不含密钥与导入新 ID/安全归一化、真实 `purpose=backup` multipart 上传/错误后缀/非 ZIP 魔数/恶意 `<script>` 归档/越权导入 404/失败整批回滚、审计留存列表与 CSV 清理、确认词+邮箱验证码清空与保留范围/对象清理入队                                                                   |
| `apps/api/src/data_rights/data_rights_integration.test.ts`       | 定向 1/1 | 审计列表筛选/游标、只读 API 无修改入口、CSV 一致导出、应用角色 `UPDATE/DELETE/TRUNCATE audit_logs` 被拒（不可篡改）                                                                                                                                                                       |
| `apps/worker/src/backup_archive.test.ts`                         | 8/8      | 归档限制/危险字段/大小与数量上限解析；锁定生产常量 `200 MB / 单文件 50 MB / 2000 文件 / 压缩比 100 / 1 MB 阈值`                                                                                                                                                                           |

### 2.1 本次新增或扩展的关键断言

- **队列租约与恢复**：构造 `running` 超过 10 分钟的 `task_runs` 与 `pending/running` 的 `tool_calls`，sweep 后验证运行失败码、耗时、工具调用 `expired/canceled`、`tool_confirmation_status=expired`、失败通知、下一次到期任务生成新 `queued` 运行且 `next_run_at` 前进。
- **并发与幂等**：`Promise.all` 并发领取同一到期计划只产生 1 条 `task_runs` 与 1 条 outbox；已有活跃 `queued` 时重复到期不报错且仍只有 1 个活跃运行；同一运行并发执行两次仅一次 processed、provider 调用 1 次、对话/成果/通知各 1 条。
- **成果版本边界**：满 20 版本后恢复 `revision=2` 生成 `revision=22`、`version_count=20`、首项 `{revision:22, source:'restore'}`、末项 `revision=3`；恢复已裁剪的 `revision=1` 返回 404。
- **导入安全**：上传含 `<script>alert(1)</script>` 记忆的 ZIP 上传成功（201，`purpose=backup`、`status=ready`、约 24 小时过期），他人导入该文件 404；本人创建并处理导入任务后失败为 `IMPORT_DANGEROUS_CONTENT`，项目/记忆计数不变且无“（导入）”项目，验证危险内容不产生部分写入。
- **审计不可篡改**：应用角色对 `audit_logs` 的 `UPDATE`、`DELETE`、`TRUNCATE` 均被数据库拒绝，API 层不存在 PATCH/DELETE 审计入口。
- **工具/MCP 定时任务接口契约**：`tool_call_status` 包含 `blocked/canceled/expired`，`tool_calls` 具备 `error_code` 等字段；在工具执行器接入前，绑定 `tool_ids/mcp_ids` 的定时任务以非重试 `TOOL_RUNTIME_UNAVAILABLE` 失败，provider 调用 0 次、对话/成果 0 条、失败通知 1 条。

## 3. 静态与构建验证

- `format:check`、`lint`（0 error，3 条既有 warning）、`typecheck`（5/5）、`api:types:check`、`tokens:check`、`check:process-references`（225 个运行时源文件/脚本）、`check:conventions`、`git diff --check` 全部通过。
- `pnpm --filter @agentstudio/worker run build` 通过，`apps/worker/dist` 含最新 scheduler/executor 与 `buildExportArchive` 供 API 集成测试调用。

## 4. 缺陷清单

| 编号          | 级别             | 状态                          | 缺陷/风险                                                                                                                                                                                                  | 处理与证据                                                                                                                                                            |
| ------------- | ---------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-11-01       | P1               | 已修复                        | Worker 崩溃或超时后 `running` 记录永久占用任务唯一活跃槽，后续计划无法正常执行，中断的 `tool_calls` 悬空                                                                                                   | `scheduled_tasks_scheduler.ts` 新增 `recoverStaleRunningTaskRuns` 并置于 sweep 首位；新增 Worker 集成用例覆盖恢复、工具调用终态、通知与下一次计划                     |
| D-11-02       | P1               | 已修复                        | `claimDueSchedules` 使用 `ON CONFLICT (task_id, idempotency_key)`，无法吸收 `task_runs_task_active_uidx` 冲突，并发或活跃运行存在时整批领取事务回滚                                                        | 插入改为 `ON CONFLICT DO NOTHING`，先恢复 stale 再领取；并发领取/重复到期/重复投递用例通过                                                                            |
| D-11-03       | P1               | 已修复                        | 已绑定工具/MCP 的定时任务加载上下文时未校验绑定，静默忽略工具直接调用模型，存在“看似执行工具但未执行”的假成功风险                                                                                          | `scheduled_tasks_executor.ts` 在模型解析前检查 `tool_ids/mcp_ids`，显式抛出非重试 `ScheduledTaskExecutionError('TOOL_RUNTIME_UNAVAILABLE')`；新增无 provider 调用断言 |
| D-11-04       | P2               | 已覆盖                        | 满 20 版本时恢复旧版本与已裁剪版本恢复缺少显式回归                                                                                                                                                         | 扩展 `m4_09` 集成用例，断言新 revision、列表首尾、裁剪与 404                                                                                                          |
| D-11-05       | P2               | 已覆盖                        | 真实备份上传链路的错误后缀/魔数/恶意归档/越权/原子回滚缺少端到端回归                                                                                                                                       | 扩展 `m4_10` 集成用例并新增生产归档上限常量断言                                                                                                                       |
| D-11-06       | P2               | 已覆盖                        | `TRUNCATE audit_logs` 未被显式纳入不可篡改断言                                                                                                                                                             | 扩展 `data_rights_integration.test.ts`，应用角色被拒                                                                                                                  |
| M4-11-OPEN-01 | P1（契约待接入） | 已关闭（`FIX-M4-11-01`，M4-21 复验） | AC-58 要求的“定时任务副作用工具一律 blocked（`tool_calls.status=blocked`、`error_code=TOOL_CONFIRM_REQUIRED`）、只读工具自动执行”依赖真实工具/MCP 执行器与确认链路 | M4-16 已完成 Worker 只读执行/副作用阻断；M4-21 真实浏览器+Worker 联调复验只读 `succeeded`、副作用 `blocked + TOOL_CONFIRM_REQUIRED` 且零外部写入，服务重启后卡片与错误可还原；见 `docs/archive/m4_21_full_chain_report.md` |
| M4-11-OPEN-02 | P2（产品口径）   | 未关闭                        | 清空保留 `providers/models`、KB 导入缺同名 embedding 模型跳过告警、工具/MCP 导入先 disabled 等 M4-10 口径差异仍需产品确认                                                                                  | 已写入业务规则/数据字典/接口契约与 `docs/archive/settings_audit_ui_report.md`，本任务不改变既有口径                                                                           |

## 5. 环境与复现说明

- 本地 VM 重启后从数据目录恢复 PostgreSQL、MinIO、Vault；本地 Redis 6 提取包默认缺少 Lua `cjson`，启动时通过 `LUA_PATH/LUA_CPATH` 指向同目录 `lua/5.1` 与 `liblua5.1-cjson` 后，登录验证码 Lua 脚本恢复可用；这是本地环境配置问题，不是产品缺陷，远程 CI 使用独立服务环境。
- 定向命令（项目根，设置 `PATH=/opt/nodejs/24/bin:$PATH`）：
  - `RUN_INTEGRATION=1 node --env-file=.env.test ./node_modules/vitest/vitest.mjs run apps/worker/src/m4_07_scheduled_tasks.integration.test.ts`
  - `RUN_INTEGRATION=1 node --env-file=.env.test ./node_modules/vitest/vitest.mjs run apps/api/src/artifacts/m4_09_artifacts.integration.test.ts apps/api/src/data_rights/m4_10_data_rights.integration.test.ts`
  - `RUN_INTEGRATION=1 node --env-file=.env.test ./node_modules/vitest/vitest.mjs run apps/api/src/data_rights/data_rights_integration.test.ts -t "lists audit logs with filters"`
  - `node ./node_modules/vitest/vitest.mjs run apps/worker/src/backup_archive.test.ts`
- 本轮未改动 UI，无需新增 V-01 截图；完整浏览器 AC-18～30、39～41、47～49 由 M4-12 执行。所有修改均在既有测试文件内，M4 集成命令与 CI 列表无需新增文件注册。

## 6. 后续任务

- 下一可领取：`M4-12`（AC-18～30、39～41、47～49 浏览器回归测试）或 `M4-13`（工具/MCP 资源模型、OpenAPI 导入与批量规则），均依赖满足。
- 外部阻塞不变：测试域名/HTTPS、M4-19 起 gVisor/Firecracker 节点池、M5 生产 KMS/托管对象存储/法务/备案/渗透/供应商合同/go-no-go、真实第三方 OAuth 如需、D14 全量黄金集双人复核与每轮 20% 人工盲评、M3-04 扩展缺口产品确认。
