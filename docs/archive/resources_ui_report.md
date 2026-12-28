# 资源库技能与提示词 CRUD 交付报告（M4-02）

> 注（2026-12-29）：文中历史里程碑截图与采集结果已退出视觉基线库（现行基线只保留页面锚层、组件层与 scope 内横切组），正文证据路径已降为文件名，需要时从 git 历史取回。

> 日期：2026-12-22；范围：M4-02（资源库：技能与提示词 CRUD）。结论：**任务级验证通过**，真实后端与真实浏览器采集均通过；不提前关闭完整 AC-42/AC-43/AC-48 或总体验收（保持 0/58）。工具/MCP 页签与模型归 M4-13，本任务接口对 `tool`/`mcp` 明确返回 `400 VALIDATION_ERROR`（`field=type, reason=unsupported_type`），未引入占位实现、预置种子或假成功状态。

## 1. 交付内容

### 1.1 共享契约

- 新增 `packages/contracts/src/resources.ts` 并从 `src/index.ts` 导出：`RESOURCE_NAME_MAX_CHARS=30`、`RESOURCE_DESCRIPTION_MAX_CHARS=200`、`SKILL_CONTENT_MAX_CHARS=20000`、`PROMPT_CONTENT_MAX_CHARS=8000`、`PROMPT_VARIABLE_MAX_OCCURRENCES=20`、`PROMPT_VARIABLE_NAME_RE` 与 `analyzePromptTemplate(content)`。
- 变量解析支持平铺 `{{ name }}`（名称两侧允许空白）并统计出现次数；拒绝非法变量名（如 `{{ bad-name }}`、数字开头、表达式）、`{{}}`、未闭合 `{{`、多余 `}}`、嵌套 `{{` 以及单变量超过 20 次，错误带 1-based 字符位置与中文消息。
- 单测 `packages/contracts/src/resources.test.ts` 3/3 通过；已重建共享包 `dist` 供 Web 引用。

### 1.2 后端与数据访问

- `apps/api/src/resources/resources_validation.ts`：名称 NFC/trim、1–30 字符与控制字符校验；说明归一为 `null` 或 ≤200 字符；技能/提示词内容非空与按类型限长；提示词复用 `analyzePromptTemplate` 并映射 `field=content`、`reason`、`position`、`variable`、`message`；严格创建/更新/批量 schema；列表 `type/status/q` 查询解析；`If-Match` 版本头解析（支持 `3`、`"3"`、`W/"3"`）；`tool`/`mcp` 类型明确拒绝为 `unsupported_type`。
- `apps/api/src/resources/resources_service.ts`：RLS 用户上下文事务；`GET/POST /v1/resources`、`POST /v1/resources/bulk`、`GET/PATCH/DELETE /v1/resources/:id`、`GET /v1/resources/:id/references`。列表无 `type` 时仅返回 `skill`/`prompt`，支持 `type/status/q`（名称/说明/内容转义后 ILIKE），每次查询派生 `reference_count`（技能按 `agents.skill_ids` 包含数，提示词按 `agents.prompt_id` 数）。
- 唯一性与并发：同类名称忽略大小写与首尾空白唯一，重复返回 `409 CONFLICT` 且 `details.field='name'`、`reason='duplicate'`；更新支持 `If-Match` 或 body `version`（同时提供须一致），过期返回 `409` 且 `details.current` 为当前版本；不存在、非法 UUID、跨用户统一 404 `NOT_FOUND`。
- 删除与解绑：删除技能用 `array_remove(skill_ids, id)` 并递增关联智能体 `version`；删除提示词将 `prompt_id` 置空并递增版本；批量删除对每个受影响智能体一次性更新且版本只递增一次；批量启用/停用/删除在单事务内完成并返回 `{affected}`。
- 审计：类别 `知识库与资源`，动作 `resource.create/update/delete/bulk_enable/bulk_disable/bulk_delete`，metadata 仅记录资源 id、类型、变更字段名、解绑智能体数等，不写入正文或提示词内容。
- 控制器 `apps/api/src/resources/resources_controller.ts` 接入既有 Bearer 认证与请求上下文；`app.module.ts`、`main.ts` 注册服务与控制器。

### 1.3 前端

- `apps/web/src/api/endpoints.ts` 新增 `ResourceItem`/`ResourceList`/`ResourceCreateBody`（`SkillPromptResourceCreate`）/`ResourceUpdateBody`/`ResourceBulkBody`/`ResourceReference`/`ResourceQuery` 与 `resourcesApi`（`list/get/create/update/remove/references/bulk`）。
- `/resources` 页面（`apps/web/src/features/resources/resources_page.tsx`）：默认技能页签，支持 `?tab=prompts` 深链与键盘左右切换；顶部搜索按名称/说明/内容过滤并显示上下文空态；真实加载/错误重试/空态；卡片展示首字图标、名称、启用/停用状态、说明、`技能包 · SKILL.md` 或 `系统提示词 · N 个变量`、`引用 N`、编辑/删除；引用弹窗真实请求引用智能体列表并链接至 `/agents/:id`；删除确认显示引用智能体数并说明自动解绑；批量管理支持全选当前列表、批量启用/停用/删除与引用统计确认。
- 新建/编辑弹窗（`resource_editor_modal.tsx`）：名称即时校验与 1–30 计数、说明选填、技能/提示词内容计数、提示词变量实时识别与 `变量名 ×次数` 芯片、服务端字段级错误映射（重复名 409、变量格式/位置错误）、版本冲突顶部提示并保持弹窗、提交防重；编辑态提供状态选择并携带资源版本号调用 `PATCH`。
- `resources_utils.ts` 集中表单校验、复制 `resourceMeta` 文案、查询匹配、字段错误提取与版本冲突判断；`resources.module.css` 按设计令牌实现桌面三列卡片、390 单列响应式、浅/深色主题、引用/批量栏与弹窗布局；`app.tsx` 将 `/resources` 从占位页切换为真实 `ResourcesPage`。

### 1.4 契约、CI 与视觉采集

- 同步 `docs/openapi.yaml`：`Resource.reference_count` 必填、新增 `AgentReference` schema、`/resources/{id}/references` 引用该 schema、PATCH 支持 `IfMatch` 头；运行 `node scripts/generate_api_types.mjs` 刷新 `apps/web/src/api/api_types.ts`；`docs/api_contract.md` 2.5 与 `docs/data_dictionary.md` 5.1 同步资源契约、变量语法/位置/20 次限制、乐观锁与批量原子性。
- 根 `package.json` 的 `test:integration:m4` 纳入 `apps/api/src/resources/resources.integration.test.ts`；`.github/workflows/ci.yml` 对应 step 更新为运行智能体与资源库两个集成测试文件。
- 新增 `scripts/resources_visual_capture.mjs`：通过真实验证码登录创建临时用户、创建 3 个技能、3 个提示词与 2 个绑定智能体，采集生产页面与原型对照截图，结束后删除测试用户并清理 Redis 验证码键。

## 2. 验证证据

| 验证项 | 命令 / 资产 | 结果 |
|---|---|---|
| 变量解析契约单测 | `packages/contracts/src/resources.test.ts` | **3 / 3 通过** |
| 后端校验单测 | `apps/api/src/resources/resources_validation.test.ts` | **6 / 6 通过** |
| 后端真实依赖集成测试 | `RUN_INTEGRATION=1 node --env-file=.env.test ./node_modules/vitest/vitest.mjs run apps/api/src/resources/resources.integration.test.ts`（真实 PG19+pgvector / Redis 8.12 / Vault / MinIO） | **4 / 4 通过**（tests 2.38s、总耗时 13.65s） |
| 前端组件测试 | `apps/web/src/features/resources/resources_pages.test.tsx`（jsdom + Testing Library） | **7 / 7 通过** |
| 生产/原型视觉采集 | `node scripts/resources_visual_capture.mjs` → `capture_results.json`（历史归档，已退出基线库） | **ok=true，23 张 PNG**（生产 16 + 原型 7）；全部生产截图 `no_overflow_*=true`；`no_console_errors/no_page_errors/no_http_failures=true` |
| 静态与构建 | `format:check`、`lint`、`typecheck`（5/5）、`api:types:check`、`tokens:check`、`check:process-references`、`check:conventions`、`pnpm --filter @agentstudio/web build` | 全通过（API lint 2 条既有 warning、0 error；构建成功，仅既有 chunk size 提示） |

### 2.1 集成测试覆盖（4 用例）

1. 创建/列表/隔离：技能与提示词创建返回 201 与 `reference_count=0`；列表 `type/status/q` 过滤正确；跨类型允许同名（技能与提示词分别唯一）、同类型大小写/空白重名 409；另一用户不可见且跨用户 GET/PATCH/DELETE/引用均 404；`tool`/`mcp` 创建返回 `400 VALIDATION_ERROR`（`field=type`、`reason=unsupported_type`），数据库无占位行。
2. 变量与校验：提示词合法 `{{ topic }}` 通过并保留原正文；`{{ bad-name }}`、`{{}}`、未闭合 `{{`、嵌套、单变量 21 次等返回 400，错误含位置/变量/原因；名称 31 字、控制字符、说明 201 字、技能 20001 字/提示词 8001 字、未知字段均被拒。
3. 乐观锁与审计：`If-Match`/body `version` 更新成功并递增版本；过期 body 版本与过期/格式错误 `If-Match` 返回 409/400 且 `details.current` 正确；更新无字段、修改类型/传 `tool`/`mcp` 字段被拒；审计记录动作与变更字段，metadata 不含提示词正文；跨用户与随机 UUID 统一 404。
4. 引用与解绑：绑定技能/提示词的智能体使 `reference_count` 正确增加，`references` 返回 id/name/description/icon；删除技能使用 `array_remove` 并递增智能体版本、删除提示词置空 `prompt_id` 并递增版本；批量启用/停用/删除原子生效并只递增一次版本，包含不存在/跨用户 id 时整体回滚且返回 404；直接插入 `tool` 行验证列表 `unsupported` 分支并清理。

### 2.2 前端组件测试覆盖（7 用例）

- 页签/搜索/引用：技能与提示词切换、搜索空态与清空、引用弹窗展示智能体与 `/agents/:id` 链接；`?tab=prompts` 深链直接进入提示词页签。
- 创建技能：空表单内联报错且不调用接口；提交裁剪名称并创建成功、toast 与关闭弹窗；重复名 409 映射到名称字段并保持弹窗。
- 提示词变量：非法 `{{ bad-name }}` 即时展示“变量名不合法”并阻止提交；合法 `{{topic}}`/`{{ topic }}` 展示变量芯片计数并创建。
- 编辑提示词：携带资源版本号提交名称/说明/内容/状态；409 版本冲突展示顶部提示且保持弹窗。
- 删除与批量：删除弹窗显示引用智能体数并调用删除接口；批量启用与批量删除确认显示引用总数并携带正确 ids/action。

### 2.3 视觉采集实测

- 技能页签：真实加载 3 张卡片（会议纪要、销售周报、需求拆解），摘要“共 3 项技能”；需求拆解引用徽标为“引用 2”，销售周报显示“已停用”；1440 浅/深与 390 浅/深均无横向溢出。
- 提示词页签：3 张卡片，摘要“共 3 项提示词”，卡片 meta 为“系统提示词 · 1 个变量”；1440 浅/深与 390 浅/深均无横向溢出。
- 新建提示词弹窗：输入 `{{ bad-name }}` 显示“第 5 个字符处的变量名不合法：变量名只能包含字母、数字与下划线，且不能以数字开头”，1440 与 390 无横向溢出；改为合法变量后识别出 `topic ×2`、`audience ×1` 两个芯片。
- 引用弹窗：真实展示“引用「周报生成」的智能体”及绑定智能体“需求分析助手”，1440 与 390 无横向溢出；技能创建与批量选择（已选 2 项）截图均无溢出。
- 原型对照 7 张：技能列表 1440 浅/深、390 浅，提示词列表 1440 浅，新建提示词弹窗、引用弹窗与技能编辑弹窗 1440 浅；用于差异清单核对。

## 3. V-01 视觉差异清单

| 编号 | 原型 | 生产实现 | 处置 |
|---|---|---|---|
| V-RES-01 | 资源库含工具、外部服务、技能、提示词 4 个页签 | 当前仅提供技能、提示词 2 个页签；工具/MCP 类型由后端明确返回 `400 VALIDATION_ERROR (unsupported_type)`，无占位表或假入口 | 工具/MCP 模型、OpenAPI 导入与页签归 M4-13；不提前展示未实现能力 |
| V-RES-02 | 卡片底部提供“引用 N”和“更多”操作菜单 | 卡片底部直接展示“引用 N”“编辑”“删除”，不设“更多”菜单 | 保留全部真实操作并减少一次展开；批量模式仍可用，非功能缺口 |
| V-RES-03 | 新建技能支持导入 zip、在线创建、AI 生成，并可增加资源文件与文件列表 | 使用统一纯文本编辑器维护技能名称、说明与 `SKILL.md` 正文；无 zip 导入、多资源文件与 AI 生成 | M4-02 任务口径为技能/提示词 CRUD 与变量校验；不伪造导入/AI 生成入口，技能包导入与文件管理作为后续 UI 增强登记 |
| V-RES-04 | 新建提示词支持在线创建/AI 生成切换 | 不提供 AI 生成切换；提供实时变量识别与芯片、严格格式校验与字数计数 | AI 生成不在本任务契约内；实时校验为本轮增强，禁止假生成按钮 |
| V-RES-05 | 顶部说明“统一管理你的工具、外部服务、技能与提示词”，搜索占位“搜索资源” | 顶部说明“管理可复用的技能与提示词，在智能体中按需引用”，搜索占位按当前页签为“搜索技能/搜索提示词” | 文案与当前已实现的两类资源一致，避免暗示未开放的工具/外部服务已可管理 |
| V-RES-06 | 引用弹窗标题带数量 `（N）`，底部提供“编辑技能/提示词”+“关闭” | 标题为“引用「名称」的智能体”，描述行显示“技能/提示词 · N 个智能体正在引用”；底部仅“关闭”，条目提供“查看智能体”链接 | 信息等价、操作路径清晰；未增加重复的编辑入口，非功能缺口 |
| V-RES-07 | 复用原型全局导航与演示账号/演示对话数据 | 使用真实登录账号与真实 API 数据；左侧导航与服务端加载状态来自生产壳层 | 生产数据均来自真实用户创建，无演示种子；属既有壳层差异，不影响资源库页面验收 |

## 4. 边界、未完成项与风险

- **AC 口径**：AC-42 仅完成“技能/提示词页签、同类名称唯一、提示词变量校验、引用智能体数与编辑/删除”部分；工具/MCP 页签、四类工具创建、OpenAPI 解析、MCP `pending` 等仍归 M4-13，AC-42 保持未关闭。AC-43 要求的“无虚假工具状态”在本轮体现为不提供工具/MCP 占位实现、不写 `demo:true` 种子、不出现假连接；工具真实测试与 MCP 连接归 M4-13～M4-18。AC-48 清空业务数据归 M4-10。总体验收保持 **0/58**。
- **未完成/后续**：资源库工具/MCP 页签与资源模型（M4-13）、项目与资料/记忆（M4-03）、待办（M4-04）、智能体绑定 UI（M4-01 已具备后端绑定接口，前端绑定点与试运行归 M4-08）、资源库技能包导入/资源文件/AI 生成（原型增强项，未列入 M4-02 验收标准）。
- **环境与依赖**：本轮本地 VM 重置后重新安装 PG19+pgvector、构建 Redis 8.12.2、启动 MinIO/Vault 并重启 API 18082 与 Web 预览 14173；视觉采集使用真实 PG/Redis/Vault/MinIO 与真实 API，无 mock；测试结束后临时用户由脚本清理。
- **无新增人类阻塞**：M4a 当前可执行任务（M4-03、M4-04 等）无外部前置。既有外部阻塞不变（测试域名/HTTPS、M4 gVisor/Firecracker 节点池、M5 生产 KMS/托管对象存储/法务/备案/渗透/供应商合同/go-no-go、真实第三方 OAuth 如需、真实第三方 rerank Key 如需公网实调）。
- **下一任务**：`M4-03` 项目、资料、记忆、归档与删除解绑（依赖 M2-08、M3-09 均已满足）；可并行候选 `M4-04` 待办、重复规则、看板/日历/列表与计数（依赖 M2-07 已满足）。M4-05 依赖 M4-01～M4-04 尚未解锁。

## 5. 提交与远程 CI

- 功能、测试、报告与视觉资产提交：`d0a33bf`（`feat(resources): add skill and prompt resource library`），已推送 `develop`。
- 远程 CI：run `51082395422`（https://github.com/CJLOdyssey/agent-studio-personal/actions/runs/51082395422），`quality-gate` 与 `integration-tests` 双 job success；新增资源库集成测试 step 通过。