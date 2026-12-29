# 02 · 智能体模块配置真实性核验

**结论**：本模块登记 2 处配置不成立（02-1 推理强度/上下文档位 P1、02-2 历史轮数 P1），另 1 处与 04 同源（`prompt_id`，编号归 04-1，本文只列本模块侧的改动点）；9 个字段行已确认真实。这个模块是"校验越严格越像真的"的典型：档位与轮数都过了逐档白名单，装配请求时一个都没带上。**2026-12-28 处置**：02-1、02-2 与 04-1 已修复——`thinking_level` 按供应商白名单映射为上游 `reasoning_effort`，`context_tier` 参与上下文预算裁剪，`history_turns` 决定历史装载条数（上限 50 轮），`prompt_id` 模板正文渲染后覆盖智能体 system 提示词（`{{description}}` 取智能体描述）；对话与重试、试运行均生效，此前「不成立」的逐条证据仅作当时快照保留。

**入口**：`/agents` → `/agents/:id`（基础信息 / 模型参数 / 知识库 / 技能 / 工具 / MCP / 试运行面板）
**代码**：`apps/web/src/features/agents/*`、`apps/api/src/agents/*`、`apps/api/src/chat/chat.service.ts`、`apps/api/src/tools/tool_loop_runtime.ts`

**复现命令**：

```bash
grep -n "extractAgentModelParams" -A 26 apps/api/src/chat/chat.service.ts
grep -n "HISTORY_LIMIT" apps/api/src/chat/chat.service.ts
grep -rn "history_turns" apps/api/src/chat/chat.service.ts
grep -rn "prompt_id" apps/web/src | grep -v api_types
```

---

## 一、逐字段核验

| 字段                                      | 界面位置        | ① 请求体                                                     | ② schema / 落库                                                                                                          | ③ 业务读取点                                                                                                                                                             | 判定                        |
| ----------------------------------------- | --------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------- |
| `name` / `description`                    | 基础信息        | 有（`apps/web/src/features/agents/agents_utils.ts:263-264`） | `apps/api/src/agents/agents_validation.ts:114-119`（创建）/ `:126-131`（更新），落 `agents`                              | 列表/详情展示、重名约束                                                                                                                                                  | 真实                        |
| `system_prompt`（≤8000）                  | 基础信息        | 有                                                           | 落库（`apps/api/src/agents/agents_service.ts:480`）                                                                      | 试运行装配拼 `[智能体角色与系统提示词]`（`apps/api/src/chat/chat.service.ts:1765`）                                                                                      | 真实                        |
| `model_id`                                | 模型选择        | 有                                                           | 落库，且须为本人可用对话模型                                                                                             | `apps/api/src/chat/chat.service.ts:1932`（试运行按 `agent.model_id` 解析）→ `resolveChatModel`                                                                           | 真实                        |
| `model_params.temperature`                | 模型参数        | 有（`apps/web/src/features/agents/agents_utils.ts:238`）     | 落 JSONB（`apps/api/src/agents/agents_service.ts:482`）                                                                  | `apps/api/src/chat/agent_model_params.ts:56-62`（`supports_temperature` 为真才透传）                                                                                     | 真实                        |
| `model_params.max_tokens`                 | 模型参数        | 有（`apps/web/src/features/agents/agents_utils.ts:240-244`） | 同上                                                                                                                     | `apps/api/src/chat/agent_model_params.ts:63-73`，按 `max_output_tokens` 裁剪                                                                                             | 真实                        |
| `model_params.thinking_level`（推理强度） | 模型参数下拉    | 有（`apps/web/src/features/agents/agents_utils.ts:234`）     | `apps/api/src/agents/agents_validation.ts:247-282` 逐档校验后落库                                                        | **不读**：`extractAgentModelParams` 返回类型只有 temperature/max_tokens（`apps/api/src/chat/agent_model_params.ts:50-90`）                                               | **不成立 02-1**             |
| `model_params.context_tier`（上下文档位） | 模型参数下拉    | 有（`apps/web/src/features/agents/agents_utils.ts:246`）     | `apps/api/src/agents/agents_validation.ts:346-369` 按模型 `context_tiers` 校验后落库                                     | **不读**：同上；`context_tiers` 只出现在选项来源与校验里                                                                                                                 | **不成立 02-1**             |
| `history_turns`（0–50）                   | 模型参数        | 有（`apps/web/src/features/agents/agents_utils.ts:268`）     | `apps/api/src/agents/agents_service.ts:483` 落库                                                                         | **不读**：历史装载写死 `HISTORY_LIMIT = 20`（`apps/api/src/chat/agent_model_params.ts:93-99/1064`），字段仅被 select（`:1670`）                                          | **不成立 02-2**             |
| `kb_ids`                                  | 知识库绑定      | 有                                                           | 落库                                                                                                                     | 试运行检索（`apps/api/src/chat/chat.service.ts:1934-1935`）；定时任务与项目库合并（`apps/worker/src/scheduled_tasks_executor.ts:559`）                                   | 真实                        |
| `skill_ids`                               | 技能绑定        | 有                                                           | 落库                                                                                                                     | 拼 `[已绑定技能]` 块并做 8000 字符预算截断（`apps/api/src/chat/chat.service.ts:1937-1963`，常量 `:245`）                                                                 | 真实                        |
| `tool_ids` / `mcp_ids`                    | 工具 / MCP 绑定 | 有                                                           | 落库                                                                                                                     | `loadToolCatalogForAgent`（`apps/api/src/chat/chat.service.ts:1032`）→ `toolLoop.loadCatalog`；模型不支持工具则显式报错（`apps/api/src/tools/tool_loop_runtime.ts:485`） | 真实                        |
| `prompt_id`（提示词模板）                 | **无界面入口**  | 仅 API 可写                                                  | `apps/api/src/agents/agents_validation.ts:120` 收、`apps/api/src/agents/agents_service.ts:391-396` 校验归属、`:430` 落库 | **零消费**：装配处无渲染（`apps/api/src/chat/chat.service.ts:1914-1915` 只 select）                                                                                      | **不成立 04-1（详见 04）**  |
| 试运行面板（整块能力）                    | `/agents/:id`   | `POST /v1/agents/:id/trial`                                  | —                                                                                                                        | 真实模型调用 + KB + 技能 + 工具；记录仅存当前浏览器标签页（面板明示 `apps/web/src/features/agents/agent_trial_panel.tsx:226`）                                           | 真实（整块能力，按 1 行计） |

---

## 二、不成立项（每条给出唯一结局与验收）

### 02-1 · 推理强度 / 上下文档位：校验最严，却不上请求（P1 · 类型②）

- **现象**：选「高」推理强度，上游请求体里没有任何 reasoning 字段；选 32K 档，上下文预算与不选完全一样。
- **证据链**：`apps/api/src/agents/agents_validation.ts:247-390`（已知键集合、逐档白名单、非法档位返回 `thinking_level_unsupported`/`context_tier_unsupported`）→ `apps/api/src/agents/agents_service.ts:482`（写 `model_params` JSONB）→ `apps/api/src/chat/agent_model_params.ts:50-90`（返回类型只有 `temperature`/`max_tokens`）→ `apps/api/src/models/provider_adapter.ts:219-237`（请求体只有 `stream`/`stream_options`/`max_tokens`/`temperature`）。
- **三问判定**：请求体有 ✓ / schema 收 ✓ / 落库 ✓ / 业务读取 ✗ → ②。
- **连带**：前端 `temperature_requires_reasoning_off` 规则（`apps/web/src/features/agents/agents_utils.ts:247-253` 会删 temperature）因此失去意义——推理档位没生效，删不删 temperature 都一样。
- **影响面**：用户按界面档位调优，实际输出与耗时毫无变化，且无从判断是模型不行还是配置没生效。
- **处置（后端接线，批次 1；前端不动）**：`extractAgentModelParams` 增加 `thinking_level → reasoning_effort`（按 vendor 白名单映射，未知 vendor 不注入）、`context_tier → 上下文 token 预算上限`（与 03-1 的 `context_window` 一并实现上下文硬上限）；补请求体断言。两个下拉与校验分支保持原样。
- **验收**：mock 上游断言 payload 含档位字段；`thinking_level` 由 high 改 low，固定输入下输出长度或首 token 延迟出现可观察差异。
- **守卫**：`model_params` 键 → 请求体键映射表测试（`PAYLOAD_KEY_ASSERT`），新增键不写断言即红。

### 02-2 · 历史轮数不生效（P1 · 类型②）

- **现象**：历史轮数从 6 调到 2 或 50，对话始终带最近 20 条消息（约 10 轮）。
- **证据链**：提交 `apps/web/src/features/agents/agents_utils.ts:268` → 落库 `apps/api/src/agents/agents_service.ts:483` → select `apps/api/src/chat/chat.service.ts:1060` → **再无引用**；`loadHistoryBefore` 用模块常量 `HISTORY_LIMIT = 20`（`:233` 定义、`:1064` 作为 SQL `LIMIT` 参数）。
- **三问判定**：请求体有 ✓ / schema 收 ✓ / 落库 ✓ / 业务读取 ✗ → ②。
- **影响面**：多轮依赖型任务的成本与上下文占用无法按智能体调整；调小以为省 token，实际不变。
- **处置（后端接线，批次 1；前端不动）**：`loadHistoryBefore` 改显式 `limit` 入参；有 `agent_id` 时按 `history_turns × 2`（user+assistant 各一条），无 agent 用默认 10 轮；仍受 50 轮上限与 token 预算双重截断。
- **验收**：单测断言 `history_turns=3` 时 SQL `LIMIT = 6`；集成测试断言第 4 轮之前的消息不进入 prompt。
- **守卫**：`loadHistoryBefore` 签名必须含 `limit`（无默认值），禁止模块级常量进 SQL。

### 跨模块同源项（归 04-1）· 提示词模板无人消费（P2 · 类型③）

> 本项在资源库模块（`04_resources.md`）登记为 **04-1**，这里只写智能体侧的事实，不另编号，避免同一件事在全局数两遍。

- **现象**：资源库能建「提示词」、支持 `{{变量}}` 校验，但智能体详情页没有绑定入口；即便用 API 绑上 `prompt_id`，试运行也不会渲染。
- **证据链**：前端 `grep -rn prompt_id apps/web/src` 只有 `apps/web/src/api/api_types.ts` 类型与测试夹具，无表单控件；后端 `apps/api/src/agents/agents_validation.ts:120` 收、`apps/api/src/agents/agents_service.ts:391-488` 校验并落库、`apps/api/src/chat/chat.service.ts:1915` 只 select。
- **三问判定**：请求体（API 层）有 ✓ / schema 收 ✓ / 落库 ✓ / 业务读取 ✗ → ③（界面无写入入口，属"只能看着有"）。
- **处置**：见 04 文档 04-1（二选一，需拍板：允许加模板选择器则后端渲染；否则只在 API 侧渲染 `prompt_id`）。本文只标注本模块侧改动点：`chat.service.ts:1915` select 到的 `prompt_id` 要真正参与 system 装配。
- **验收**：见 04 文档 04-1（同一验收标准，避免两套口径）。
- **守卫**：`AgentUpdateBody` 每个键必须有 UI 写入入口或显式 `api_only` 标注；测试断言"无 UI 的键 ∈ api_only 名单"。

---

## 三、已确认真实的关键点（回归基线）

1. `resolveChatModel`：请求体 `model_id` 必须属于本人且启用的 chat 模型，否则回落默认模型并给出 `action.route` 可执行提示（`apps/api/src/models/provider_models.service.ts:534-576`）。
2. 全局指令注入：截断 2000 字符作为首条 system（`apps/api/src/chat/chat.service.ts:920-922`）。
3. 技能注入有预算：`SKILLS_CONTEXT_CHAR_LIMIT = 8000` 递减，超出标 `[技能内容已截断]`（`apps/api/src/chat/chat.service.ts:248/1780-1790`）。
4. 工具调用前校验模型能力：`apps/api/src/tools/tool_loop_runtime.ts:485` 与 `apps/api/src/agents/agents_service.ts:462` 双向拦截。
5. 试运行不落对话/消息表，仅返回 trial_id，UI 明示记录只在当前标签页。

## 四、守卫建议

1. **参数三问单测模板**：对 `model_params` 每个键写一条 "payload includes key" 断言；键集合枚举，新增键不写断言即失败。
2. **历史装载参数化**：`loadHistoryBefore` 显式 `limit` 入参；禁止模块级常量进 SQL。
3. **契约一致性**：`AgentUpdateBody` 与 `apps/api/src/agents/agents_validation.ts` 字段集合对齐；无 UI 的键集中登记。

## 五、闭环自检

- 计数：字段行 13 行 ＝ 真实 9 + 不成立 4 行（→ 3 处：本模块编号 2 处 02-1／02-2，另 1 处 `prompt_id` 归 04-1）；试运行面板作为整块能力占 1 行，已含在 13 内。
- 结构：02-1／02-2 含完整八段（处置均为后端接线、前端不动）；`prompt_id` 同源项只写本模块侧证据，处置与验收指向 04-1，两侧口径一致。
- 归属：02-1 → 批次 1、02-2 → 批次 1（只改后端）；`prompt_id` 同源项 → 见 04-1（需拍板）。
- 交叉引用：`prompt_id` ↔ 04-1；02-1 的 `context_tier` 与 03 的 `context_tiers` 能力声明同源，两侧结论一致（声明存在、运行时不用）。
