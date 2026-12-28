# 工具/MCP 浏览器 E2E 与越权测试报告（M4-18）

> 注（2026-12-29）：文中历史里程碑截图与采集结果已退出视觉基线库（现行基线只保留页面锚层、组件层与 scope 内横切组），正文证据路径已降为文件名，需要时从 git 历史取回。

- 执行日期：2026-12-23（Asia/Shanghai）
- 任务：M4-18 工具/MCP 浏览器 E2E 与越权测试
- 验收映射：AC-42、AC-43、AC-55、AC-56、AC-58；D23；D21
- 结论：**通过**。真实 Chromium 浏览器端到端脚本 48/48 检查通过，9 张 1440×900 生产截图归档；定向 Web 测试 3 文件 12/12 通过，Web typecheck/build/lint 与格式/过程引用检查通过。

## 1. 运行环境与真实链路边界

| 项目 | 实测实现 |
| --- | --- |
| 数据库/缓存/KMS | 本地真实 PostgreSQL 19 + pgvector、Redis 8.12、Vault 2.2.2（transit key `agent-studio-local`）；未使用内存替身或预置业务种子 |
| API | 脚本进程内启动真实 Nest API（`127.0.0.1:18082`），真实路由、鉴权、CSRF、RLS、审计、导出/清理与工具状态机 |
| Web | 真实 `apps/web` 构建产物由 `vite preview` 在 `127.0.0.1:14173` 提供，Chromium（Playwright）真实登录与交互 |
| 外部模型 | 注入 OpenAI 兼容流式契约服务对端（真实 `OpenAICompatibleAdapter` 与流式解析），按用户输入返回 `read_status`/`write_item` 工具调用或终态文本 |
| 外部工具 HTTP | 本地真实 HTTP 服务：`GET /status` 返回 `{ok:true,status:"healthy"}`，`POST /write` 记录真实请求体并返回 `{ok:true,created:true}`；实际经过真实 HTTP 工具执行器 |
| 外部 MCP / OAuth | 本地真实 Streamable HTTP MCP 服务与 OAuth 2.0 授权服务器/受保护资源元数据端点；真实官方 MCP SDK 连接、PKCE S256 校验、`/authorize` 与 `/token` 换令牌、Bearer 访问 MCP、真实 API 回调消费 state |
| 对象存储 | 本轮工具/MCP 流程不依赖对象存储；MinIO 未启动，API 启动仅记录非阻断告警 `object storage bucket check failed at startup` |

> 说明：外部模型、工具 HTTP 对端、MCP/OAuth 对端属于测试边界注入的真实协议服务；被测 API、Web、数据库、Redis、Vault、鉴权、工具执行、MCP 客户端、OAuth 状态机与确认状态机均为真实实现，没有 mock 内部业务路径、假连接或假成功状态。脚本 `finally` 删除测试用户/审计并清理登录与 OAuth 残留，不保留业务种子。

## 2. 浏览器 E2E 结果（`scripts/tools_mcp_browser_e2e.mjs`）

- 运行命令：`node scripts/tools_mcp_browser_e2e.mjs`
- 结果文件（历史归档，已退出基线库）：`results.json`
- 执行时间：2026-12-23T08:18:18.198Z 至 2026-12-23T08:18:40.189Z（约 22 秒）
- 汇总：`ok=true`，**48/48 检查通过**，9 张截图，`pageerror=0`、`dialog=0`、非预期 console error=0
- 关键计数：真实上游模型调用 6 次、真实工具 HTTP 请求 3 次（其中 `/write` 1 次）、MCP 请求 9 次、OAuth token 请求 1 次

| 阶段 | 覆盖检查（全部通过） |
| --- | --- |
| 资源创建 | 真实 UI 新建自定义工具（2 个定义）→ 持久化 `custom`/2 定义/`enabled` → 编辑弹窗“测试连接”返回通过 → “测试调用”真实调用本地 HTTP 桩；OpenAPI 粘贴导入 2 个操作（`get_inventory`、`reserve_stock`）→ 编辑弹窗显示“已识别 2 个操作” |
| MCP API Key | UI 新建 MCP（`api_key`，`X-API-Key`）→ `pending` 持久化 → 编辑弹窗测试连接返回“本地测试 MCP/工具 2 个”→ 刷新工具成功 → 列表卡片“已连接/2 个工具”；`mcp-secret-key` 不出现在 DOM 文本或 HTML |
| MCP OAuth | UI 新建 OAuth2 MCP → `pending` 持久化且无 client secret 回显 → 点击“OAuth 授权”真实跳转 → 授权请求包含 S256 挑战（43 字符）、state（43 字符）、`redirect_uri=https://app.example.test/v1/oauth/mcp/callback`、`scope=mcp:read` → 真实 `/token` 校验 client 与 PKCE → 回调后回到 `/resources?tab=mcp&oauth=success`，卡片“已连接/2 个工具”，接口 `oauth_status=authorized`、`connection_status=connected`，响应不含 access token/client secret → MCP 服务收到 `Bearer oauth-access-*` → Redis 无剩余 state key → 编辑弹窗显示 `OAuth 授权状态：authorized` 与 `连接状态：已连接` |
| 工具定义超限 | UI 新建 20 条超长定义工具 → 接口 `400 TOOL_DEFINITION_LIMIT_EXCEEDED` → 弹窗文案含“绑定的工具过多或定义过长” → 超限资源未落库 |
| 运维断路器 | `runtime.config.TOOL_EXECUTION_ENABLED=false` 时 UI“测试调用”真实返回 `503 TOOL_EXECUTION_DISABLED`，弹窗显示失败；审计 `action=tool.debug`、`result=blocked`、`metadata.error_code=TOOL_EXECUTION_DISABLED`、无密钥；恢复 `true` 后同一调用返回 200 |
| 智能体绑定与对话入口 | UI/API 创建智能体并绑定模型与自定义工具 → `/chat` 选择智能体后模型自动回填 → 发送消息 → 会话 `agent_id` 与 `agent_name_snapshot=工具验收助手` 持久化 → 线程显示只读“智能体：工具验收助手” |
| 只读工具自动执行 | 对话中模型返回 `read_status` → 浏览器自动执行并在消息中显示“执行成功/结果摘要”→ 数据库 `tool_calls.status=succeeded`、`confirmation_status=not_required`；真实 HTTP 请求数增加 |
| 确认卡片拒绝 | 模型返回 `write_item` → 卡片显示 `需确认/待确认`、参数摘要、`确认剩余 2:00` 倒计时与“允许一次/拒绝”按钮；新会话流式期间仅 1 条用户消息与 1 条助手消息，无“正在恢复生成”叠加；点击拒绝 → 零 `/write` 请求、DB `status=denied/confirmation_status=denied`、审计 `result=blocked`、页面显示“已拒绝/用户拒绝执行/已按你的选择拒绝写入，未修改外部数据。”；重载后拒绝卡片仍持久化 |
| 确认卡片批准 | 点击“允许一次” → 恰好 1 次真实 `/write` 请求，请求体 `{"name":"浏览器验收写入"}`；DB `status=succeeded/confirmation_status=approved` 带确认/完成时间与结果摘要；审计 `result=success`；页面显示“执行成功/写入已完成。”；重载后仍持久化且无重复执行 |
| 越权隔离 | 用户 B 浏览器资源列表为空且不含用户 A 资源；使用 B 的会话同源 `fetch` 访问 A 的 tool/MCP/agent 共 8 个端点（GET/PATCH 资源、tool 测试、tools 调试、MCP 测试/刷新/OAuth start、GET agent）全部返回 `404 NOT_FOUND`；仅产生预期 404 控制台资源日志；A 的资源名称、MCP 连接状态与智能体工具绑定均未变化 |
| 页面稳定性 | 无 `pageerror`、无浏览器 `dialog`、无非预期 console error；500/503/400 预期错误已由 UI 展示并通过单独断言校验 |

## 3. 本轮发现并修复的缺陷

| 编号 | 现象与根因 | 修复 | 回归证据 |
| --- | --- | --- | --- |
| DEF-M4-18-01 | 工具编辑弹窗“测试连接”调用了 MCP 连接测试接口 `POST /v1/resources/:id/test`，自定义/OpenAPI 工具返回 404 | 改为调用真实工具配置/连接校验 `POST /v1/resources/:id/tools/test`（空 body），由后端校验出站地址、凭据与定义并写 `tool.test` 审计；同步修正组件测试错误预期 | `tool_mcp_actions.test.tsx` 2/2；E2E `custom_tool_connection_test_ui` |
| DEF-M4-18-02 | 工具测试调用或 MCP 测试连接/刷新工具成功后未失效资源列表缓存，卡片仍显示旧状态（待连接/0 工具/未测试） | 为 `ToolEditorModal`/`McpEditorModal` 增加 `onChanged` 回调，成功测试/刷新后由资源页执行 `invalidateResources()` | E2E `mcp_connected_card_visible`、`tool_breaker_recovery_test_ok` |
| DEF-M4-18-03 | 正式对话页缺少智能体选择入口，发送消息不携带 `agent_id`，浏览器无法通过真实对话页绑定智能体触发工具循环与确认卡片 | `SendMessageInput` 增加 `agentId` 并发送 `agent_id`；首页输入区增加 `#chat-agent-select`（通用助手 + 全部智能体），选择绑定模型时同步模型；已有线程展示只读智能体 chip；保留 URL `?agent=` 初始值；补组件定向单测 | `chat_composer.test.tsx` 4/4；E2E `chat_agent_selector_visible_and_selected`、`conversation_records_agent_snapshot`、`thread_agent_chip_visible` |
| DEF-M4-18-04 | 新会话流式期间，后端已落库的用户消息/助手 `streaming` 占位与服务端消息列表同时渲染，页面短暂出现重复用户气泡和“正在恢复生成…”占位 | `visibleMessages` 在 `live` 存在时过滤已持久化的当轮用户消息与 `live.assistantMessageId` 对应助手占位，保留 `LiveExchangeItem` 作为当轮唯一渲染源；重试仍保留原有过滤语义 | E2E 新增 `chat_pending_renders_single_exchange`（users=1, assistants=1, 无恢复占位）；确认卡片截图无重复/半渲染 |

## 4. 定向测试与静态检查

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 浏览器 E2E | `node scripts/tools_mcp_browser_e2e.mjs` | 48/48 通过，9 张截图，`results.json` `ok=true` |
| Web 定向单测 | `npx --prefix apps/web vitest run src/features/chat/chat_composer.test.tsx src/features/resources/tool_mcp_actions.test.tsx src/features/resources/tool_mcp_resources_pages.test.tsx` | 3 文件 12/12 通过（对话组件 4、工具/MCP 动作 2、资源页 6） |
| Web typecheck | `npm --prefix apps/web run typecheck` | 通过 |
| Web build | `npm --prefix apps/web run build` | 通过（仅既有 chunk >500kB 提示） |
| Web lint | `pnpm --filter @agentstudio/web lint` | 0 error（1 条既有 `no-control-regex` warning：`resources_utils.ts:109`，本轮未改动） |
| 格式检查 | `pnpm exec prettier --check <本轮改动文件>` | 全部通过 |
| 过程引用检查 | `node scripts/check_process_references.mjs` | 通过（扫描 242 个运行时源文件/脚本） |

> 遵循本地只跑改动相关定向测试、全量交远程 CI 的约定；未在本地执行全量 vitest。

## 5. V-01 视觉证据与差异清单

截图目录（历史归档，已退出基线库）：全部为 1440×900 亮色真实生产页面：

| 截图 | 内容 |
| --- | --- |
| `resources_tools_created_1440_light.png` | 资源库工具页签与自定义工具卡片 |
| `resources_openapi_edit_1440_light.png` | OpenAPI 工具编辑弹窗与“已导入 OpenAPI 文档 / 已识别 2 个操作” |
| `resources_mcp_connected_1440_light.png` | MCP API Key 连接成功后的资源卡片 |
| `resources_mcp_oauth_authorized_1440_light.png` | OAuth MCP 授权后编辑弹窗：已连接 + authorized |
| `resources_tool_limit_error_1440_light.png` | 20 条超长工具定义被拒的 UI 提示 |
| `resources_tool_breaker_1440_light.png` | 断路器关闭时“测试调用”失败提示 |
| `chat_tool_confirm_pending_1440_light.png` | 对话页确认卡片待确认、TTL、允许一次/拒绝 |
| `chat_tool_denied_1440_light.png` | 拒绝后卡片已拒绝、用户拒绝执行、未修改外部数据 |
| `chat_tool_approved_1440_light.png` | 批准后卡片执行成功、参数/结果摘要与“写入已完成” |

差异清单（对照高保真原型 `docs/prototype/prototype_baseline.html` 与既有资源/对话基线）：

- **预期功能差异**：首页输入工具栏按 PRD“选择模型 → 可选选择智能体与项目”增加 `#chat-agent-select` 原生下拉选择器，复用现有 `.modelSelectWrap`/`.modelSelect` 尺寸、边框、圆角与 chevron 图标；原型通过上下文栏打开智能体切换弹窗，进入对话后两者均以只读上下文 chip 展示绑定智能体。
- **无布局回归**：9 张截图中侧栏宽度、顶栏、输入卡片、弹窗遮罩与按钮排布均与既有设计令牌一致，无遮挡、溢出、错位或横向滚动；确认卡片/断路器提示使用既有 Notice/卡片样式。
- **说明**：本轮为交互 E2E 证据采集，未新增页面级视觉改版，未重新计算整站像素 diff；新增智能体选择器的正式像素级基线与全量 V-01 回归纳入 M5-02。

## 6. 阻塞与后续

- M4-18 完成后，剩余 M4-19～M4-24 均直接或间接依赖 M4-19 `tool-runner` 沙箱节点（gVisor `runsc` 或经 ADR 批准的 Firecracker），当前主机无 `/dev/kvm` 且容器 cgroup 只读，继续标 `blocked`，不得用普通 Docker/宿主进程替代。
- 需人类执行的最小动作：提供可运行 gVisor/Firecracker 的 Linux 节点（root 权限）或等价隔离运行环境；其余外部阻塞（测试域名/HTTPS、M5 生产 KMS/托管对象存储/法务/备案/渗透/供应商合同/go-no-go、D14 人工复核、M3-04 产品确认、真实 Tavily 公网 Key、真实第三方 MCP OAuth 如需）保持不变。
- 在沙箱节点就绪前，M4 门禁无法运行完整 M4-23 隔离测试；本轮不伪造沙箱结果、不关闭工具/MCP、不绕过确认/断路器/越权校验。