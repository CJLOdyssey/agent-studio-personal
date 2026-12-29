# 06 · 工作台模块配置真实性核验（项目 / 待办 / 成果 / 定时任务）

**结论**：0 处配置不成立；1 处白名单缺口（06-W2，P2，项目资料上传未声明可接受类型）；21 个字段行已确认真实。这一块几乎所有字段都进了 prompt 装配或调度执行，属于"看起来花哨但底下真跑"的类型。**2026-12-28 处置**：项目资料上传白名单已归一到 `packages/contracts/src/attachments.ts`（固定 20 项基线与 `isProjectFileExtensionAllowed`，`files_validation.ts` 与 `projects_service.ts` 不再各自维护常量）；项目上下文块已收敛到 `packages/contracts/src/prompt_context.ts` 的 `buildProjectContextBlock`/`escapeUntrustedBoundary`，API 对话与 Worker 定时任务共用同一实现，守卫见 `apps/api/src/files/attachment_accept_single_source.test.ts`、`apps/api/src/chat/project_context.test.ts`。06-W2 的前端 `accept` 缺口不在本批范围，仍按原记录保留。

**入口**：`/`（工作台：今日/看板/日历）、`/projects/:id`（项目详情：资料/记忆/知识库/对话/成果/定时）、`/todos`、`/artifacts`、`/scheduled`
**代码**：`apps/web/src/features/workspace/*`、`apps/api/src/{projects,todos,artifacts,scheduled}/*`、`apps/api/src/chat/project_context.ts`、`apps/worker/src/scheduled_tasks_executor.ts`

**复现命令**：

```bash
sed -n 553,566p apps/web/src/features/workspace/project_detail_page.tsx   # 无 accept
grep -n "PROJECT_FILE_" apps/api/src/files/files_validation.ts
grep -n "function buildProjectBlock" -A 30 apps/worker/src/scheduled_tasks_executor.ts
```

---

## 一、项目（6 项真实 + 1 项白名单缺口）

| 字段                       | ① 请求体                                                                                                      | ② 落库                                                                                   | ③ 业务读取                                                                                                                                                                                                                                                                                                    | 判定                 |
| -------------------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| `name` / `description`     | 有（`apps/web/src/features/workspace/project_detail_page.tsx:157-160`）                                       | `projects`                                                                               | 展示、列表排序                                                                                                                                                                                                                                                                                                | 真实                 |
| `instructions`（项目指令） | 有（同 `:160`）                                                                                               | 落库                                                                                     | 对话：拼进 system 并截断 1000 字符（`packages/contracts/src/prompt_context.ts:48-51`），装配点 `apps/api/src/chat/chat.service.ts:1397`；定时任务：同一实现（`apps/worker/src/scheduled_tasks_executor.ts:541`）                                                                                              | 真实                 |
| `status = archived`        | 有（归档）                                                                                                    | 落库                                                                                     | 归档后：关联定时任务置 `paused_by_project_archive`（`apps/api/src/scheduled/scheduled_service.ts:484` 与 worker 执行前拦截 `apps/worker/src/scheduled_tasks_executor.ts:521-524`）；详情页操作禁用（`apps/web/src/features/workspace/project_detail_page.tsx:74` 的 `archived` 派生与 `:176-181` 的禁用分支） | 真实                 |
| 项目记忆（增删）           | 有                                                                                                            | `project_memories`                                                                       | 每次对话与定时任务都注入，随机边界包裹（`packages/contracts/src/prompt_context.ts:57-60`；`apps/worker/src/scheduled_tasks_executor.ts:541`）                                                                                                                                                                 | 真实                 |
| 项目资料（`file_id`）      | 有                                                                                                            | `project_files`                                                                          | 上传时抽取正文（≤6000 字符，`apps/api/src/files/files_validation.ts:155-164`），对话注入摘要（`packages/contracts/src/prompt_context.ts:62-73`）                                                                                                                                                              | 真实                 |
| 项目知识库 `kb_ids`        | 有                                                                                                            | `project_kbs`                                                                            | 与输入区所选库合并检索（`apps/api/src/chat/chat.service.ts:1345`（`mergeKbIds` 合并项目库，检索在 `:1200`）；定时任务 `apps/worker/src/scheduled_tasks_executor.ts:536-559`）                                                                                                                                 | 真实                 |
| 项目资料上传的类型声明     | 前端 `<input type=file>` **无 `accept`**（`apps/web/src/features/workspace/project_detail_page.tsx:557-565`） | 后端 20 项扩展名 + 512 KB + 最多 10 个（`apps/api/src/files/files_validation.ts:13-15`） | —                                                                                                                                                                                                                                                                                                             | **白名单缺口 06-W2** |

## 二、待办（6 项真实）

| 字段                                      | 请求体 | 落库            | 读取点                                                                                                                 | 判定 |
| ----------------------------------------- | ------ | --------------- | ---------------------------------------------------------------------------------------------------------------------- | ---- |
| `title` / `notes` / `priority` / `status` | 有     | `todos`         | 列表/看板/日历、计数联动                                                                                               | 真实 |
| `due_date`                                | 有     | 同上            | 日历视图、逾期计算                                                                                                     | 真实 |
| `repeat`（none/daily/weekly/monthly）     | 有     | 同上            | 完成时生成下一次，`ON CONFLICT (repeat_of, due_date) DO NOTHING` 幂等（`apps/api/src/todos/todos_service.ts:345-355`） | 真实 |
| `subtasks[]`                              | 有     | `todo_subtasks` | 详情抽屉勾选、完成度                                                                                                   | 真实 |
| `linked_conversation_id`                  | 有     | 同上            | 抽屉跳转会话（`apps/web/src/features/workspace/todo_drawer.tsx:214`）                                                  | 真实 |
| `version`（并发控制）                     | 有     | 同上            | 409 冲突处理                                                                                                           | 真实 |

## 三、成果（artifact）与定时任务（scheduled，9 项真实）

| 字段                                                                                 | 请求体     | 落库                                                                                                                                             | 读取点                                                                                                                                                   | 判定                   |
| ------------------------------------------------------------------------------------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| 成果 `name` / `content` / `summary`                                                  | 有         | `artifacts` + `artifact_versions`                                                                                                                | 详情、版本对比、导出                                                                                                                                     | 真实                   |
| 成果来源 `source_conversation_id` / `source_todo_id` / `source_task_id` / `agent_id` | 有         | 同上                                                                                                                                             | 详情页"来源"链接联表取标题（`apps/api/src/artifacts/artifacts_service.ts:106-115`）                                                                      | 真实                   |
| 定时 `schedule_preset/kind/time/weekday/day`                                         | 有         | `scheduled_tasks`                                                                                                                                | `nextRunAt` 计算 `next_run_at`（`apps/api/src/scheduled/scheduled_validation.ts:261-263`，调用点 `apps/api/src/scheduled/scheduled_service.ts:370/424`） | 真实                   |
| 定时 `prompt`                                                                        | 有         | 同上                                                                                                                                             | 执行时作为 user 消息                                                                                                                                     | 真实                   |
| 定时 `agent_id`                                                                      | 有         | 同上                                                                                                                                             | 取其系统提示词、模型、`model_params`、`kb_ids`、`tool_ids`、`mcp_ids`（`apps/worker/src/scheduled_tasks_executor.ts:370-383`）                           | 真实                   |
| 定时 `project_id`                                                                    | 有         | 同上                                                                                                                                             | 项目块 + 项目知识库合并（`apps/worker/src/scheduled_tasks_executor.ts:517-559`）                                                                         | 真实                   |
| 定时 `timezone`                                                                      | 无（固定） | DB `CHECK (timezone='Asia/Shanghai')`                                                                                                            | 界面写明"时区固定为 Asia/Shanghai（北京时间）"（`apps/web/src/features/workspace/scheduled_tab.tsx:765`）                                                | 真实（声明与实现一致） |
| 运行结果 `last_run_at` / `last_run_status`                                           | 只读       | 执行器写（成功/失败/超时）                                                                                                                       | 列表展示"成功/失败/尚未运行"                                                                                                                             | 真实                   |
| 产出：成果 + 版本 + 通知 + 会话                                                      | —          | 执行成功写 `artifacts`/`artifact_versions`/`notifications`（`apps/worker/src/scheduled_tasks_executor.ts:1762-1814`；失败/超时通知 `:337/1976`） | 成果库/通知中心可见                                                                                                                                      | 真实                   |

---

## 四、白名单缺口 06-W2：项目资料上传未声明类型（P2 · 类型④）

- **现象**：项目详情「上传资料」按钮不带 `accept`，任意文件都能选中；后端只收 20 种文本/代码扩展名、单文件 512 KB、最多 10 个。用户选中 `.docx` 或 5 MB 文本后才收到"不支持/过大"。
- **证据链**：`apps/web/src/features/workspace/project_detail_page.tsx:243-252`（handler 直接 `filesApi.uploadProjectFile`，无前置校验）与 `:557-565`（`<input type="file">` 无 `accept`）；后端 `apps/api/src/files/files_validation.ts:13-15`（`PROJECT_FILE_MAX_BYTES=512KB`、`PROJECT_FILE_MAX_COUNT=10`、`PROJECT_FILE_EXTENSIONS = CHAT_ATTACHMENT_EXTENSIONS`）。
- **三问判定**：请求体 ✓ / schema ✓ / 落库 ✓ —— 断在"前端声明范围 > 后端白名单"，类型④（声明缺失形态）。
- **影响面**：与 05 的 05-W1 同源，但这里连"可选范围"都没声明，用户会拿 Office 文档来试，失败后才意识到只支持文本。
- **处置（待拍板；按"前端不动"默认走 A）**：
  - A. **后端兜底（不改前端）**：维持现状，后端拒收时把现有错误文案改成明确列出"支持 20 种文本/代码扩展名，单个 ≤512 KB"，用户第一次失败即可知道规则。
  - B. **补 `accept` 属性**：仅在项目详情页 `<input type="file">` 补 `accept`（由共享扩展名常量生成）+ 选文件时前置校验；不改布局、不加可见元素，但确实要动前端一行属性，须你点头。
- **验收**：选 A → 上传 `.docx` 后错误文案包含支持范围与大小上限，界面零改动；选 B → 选择器只列出可接受类型、超限文件立即提示且不发请求。
- **守卫**：`PROJECT_FILE_ACCEPT_SINGLE_SOURCE` 用例（与 05-W1 共用契约常量；选 A 时只断言后端常量与错误文案一致）。

---

## 五、已确认真实的关键点（回归基线）

1. 归档项目会**暂停**关联定时任务，而不是继续跑（`apps/api/src/scheduled/scheduled_service.ts:484` 置 `status='paused', next_run_at=NULL`）。
2. 待办重复任务用唯一约束防重（同一天只生成一次，`apps/api/src/todos/todos_service.ts:355`）。
3. 定时任务执行产生真实成果、真实通知与可回溯会话，`run_steps` 记录 `retrieve_knowledge`/工具调用等阶段与耗时。
4. 定时任务同受预算与模型能力约束（读 `user_settings`，`apps/worker/src/scheduled_tasks_executor.ts:352-368`；硬限判定 `:483-499`；不支持工具的模型显式报错 `:475-481`）。
5. 项目上下文对"无资料/无记忆"零注入，不会塞空块（`packages/contracts/src/prompt_context.ts:75` 无内容即返回 null；worker 侧同源调用在 `apps/worker/src/scheduled_tasks_executor.ts:541`）。
6. 成果有版本表，编辑产生 `revision`，可回溯。

**一处需登记的结构风险（不算假配置，但影响一致性）**：项目块有两份实现——`packages/contracts/src/prompt_context.ts:46-81`（原对话用实现，现为唯一实现）与 `apps/worker/src/scheduled_tasks_executor.ts`（定时用，现改为调用前者 `:541`）。审计当时语义一致（指令截断 1000、随机边界、转义闭合标签），但靠人工同步；任一侧改动都会造成"对话里生效、定时里不生效"的偏差。处置：批次 C 把 `buildProjectBlock` 收敛到 `packages/contracts` 或共享 util，两处改为调用同一函数，并加一条 golden 断言两份输出结构相同。**2026-12-28 已收敛**：两份实现移至 `packages/contracts/src/prompt_context.ts`，API 侧 `project_context.ts` 改为重导出，Worker 直接 import，守卫断言两处均无本地重复定义。

## 六、守卫建议

1. **项目资料白名单单源**：与对话附件共用同一常量，断言 `PROJECT_FILE_EXTENSIONS === CHAT_ATTACHMENT_EXTENSIONS`（当前是别名，测试固化这一事实）。
2. **项目块单源**：见上，`buildProjectBlock` 收敛 + golden 断言。
3. **归档级联**：断言"归档项目 → 定时任务 `status='paused'` 且 `next_run_at=NULL`"。
4. **调度幂等**：同一分钟重复投递只产生一次运行（已有唯一约束，补用例固化）。

## 七、闭环自检

- 计数：字段行 21 行全真实（项目 6 + 待办 6 + 成果/定时 9）；06-W2 是表格第 22 行（白名单缺口），单列不计入字段行，也不计入"配置不成立"。
- 结构：06-W2 含 现象 / 证据链 / 三问 / 影响 / 处置 / 验收 / 守卫；项目块双实现作为"结构风险"单列并给出处置与守卫。
- 归属：06-W2 → 待拍板（A 后端兜底／B 补属性）；项目块单源 → 批次 3（纯后端重构，可与 06-W2 同一次提交）。
- 交叉引用：06-W2 ↔ 05 的 05-W1（同一后端常量）；`timezone` 声明 ↔ DB CHECK 一致。
