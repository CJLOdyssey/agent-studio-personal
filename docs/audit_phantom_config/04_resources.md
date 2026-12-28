# 04 · 资源库模块配置真实性核验

**结论**：1 处不成立（04-1 提示词类型无消费方 P2，与 02 文档同源；本项为归属编号，02 文档不再另编号），13 个字段行已确认真实；**2026-12-28 处置**：04-1 已按 API 侧渲染方案修复——智能体试运行装配时读取 `agents.prompt_id` 指向的启用提示词，用 `renderPromptTemplate` 填充 `{{description}}` 后覆盖 `system_prompt`（停用/删除自动回退），存量「不成立」证据仅作当时快照保留。工具与 MCP 两条重链路（凭据注入、SSRF、OAuth PKCE）都有真实读取点，是本项目最"实"的模块之一。

**入口**：`/resources`（四页签：技能 / 提示词 / 工具 / MCP）→ 对应编辑弹窗 + 工具调试面板
**代码**：`apps/web/src/features/resources/*`、`apps/api/src/resources/*`、`apps/api/src/mcp/*`、`apps/api/src/tools/*`

**复现命令**：

```bash
grep -rn "prompt_id" apps packages --include=*.ts --include=*.tsx | grep -v '\.test\.'
grep -rn "analyzePromptTemplate" apps --include=*.ts | grep -v '\.test\.'
grep -n "BLOCKED_AUTH_HEADERS" -A 6 apps/api/src/tools/tool_executor.ts
```

---

## 一、逐字段核验

### A. 技能（2 项真实）

| 字段                              | 请求体 | 落库        | 读取点                                                                                                   | 判定 |
| --------------------------------- | ------ | ----------- | -------------------------------------------------------------------------------------------------------- | ---- |
| `name` / `description` / `status` | 有     | `resources` | 列表展示；绑定只允许 `enabled`（智能体侧下拉过滤）                                                       | 真实 |
| `content`                         | 有     | 同上        | 试运行/对话注入 `[已绑定技能]` 块并做 8000 字符预算截断（`apps/api/src/chat/chat.service.ts:1693-1719`） | 真实 |

### B. 提示词（1 处不成立）

| 字段                    | 请求体 | 落库                                     | 读取点                                                                                                                                                                                | 判定                        |
| ----------------------- | ------ | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| `content` 含 `{{变量}}` | 有     | `resources`（同一张表，`type='prompt'`） | **无运行时消费**：`analyzePromptTemplate` 只在创建/更新时做语法校验（`apps/api/src/resources/resources_validation.ts:114` 分支）；`agents.prompt_id` 不被装配读取；智能体页无绑定入口 | **不成立 04-1**             |
| 变量数量/出现次数上限   | 有     | 校验用                                   | 同上，无运行时消费                                                                                                                                                                    | 不成立（同 04-1，归并处理） |

补充事实（防误读）：提示词的**引用计数是真的**——`apps/api/src/resources/resources_service.ts:237-241` 用 `agents.prompt_id` 统计"被 N 个智能体引用"，删除时也会把 `prompt_id` 置空并升版本（`:2756-2763`）。所以界面会显示"N 个引用"，但 0 行为效果，这比显示 0 引用更容易让人相信它生效。

### C. 工具（6 项真实）

| 子类型 / 字段                                                   | 请求体                     | 落库             | 读取点                                                                                                                            | 判定 |
| --------------------------------------------------------------- | -------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `tool_kind=builtin` + `builtin_adapter=web_search`              | 有                         | `resource_tools` | `apps/api/src/tools/tool_executor.ts:250-251` 只接受 `web_search`，走平台搜索                                                     | 真实 |
| `tool_kind=sandbox` + `code_runner`                             | 有                         | 同上             | `apps/api/src/tools/tool_executor.ts:361-438` 走 `sandboxRunner`，请求体按 `sandboxRunRequestSchema` 校验                         | 真实 |
| `tool_kind=http_api`：`schema_text` / `source_url` / `base_url` | 有                         | 同上             | `apps/api/src/resources/resources_service.ts:647-663` 真拉 OpenAPI（超时/SSRF 校验，失败 `openapi_fetch_failed`），合并进工具定义 | 真实 |
| `tool_kind=custom`：`tools[]`（path/method/参数 schema）        | 有                         | 同上             | `apps/api/src/tools/tool_executor.ts:175-220` 组装请求；占位符只作用于 path/query/body                                            | 真实 |
| 鉴权 `auth.type/location/key_name/{bearer 凭据}`                | 有                         | 凭据单独加密存储 | `apps/api/src/tools/tool_executor.ts:144-169` 注入，且 `:165-167` 拒绝覆盖系统头（黑名单 `:90-100`）                              | 真实 |
| 工具调试面板                                                    | `POST /v1/tools/:id/debug` | —                | 真实调用（含沙箱与内置分支：`apps/api/src/tools/tool_debug_service.ts:285-300`）                                                  | 真实 |

### D. MCP（5 项真实）

| 字段                                                                | 请求体 | 落库           | 读取点                                                                                                           | 判定 |
| ------------------------------------------------------------------- | ------ | -------------- | ---------------------------------------------------------------------------------------------------------------- | ---- |
| `transport`（streamable_http / sse）                                | 有     | `resource_mcp` | 按 transport 选协议（`apps/api/src/resources/resources_service.ts:452/517` 取值 → `mcp_client` 分流）            | 真实 |
| `endpoint_url`                                                      | 有     | 同上           | 连接与工具发现（`apps/api/src/resources/resources_service.ts:452/517`）                                          | 真实 |
| `auth_type` / `auth_location` / `auth_key_name`                     | 有     | 同上           | 连接时注入凭据（`apps/api/src/resources/resources_service.ts:1630-1646`）                                        | 真实 |
| OAuth：`oauth_authorize_url` / `token_url` / `client_id` / `scopes` | 有     | 同上           | `apps/api/src/mcp/mcp_oauth.ts:310-346` 授权码 + PKCE(S256) 流程，scope 进授权请求                               | 真实 |
| `connection_status`                                                 | 只读   | 连接测试写入   | 智能体绑定要求 `connected` 且至少 1 个启用工具（`apps/web/src/features/agents/agent_detail_page.tsx:1006-1010`） | 真实 |

---

## 二、不成立项：04-1 提示词类型是"死资源"（P2 · 类型③）

- **现象**：能建、能改、能启用停用、变量校验通过、列表还显示"被 N 个智能体引用"，但没有任何界面能把它绑到智能体；后端 `prompt_id` 只被 select、不被渲染。
- **证据链**：
  - 前端：`grep -rn prompt_id apps/web/src` → 只有 `apps/web/src/api/api_types.ts` 类型与测试夹具，无表单控件；`apps/web/src/features/agents/agent_detail_page.tsx` 无「提示词模板」区块；
  - 后端写入：`apps/api/src/agents/agents_validation.ts:120` 收、`apps/api/src/agents/agents_service.ts:368-373` 校验归属、`:430` 落库；
  - 后端读取：`apps/api/src/chat/chat.service.ts:1671` select 后无引用；`apps/api/src/resources/resources_validation.ts:114` 只做模板语法校验。
- **三问判定**：请求体有（API 层）✓ / schema 收 ✓ / 落库 ✓ / 业务读取 ✗ → ③。
- **影响面**：用户在资源库里精心写模板，永远不知道它不影响任何一次对话；引用计数还强化了"已生效"的错觉。
- **处置（只改后端，前端不动；二选一，需拍板）**：
  1. **后端接线 + 允许加一个下拉**：智能体详情加「提示词模板」选择器（属加控件，须你点头）；试运行/对话把模板渲染进 system（变量值取对话输入 / 智能体描述），并在对话侧栏标注"本次使用模板 X"；引用计数因此变成真效果。
  2. **只做 API 侧**：不加任何控件；后端把 `prompt_id` 渲染进 system（API 可绑定即生效），文档标注"仅 API 可用"；资源库页签与引用计数保持原样。
- **验收**：选① → 模板渲染结果出现在 system 消息中；选② → 用 API 绑定 `prompt_id` 后 system 出现渲染结果，且界面零改动。
- **守卫**：`RESOURCE_CONSUMERS`（见第四章）——每种资源类型至少一个消费者，否则红；04-1 处置后同步更新该表。

---

## 三、已确认真实的关键点（回归基线）

1. 鉴权头黑名单：`BLOCKED_AUTH_HEADERS`（含 `authorization`/`cookie`/`proxy-authorization` 等）不可被自定义 key 覆盖（`apps/api/src/tools/tool_executor.ts:90-100/165-167`）。
2. 参数替换只作用于 path/query/body，**不触碰 host/method/auth header**（`apps/api/src/tools/tool_executor.ts:175-220`）。
3. OpenAPI 从 URL 抓取同样过 SSRF 校验，失败给结构化 `openapi_fetch_failed`（`apps/api/src/resources/resources_service.ts:655-663`）。
4. 工具执行有配额与审计（`apps/api/src/tools/tool_quota.ts`、`tool_records.ts`），沙箱有限时与终态（`succeeded/failed/timeout`）。
5. MCP"连接失败"与"OAuth 待授权"是两种独立状态，绑定侧只认 `connected`。
6. 停用的技能/工具/MCP 不可绑定，列表明确标注"已停用，不可绑定"。

## 四、守卫建议

1. **`RESOURCE_CONSUMERS`**：`{ skill: ['chat'], prompt: [...], tool: ['tool_loop'], mcp: ['tool_loop'] }` 消费矩阵，测试断言"每种类型至少一个消费者"，一次性挡住"新增资源类型但没人用"。
2. **引用计数只在有消费方时展示**：若某类型的消费者为空，UI 不得展示"被 N 个引用"，防止用计数制造生效错觉。
3. **凭据不回显**：继续以"写入即加密、查询只返回 `credential_set: true`"的口径断言。
4. **SSRF 回归**：扩展内网地址、重定向跳内网、自定义端口三类负向用例（`outbound_url` 测试）。

## 五、闭环自检

- 计数：字段行 15 行（技能 2 + 提示词 2 + 工具 6 + MCP 5）＝ 真实 13 + 不成立 2 行（同属 04-1 一处）。
- 结构：04-1 含 现象 / 证据链 / 三问 / 影响 / 处置（三种结局）/ 验收 / 守卫，且与 02 文档同源（02 只写智能体侧证据）共用同一验收口径。
- 归属：04-1 → 待拍板（选①或②），归入批次 1 或批次 3。
- 交叉引用：04-1 ↔ 02；`supports_vision` 声明 ↔ 01 的 01-2。
