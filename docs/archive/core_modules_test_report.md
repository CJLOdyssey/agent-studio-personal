# 核心模块单元与集成测试报告（M4-05）

> 执行日期：2026-12-23（Asia/Shanghai）
> 测试范围：智能体、资源库、项目、待办及其跨模块知识库删除回归
> 依据：`docs/task_breakdown.md` M4-05、`docs/acceptance_criteria.md` AC-18/19/23/24/38/39/40/42、`docs/ai_execution_prompt.md`

## 1. 结论

**M4-05 按任务范围完成：定向单元测试 46/46，真实依赖集成测试 23/23（7 个文件），静态检查全部通过；新增 1 个删除知识库引用与快照保留回归、1 组重复待办并发完成唯一性和越权完成/重开 404 断言。未发现需修改产品代码的缺陷。**

| 任务要求 | 结论 | 主要证据 |
|---|---|---|
| ① 名称/变量/参数校验、归档/恢复/删除解绑、重复待办日期算法与唯一性 | 通过 | 单元测试 46/46；集成测试 `m4_04_todos.integration.test.ts` 3/3（含 4 并发完成只生成 1 个下一次实例）；`m4_03_projects.integration.test.ts` 7/7（归档 409、恢复可用、删除解绑）；`resources.integration.test.ts` 4/4（删除/批量解绑） |
| ② 越权访问返回 404 | 通过 | 四模块跨用户 CRUD/嵌套资源/引用/聊天越权断言均为 404；新增项目与智能体跨用户聊天 404、待办跨用户完成/重开 404 |
| ③ 输出测试报告 | 通过 | 本报告 `docs/archive/core_modules_test_report.md` |
| ④ 删除知识库后回归智能体/项目引用移除与旧快照保留 | 通过 | 新增 `knowledge_base_reference_snapshot.integration.test.ts` 1/1；`m3_10_lifecycle.integration.test.ts` 3/3（删除取消运行中重建） |

**范围边界**：本轮只新增/加强测试与 CI 命令，未改动生产实现。AC-18/19 的定时任务与成果、归档暂停任务，AC-42 的工具/MCP 四类资源，以及 AC-39/40 的浏览器级最终验收仍分别由 M4-07/M4-09/M4-12/M4-13/M4-06 承担；总体验收保持 0/58，不提前关闭完整 AC。

## 2. 测试环境与资产

| 项目 | 本轮实际配置 |
|---|---|
| 运行环境 | Linux 云主机；Node 24.24.0（本地 engine 提示要求 ≥26.15.1，未阻断测试与构建；远程 CI 使用项目配置） |
| 真实依赖 | PostgreSQL 19.0 + pgvector 1.0.0、Redis 6.0.16、MinIO、Vault 2.2.2 dev（transit key 已初始化） |
| 数据库 | 新库应用全部 15 个迁移（`0001`～`0015`），集成测试真实执行 API、Worker、SQL、RLS、对象存储与 KMS |
| 网络出口边界 | 嵌入/聊天供应商经本地 OpenAI 兼容真实 HTTP 契约服务，仅替换外部网络出口；鉴权、SSE、引用、检索、Worker、数据库与审计均为真实链路 |
| 本轮新增 | `apps/api/src/kb/knowledge_base_reference_snapshot.integration.test.ts` |
| 本轮加强 | `apps/api/src/todos/m4_04_todos.integration.test.ts`（并发完成唯一性、跨用户完成/重开 404） |
| 接入 CI | `package.json` 的 `test:integration:m4` 与 `.github/workflows/ci.yml` 集成 step 均加入新回归文件 |

## 3. 定向单元测试：46/46 通过

命令：

```bash
node ./node_modules/vitest/vitest.mjs run \
  packages/contracts/src/resources.test.ts \
  apps/api/src/agents/agents_validation.test.ts \
  apps/api/src/resources/resources_validation.test.ts \
  apps/api/src/projects/projects_validation.test.ts \
  apps/api/src/chat/project_context.test.ts \
  apps/api/src/todos/todos_validation.test.ts
```

结果：6 个文件、46 个用例全部通过，耗时 16.91s。

| 文件 | 用例数 | 覆盖重点 |
|---|---:|---|
| `packages/contracts/src/resources.test.ts` | 3 | 提示词 `{{ variable }}` 平铺变量、空白处理、非法变量名/未闭合/嵌套/重复次数上限与字符位置 |
| `apps/api/src/agents/agents_validation.test.ts` | 18 | 名称去空白/Unicode/30 字上限/空名/引号尖括号反引号控制字符；说明与系统提示词上限；未知创建字段；`history_turns` 整数与 0–50 边界；版本体与未知更新字段；模型参数按能力清洗（不支持温度移除、思考/上下文档位裁剪、温度步长对齐、推理模式抑制温度、`null` 显式重置、非法结构、全局上下限、`max_tokens` 整型/越界、ID 去重保序）；`If-Match` 解析 |
| `apps/api/src/resources/resources_validation.test.ts` | 6 | 技能/提示词名称与字符长度；说明长度；分类型内容上限与提示词占位符校验；列表筛选与非法类型；版本头；未知创建/更新字段与空批量选择 |
| `apps/api/src/projects/projects_validation.test.ts` | 8 | 创建规范化与未知字段/长度；部分更新拒绝服务端字段；记忆长度、控制字符与去空白判重；资料关联输入与知识库集合；列表默认值及绑定排序的游标；图标/色调派生与归档冲突；文本/代码后缀与超限；UTF-8 替换、摘录 6000 码点与二进制识别 |
| `apps/api/src/chat/project_context.test.ts` | 5 | 知识库 ID 合并优先级/去重/上限 10；空上下文返回 null；指令/记忆/资料分层与不可信边界；每次请求随机边界并转义伪造闭合标签；项目指令截断 1000 字 |
| `apps/api/src/todos/todos_validation.test.ts` | 6 | 每月月末截断与跨年（含闰年）；每天/每周推进与 `none`；Asia/Shanghai 自然日跨 UTC 零点；标题/备注规范化与默认值；非法日期、控制字符、空标题、未知字段；更新清空与未知字段拒绝 |

## 4. 真实依赖集成测试：23/23 通过

| 文件 | 用例数 | 结果 | 耗时 | 覆盖重点 |
|---|---:|---|---:|---|
| `apps/api/src/agents/m4_01_agents.integration.test.ts` | 3 | 通过 | 20.50s | 名称/重名/归属/审计；模型能力边界、引用校验、记忆轮数与乐观锁；改名/删除保留历史名称快照；删除知识库解绑智能体、版本递增与引用接口 404；跨用户 CRUD/聊天 404 |
| `apps/api/src/resources/resources.integration.test.ts` | 4 | 通过 | 14.03s | 技能/提示词创建、筛选、隔离与同类唯一；占位符错误、乐观锁与审计；引用查询、删除解绑与版本递增；批量启用/停用/删除原子性与仅解绑一次；跨用户 CRUD/批量/引用 404 |
| `apps/api/src/projects/m4_03_projects.integration.test.ts` | 7 | 通过 | 19.65s | 项目 CRUD/分页/色调/归属/审计；资料上传/摘录/上限/判重/清理与记忆；知识库关联/替换/越权；项目指令、记忆、资料与知识库引用注入；归档写拦截 `PROJECT_ARCHIVED`、清空上下文继续与恢复；删除项目保留会话并将 `project_id` 置空；删除知识库移除项目关联 |
| `apps/api/src/todos/m4_04_todos.integration.test.ts` | 3 | 通过 | 20.69s | 输入校验、归属、幂等创建与审计；范围/搜索/项目/排序筛选、项目计数与隔离；重复待办每天/每周/每月/月末/闰年、同键重放、无关键重复完成、重开不撤下一次；**4 个不同幂等键并发完成仅生成 1 个下一次实例**；跨用户 GET/PATCH/DELETE/**complete**/**reopen** 全部 404 |
| `apps/api/src/kb/knowledge_base_reference_snapshot.integration.test.ts`（新增） | 1 | 通过 | 21.15s | 删除知识库后智能体/项目解绑、文档/分段/测试历史清除、404、删除审计 `unbound_agent_count=1`/`unbound_project_count=1`、引用快照保留、旧对话继续、跨用户聊天与引用详情 404 |
| `apps/api/src/kb/m3_10_lifecycle.integration.test.ts` | 3 | 通过 | 23.46s | 部分重建失败恢复、stale 超时审计与重试；删除运行中重建取消、数据级联与审计 |
| `apps/api/src/infra/migrate.integration.test.ts` | 2 | 通过 | 2.53s | 新库应用 15 个迁移且重跑幂等；篡改已应用迁移被拒绝 |

总计：7 个文件、23 个用例全部通过。逐文件命令均为：

```bash
RUN_INTEGRATION=1 node --env-file=.env.test \
  ./node_modules/vitest/vitest.mjs run <测试文件路径>
```

### 4.1 新增：删除知识库后的引用移除与快照保留

场景链路：创建知识库并索引文档（`mixed` 检索）→ 关联项目并添加记忆 → 创建智能体并绑定知识库 → 项目内带智能体发起 SSE 对话并产生 `[1]` 引用 → 删除知识库 → 验证解绑、快照和继续对话。

| 阶段 | 实际断言 |
|---|---|
| 删除前 | 项目 `kb_ids` 含目标知识库；智能体 `kb_ids` 含目标知识库且版本为 2；搜索测试有命中并写入 `kb_test_history`；SSE 事件以 `done` 结束，`citations[1]` 含原始 `kb_id/doc_id/chunk_id/kb_name/doc_name/seq/excerpt`；`message_citations` 行与 `conversations.agent_name_snapshot` 已落库 |
| 删除与级联 | `DELETE /v1/knowledge-bases/:id` 返回 204；知识库、`kb_documents`、`kb_chunks`、`kb_test_history`、`project_kbs` 计数全部为 0；知识库详情、`/agents` 引用、文档详情、搜索测试均返回 404；审计 `kb.delete` 记录 `document_count=1`、`unbound_agent_count=1`、`unbound_project_count=1` |
| 智能体/项目解绑 | 智能体详情 200，`kb_ids=[]`，版本由 2 递增为 3；项目详情 200，状态仍 `active`，`kb_ids=[]`；原有项目记忆仍可读取，删除后仍可新增记忆 |
| 旧快照保留 | `messages.citations` JSONB 快照仍保留原 `kb_id/doc_id/chunk_id`、名称、段落、摘录；`message_citations` 外键被置空但 `kb_name/doc_name/chunk_seq/score/excerpt` 保留；消息列表仍返回原引用快照；引用详情 200，`kb_id/doc_id/chunk_id=null`、`content=null`、`content_source="deleted"`；智能体再次改名后，旧会话与旧消息的 `agent_name_snapshot` 仍为旧名称 |
| 继续对话 | 删除后继续原项目会话返回 200，上游提示包含项目指令与项目记忆、不包含 `<references>` 与已删知识库名；新助手消息 `citations=[]`；旧引用详情仍可读取 |
| 越权 | 跨用户访问智能体、项目、知识库删除均 404；跨用户使用自有模型发起项目/智能体对话均 404；跨用户读取会话消息与引用详情均 404 |

### 4.2 并发完成唯一性与越权补强

`m4_04_todos.integration.test.ts` 在原有重复规则用例中增加：

- 对 `due_date=2027-05-31` 的每月重复待办同时发出 4 个完成请求（不同幂等键）→ 4 个响应均 200，返回同一个 `next_todo.id`，仅 1 个响应 `next_todo_created=true`，下一次 `due_date=2027-06-30`，数据库 `WHERE repeat_of=$1` 仅 1 行。
- 跨用户对同一待办执行 `POST /complete`、`POST /reopen` 均返回 404，补齐完成/重开入口的越权覆盖。

## 5. 越权 404 覆盖矩阵

| 模块 | 已验证的跨用户/不存在访问 | 证据文件 |
|---|---|---|
| 智能体 | `GET/PATCH/DELETE /v1/agents/:id`；跨用户模型/知识库/提示词/技能引用校验；`GET /v1/knowledge-bases/:id/agents`；`POST /v1/chat/stream` 带他人 `agent_id`；删除后再访问 | `m4_01_agents.integration.test.ts`、`knowledge_base_reference_snapshot.integration.test.ts` |
| 资源库 | 列表隔离；`GET/PATCH/DELETE /v1/resources/:id`；`GET /v1/resources/:id/references`；`POST /v1/resources/bulk` 含他人资源；随机 UUID 与非法 UUID | `resources.integration.test.ts` |
| 项目 | 列表隔离；`GET/PATCH/DELETE /v1/projects/:id`；`POST /archive`；资料列表/关联、记忆列表/新增、知识库关联、项目会话分页；关联他人/不存在知识库；他人 `project_id` 发起对话；非法 UUID | `m4_03_projects.integration.test.ts`、`knowledge_base_reference_snapshot.integration.test.ts` |
| 待办 | 列表隔离；`GET/PATCH/DELETE /v1/todos/:id`；`POST /complete`、`POST /reopen`；关联他人项目/不存在会话；删除后再访问 | `m4_04_todos.integration.test.ts` |
| 知识库引用回归 | 跨用户删除知识库、读取他人会话消息与引用详情、使用他人智能体/项目发起对话 | `knowledge_base_reference_snapshot.integration.test.ts` |

## 6. 验收条款映射与边界

| 条款 | 本轮结论 | 证据与剩余边界 |
|---|---|---|
| AC-18 项目上下文与归档 | 后端通过；完整 AC 未关闭 | 项目指令/记忆/资料/知识库注入、归档后新建对话/待办/资料/记忆/知识库关联 409、恢复后可用均有真实依赖测试；定时任务创建、归档禁用 UI 与任务侧仍归 M4-07/M4-09/M4-12 |
| AC-19 删除项目解绑 | 项目/对话/待办侧通过；完整 AC 未关闭 | 删除项目保留对话且 `project_id=null`，待办解绑并审计；任务/成果对象尚未建表，归 M4-07/M4-09 |
| AC-23 待办完成与重复 | 算法与唯一性通过 | 每周 2026-12-31→2027-01-07、每月 2026-01-31→2026-02-28、闰年 2028-01-31→2028-02-29、每日跨年、重复完成、无关键重放、4 并发仅 1 个下一次；浏览器视觉/交互证据见 `docs/archive/workspace_ui_report.md`，最终跨任务回归归 M4-06 |
| AC-24 看板与计数 | 数据层计数通过 | 项目 `counts` 实时派生与隔离通过；浏览器拖拽/计数同步证据见 `docs/archive/workspace_ui_report.md`，最终回归归 M4-06 |
| AC-38 删除知识库 | 跨里程碑引用移除子句回归通过 | 文档/分段/测试历史清除、知识库/智能体引用/项目引用移除、再访问 404、删除取消运行中重建（`m3_10` 3/3）、旧引用快照与继续对话均通过；完整验收汇总留给后续门禁 |
| AC-39 智能体名称校验 | 后端校验与历史快照通过 | 空名/超长/非法字符/重名与乐观锁测试；改名/删除后历史会话与消息快照不回溯；浏览器最终验收归 M4-06 |
| AC-40 模型参数约束 | 后端参数能力清洗通过 | 不支持温度移除、`max_tokens` 裁剪、记忆轮数非法值拒绝、模型参数 warnings；浏览器最终验收归 M4-06 |
| AC-42 四类资源 | 技能/提示词部分通过 | 名称唯一、提示词变量 `{{topic}}` 通过、非法变量报错、批量与引用解绑；工具/MCP 四类、OpenAPI 解析与授权归 M4-13～M4-18，完整 AC 未关闭 |

## 7. 静态检查与测试资产修正

| 检查 | 结果 |
|---|---|
| `pnpm run format:check` | 通过（全部匹配文件使用 Prettier 样式） |
| `pnpm --filter @agentstudio/api lint` | 0 error，2 条既有 warning（125 文件） |
| `pnpm --filter @agentstudio/web lint` | 0 error，1 条既有 warning（73 文件） |
| `pnpm --filter @agentstudio/api typecheck` | 通过 |
| `pnpm --filter @agentstudio/web typecheck` | 通过 |
| `pnpm --filter @agentstudio/api build` | 通过 |
| `pnpm run check:process-references` | 通过（扫描 198 个运行时源文件/脚本） |
| `git diff --check` | 通过，无空白错误 |

**产品缺陷 0 项，未修改生产代码。** 新增测试调试中修正的测试夹具问题：

1. `POST /v1/agents` 只接受基础创建字段，模型/知识库/记忆轮数需创建后通过 `PATCH /v1/agents/:id` 绑定 → 按真实接口契约调整测试步骤，不涉及产品改动。
2. 搜索配置 `search_mode` 枚举为 `embedding|full_text|mixed` → 使用 `mixed` 并关闭重排以稳定触发引用，未放宽断言。

## 8. 复现命令

```bash
# 定向单元测试
node ./node_modules/vitest/vitest.mjs run \
  packages/contracts/src/resources.test.ts \
  apps/api/src/agents/agents_validation.test.ts \
  apps/api/src/resources/resources_validation.test.ts \
  apps/api/src/projects/projects_validation.test.ts \
  apps/api/src/chat/project_context.test.ts \
  apps/api/src/todos/todos_validation.test.ts

# 真实依赖集成（逐文件或统一通过根脚本）
pnpm run test:integration:m4
RUN_INTEGRATION=1 node --env-file=.env.test \
  ./node_modules/vitest/vitest.mjs run apps/api/src/kb/m3_10_lifecycle.integration.test.ts
RUN_INTEGRATION=1 node --env-file=.env.test \
  ./node_modules/vitest/vitest.mjs run apps/api/src/infra/migrate.integration.test.ts
```

**未完成项与人类动作**：无新增人类阻塞；既有外部阻塞不变（测试域名/HTTPS、M4 gVisor/Firecracker、M5 生产 KMS/托管对象存储/法务备案/渗透测试/供应商合同/go-no-go、真实第三方 OAuth/rerank Key 如需）。D14 黄金集双人复核与每轮 20% 人工盲评仍待人类完成；M3-04 UI 扩展缺口处置仍待确认。