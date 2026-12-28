# 智能体 CRUD、参数约束与历史快照交付报告（M4-01）

> 注（2026-12-29）：文中历史里程碑截图与采集结果已退出视觉基线库（现行基线只保留页面锚层、组件层与 scope 内横切组），正文证据路径已降为文件名，需要时从 git 历史取回。

> 日期：2026-12-22；范围：M4-01（M4a 首个任务）。结论：**任务级验证通过**，真实后端与真实浏览器采集均通过；不提前关闭完整 AC-39/AC-40/AC-41 或总体验收（保持 0/58）。

## 1. 交付内容

### 1.1 后端与数据

- 迁移 `apps/api/migrations/0013_agents.sql`：新增 `resources`（`skill`/`prompt`/`tool`/`mcp` 及启用状态、类型化内容约束、同类名称唯一、RLS 与运行时角色授权）与 `agents`（名称 1–30 字符且禁止引号/尖括号/反引号/控制字符、说明 ≤200、系统提示词 ≤8000、模型参数 JSON 对象、记忆轮数 0–50、绑定知识库 ≤10、工具 ≤20、MCP ≤10、版本号；同类名称忽略大小写唯一；`conversations(agent_id,user_id)` 与 `usage_events.agent_id` 删除时置空保留历史快照）。
- `apps/api/src/agents/agents_validation.ts`：名称/说明/系统提示词/历史轮数严格校验；`model_params` 清洗纯函数按模型能力保留或剔除 `thinking_level`/`temperature`/`max_tokens`/`context_tier`，按范围与步长裁剪/取整并产出 `warnings`；`If-Match` 版本头解析（支持 `3`、`"3"`、`W/"3"`）。
- `apps/api/src/agents/agents_service.ts` + `agents_controller.ts`：`GET/POST /v1/agents`、`GET/PATCH/DELETE /v1/agents/:id`；统一 404（不存在、非法 UUID、跨用户均不泄露存在性）；创建/更新名称去重 409；乐观锁冲突 409 返回 `details.current`；`kb_ids`/`skill_ids`/`prompt_id`/`tool_ids`/`mcp_ids` 归属与状态校验、模型归属与 `chat` 类型校验、绑定启用工具但模型不支持工具调用返回 `400 MODEL_TOOL_UNSUPPORTED`；删除硬删并保留会话/用量历史；审计 `agent.create`/`agent.update`/`agent.delete`（更新不记录提示词正文）。
- 引用解绑与历史快照：删除知识库时事务内从所有智能体 `kb_ids` 移除并递增版本、写 `unbound_agent_count` 审计；新增 `GET /v1/knowledge-bases/:id/agents` 引用摘要；模型清理时同步递增受影响智能体版本；`POST /v1/chat/stream` 校验 `agent_id` 归属，并在会话与用户/助手消息写入 `agent_name_snapshot`，改名不回溯旧会话/旧消息，删除后保留快照。
- 契约同步：`docs/openapi.yaml` 增加 PATCH `If-Match` 头和 `version`、`model_params` 允许未知键、`Agent.warnings`；运行生成脚本刷新 `apps/web/src/api/api_types.ts`。

### 1.2 前端

- `apps/web/src/api/endpoints.ts` 新增 `Agent` 等类型导出与 `agentsApi`（列表/详情/创建/更新/删除，更新携带 `If-Match`）。
- `/agents` 列表页：真实加载/错误重试/空态/搜索空态；搜索名称与说明；卡片展示首字图标、名称、说明、模型、知识库数量、更新时间；新建弹窗（名称/说明即时本地校验、重名 409 字段错误、提交防重、成功后跳转详情并提示）；删除确认说明保留快照。
- `/agents/:id` 详情页：基本信息、系统提示词（8000 字计数）、对话模型选择（跟随默认或本人 chat 模型，含禁用/缺失提示）、模型参数（思考强度/温度/回复上限/上下文长度按模型能力条件展示，`supports_temperature=false` 隐藏并清除温度，`temperature_requires_reasoning_off` 时提示温度不生效，超模型最大输出就地提示裁剪）、记忆轮数 0–50 整数校验、知识库多选（最多 10 个，满额禁用未选项，已选标签可移除）；420ms 防抖自动保存与手动重试，保存中继续编辑不会覆盖新输入；409 版本冲突停止自动重试并可加载最新配置；后端 `warnings` 横幅逐条展示并同步归一化后的参数值；删除确认后返回列表。
- 路由：`apps/web/src/app.tsx` 将 `/agents` 从占位页切换为真实页面并新增 `/agents/:id`。

### 1.3 CI 与证据资产

- 根 `package.json` 新增 `test:integration:m4`；`.github/workflows/ci.yml` 在 `integration-tests` job 新增独立 step 运行 `apps/api/src/agents/m4_01_agents.integration.test.ts`（真实 PostgreSQL/Redis/MinIO/Vault）。
- 新增 `scripts/agents_visual_capture.mjs`：启动真实 API + 构建后预览，经真实验证码登录创建真实用户、供应商、模型、知识库与智能体，完成生产页面 1440/390 浅色/深色截图，并采集原型对照截图；结束后清理测试用户。

## 2. 验证证据

| 验证项 | 命令 / 资产 | 结果 |
|---|---|---|
| 参数校验单元测试 | `apps/api/src/agents/agents_validation.test.ts` | **18 / 18 通过** |
| 后端真实依赖集成测试 | `RUN_INTEGRATION=1 node --env-file=.env.test ./node_modules/vitest/vitest.mjs run apps/api/src/agents/m4_01_agents.integration.test.ts` | **3 / 3 通过**（tests 3.40s，总耗时 15.11s） |
| 前端页面组件测试 | `apps/web/src/features/agents/agents_pages.test.tsx`（jsdom + Testing Library） | **12 / 12 通过** |
| 生产/原型视觉采集 | `node scripts/agents_visual_capture.mjs` → `capture_results.json`（历史归档，已退出基线库） | **ok=true，17 张 PNG**；全部 `no_overflow_*=true`；`no_console_errors/no_page_errors/no_http_failures=true` |
| 静态与构建 | `format:check`、`lint`（5 包 0 warnings/0 errors）、`typecheck`（5/5）、`api:types:check`、`tokens:check`、`check:process-references`（175 文件）、`build`（Web 构建成功） | 全通过 |

### 2.1 集成测试覆盖（3 用例）

1. 名称空/31 字/非法字符 400 且字段原因正确；创建携带额外字段被拒绝；合法创建裁剪名称与说明、默认记忆轮数 6、版本 1；大小写与空白重名 409；跨用户 `prompt_id` 拒绝；跨用户 GET/PATCH/DELETE 与随机 UUID 同为 404；审计仅成功记录。
2. `history_turns` `-1`/`1.5`/`51` 400 且不落库；提示词 8001、说明 201 被拒；绑定模型/知识库/技能/提示词并传超范围参数后按能力裁剪（温度 1.55→1.2、`max_tokens` 5000→4096、移除未知 `top_p` 与不支持上下文档位）并返回 warnings；切换无温度模型后自动移除思考档位与温度；非法模型/11 个知识库/跨用户或不存在绑定对象分别 400；过期 body 版本、过期 `If-Match` 409 且 `details.current` 正确；非法/不匹配/弱 `If-Match` 行为；空更新 400；审计元数据不含提示词正文。
3. 创建真实知识库/智能体并通过真实 `POST /v1/chat/stream` 走完 SSE；会话与消息写入原名称快照；改名后旧会话与旧消息保留旧名、新会话用新名；跨用户 `agent_id` 聊天 404；删除智能体后会话/消息快照仍在且 `agent_id` 为空；删除知识库自动解绑多个智能体、版本递增、引用接口同步、审计计数正确。

### 2.2 前端组件测试覆盖（12 用例）

- 创建弹窗：非法字符/超长/空名称就地报错且不调用接口；合法提交裁剪并跳转详情与 toast；重名 409 保持弹窗并展示字段错误。
- 列表：搜索、搜索空态与清空、删除确认与 toast、空态、加载失败重试。
- 详情：记忆轮数 `51`/`1.5`/`-1` 与 8001 提示词阻止自动保存；自动保存携带版本号、展示后端 warnings 并把输入同步为裁剪值；无温度模型隐藏温度且切换模型剔除不支持参数；版本冲突停止自动重试并可加载最新配置；知识库最多 10 个与移除；删除确认并返回列表；缺失智能体错误态；保存进行中继续编辑保持脏状态并在完成后以新版本补保存。

### 2.3 视觉采集实测

- 列表：2 张卡片、摘要“共 2 个智能体”、搜索框与新建入口真实可用；1440 浅/深、390 浅/深 无横向溢出。
- 创建弹窗：输入 `A<bad` 即时展示“名称不能包含引号、尖括号、反引号或控制字符”；1440 与 390 无横向溢出。
- 详情：模型、思考强度 `high`、温度 `1.2`、回复上限 `4096`、记忆轮数 `8`、上下文 `128k`、已选知识库 `2/10` 均来自真实接口；将回复上限改为 `9000` 后自动保存返回 warning“回复上限超过模型最大输出（4096），已裁剪为 4096”，输入框同步为 `4096`，横幅可见；1440 浅/深、390 浅/深 无横向溢出。

## 3. V-01 视觉差异清单

| 编号 | 原型 | 生产实现 | 处置 |
|---|---|---|---|
| V-AGENT-01 | 列表页含“批量管理”按钮与卡片“对话”快捷按钮 | 列表页不含批量管理与快捷对话，仅提供搜索、新建、配置、删除 | 批量管理不在 M4-01 范围；从列表进入对话随智能体运行时接入（M4-08 前后）补齐，避免假入口 |
| V-AGENT-02 | 详情页右侧为 FastGPT 风格本地模拟调试面板，含模板选择与知识库/技能/工具/MCP 资源选择 | 详情页右侧为真实配置摘要卡；仅开放知识库绑定，未渲染技能/提示词/工具/MCP 选择器，无试运行面板 | 试运行归 M4-08，资源库归 M4-02，工具/MCP 归 M4-13；不展示未实现能力或假数据 |
| V-AGENT-03 | 详情页“更多设置”含定时任务/触发条件/虚拟机（暂未开放） | 未渲染未开放区域 | 不在 M4-01 契约内，避免死入口 |
| V-AGENT-04 | 详情页顶部面包屑显示“我的智能体 / 智能体名称” | 面包屑固定“我的智能体 / 智能体详情”，页面主标题显示智能体名称 | 沿用既有路由标题映射；不影响操作，可在后续统一壳层标题增强 |
| V-AGENT-05 | 新建弹窗含提示词模板选择等更多字段 | 仅名称与说明，含即时校验与重名字段错误 | 创建契约当前仅接受 `name/description/prompt_id`，模板库依赖 M4-02 |

## 4. 边界、未完成项与风险

- **任务范围边界**：M4-01 完成智能体 CRUD、参数约束与历史快照持久化；**未**将 `system_prompt`/`model_params`/`history_turns`/`kb_ids` 装配到正式对话运行时（智能体试运行与消息中心装配归 M4-08，运行时工具校验归 M4-13）；正式对话入口仍只做 `agent_id` 归属校验与快照写入。
- **AC 子句边界**：AC-38 的“删除知识库移除智能体引用”子句已在真实接口/集成/浏览器验证；项目引用移除子句尚待 M4-03/M4-05 回归，AC-38 仍保持未关闭。AC-39/AC-40/AC-41 的完整验收在 M4-05/M4-06 全链路与门禁中统一判定，本轮不提前计入总体验收（0/58）。
- **未完成/后续**：资源库技能/提示词 CRUD（M4-02）、项目与待办（M4-03/M4-04）、试运行与消息中心（M4-08）、工具/MCP（M4-13）；列表批量管理未做。
- **外部阻塞（不变）**：测试域名与 HTTPS、M4 gVisor/Firecracker 节点池、M5 生产 KMS/托管对象存储/法务/备案/渗透/供应商合同/go-no-go、真实第三方 OAuth（如需）、D14 全量黄金集双人复核与 20% 人工盲评（pending_human）。M4a 当前任务无外部阻塞。

## 5. 提交与远程 CI

- 代码/测试/报告/视觉资产提交：`78c49fe`（`feat(agents): add agent CRUD, parameter validation and history snapshots`）；迁移集成测试期望同步：`8ae29dd`（`test(infra): include agent tables in migration expectations`）。
- 远程 CI：run `51066999581`（https://github.com/CJLOdyssey/agent-studio-personal/actions/runs/51066999581），`quality-gate` 与 `integration-tests` 双 job success，新增 agent CRUD 集成 step 通过。首次 run `51065889636` 在 `migrate.integration.test.ts` 暴露迁移数量 12→13 与新表 `agents`/`resources` 期望未同步，修正后本地 2/2 回归并重跑通过。
