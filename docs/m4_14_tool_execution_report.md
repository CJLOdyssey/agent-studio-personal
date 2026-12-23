# M4-14 真实工具执行、网页搜索与 SSRF 防护验收报告

- **日期**：2026-12-23
- **任务**：M4-14 真实 HTTP/OpenAPI/自定义工具执行、搜索与 SSRF
- **对应验收**：AC-43（无虚假工具状态与真实测试）、AC-55（真实工具执行与后续人工确认）、AC-56（凭据与出站安全；MCP 连接子集）
- **验证环境**：本机真实 PostgreSQL 19、Redis 8.12.2、MinIO、Vault（Transit KMS）；工具外网请求使用受控本地 HTTP 端点与 DNS 解析桩验证真实请求/响应链路，未使用公网 TLS 或真实 Tavily Key。

## 1. 交付范围与行为

### 1.1 平台出站与配置

- `packages/platform/src/outbound_url.ts`：新增 `OutboundHttpMethod` 类型与 `validateOutboundRedirect(currentUrl, location, options)`，逐跳重校验同源重定向（跨源重定向仍拒绝，同源目标走完整 HTTPS/端口/IP/DNS/私网校验）；`SafeRequestOptions` 与 `ValidateOutboundOptions` 支持仅请求 URL 的 `allowQuery`（配置的 Base URL 继续禁止查询串与片段）；`rawRequest` 增加独立连接超时计时器（`connectTimeoutMs`，socket 连接完成/失败清理）；`safeHttpRequest`/`safeHttpRequestStream` 复用同一超时与重定向校验。
- `packages/platform/src/config.ts`、`.env.example`：新增 `TOOL_EXECUTION_ENABLED`（默认 `true`，仅运维故障断路器）与 `TOOL_RESULT_MAX_BYTES`（1024–131072，默认 32768）。
- `apps/api/src/models/outbound_url.test.ts`：新增查询串边界与重定向逐跳校验测试，确认私网/IP/跨源重定向被拒绝。

### 1.2 工具执行、限额与内置搜索

- `apps/api/src/tools/json_schema.ts`：自实现 JSON Schema 子集校验（类型、必填、属性、`additionalProperties`、枚举/常量、数值/长度/数组边界、`pattern`、组合关键字、nullable）；未知参数默认拒绝。
- `apps/api/src/tools/tool_definition_limits.ts`：单次暴露工具定义上限 64 个、32 KB、8000 tokens；超限抛 `400 TOOL_DEFINITION_LIMIT_EXCEEDED`，details 返回实测数量/字节/token 与上限。
- `apps/api/src/tools/tool_executor.ts`：
  - 真实调用自定义/OpenAPI 工具：拼接 Base URL 与工具路径、路径参数替换并 `encodeURIComponent`、拒绝路径穿越/`//`/`?`/`#`/反斜杠；OpenAPI 请求体取 `arguments.body`，自定义写方法把剩余参数序列化为 JSON；API Key 支持 Header/Query（禁止覆盖系统请求头，Query 鉴权覆盖同名输入，不允许参数覆盖真实密钥），Bearer 使用 `Authorization: Bearer`。
  - 出站校验覆盖 Base URL 与最终请求 URL；DNS 解析返回全部记录并逐条拒绝私网/回环/链路本地/元数据/保留地址；重定向最多 2 跳且每跳重新校验，跨源与解析到私网的重定向均拦截映射为 `redirect_blocked`。
  - 真实 HTTP 传输：总超时 30 秒、连接超时 10 秒、外部响应上限 2 MB、送入模型的结果上限默认 32 KB（同时受 `TOOL_RESULT_MAX_BYTES` 限制并按 UTF-8 边界截断，标记 `truncated`）；日志/摘要最多 500 字符。
  - 错误映射：401/403 → `TOOL_AUTH_FAILED`，429 → `TOOL_RATE_LIMITED`，其他非 2xx → `TOOL_HTTP_ERROR`，超时 → `TOOL_TIMEOUT`，网络/TLS 失败 → `TOOL_NETWORK_ERROR`，超 2 MB → `TOOL_RESPONSE_TOO_LARGE`；响应正文与摘要对凭据明文替换为 `***`，避免密钥回显。
  - 内置 `web_search` 使用 Tavily 基线适配器：固定 `POST https://api.tavily.com/search`，请求体 `{query, max_results, search_depth:'basic'}`，使用用户自备 API Key 作为 Bearer Token，平台不内置/代付任何 Key；解析 `results` 并截取不超过 `max_results` 条结果；请求前对 Tavily 地址执行 DNS/私网校验。
  - `sandbox` 工具在沙箱运行时未部署时返回明确 `SANDBOX_FAILED` 错误，不返回假成功、不伪造执行结果。
- `apps/api/src/tools/tool_records.ts`：工具定义解析、工具名正则与类型复用，供执行/调试/限额共用。

### 1.3 调试接口、审计与断路器

- `apps/api/src/tools/tool_debug_service.ts`：
  - `POST /v1/resources/:id/tools/test`：严格校验请求体；传入 `tool_name + arguments` 时执行一次用户主动发起的真实调试调用，传入空对象时仅做配置/定义/出站/DNS 校验且明确返回“未发起外部调用”，不伪造调用结果。
  - 真实调用强制要求用户凭据（`auth_type != none` 且缺少有效凭据返回 `400 credential_required`）；凭据使用 KMS 信封密文解密，解密失败返回 `credential_unavailable`、记录失败状态并写审计，错误/响应不包含密文或明文。
  - 每次调试/测试（成功、失败、阻断、未找到工具、定义超限、断路器关闭、凭据解密失败）均写 `audit_logs`：`target` 为资源名 + 工具名或 `config`，`metadata` 仅含 `call_id/source/risk_level/status/duration_ms/error_code/arguments_hash/result_bytes`，不含参数、结果正文或密钥。
  - 成功/失败调用同步更新 `tools.last_test_status`、`last_tested_at`、`last_error_code`；`TOOL_EXECUTION_ENABLED=false` 时写审计并返回 `503 TOOL_EXECUTION_DISABLED`。
  - 工具定义超限在调试入口同样拒绝并记录，确保不可绕过创建接口暴露超限定义。
- `apps/api/src/resources/resources_service.ts`、`resources_controller.ts`、`main.ts`：接入 `ToolDebugService` 与 `testTool`；创建/更新工具资源时调用工具定义上限校验；`CreateAppOptions` 支持注入本地 HTTP 传输与 DNS 解析桩供集成测试使用真实请求链路。
- `apps/api/src/resources/integration_resources.ts`：补充内网域名后缀（`.local`、`.internal`、`.home.arpa`、无点域名）与自定义工具路径穿越/查询/片段字符拒绝校验。

### 1.4 集成测试接入

- `apps/api/src/resources/resources_tool_mcp.integration.test.ts`：扩展为 5 个真实依赖测试，新增：
  - 真实工具执行：本地 HTTP 端点接收自定义工具 GET（路径参数编码、Query、Header API Key）、401 映射 `TOOL_AUTH_FAILED`、Query API Key 与回显脱敏、未知参数被 Schema 拒绝、Tavily 请求格式/结果截断/密钥脱敏、数据库状态与审计 metadata 校验、凭据密文损坏时 400 `credential_unavailable` + 审计 + 状态更新。
  - 统一 SSRF 与断路器：DNS 解析到私网被拦截且外部端点零请求、`169.254.169.254`/内网域名/localhost 的 HTTP/OpenAPI/自定义工具及 MCP URL 创建均被拒绝、20 个超长工具定义触发 `TOOL_DEFINITION_LIMIT_EXCEEDED`、断路器关闭返回 503 并写审计。
- `package.json` 的 `test:integration:m4` 与 `.github/workflows/ci.yml` 已加入 `resources_tool_mcp.integration.test.ts`，并增加独立 CI 集成测试步骤。

## 2. 定向验证证据

| 类别 | 命令/文件 | 结果 |
|---|---|---|
| 工具执行单元测试 | `apps/api/src/tools/tool_executor.test.ts` | 16/16 通过（参数校验、自定义/OpenAPI 请求构建、Header/Query 鉴权、Tavily 解析、超时、超 2 MB、错误映射、脱敏、截断、重定向拦截、真实 HTTP 传输与受限地址拒绝等） |
| 暴露限额单元测试 | `apps/api/src/tools/tool_definition_limits.test.ts` | 2/2 通过（64 个/32 KB/8000 tokens 超限拒绝） |
| 出站校验单元测试 | `apps/api/src/models/outbound_url.test.ts` | 8/8 通过（含查询串边界、同源重定向逐跳再校验、跨源/私网重定向拒绝） |
| 资源校验回归 | `apps/api/src/resources/resources_validation.test.ts`、`openapi_import.test.ts` | 6/6、5/5 通过 |
| 真实依赖集成测试 | `RUN_INTEGRATION=1 node --env-file=.env.test ./node_modules/vitest/vitest.mjs run apps/api/src/resources/resources_tool_mcp.integration.test.ts` | 5/5 通过（原 3 个资源模型用例 + 2 个真实执行/SSRF/断路器用例） |
| 构建与契约 | `pnpm --filter @agentstudio/platform run build`、`pnpm --filter @agentstudio/api run typecheck`、`pnpm --filter @agentstudio/api run build`、`pnpm run api:types:check`、`pnpm run tokens:check` | 全部通过 |
| 静态规范 | `pnpm run format:check`、`pnpm run lint`、`pnpm run check:process-references`、`git diff --check` | 全部通过 |

关键行为断言（真实依赖集成）：

- 自定义工具调试请求到达本地端点：`GET /things/abc%2F1?q=hello`，Header `x-api-key` 为真实密钥；响应摘要包含真实端点返回正文，响应体与审计均不含密钥、结果明文和路径参数；数据库 `last_test_status=succeeded`。
- 401 端点返回 HTTP 200 `{ok:false,error_code:'TOOL_AUTH_FAILED'}`，数据库 `failed`，不泄露上游正文。
- Query API Key 工具请求携带 `api_key=<secret>`、POST body 为 `{"name":"demo"}`，上游回显的密钥在摘要中被替换为 `***`。
- Tavily 内置工具请求到达 `/search`，携带 `Authorization: Bearer <用户密钥>` 与 `{query,max_results,search_depth:'basic'}`，摘要只含前 `max_results` 条结果；审计不含密钥、查询词和结果正文。
- 凭据密文损坏后调试返回 400 `credential_unavailable`（details 含原因），`tools.last_error_code=credential_unavailable`，审计存在 `failed` 记录且无密钥泄露。
- DNS 解析到 `127.0.0.1` 的域名调试返回 400 `private_address`，外部端点请求数为 0；`169.254.169.254`、`.internal` 域名与 localhost 的 HTTP/OpenAPI/custom/MCP 创建被拒绝；断路器关闭返回 503 并写 `TOOL_EXECUTION_DISABLED` 审计。

## 3. 验收条款对照与未覆盖边界

- **AC-43（子集）**：无假成功状态；调试调用真实发往用户配置端点或 Tavily 地址；未配置凭据/私网地址/超限定义均明确失败；暴露定义超 64 个/32 KB/8000 tokens 返回 `TOOL_DEFINITION_LIMIT_EXCEEDED`；无沙箱 runner 时返回 `SANDBOX_FAILED`，不伪造沙箱成功。完整 MCP 真实连接与模型工具声明校验分别留待 M4-15/M4-16 及门禁复验。
- **AC-55（调试子集）**：用户主动发起的单次调试真实执行并返回真实结果/脱敏错误，审计字段符合约束；模型工具循环、副作用确认卡片与 8 轮/3 连败终止属 M4-16，不在本任务提前关闭。
- **AC-56（HTTP/OpenAPI/自定义工具与出站子集）**：API Key 仅以 KMS 密文存储、支持 Header/Query，响应/错误/审计/执行结果不回显凭据；HTTP/OpenAPI/自定义与 MCP 配置 URL 均拒绝 `127.0.0.1`、`169.254.169.254`、内网域名及 DNS 解析到私网地址，重定向按跳重校验并拒绝私网/跨源目标；无效凭据映射 `TOOL_AUTH_FAILED`。MCP 真实 `initialize + tools/list`、OAuth PKCE、连接状态与 token 刷新/撤销属 M4-15，AC-56 不提前关闭。

### 未覆盖与边界说明

- 真实 Tavily 公网调用需要用户自备有效 API Key；本轮使用受控本地 HTTP 端点验证请求构造、鉴权头、解析与脱敏，不伪造真实搜索结果。
- 本地集成测试通过注入受控 HTTP 传输与 DNS 桩覆盖真实请求/响应路径，公网 TLS 证书校验沿用平台既有 `safeHttpRequest` 实现与单元测试。
- 运行时沙箱执行依赖 gVisor/Firecracker 节点池（外部阻塞）；沙箱工具当前只返回明确的 `SANDBOX_FAILED`，不对外声称可执行代码。
- 工具调用配额、并发限制、模型发起的工具循环/确认、MCP 测试与刷新/OAuth 路由将分别在 M4-15/M4-16 实现并通过 M4 门禁统一验收；总体验收仍为 0/58，不提前关闭。
