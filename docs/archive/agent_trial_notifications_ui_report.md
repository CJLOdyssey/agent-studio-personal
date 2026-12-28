# 智能体试运行、消息中心与对话清理 UI / V-01 验收报告（M4-08）

> 注（2026-12-28）：文中 `prototype_*.png` 原型截图已移出视觉基线库，需现场生成到 `tmp/prototype_screens/`（口径见 `docs/visual_baselines/m2_07/visual_comparison_report.md` 第 2 节）；生产截图仍在库。

- 验收日期：2026-12-23
- 范围：智能体详情试运行面板（真实 SSE、知识库引用、耗时用量、失败可见、仅清浏览器 `sessionStorage`）、消息中心通知跳转与目标已删除提示、90 天对话清理后的通知链接失效提示
- 证据目录：`docs/visual_baselines/agent_trial_notifications/`（9 张生产截图 + 2 张原型消息中心截图 + `e2e_results.json`）
- 浏览器脚本：`scripts/agent_trial_notifications_e2e.mjs`（真实 PostgreSQL 19 + pgvector、Redis、MinIO、Vault、API、Web 预览与真实邮箱验证码登录；仅将上游 OpenAI 兼容 HTTP 流指向本地真实 HTTP 服务，无 mock 前端接口）

## 1. 结论

- 真实浏览器 E2E **35/35 checks 通过**，无未预期 `pageerror`、HTTP ≥400 请求或 console 错误；唯一失败试运行场景是刻意触发的供应商 401，界面显示 `role="alert"` 与脱敏错误（含请求 ID），并写入 `agent_trial_failed` 审计。
- 试运行输入 `alpha milestone` 后收到真实 SSE `meta` → `run_step` → `delta` → `citations` → `usage` → `done`，页面显示回答、知识库引用「验收手册.txt · 第 1 段」、`30 tokens`、`耗时`（实测约 318ms）；上游请求携带已保存系统提示词、已绑定技能块、第二条 system 的知识库上下文以及 `temperature=0.3`、`max_tokens=256`。
- 试运行记录只写入 `sessionStorage`（`agentstudio:agent-trial:v1:<agentId>` 的 `{items:[]}`）；点击「清空记录」后本地记录消失，刷新不恢复；DB `usage_events` 中 `source='agent_trial'` 记录仍保留（1 条），审计 `agent_trial_cleared` 存在（≥1 条）；全程不创建正式对话/消息，`usage_events.conversation_id=NULL`。
- 消息中心 4 条真实通知正确展示可用/已删除目标：已删除对话显示「目标已删除」chip，点击后停留 `/notifications` 并弹出「目标已删除」toast；可用定时任务通知跳转 `/workspace?tab=scheduled&task=<id>` 且任务卡片 `data-focused=true`；用量通知跳转 `/usage`。
- 通过真实 API 保存 `auto_cleanup_enabled=true, auto_cleanup_days=90`，`cleanup-preview` 返回 `eligible_count=1`，手动清理返回 `deleted_count=1`，旧对话及消息/`tool_calls` 级联删除；回消息中心后该通知变为 `data-target-status="deleted"`，点击同样提示「目标已删除」且不跳转。
- 本任务不提前关闭完整 AC-20/AC-41 总体验收（总体验收保持 0/58），完整门禁按 M4 门禁统一判定。

## 2. 截图与 V-01 对照

| 截图 | 尺寸/主题 | 内容 |
|---|---|---|
| `production_trial_done_1440_light.png` | 1440 亮 | 智能体详情右栏试运行完成态、引用卡片、耗时、Token、清空按钮 |
| `production_trial_done_1440_dark.png` | 1440 暗 | 暗色令牌下试运行完成态 |
| `production_trial_done_390_light.png` | 390 亮 | 底部抽屉试运行、引用与输入区 |
| `production_trial_done_390_dark.png` | 390 暗 | 暗色移动端抽屉 |
| `production_trial_failed_1440_light.png` | 1440 亮 | 供应商鉴权失败可见错误与脱敏错误码 |
| `production_notifications_1440_light.png` | 1440 亮 | 消息中心列表、筛选、目标已删除 chip |
| `production_notifications_1440_dark.png` | 1440 暗 | 暗色消息中心 |
| `production_notifications_390_light.png` | 390 亮 | 移动端单列消息中心 |
| `production_notifications_390_dark.png` | 390 暗 | 移动端暗色消息中心 |
| `prototype_notifications_1440_light.png` | 1440 亮 | 高保真原型消息中心参考 |
| `prototype_notifications_1440_dark.png` | 1440 暗 | 高保真原型暗色参考 |

### 差异清单

| 编号 | 原型 | 生产实现 | 处置 |
|---|---|---|---|
| V-TRL-01 | 智能体详情为「配置 / 能力 / 试运行」三 Tab，试运行标注本地模拟 | 右栏常驻试运行面板（移动端底部抽屉）+ 折叠「当前配置摘要」，真实 SSE、引用、耗时、Token，清空保持用量账本与审计 | 已登记；右栏便于边配置边真实试运行，符合 AC-41 真实调用与不产生正文存储口径；原型参考 `docs/visual_baselines/agents/prototype_agent_detail_1440_light.png` |
| V-TRL-02 | 移动端 Tab 内联本地模拟 | 390 底部抽屉 + FAB，保留输入、失败/停止状态与清空记录 | 已登记；参考 `docs/visual_baselines/agents/prototype_agent_detail_390_light.png`；无横向溢出 |
| V-NTF-01 | 消息中心含「清理已读」「演示主线」按钮，演示通知无真实目标校验 | 真实通知列表、全部/未读/成功/信息/提醒/危险筛选、只保留有 API 契约的「全部标为已读」；目标已删除 chip + 点击 toast | 已登记；「清理已读」无对应 API 契约，不在 M4-08 条款；后续如产品确认再补 API 与按钮 |
| V-NTF-02 | 演示通知样式仅 1440 亮/暗参考 | 生产按语义令牌支持 1440/390 亮/暗，保留左侧导航在窄屏收起行为 | 已登记；暗色与移动端无溢出 |
| V-NTF-03 | 原型展示运行成功、索引更新等固定演示文案 | 生产通知来自真实业务写入，链接跳转前按对象表校验归属与存在性；清理后 `link.conversation_id=null` 也判定为 deleted | 已登记；属于真实化差异，不展示假通知 |

## 3. 自动化检查摘要

- **API 集成** `apps/api/src/chat/m4_08_agent_trial_notifications_cleanup.integration.test.ts` 5/5：未登录 401；空白/超长消息 400；他人智能体 404；绑定工具返回 409 `TOOL_RUNTIME_UNAVAILABLE`；敏感输入阻断 400 + 审计；真实 SSE 事件顺序、系统提示词/技能/知识库装配、参数 clamp、`usage_events.source='agent_trial'`、不创建对话/消息、幂等重放与冲突 409、清空 204 + 审计且保留用量；模型 401 失败 SSE `error` + 审计；慢流停止后无 usage/trial `tool_calls`；通知 `target_status` 与全部链接类型；清理 preview/cleanup 级联、成果 `source_conversation_id=null`、用量 `conversation_id=null`、通知 link 置空、审计与幂等。
- **Worker 集成** `apps/worker/src/m4_08_conversation_cleanup.integration.test.ts` 2/2：自动/手工清理只删非 `replying` 对话、`tool_calls` 级联、成果/用量保留、通知 link 置 null、审计 metadata、幂等；试运行孤立 `tool_calls` 按用户 `audit_retention_days` 清理并保留近期/正式调用。
- **回归**：迁移测试 2/2（18 个迁移）；API `m2_06_chat_protections` 5/5、API `m4_07_scheduled_tasks` 12/12、Worker `m4_07_scheduled_tasks` 7/7、Worker 注销清理 1/1（新增 `tool_calls: 0` 期望）。
- **浏览器 E2E**：35/35 checks，见 `docs/visual_baselines/agent_trial_notifications/e2e_results.json`。

## 4. 边界与后续

- **工具/MCP 试运行**：当前工具执行器与确认链路尚未落地（归 M4-13～M4-18），绑定 `tool_ids/mcp_ids` 的智能体试运行明确返回 409 `TOOL_RUNTIME_UNAVAILABLE`，不伪造工具摘要或假确认；登记跨任务 follow-up `FIX-M4-08-01`，由 M4-16/M4-21 接入真实工具/MCP 执行与确认后复验试运行工具调用摘要和副作用确认。M4-08 按核心完成记录，不宣称 AC-41 完整关闭。
- **提示词模板**：当前试运行 system 装配使用 `system_prompt`；`prompt_id` 的“覆盖系统提示词并替换变量”交互属于智能体配置/模板确认流程，未在本轮额外运行时注入，已在账本登记。
- **清理设置 UI**：自动清理开关与天数设置页面归 M4-10；本轮提供 API、Worker 与消息中心失效提示，不提供假设置入口。
- **消息中心未读数**：API `unreadCount` 仅按已加载页计数，跨页汇总与「清理已读」如需要由后续通知增强统一处理。
- **保留期清理**：过期通知（>200 条或 >90 天）与任务运行 90 天清理独立于本轮对话清理，按异步规范由维护任务继续覆盖。
- **原型差异原则**：只保留真实可用入口，不显示 mock 工具调用、模拟确认或演示数据；所有 V-01 差异已在本报告与 `e2e_results.json` 登记。