# M4-13 工具/MCP 资源库 UI 与 V-01 视觉对照报告

> 注（2026-12-28）：文中 `prototype_*.png` 原型截图已移出视觉基线库，需现场生成到 `tmp/prototype_screens/`（口径见 `docs/visual_testing_strategy.md` 第 6 节）。

> 注（2026-12-29）：文中历史里程碑截图与采集结果已退出视觉基线库（现行基线只保留页面锚层、组件层与 scope 内横切组），正文证据路径已降为文件名，需要时从 git 历史取回。

- **日期**：2026-12-23
- **任务**：M4-13 工具/MCP 资源模型、OpenAPI 导入与批量规则
- **对应验收**：AC-42（技能/提示词/工具/MCP 四类资源管理）、AC-43（工具与 MCP 配置/凭据安全边界）
- **对照基准**：高保真原型 `docs/prototype/prototype_baseline.html` 的资源库「工具」「外部服务（MCP）」页签及新建/编辑弹窗
- **采集脚本**：`scripts/resources_visual_capture.mjs`（真实启动 API + Web 构建预览 + 真实邮箱验证码登录，不使用静态占位）
- **采集结果**（历史归档，已退出基线库）：`capture_results.json`（`started_at=2026-12-23T02:36:20.117Z`，`finished_at` 见文件）
- **截图目录**：历史归档（已退出基线库，需要时从 git 历史取回）

## 1. 交付范围与行为

### 1.1 后端

- 迁移 `apps/api/migrations/0019_tool_mcp_resources.sql`：新增 `tools`、`mcp_servers`、`integration_credentials` 三表及 `tool_kind`、`tool_source_type`、`tool_auth_type`、`auth_location`、`tool_test_status`、`mcp_transport`、`mcp_auth_type`、`mcp_connection_status`、`oauth_status`、`integration_credential_kind`、`integration_credential_status` 枚举，全部启用 RLS 并授权 `agentstudio_app`；本地业务库已实际应用该迁移。
- `apps/api/src/resources/integration_resources.ts`：Zod strict 校验；四类工具 `builtin/sandbox/http_api/custom` 配置规范化；OpenAPI/Swagger 文档解析（YAML/JSON，Swagger 2.0 与 OpenAPI 3.x，原文 ≤512 KB、操作 ≤50、单 Schema ≤32 KB、总定义 ≤128 KB，禁止外部 `$ref` 远程解引用，解析失败统一 `VALIDATION_ERROR`）；工具/MCP 的 URL HTTPS 与 SSRF 出站校验；固定内置工具 `web_search`（Tavily 基线，M4-14 执行）与 `code_runner`（沙箱，M4-19+ 执行）定义；MCP `streamable_http/sse`、`none/api_key/oauth2` 配置规范化；`IntegrationCredentialCipher` 复用 KMS 信封加密，AAD 为 `integration-credential:v1:{resource_id}:{kind}`，响应/列表/导出不返回明文或密文。
- `apps/api/src/resources/resources_service.ts`：`GET/POST /v1/resources`、`POST /v1/resources/bulk`、`GET/PATCH/DELETE /v1/resources/:id`、`GET /v1/resources/:id/references` 覆盖 `skill/prompt/tool/mcp` 四类；列表省略 `openapi_schema`、详情返回；`reference_count` 覆盖智能体对 skill/prompt/tool/mcp 的引用；`POST /v1/resources` 的 `type=tool/mcp` 不再返回 `403 FEATURE_DISABLED`；MCP 创建强制 `connection_status=pending`、`resources.status=enabled`；`PATCH /resources/:id` 对 MCP 改 `status` 返回 `VALIDATION_ERROR(reason=mcp_status_immutable)`；批量启停包含 MCP 返回 `VALIDATION_ERROR(reason=mcp_status_not_allowed)`；批量删除覆盖四类并在事务内解绑智能体、清理扩展表与凭据；创建/更新凭据加密 UPSERT；MCP 配置变更重置 `pending`、清空工具缓存与错误/OAuth 旧值；工具支持 `auth/base_url/tools/schema_text/source_url` 更新（`http_api` 重新导入）；删除工具/MCP 同步解绑 `agents.tool_ids/mcp_ids`。
- `apps/api/src/agents/agents_service.ts`：智能体绑定校验增加工具凭据/启用校验与 MCP 必须 `connection_status=connected`。
- `apps/worker/src/data_archive_ops.ts`：导出 `resources.json` 增加工具/MCP 非敏感配置（不含凭据、secret、token、key），导入时工具保持 `disabled`、凭据为空；MCP 写扩展行并强制 `pending`（`oauth2` 为 `oauth_status=pending`）、`resources.status=enabled`，无配置旧归档跳过并计数。`apps/api/src/data_rights/m4_10_data_rights.integration.test.ts` 增加真实工具（含 API Key 凭据）与 MCP 导出/导入断言：归档不含工具密钥，导入后工具扩展与 `disabled`、MCP 扩展与 `pending`、凭据表 0 行。
- 迁移数量更新为 19（`apps/api/src/infra/migrate.integration.test.ts`）；数据字典 5.4 补充 `dek_wrapped`、`kms_key_id`；`docs/openapi.yaml` 已在前序基础中扩展，生成类型 `api_types.ts` 通过 `api:types:check`。

### 1.2 前端

- `resources_page.tsx` / `resources_utils.ts` / `resources.module.css`：四页签（技能/提示词/工具/MCP 服务）、四项计数、搜索/空态/错误态/加载态、卡片元信息与状态标签；工具卡片显示工具启用/停用与来源/工具数/鉴权，MCP 卡片显示连接状态（待连接/已连接/连接异常）；MCP 页签批量管理时禁用批量启用/停用并显示「MCP 连接状态由真实连接维护，不支持批量启停」，批量删除仍可用。
- `tool_editor_modal.tsx`：创建/编辑 builtin（`web_search`）、sandbox（`code_runner`）、http_api（粘贴 OpenAPI/Swagger 或填写 HTTPS 文档地址）、custom（HTTPS Base URL + 动态工具定义行、方法与路径、参数 JSON Schema、`read_only/side_effect` 风险提示）；鉴权 `none/api_key/bearer`，API Key 支持 Header/Query 与参数名，密码输入不回显；编辑支持状态、乐观锁与留空保留凭据；字段错误与顶部错误提示映射。
- `mcp_editor_modal.tsx`：`streamable_http/sse`、HTTPS URL、`none/api_key/oauth2` 鉴权；OAuth 仅收集 `client_id/client_secret/scopes` 并以 `oauth_status=pending` 保存；编辑显示真实连接状态与不可手动启停说明、已发现工具启用复选框；**不提供模拟 OAuth 授权/测试连接/假成功按钮**；新建后保持 `pending`。
- 前端组件测试：新增 `tool_mcp_resources_pages.test.tsx` 6/6，旧 `resources_pages.test.tsx` 7/7。

## 2. 本地定向验证证据

| 类别 | 命令/文件 | 结果 |
|---|---|---|
| 定向单测 | `apps/api/src/resources/openapi_import.test.ts` + `resources_validation.test.ts` | 11/11 通过 |
| 真实依赖集成（资源工具/MCP） | `apps/api/src/resources/resources_tool_mcp.integration.test.ts` | 3/3 通过 |
| 真实依赖集成（旧资源回归） | `apps/api/src/resources/resources.integration.test.ts` | 4/4 通过 |
| 真实依赖集成（迁移） | `apps/api/src/infra/migrate.integration.test.ts` | 2/2 通过（19 迁移） |
| 真实依赖集成（智能体回归） | `apps/api/src/agents/m4_01_agents.integration.test.ts` | 3/3 通过 |
| 真实依赖集成（导入导出回归） | `apps/api/src/data_rights/m4_10_data_rights.integration.test.ts` | 4/4 通过（含真实工具含密钥与 MCP 导出/导入断言） |
| 真实依赖集成（旧数据权利回归） | `apps/api/src/data_rights/data_rights_integration.test.ts` | 2/2 通过 |
| 真实依赖集成（试运行回归） | `apps/api/src/chat/m4_08_agent_trial_notifications_cleanup.integration.test.ts` | 5/5 通过（旧夹具直插无扩展 tool 改为真实工具 API 创建） |
| Web 组件测试 | `apps/web/src/features/resources/resources_pages.test.tsx`、`tool_mcp_resources_pages.test.tsx` | 7/7、6/6 通过 |
| 构建 | `pnpm --filter @agentstudio/api run build`、`pnpm --filter @agentstudio/web run build`、`pnpm --filter @agentstudio/worker run build` | 通过 |
| 静态链 | `format:check`、`lint`、`typecheck`、`api:types:check`、`tokens:check`、`check:process-references`（228 文件）、`check:conventions`、`git diff --check` | 通过（`lint` 0 error，3 条既有 warning） |
| 远程 CI | run `51232207381`（`7894f6b` + `950f0e8` + `bb0d2b1`） | `quality-gate` + `integration-tests` 双 job success；M4 兼容集成 11 文件全部通过 |

关键行为断言（真实依赖集成 `resources_tool_mcp.integration.test.ts`）：

- 四类工具创建返回各自类型配置，`http_api` OpenAPI 导入成功，凭据写入加密列且越权访问 404。
- MCP 创建返回 `connection_status=pending`、`resources.status=enabled`；未连接不可绑定；PATCH `status` 返回 `VALIDATION_ERROR`（`reason=mcp_status_immutable`）；批量启停含 MCP 返回 `VALIDATION_ERROR`（`reason=mcp_status_not_allowed`）。
- 批量删除四类资源后智能体绑定解除、扩展表与 `integration_credentials` 清理完成。
- 导入导出回归：导出真实含 API Key 的工具与 MCP，`resources.json` 不含密钥明文；导入后工具 `disabled` 且扩展配置保留、MCP `enabled+pending`、导入用户凭据表 0 行。
- 远程首轮 CI run `51231407175` 的 `integration-tests` 暴露 `m4_08_agent_trial_notifications_cleanup.integration.test.ts` 旧夹具直接写入无 `tools` 扩展行的 tool 资源，被新的智能体绑定校验拒绝；已改为通过真实 `POST /v1/resources` 创建 custom 工具，本地 5/5 通过后推送，最终 run `51232207381` 双 job success。

## 3. V-01 视觉采集结果

采集矩阵（工具/MCP 部分新增 18 张 PNG）：

| 场景 | 视口/主题 | 截图 |
|---|---|---|
| 工具页签 | 1440 亮/暗、390 亮/暗 | `production_resources_tools_{1440,390}_{light,dark}.png` |
| 新建自定义工具（含必填校验） | 1440 亮、390 亮 | `production_resource_tool_custom_create_{1440,390}_light.png` |
| 新建 OpenAPI 工具（粘贴 YAML） | 1440 亮 | `production_resource_tool_openapi_create_1440_light.png` |
| 编辑工具（凭据留空提示） | 1440 亮 | `production_resource_tool_edit_1440_light.png` |
| MCP 服务页签（2 项待连接） | 1440 亮/暗、390 亮/暗 | `production_resources_mcp_{1440,390}_{light,dark}.png` |
| MCP 批量管理禁则 | 1440 亮 | `production_resource_mcp_batch_1440_light.png` |
| 新建 MCP OAuth2（无模拟授权按钮） | 1440 亮 | `production_resource_mcp_oauth_create_1440_light.png` |
| 原型对照 | 1440 亮 | `prototype_resources_tools_1440_light.png`、`prototype_resource_tool_create_1440_light.png`、`prototype_resources_mcp_1440_light.png`、`prototype_resource_mcp_create_1440_light.png` |

`capture_results.json` 实测字段：

- `tools_cards=4`、`tools_summary="共 4 项工具"`、`tools_custom_meta="自定义工具 · 1 个工具 · 无需鉴权"`、`tool_edit_auth_note="编辑工具 · 自定义工具"`。
- `tool_custom_required_error="请填写 HTTPS Base URL"`、`tool_openapi_required_error="请粘贴 OpenAPI / Swagger 文档内容"`。
- `mcp_cards=2`、`mcp_summary="共 2 项MCP 服务"`、`mcp_pending_badges=2`、`mcp_batch_restriction="MCP 连接状态由真实连接维护，不支持批量启停"`、`mcp_batch_enable_disabled=true`。
- 所有 `no_overflow_*` 检查为 `true`；`no_console_errors/no_page_errors/no_http_failures=true`。

人工复核截图：`production_resources_tools_1440_light.png`、`production_resource_mcp_oauth_create_1440_light.png` 布局、四页签、卡片、弹窗无溢出，视觉与既有资源库设计令牌/响应式一致。

## 4. V-01 原型差异清单

| 编号 | 原型表现 | 生产实现 | 处置与归属 |
|---|---|---|---|
| V-TMCP-01 | 工具模板含“数据库/邮件/日历”等模拟模板与模拟测试按钮 | 仅真实开放 builtin `web_search`、sandbox `code_runner`、http_api OpenAPI 导入、custom 手动 HTTP 定义；不提供假模板与假测试 | 按已锁定 A 方案真实工具模型实现；模板生态可在 M4-14 后按真实适配器扩展 |
| V-TMCP-02 | 新建工具弹窗字段较简，无文档导入与参数 Schema | 增加来源选择、OpenAPI 粘贴/HTTPS 文档地址导入、Base URL HTTPS/SSRF 校验、工具定义动态行与 JSON Schema、风险分级提示、编辑乐观锁与凭据留空保留 | 生产增强，已在组件测试与真实浏览器截图覆盖 |
| V-TMCP-03 | MCP 弹窗含“测试连接/授权”并立即显示成功 | 新建只保存配置并强制 `pending`，不提供假连接/假授权按钮；真实连接与 `tools/list` 缓存归 M4-15 | 无假成功；`connection_status` 真实状态展示 |
| V-TMCP-04 | MCP 卡片可开关/批量启停 | MCP `resources.status` 固定 `enabled`，卡片展示 `connection_status`；批量启停禁用并提示，批量删除仍可用；API 返回 `VALIDATION_ERROR` | 与 D13/E03 M4-13 验收一致 |
| V-TMCP-05 | OAuth 使用本地模拟授权流程 | 仅收集 Client ID/Secret/Scopes 并以 `pending` 保存，不显示模拟授权按钮；OAuth PKCE/回调归 M4-15 | 禁止模拟 OAuth，待 M4-15 真实实现 |
| V-TMCP-06 | 原型卡片可能显示“已连接/测试通过”静态状态 | 工具显示启用/停用、来源/工具数/鉴权；MCP 显示真实 `pending/connected/error`；无凭据创建工具默认 `disabled`，显式启用返回 `credential_required` | 真实状态；连接/测试成功状态由后续真实执行写入 |
| V-TMCP-07 | 原型固定三列卡片网格 | 桌面三列、390 移动端单列、亮暗主题与长文案截断不横向溢出 | 以生产响应式与设计令牌为准，全部 `no_overflow_*=true` |
| V-TMCP-08 | 原型 MCP 连接弹窗含完整 OAuth 授权按钮与凭据状态 | 生产编辑弹窗展示真实连接状态与已发现工具启用勾选，说明不可手动启停；未发现工具时明确为空/待连接 | 已发现工具启用开关真实可用，刷新工具归 M4-15 |

## 5. 范围边界与后续任务

- M4-13 仅交付资源模型、OpenAPI 导入、凭据加密存储、智能体绑定校验、批量规则、导入导出非敏感配置与资源库 UI；**未实现**工具真实 HTTP 执行与 SSRF 运行期拦截（M4-14）、MCP Streamable HTTP/SSE 连接与 OAuth PKCE（M4-15）、对话工具调用循环与确认卡片（M4-16）、工具/MCP/OAuth 契约安全测试（M4-17）、工具/MCP 浏览器 E2E 与越权测试（M4-18）、代码沙箱执行（M4-19+）。
- 当前不存在 `/resources/{id}/tools/test`、`/resources/{id}/test`、`/resources/{id}/mcp/refresh-tools`、`/resources/{id}/mcp/oauth/start`、`/oauth/mcp/callback` 路由，前端也不展示对应按钮，不返回假成功；M4-14/M4-15 实现后接入并回归。
- `FIX-M4-08-01`（绑定工具/MCP 的智能体试运行真实执行与副作用确认）仍待 M4-16/M4-21 接入后复验；本轮维持显式 `409 TOOL_RUNTIME_UNAVAILABLE`，不写伪造 `tool_calls`。
- AC-42/AC-43 仅完成资源模型与配置安全边界部分，完整验收与总体验收 0/58 不在本轮提前关闭；M4-12 浏览器 AC 回归与后续 M4-14～M4-18 完成后由 M4 门禁统一登记。
