# M4-12 浏览器 AC 回归报告（AC-18～30、39～41、47～49）

- 日期：2026-12-23
- 范围：在真实 API + 构建后 Web 预览 + PostgreSQL/Redis/MinIO/Vault 上运行浏览器回归，补齐 D04 第 9 节缺失交互与删除项目归档任务标记缺陷；所有测试均在本地执行，远程全量由 `develop` CI 复核。
- 视觉基准：`/home/user/Doubao/chats/38460583545246722/output/personal_prototype.html`；本轮新增/更新的截图与 JSON 位于 `docs/visual_baselines/`。

## 1. 本轮生产改动与缺陷修复

1. **项目详情页**：新增 `/workspace/projects/:projectId`（`project_detail_page.tsx`），真实读取项目、资料、记忆、对话、待办、成果、知识库关联；支持编辑基本信息、项目对话、新建待办/定时任务、上传/移除资料、添加/删除记忆、关联知识库（≤10）、归档/恢复/删除。归档后项目上下文写操作全部禁用并说明原因，编辑基本信息仍可用。
2. **项目上下文入口**：项目卡片新增「项目详情 →」；工作台 URL 参数 `?project=`、`?create=todo&project=`、`?create=scheduled&project=` 真实预选项目；待办/定时任务弹窗等待项目列表加载后再打开，修复原生 select 首次为空。`/chat?project=` 在首页展示项目上下文 banner，归档/不存在时阻止发送；`POST /v1/chat/stream` 支持 `project_id`。
3. **D04 §9 缺失交互**：侧栏最近对话新增「查看全部」弹窗（搜索全部对话）；定时任务运行历史成功记录有 `conversation_id` 时显示「查看对话 →」，点击先关闭弹窗再跳转 `/chat/{id}`；从项目详情进入成果页签可带项目过滤。成果弹窗「更多」历史版本维持 M4-09 已登记差异（提升为「版本历史（N）」主按钮），不重复改动。
4. **删除项目解绑归档任务（缺陷 D-12-01）**：原 `deleteProject` 仅更新待办，定时任务依赖外键 `project_id=NULL` 但 `paused_by_project_archive` 仍为 `true`。修复为事务内显式更新 `scheduled_tasks`：`project_id=NULL`、`paused_by_project_archive=false`、保持原 `status`（归档暂停任务仍为 paused），审计增加 `unbound_task_count`。新增真实 PostgreSQL 集成断言与浏览器删除后 API 断言。
5. **隐私保护设置文案（缺陷 D-12-02）**：设置页原说明“仅检测输入，不检测模型输出”与 AC-21/D13 及后端真实输出截断能力矛盾；改为说明同时检查输入与模型输出、仅记录类别、不保存原文、不宣称 100% 检出。

## 2. 浏览器回归结果（真实浏览器、零伪造）

| 套件 | 检查项 | 截图 | 结果 | 证据 |
|---|---:|---:|---|---|
| `scripts/project_context_e2e.mjs` | 23 | 7 | 通过 | `docs/visual_baselines/project_detail/capture_results.json` |
| `scripts/workspace_todos_e2e.mjs` | 39 | 20 | 通过 | `docs/visual_baselines/workspace/capture_results.json` |
| `scripts/workspace_prototype_regression_e2e.mjs` | 36 + 9 原型项 | 6 | 通过（7 pass / 2 已登记差异 partial） | `docs/visual_baselines/workspace_regression/capture_results.json` |
| `scripts/scheduled_tasks_e2e.mjs` | 43 | 16 | 通过 | `docs/visual_baselines/scheduled_tasks/capture_results.json` |
| `scripts/agent_trial_notifications_e2e.mjs` | 35 | 11 | 通过 | `docs/visual_baselines/agent_trial_notifications/e2e_results.json` |
| `scripts/artifacts_e2e.mjs` | 30 | 16 | 通过 | `docs/visual_baselines/artifacts/e2e_results.json` |
| `scripts/data_rights_e2e.mjs` | 17 | 14 | 通过 | `docs/visual_baselines/settings_audit/e2e_results.json` |
| `scripts/chat_safety_e2e.mjs` | 21 | 4 | 通过 | `docs/visual_baselines/chat_safety/e2e_results.json` |
| `scripts/agents_visual_capture.mjs` | 30 断言 | 17 | 通过 | `docs/visual_baselines/agents/capture_results.json` |

补充定向与集成证据：
- Web 组件测试 15/15：`project_detail_page.test.tsx` 4、`workspace_page.test.tsx` 4、`chat_composer.test.tsx` 2、`citation_list.test.tsx` 5。
- 项目集成测试 7/7（`m4_03_projects.integration.test.ts`，含删除后定时任务解绑与 `unbound_task_count` 断言）；M4-12 期间发现并修复 D-12-01。
- Web typecheck、Web build、API typecheck、API build 通过（Web build 仅有既有 chunk >500kB 警告）。
- `chat_safety_e2e.mjs` 边界：本地 OpenAI 兼容流式上游只替代 `provider` HTTP 边界，API/数据库/Redis/前端均为真实实现；其余 8 套使用真实 API + 真实服务，`agent_trial_notifications_e2e.mjs` 的模型上游同为本地真实可编程 HTTP 服务（用于稳定验证试运行/失败/通知链路），不伪造业务结果。

## 3. AC 覆盖与证据映射

| AC | 验证内容 | 浏览器证据 | 其他证据/边界 |
|---|---|---|---|
| AC-18 | 项目上下文、归档禁用，恢复/删除后操作与提示 | project_context E2E：真实上下文 6 区、待办/定时任务预选、项目对话 banner、归档 5 类操作禁用、归档编辑可用、归档对话拦截、恢复重新启用 | `m4_03_projects` 集成 7/7 覆盖归档 409、项目对话/知识库注入；归档 UI 无溢出 1440/390、亮/暗 |
| AC-19 | 删除项目解绑资料/记忆/对话/待办/任务/成果，保留记录 | project_context：删除后项目 404、待办/对话/任务 `project_id=null`、任务保持 paused 且归档标记清除 | `m4_03` 集成新增任务解绑断言；成果保留由 `m4_09`/导入导出集成与 artifacts 套件覆盖 |
| AC-20 | 90 天对话清理、预览、设置保存、目标已删除通知 | agent_trial 35 checks：清理设置保存、预览 1、删除 1、旧会话移除、通知目标已删除提示与不可跳转 | `m4_08` 集成 5/5 + Worker 清理测试 |
| AC-21 | 敏感输入/附件拦截仅审计类别；关闭放行；输出跨块截断替换且不持久化原文 | chat_safety 21 checks：手机号输入 400 阻断且 0 上游调用、无会话创建、审计仅 phone 无原文；附件手机号同样阻断；设置页关闭后真实发送成功；重新开启后跨块手机号/API Key 输出替换为安全文案、页面与持久化消息无原文；设置文案覆盖输入/输出/不宣称 100% | `sensitive_filter.test.ts` 8/8、`m2_06_chat_protections` 5/5 覆盖身份证/银行卡/自定义词/输出换行 flush 等规则 |
| AC-22 | Markdown 安全渲染，不执行脚本/事件，不加载危险协议 | chat_safety：`<script>` 不渲染、`<img onerror>` 不渲染、`javascript:` 链接无 href、无弹窗/远程恶意请求、安全外链为 `https://example.com/docs` 且 `rel=noopener noreferrer` | `markdown.test.ts` 4/4、`m2_08` 集成 4/4 |
| AC-23 | 重复待办下一实例、月末与闰年 | workspace_todos：看板完成重复待办生成下一次、未完成计数保持、API 持久化 | `todos_validation.test.ts` 6/6（含 2028-01-31→02-29）、`m4_04` 并发完成仅生成 1 次 |
| AC-24 | 待办列表/看板/日历、拖拽、搜索筛选、项目计数、无提醒字段 | workspace_todos 39 + workspace_regression 36：拖拽状态更新、移动菜单、日历预设日期、项目计数/筛选、侧栏/页签/摘要一致、无提醒字段、看板页脚右对齐、移动端无溢出 | `m4_04` 集成 3/3 |
| AC-25 | 定时任务按计划真实执行并生成记录/通知 | scheduled_tasks 43：成功运行历史、结果/数据库证据、卡片最近运行、暂停/恢复、空态诚实 | Worker `m4_07` 10/10 覆盖领取、幂等、自动重试；浏览器验证 UI/运行历史真实 API |
| AC-26 | 失败记录、自动重试、手动重试、重复运行拒绝 | scheduled_tasks 43：失败历史可见、自动重试记录、手动重试创建 manual 并成功且生成对话/成果、重复运行 409 且仅一条记录 | Worker `m4_07` 10/10 |
| AC-27 | 归档暂停受影响定时任务，恢复后可用 | scheduled_tasks：归档提示影响 2 个任务、归档后暂停 UI、恢复 UI；project_context：删除归档项目后任务解绑保持暂停 | `m4_03` 集成 + AC-18 项目归档测试 |
| AC-28 | 运行幂等、并发不重复执行 | scheduled_tasks：重复运行被拒且只有一条记录 | Worker `m4_07` 并发领取/重复投递/重复执行 10/10 |
| AC-29 | 成果版本、恢复、旧版本保留/裁剪 20 版本 | artifacts 30：v1→v2 编辑、历史 v1/v2、恢复生成 v3、版本行操作、冲突加载最新 | `m4_09` 集成 5/5（含满 20 版本裁剪、已裁剪版本 404） |
| AC-30 | 成果删除级联版本/通知，保留来源待办，搜索/筛选/分页 | artifacts 30：删除卡片、版本/通知级联清理、来源待办保留、搜索/项目筛选、页签计数 | `m4_09` 集成 5/5 |
| AC-39 | 智能体名称校验与历史快照旧名 | agents_visual_capture：创建校验可见、列表/详情/历史区真实渲染；本轮重采 17 张图无溢出 | `m4_01_agents` 集成 3/3 验证改名后旧会话 `agent_name_snapshot` 不回溯；历史聊天界面沿用 M2-10 回归 |
| AC-40 | 参数范围、`max_tokens` 裁剪、温度隐藏/裁剪 | agents_visual_capture：详情温度/最大输出/历史/思考/上下文、警告横幅、保存后 `max_tokens` 裁剪 | `agents_validation` 18/18、`m4_01_agents` 3/3 |
| AC-41 | 试运行绑定模型/知识库/用量、失败可见、不产生对话、仅清浏览器、通知与清理 | agent_trial 35：真实试用回答/引用/用量/时长、真实上游 prompt、会话不创建、清空仅浏览器且保留用量审计、失败可见、通知跳转与已删除提示、清理预览/执行 | 工具/MCP 真实调用子句尚未实现，登记 `FIX-M4-08-01`，待 M4-14/M4-16/M4-21；AC-41 保持部分覆盖待门禁 |
| AC-47 | 完整 ZIP 导出/导入、恢复/同名处理、导入映射 | data_rights 17：导出任务与下载、导入任务与“（导入）”唯一名、真实任务轮询 | `m4_10` 集成 3/3、`m4_11` 4/4、`backup_archive` 8/8 |
| AC-48 | 恢复默认、邮箱验证码清空业务数据、保留账号与审计 | data_rights 17：恢复默认 UI、清空邮箱验证码与确认词 Modal、清空后设置页 | `m4_10` 集成 3/3、旧 data_rights 2/2 |
| AC-49 | 操作记录列表/范围类别筛选/留存提示/CSV 导出 | data_rights 17：审计列表、近 90 天+账号筛选、CSV 导出下载 | Worker 每日审计留存清理、CSV 防公式注入集成测试 |

## 4. D04 第 9 节 9 条原型回归项状态

| 项 | 状态 | 说明 |
|---:|---|---|
| 1 | pass | 归档卡片只读导航、新建/迁入归档项目 409、项目详情归档禁用/编辑/恢复/删除已真实浏览器验收 |
| 2 | pass | 列表/看板/日历/抽屉/新建/编辑无「提醒」字段 |
| 3 | pass | 侧栏/页签/摘要/项目计数仅统计未完成待办并与 API 一致 |
| 4 | pass | 看板页脚按钮右对齐（计算样式 `flex-end`） |
| 5 | pass | 项目详情页 hero 计数拆分与项目上下文摘要 |
| 6 | pass | 最近对话「查看全部」弹窗与搜索 |
| 7 | partial（已登记差异） | 成果弹窗底部「删除 / 编辑 / 版本历史（N）/ 下载」，M4-09 已登记不渲染「更多」菜单 |
| 8 | pass | 运行历史「查看对话 →」先关闭弹窗再打开对话；通知直接跳转 |
| 9 | partial（已登记差异） | 390 日历有左右滑动提示；成果弹窗无「更多」菜单但底部操作 1440/390 无溢出 |

## 5. 未关闭项与门禁口径

- **AC-41 工具/MCP 真实调用**：`FIX-M4-08-01` 仍为显式 `409 TOOL_RUNTIME_UNAVAILABLE`（M4-08 已登记），待 M4-14/M4-16/M4-21 接入真实执行与确认后复验；本轮不伪造闭环。
- **AC-58 定时任务工具副作用**：`FIX-M4-11-01` 仍待 M4-16～M4-21；本轮不关闭。
- **AC-39 历史快照旧名浏览器操作**：本轮浏览器复核校验与详情区，旧名快照保留由 `m4_01_agents` 真实依赖集成断言覆盖；M4 门禁将结合 `docs/archive/core_modules_test_report.md` 统一判定。
- **总体验收**：仍为 0 / 58，按 E02 在 M4 门禁通过且剩余 M4 任务完成后再统一登记；本轮不提前关闭 AC。
- **外部阻塞不变**：测试域名/HTTPS、M4 gVisor/Firecracker 节点池、M5 生产 KMS/托管对象存储/法务/备案/渗透/供应商合同/go-no-go、真实第三方 OAuth（如需）、D14 全量黄金集双人复核/人工抽检、M3-04 UI 缺口产品确认。
