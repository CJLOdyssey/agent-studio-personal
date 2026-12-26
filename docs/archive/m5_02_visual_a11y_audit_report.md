# M5-02 逐页视觉、响应式、键盘与无障碍审计报告

- 执行时间：2026-12-23（UTC）/ 2026-12-24（Asia/Shanghai）
- 审计脚本：`scripts/m5_02_visual_a11y_audit.mjs`
- 运行环境：真实 PostgreSQL 19 + pgvector、Redis、Vault、MinIO、API（18082）、数据 Worker、Web preview（14173）、Chromium；测试账号与业务数据通过真实 API 创建，非静态 mock
- 原始结果：`docs/visual_baselines/m5_02/audit_results.json`
- 截图目录：`docs/visual_baselines/m5_02/`（66 张，含 29 场景 1440/390 亮色截图、用量页与预算弹窗暗色截图、原型用量页对照截图）
- 执行命令：`E2E_CHROMIUM_PATH=/usr/local/bin/chromium node scripts/m5_02_visual_a11y_audit.mjs`
- 远程 CI 验证：run [51396251278](https://github.com/CJLOdyssey/agent-studio-personal/actions/runs/51396251278)（HEAD `bcd88eb`）`quality-gate`、`integration-tests`、`browser-e2e` 三 job success

## 1. 结论

**M5-02 本地与远程 CI 审计均通过**：29 个场景 × 5 个视口共 145 次布局检查，横向溢出、控件截断与遮挡均为 0；axe-core 4.14.1 严重/临界问题为 0；键盘登录、发消息、弹窗/菜单/抽屉 Esc 关闭并返回焦点全部通过；控制台错误、页面异常与 `/v1` HTTP 失败均为 0。远程 CI run `51396251278` 三 job success，其中 browser-e2e 的 M5-02 审计输出 `passed=true`、`failures=0`。

| 指标 | 结果 |
| --- | --- |
| 场景数 / 视口检查数 | 29 / 145（1440×900、1280×800、1024×768、768×1024、390×844） |
| 横向溢出、截断、遮挡 | 0 |
| axe serious + critical | 0 |
| axe moderate / minor | 24 / 0（集中在 3 个弹窗的 4 组主题/视口扫描，未达门禁失败级别） |
| console / page / `/v1` HTTP 失败 | 0 / 0 / 0 |
| 键盘与焦点返回 | 5/5 通过 |
| 用量查询 API | 200；分页 3 条、`next_cursor=true`；模型筛选 7 项、来源筛选 3 项 |
| 用量 CSV 导出 | 14 列、9 行、公式注入防护 `formula_free=true`、下载文件名有效 |

## 2. 覆盖范围（29 场景）

- 认证与对话：`login`、`chat_home`、`chat_thread`
- 工作台：`workspace_list`、`workspace_board`、`workspace_calendar`、`workspace_projects`、`project_detail`、`workspace_scheduled`、`workspace_artifacts`
- 智能体：`agents_list`、`agent_detail`
- 知识库：`knowledge_list`、`kb_detail_files`、`kb_detail_search`、`kb_detail_settings`、`kb_create_modal`
- 资源库：`resources_skills`、`resources_prompts`、`resources_tools`、`resources_mcp`、`tool_create_modal`
- 模型与用量：`models_list`、`models_providers`、`usage`、`usage_budget_modal`
- 消息、设置与操作记录：`notifications`、`settings`、`audit`

每个场景在 5 个指定视口检查页面根滚动宽度、弹窗溢出、可见控件截断/遮挡、侧栏宽度、Topbar 高度与内容内边距；在 1440×900 与 390×844 的亮/暗主题共 4 组条件下运行 axe；保存 1440/390 亮色截图，用量页与预算弹窗额外保存暗色截图；原型用量页保存 4 张对照截图。

## 3. 关键检查结果

### 3.1 布局与响应式

- 桌面侧栏实测宽度恒为 280px（符合 280–320px）；Topbar 桌面 56px、移动 52px；
- 内容内边距：≥1440/1280 为 32px，1024 为 24px，768 为 20px，390 为 12px；对话页按对话布局规范留白，不计入通用内容内边距断言；
- 1440/1280/1024/768/390 五视口均无页面横向溢出；看板在 390 由 `.boardWrap` 内部横向滚动承载，根页面宽度恢复 390；
- 弹窗在 390 贴底单列，无控件超出视口；移动端成果预览底部单行操作在 M5-01 既有回归与本次截图中保持可用。

### 3.2 无障碍与键盘

- 修复的根因：Toast 视口无合法 `role`（增 `role="region"`）、隐藏附件 `input[type=file]` 缺可访问名称、日历 `role="grid"` 缺 row/gridcell 结构、可访问名称未包含可见文本（导航/待办卡片/成果/知识库/资源卡片/通知条目/移动菜单/头像伪元素），以及全局与局部颜色对比度不足。
- 对比度：`docs/design_tokens.json` 与生成 `apps/web/src/styles/tokens.css` 收紧亮/暗主题文本与危险提示色，按钮/选中态改用 `accent_solid` / `danger_solid` 系列；实心蓝底白字与亮色背景文本达到 WCAG AA。
- 键盘与焦点：`dialog_escape_returns_focus_usage_budget`、`menu_escape_returns_focus_user_menu`、`drawer_escape_returns_focus_mobile_menu`、`keyboard_login_complete`、`keyboard_send_message` 全部为 `true`。
- 仍存在的 24 个 axe moderate 均位于 3 个弹窗场景（预算、新建知识库、新建工具）的 4 组主题/视口扫描中，未触发 serious/critical 门禁失败；登记为后续可治理项。

### 3.3 新增真实用量页与接口

- `/usage` 页面展示真实 `usage_events` 聚合：估算费用、调用、输入/输出 Token、模型与来源筛选、事件分页与 CSV 导出；
- `GET /v1/settings/usage/events`（真实 API）返回 200，`limit` 分页返回 `page_items=3` 且 `next_cursor=true`，`model` 筛选返回 7 项、`source` 筛选返回 3 项；
- 导出使用 `POST /v1/data-rights/usage/export` 真实异步任务与 Worker 下载流程，CSV 表头为 `ts,model_id,model_name,provider_name,source,agent_id,task_id,conversation_id,input_tokens,output_tokens,calls,usage_estimated,cost_estimate,status`，共 9 行，首字符无 `= + - @` 等公式注入风险；
- 新增定向单测 `apps/api/src/settings/usage_events.test.ts` 3/3 通过（非法筛选/游标拒绝、分页游标生成、单页无游标与用户隔离参数）。

## 4. V-01 视觉对照与差异登记

对照方式：使用 `docs/visual_baselines/m5_02/` 本轮 29 场景生产截图，与 `docs/visual_baselines/m2_07`、`m2_08`、`m3_04`、`m4_*` 等既有同状态原型/生产对照基线逐页核对；新增 `/usage` 以原型 `prototype_usage_1440_light/dark.png`、`prototype_usage_390_light/dark.png` 与生产 `usage_*.png` 并排核对。结构、侧栏/Topbar/内边距、卡片、弹窗、表格、空错加载态与交互层级保持一致；未发现未登记 P0/P1 视觉偏差。

| 差异编号 | 差异 | 原因 | 影响页面 | 批准/依据 |
| --- | --- | --- | --- | --- |
| V-M5-02-01 | 亮色主色由原 `#3370ff` 收紧为 `#2156d0`；暗色强调文本为 `#7da4ff`，暗色实心按钮为 `#2f55c8`；`text_muted` 亮/暗为 `#5c6877`/`#a7aeb9`（文字色体系整改 `1.2.0` 后亮色提为 `#545f6e`，本节为 M5-02 当时取值）；危险文本 `#c81e1e` | 修复 axe `color-contrast`（原 token 在浅底/白字场景低于 4.5:1）；保持同一蓝色语义与层级 | 全局主题、按钮、选中态、标签 | AI 视觉/无障碍验收登记；用户已授权 AI 按高保真基线与无障碍门禁自行完成对照、修复与验收 |
| V-M5-02-02 | 生产页面不包含原型演示数据、示例预算与假连接；展示真实测试账号与真实 API 数据 | G01 明确的生产删减与真实数据要求 | 全部业务页 | G01、D01 生产删减口径（沿用既有 V-M2/M4 登记） |
| V-M5-02-03 | `/usage` 采用真实接口与导出任务，原型配额页中的静态示例卡改为真实汇总/明细/筛选/导出状态 | 禁止 mock/种子/假成功；新增真实用量页为 M5-02 需求 | `/usage`、预算弹窗 | 真实接口验收结果（见第 3.3 节） |
| V-M5-02-04 | 导航、卡片、引用按钮、移动菜单增加视觉隐藏的动作前缀，头像首字母改为 CSS `data-initial` 渲染 | 满足可访问名称包含可见文本与避免重复朗读；视觉与原型一致 | 侧栏、工作台、成果、知识库、资源库、通知 | axe 全量审计 0 serious；单元测试与 E2E 适配 |
| V-M5-02-05 | 390 看板 `.boardWrap` 增加定位包含块与内部横向滚动 | 修复隐藏文本绝对定位导致根页面宽 587px 的横向溢出 | 工作台看板（390） | 本轮回归审计 `overflow_failures=0` |

## 5. 自动化与静态检查证据

| 检查 | 结果 |
| --- | --- |
| M5-02 全量审计 | `passed=true`；`scenarios=29`、`viewport_checks=145`、`failures=0`（`docs/visual_baselines/m5_02/audit_results.json`） |
| 前端定向组件测试 | `app_shell` + `workspace_page` + `resources_pages` 3 文件全部通过（退出码 0） |
| 用量事件后端单测 | `apps/api/src/settings/usage_events.test.ts` 3/3 通过 |
| Web 静态检查 | `pnpm --filter @agentstudio/web lint` 0 errors（1 条既有 `no-control-regex` warning）、`typecheck` 通过 |
| 仓库门禁静态 | `format:check`、`tokens:check`、`check:conventions`（process references / commit message / AC traceability）通过 |
| 本地补充 E2E | `workspace_todos_e2e.mjs` 39 checks / 20 张截图；`workspace_prototype_regression_e2e.mjs` 36 checks / 9 项原型回归；`artifacts_e2e.mjs` 33 checks / 17 张截图，全部通过 |
| 远程 CI | run [51396251278](https://github.com/CJLOdyssey/agent-studio-personal/actions/runs/51396251278)（HEAD `bcd88eb`）`quality-gate` + `integration-tests` + `browser-e2e` 三 job success；browser-e2e 中 workspace_todos 39 checks、workspace_prototype_regression 36 checks / 9 prototype_items、artifacts 33 checks、M5-02 审计 `passed=true`（29 场景 / 145 视口检查、overflow 0、axe serious+critical 0、failures 0） |
| CI 接入 | `.github/workflows/ci.yml` 的 `browser-e2e` 已包含四组真实浏览器 E2E 与 M5-02 审计步骤，启动真实 API/Worker/Web 后运行并作为门禁 |

### 5.1 D04 §9 九条原型回归复核

本轮在 M5-02 收尾阶段复跑 `workspace_todos_e2e.mjs`（39 checks）、`workspace_prototype_regression_e2e.mjs`（36 checks / 9 prototype items）与 `artifacts_e2e.mjs`（33 checks / 17 张截图），D04 §9 九条回归保持 **9/9 通过**，逐条证据与 `docs/archive/m5_01_full_ac_regression_report.md` 第 2 节一致：

| 序号 | 回归要求 | 结果 | M5-02 复核证据 |
| --- | --- | --- | --- |
| 1 | 归档项目详情禁用对话/新建待办/新建定时任务/运行并说明原因；编辑基本信息可用 | 通过 | `project_context_e2e` 6 区禁用/原因/恢复；`m4_03_projects.integration.test.ts` 7/7 |
| 2 | 待办编辑/详情/看板/日历无“提醒”字段 | 通过 | `workspace_prototype_regression_e2e` 36 checks / 9 prototype items |
| 3 | 侧栏/页签/摘要/项目计数只统计未完成待办 | 通过 | `workspace_todos_e2e` 39 checks 与 `workspace_prototype_regression_e2e` |
| 4 | 看板底部“新建待办”右对齐 | 通过 | `workspace_prototype_regression_e2e` 页脚 `justify-content:flex-end` 断言 |
| 5 | 项目 hero 计数拆分且成果在右栏 | 通过 | `project_context_e2e` 与 `docs/visual_baselines/project_detail/` 7 张截图 |
| 6 | 最近对话“查看全部”弹窗 | 通过 | `project_context_e2e` 查看全部弹窗与搜索；项目详情截图 |
| 7 | 成果弹窗底部 删除/编辑/更多/下载 .md，移动端单行 | 通过 | `artifacts_e2e` 33 checks：`preview_footer_order_matches_prototype`、390px 四按钮同一行 |
| 8 | 通知/运行历史“查看对话”先关弹窗再打开对话 | 通过 | `scheduled_tasks_e2e` 与 `docs/archive/m4_12_browser_ac_report.md` 既有断言 |
| 9 | 移动端日历滑动提示；成果“更多”菜单底部不溢出 | 通过 | `workspace_prototype_regression_e2e` 390 日历提示；`artifacts_e2e` `mobile_more_menu_within_viewport` |

## 6. 未完成与风险

- 外部阻塞仍保持：生产域名/HTTPS、生产 KMS/托管对象存储、法务/备案/隐私协议/数据出境/供应商合同/渗透测试/go-no-go、D14 双人复核/人工盲评、真实 Tavily Key 与第三方 OAuth 等；
- ECS `39.108.61.123` 的 root 凭据曾在对话中暴露，需人类尽快轮换密码、禁用密码登录、收紧 SSH/安全组（本报告不复述凭据）；
- axe moderate 24 项属于非门禁项，后续可继续治理；
- 本地审计保存 66 张截图（含 4 张原型用量页对照）；CI 环境不含原型 HTML，审计自动跳过原型对照截图，其余 29 场景/145 视口、axe、键盘、用量 API 与 CSV 导出全部通过；
- 远程 CI run `51396251278`（HEAD `bcd88eb`）三 job 已全部 success，M5-02 的 V-01 截图对照、差异登记、五视口、键盘/焦点、axe 与 D04 §9 九条回归证据完整，无未登记 P0/P1 视觉偏差。