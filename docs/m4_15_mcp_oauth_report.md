# MCP 真实连接、工具发现与 OAuth 2.0 PKCE 报告

## 范围与结论

本轮完成 M4-15：使用官方 `@modelcontextprotocol/sdk@1.32.3` 实现 MCP Streamable HTTP（默认）与旧版 HTTP+SSE 的真实 `initialize + tools/list` 连接、工具缓存与逐项启用、API Key（Header/Query）与 OAuth 2.0 授权码 + PKCE S256 授权流程、令牌加密存储/自动刷新、删除资源时 best-effort 撤销授权与 Redis 状态清理。不支持 stdio 传输；未引入任何 mock/demo、模拟 OAuth 或假成功状态，真实协议交互由测试内本地 HTTP 服务端承担对端。

## 交付内容

- `apps/api/src/mcp/mcp_client.ts`：官方 SDK `Client` + `StreamableHTTPClientTransport`/`SSEClientTransport`；统一出站 `createMcpFetch` 复用平台 `safeHttpRequestStream` 的 HTTPS/443、DNS 全记录私网拦截、IP 字面量与凭据拒绝、最多 2 跳同源重定向逐跳校验、2 MB 响应上限与取消传播；`mergeMcpTools` 新工具默认 `enabled=false`、同名保留启用状态、最多 100 个工具、单 Schema ≤64 KB、description 截断 1000 字、name ≤128 字符；`classifyMcpError` 映射 `VALIDATION_ERROR`（400）/`MCP_AUTH_FAILED`（502）/`MCP_CONNECT_FAILED`（502）/`MCP_TOOLS_EMPTY`（400），错误文案固定且不透出上游响应或密钥。
- `apps/api/src/mcp/mcp_oauth.ts`：基于 SDK `discoverOAuthServerInfo`、`selectResourceURL`、`startAuthorization`、`exchangeAuthorization`、`refreshAuthorization` 实现元数据发现（RFC 9728 Protected Resource + RFC 8414/OIDC）与回退端点；授权/令牌/撤销端点全部经 SSRF 校验；state 为 32 字节 CSPRNG（base64url 43 字符），Redis 一次性且 TTL 600 秒，绑定 `user_id + resource_id + PKCE verifier + redirect_uri + client_id`，不含客户端密钥或令牌；`revokeMcpOAuthTokens` 按 RFC 7009 尽力撤销且不阻塞删除。
- `apps/api/src/resources/resources_service.ts` / `resources_controller.ts`：新增 `POST /v1/resources/:id/test`、`POST /v1/resources/:id/mcp/refresh-tools`、`POST /v1/resources/:id/mcp/oauth/start`、`GET /v1/oauth/mcp/callback`（公开路由但由一次性 state 保护，302 到 `https://<origin>/resources?tab=mcp&oauth=success|error`，响应不回传令牌）；成功连接才写入 `connected` 与工具缓存，失败回写 `connection_status=error`/`last_error_code`；OAuth 授权码/刷新令牌、客户端密钥、API Key 均以 KMS 信封加密存储（AAD 绑定 resource + kind），access token 过期时间写入 `expires_at`；连接前距过期 ≤60 秒自动刷新，刷新失败置 `oauth_status=error`、`connection_status=error`、`last_error_code=MCP_AUTH_FAILED`；OAuth 取消/拒绝或换取令牌失败置 `oauth_status=error`；删除及批量删除清理 Redis 会话与 state 并尽力撤销令牌，撤销结果独立审计，删除仍成功。
- 缓存与绑定：Redis `mcp:session:<userId>:<resourceId>` 仅存 Streamable HTTP `sessionId` 与协议版本，TTL 1800 秒，按用户/资源隔离；工具缓存 1 小时有效，`decorateRows` 对过期缓存返回 `connection_status=pending`/`oauth_authorized=false`，`agents_service.validateResources` 绑定 MCP 时要求 `connection_status=connected` 且 `tools_cached_at > now() - interval '1 hour'`。
- 配置与出站修正：`packages/platform/src/config.ts` 新增可选 `APP_ORIGIN`、`MCP_OAUTH_AUTHORIZE_URL`、`MCP_OAUTH_TOKEN_URL`；`packages/platform/src/outbound_url.ts` 修复 `safeHttpRequestStream` 首跳未透传 `allowQuery` 的问题；`main.ts` 装配 Redis、公开源与回退端点；`integration_resources.ts` 拒绝 API Key 使用 `Host`/`Content-Length`/`Connection`/`Transfer-Encoding`/`Cookie`/`Set-Cookie`/`Proxy-Authorization` 等保留 Header。
- 审计：`mcp.test`、`mcp.refresh_tools`、`mcp.oauth.start`、`mcp.oauth.callback`、`mcp.oauth.refresh`、`mcp.oauth.revoke`（类别 `工具与外部服务`），metadata 仅含状态、错误码、耗时、工具数、截断标志、传输/鉴权类型、撤销跳过原因等脱敏字段，不含令牌、客户端密钥、授权码、state 或完整 URL 查询串。
- 测试与 CI：`apps/api/src/mcp/mcp_client.test.ts`（8 个用例）与 `apps/api/src/mcp/mcp_connection.integration.test.ts`（6 个真实依赖用例，本地 HTTP 服务端实现 Streamable HTTP、旧版 SSE、分页、错误注入与 OAuth 元数据/授权码/PKCE/令牌/刷新/撤销端点）；已加入根 `package.json` `test:integration:m4` 与 `.github/workflows/ci.yml` 集成测试列表及独立 step。

## 限制与边界

- 本轮不实现模型工具调用循环、确认卡片、配额/并发与前端测试/授权按钮接线（属 M4-16 及后续）；前端已有 MCP 表单不伪造测试/OAuth 结果。
- stdio 传输按规范不支持；真实第三方 OAuth 服务与公网自建 MCP 连接需在具备测试域名/HTTPS 与用户授权后进行，本地验证使用真实 HTTP 协议对端与真实 PG19/Redis/MinIO/Vault。
- 访问令牌若在服务端提前失效但 `expires_at` 尚未到期，下次连接由上游 401 映射为 `MCP_AUTH_FAILED` 并置状态错误，需要重新授权；不进行无界重试。
- 刷新失败不会清除已存令牌，仅置状态错误以保留审计线索；用户重新授权会覆盖令牌，删除资源会清除全部凭据。
