# D11 · 真实模型直连接入规范

> 适用范围：所有对话模型、嵌入模型、重排模型的真实调用。核心不变量：**密钥只在服务端；浏览器只与自家 API 通信；所有调用可计量、可限流、可审计、可降级**。

## 1. 接入模式

- 用户自备供应商 API Key（BYOK）。后端模型网关按 `providers.vendor_option` 选择适配器，默认实现 `openai_compatible`（`Authorization: Bearer <key>`，`POST {base_url}/chat/completions`、`POST {base_url}/embeddings`，按供应商能力调用 `/models`、`/rerank`）。
- 供应商目录（代码配置，不含密钥）：`deepseek`、`qwen`（阿里云百炼兼容模式）、`zhipu`、`moonshot`、`openai`、`anthropic`（如适配）、`custom_openai_compatible`。目录项包含：显示名、默认 Base URL、是否境外、是否首发启用、适配器类型、能力文档链接、默认支持校验方式。**境外供应商（如 OpenAI）默认不启用**，由 feature flag 与用户显式同意控制（见 D21/N02）。
- 自定义 Base URL：仅 HTTPS（`https://`），长度 ≤2048；拒绝 IP 字面量（含 IPv6 映射地址），并禁止域名解析结果落入私网/回环/链路本地/元数据地址；禁止重定向到非白名单目标（最多 2 跳，每跳重新解析校验）；禁止携带 URL 内用户名密码；请求只能走专用出口代理（见 D10/D21）。
- 适配器必须实现统一接口（伪代码）：
  - `verify_credential(provider) -> ok | error`
  - `list_remote_models(provider) -> [{id, suggested_type, embedding_dim?}]`
  - `chat_stream(provider, model_key, messages, params, tools?, tool_choice?) -> AsyncIterator<ChatChunk>`，`ChatChunk` 含 `text_delta | reasoning_delta(丢弃不展示) | tool_calls_delta(累积) | tool_calls(最终完整数组，每项 `{id,name,arguments}`，arguments 为已解析 JSON) | usage | finish_reason`；`tools` 仅当模型 `capabilities.supports_tools=true` 时传入（D13 第 3 节），适配器负责把统一 JSON Schema 映射为供应商 tool/function 格式并解析回统一结构；工具参数非法 JSON 映射为参数校验失败，不执行
  - `embed(provider, model_key, texts[]) -> vectors[]`（返回维度必须等于 `models.embedding_dim`，否则报 `EMBEDDING_DIM_MISMATCH`）
  - `rerank(provider, model_key, query, documents, top_n) -> [{index, score}]`（仅 `type=rerank` 模型；无重排端点的供应商不提供重排模型）
- 模型 `capabilities.supports_tools` 默认 false；只有完成真实 tool_calls 联调（请求携带工具定义、模型返回工具调用、服务端执行工具后回填 tool 消息并得到最终回答）才可声明 true；未验证的模型不得通过配置界面开启或由服务端强制校验失败。

## 2. 密钥全生命周期

| 阶段      | 要求                                                                                                                                                                           |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 录入      | 仅通过 HTTPS 到达 API；请求体不写访问日志；服务端校验长度 8–4096 且无空白/控制字符；不存浏览器历史（密码框 `autocomplete="new-password"`）                                     |
| 校验      | 新建默认先校验：使用 `GET /models`（若适配器支持）或一次最小 chat/embed 调用；超时 10s；失败不落库，除非用户选择“仅保存不校验”（`key_status=invalid`）                         |
| 存储      | 信封加密：每用户/每密钥随机数据密钥 DEK（AES-256-GCM），DEK 由 KMS/Vault 主密钥加密后存库；密文、nonce、tag 分开存；数据库备份不含明文；应用日志、错误上报、链路追踪中一律脱敏 |
| 使用      | 仅在发起请求前于内存解密，请求结束立即丢弃引用；不复用明文缓存；运行时只把 `key_hint` 返回前端                                                                                 |
| 更新      | 新密钥先校验，成功才替换密文并清 `last_error`；失败保留旧密钥，返回 `PROVIDER_AUTH_FAILED` 提示；写审计（不含密钥）                                                            |
| 停用/删除 | 按 D03 2.6 保护规则；停用后立即不可调用；删除物理清除密文与 DEK                                                                                                                |
| 泄露处置  | 支持用户“轮换密钥”；内部禁止导出密文；如发生疑似泄露，运维必须按事故流程通知用户到供应商处吊销并轮换                                                                           |

## 3. 请求参数映射与能力校验

- 组装统一参数：`messages`、`tools?`、`tool_choice?`（仅工具调用循环且模型支持时发送，通常 `auto`，由服务端控制循环与确认）、`temperature?`、`max_tokens?`、`thinking_level?`（对应 `model_params.thinking_level`，适配器映射到供应商字段）、`context_tier?`。仅当模型 `capabilities` 明确支持时才发送；未配置的能力不发送供应商默认值之外的参数，**不猜测**。
- 工具定义由 D13 第 3 节生成：仅包含已绑定且启用的工具/MCP 工具，最多 64 个、序列化 ≤32 KB、估算 ≤8,000 tokens，并计入 D13 第 4 节上下文预算；适配器不得裁剪或补造工具定义，若供应商工具调用格式不支持某 JSON Schema 关键字，必须在模型连接测试时声明 `supports_tools=false` 或返回 `MODEL_TOOL_UNSUPPORTED`。
- 工具调用轮次：模型返回 `tool_calls`（支持一次返回多个，但服务端串行处理，每轮最多 4 个）时，该轮文本 delta 照常推送但不发 `done`；由 D13 第 6.4 节执行工具后，把 `tool` 角色结果加入消息继续请求模型（`usage_events` 每次模型调用单独记录，source 不变，`calls` 按同一请求可合并但需保留每次 usage 合计），直到模型返回最终文本且无 tool_calls 才结束；对供应商不支持并行/工具消息角色的模型按适配器阻塞调用，不得降级忽略工具。
- 思考强度：`capabilities.reasoning_levels[].value` 映射到供应商字段（如 `reasoning_effort`）；若 `temperature_requires_reasoning_off=true` 且使用了推理档位，则不发送 `temperature`。
- 回复上限：`max_tokens` 不超过 `capabilities.max_output_tokens`，也不超过 `context_window − 估算输入`；若空间不足，先按 D13 裁剪上下文，仍不足则返回 `VALIDATION_ERROR` 并提示缩短输入。
- 上下文：`capabilities.context_window` 未知时按 32,000 tokens 保守截断，并在调试字段标记；已知时按实际窗口。
- 不请求、不转发、不展示供应商返回的原始推理链（`reasoning_content`/thinking）；如计费包含推理 token，仅计入 `output_tokens`。
- 对不支持流式的模型：服务端仍以统一 SSE 分块下发（一次性 delta），接口对前端无差别，但模型能力标记 `supports_streaming=false` 时须在连接前于界面提示“该模型将一次性返回完整回答”，不伪称为逐字流式。

## 4. 超时、重试、限流与熔断

| 参数                     | 初始值（可配置）                      | 说明                                                                                                                                                                                                                                                                              |
| ------------------------ | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 连接超时                 | 10s                                   | DNS/TCP/TLS                                                                                                                                                                                                                                                                       |
| 首个有效输出等待（TTFT） | 30s                                   | 超过则中止并返回 `PROVIDER_TIMEOUT`                                                                                                                                                                                                                                               |
| 流式空闲超时             | 30s                                   | 两个数据块之间最大间隔                                                                                                                                                                                                                                                            |
| 单次总超时               | 无工具 300s；含工具 600s              | 对话/试运行/任务（工具调用循环与等待确认计入）；嵌入单批 60s                                                                                                                                                                                                                      |
| 自动重试                 | 最多 1 次                             | 仅对尚未向客户端输出任何内容、且**尚未发起任何工具调用**时发生的 `429`、`500/502/503/504`、连接超时/重置；退避 1s + 抖动（短请求）或 30s（定时任务，另见 D20）；不重试 `400/401/403/404/422` 与内容策略错误；一旦存在待确认或已执行工具调用，本请求不再自动重试（避免重复副作用） |
| 已输出后失败             | 不自动重试                            | 保存已输出内容，发送 `error` 事件并结束；已执行的工具副作用不回滚                                                                                                                                                                                                                 |
| 用户级限流               | 30 次对话请求/分钟；同时进行中的流 ≤3 | 超限 `429 RATE_LIMITED` + `Retry-After`                                                                                                                                                                                                                                           |
| 供应商级并发             | 默认每用户每供应商 5 个并发请求       | 可配置；超限排队 ≤5s 或 `429`                                                                                                                                                                                                                                                     |
| 熔断（可选）             | 连续 5 次失败/30s 打开 60s            | 半开探测 1 次；熔断时的文案为 `PROVIDER_UNAVAILABLE`                                                                                                                                                                                                                              |

错误映射：401/403→`PROVIDER_AUTH_FAILED`（并把供应商 `key_status` 标记 `invalid`，写站内提醒）；429→`PROVIDER_RATE_LIMITED`（优先透传 `Retry-After`）；超时→`PROVIDER_TIMEOUT`；5xx/网络→`PROVIDER_UNAVAILABLE`；400 参数/上下文超长→`VALIDATION_ERROR`（提示缩短输入或更换模型）；内容策略拒绝→`CONTENT_POLICY_BLOCKED`（使用通用文案，不暴露内部规则细节）。不调用供应商的网关前置错误：发送前敏感过滤命中→`SENSITIVE_CONTENT_BLOCKED`；预算/配额耗尽→`QUOTA_EXCEEDED`。

## 5. 模型发现与添加

1. 调用供应商模型列表（若支持）；适配器把远端 ID 映射为建议类型：名称含 `embed`/`embedding` → `embedding`；含 `rerank` → `rerank`；其余 → `chat`。界面允许用户修改类型，嵌入维度默认值由适配器表提供（无表时要求用户手动填写，不能猜测）。
2. 用户勾选需要添加的模型；同一用户内显示名唯一（默认取远端 ID；重名时提示改名）。
3. 每个新模型保存后执行一次真实“连接测试”（可被用户跳过）：chat 发送极小提示（如 `ping`，`max_tokens=1`）或 embedding 生成 1 条短文本向量，验证响应与维度；测试消耗计入用量。
4. `GET /models` 不可用的供应商允许手动填写 `model_key`，不得因此阻断使用。

## 6. 用量、成本与预算

- 每次成功调用（以及供应商已计费的失败调用）写一条 `usage_events`：`input_tokens`、`output_tokens` 优先取供应商返回 `usage`（流式需在末尾 chunk 或 `stream_options.include_usage=true` 获取；不支持时估算并 `usage_estimated=true`）。
- 估算公式（仅回退）：`tokens = CJK 字符数 + ceil(非 CJK 字符数 / 4)`，最小 1（与原型一致）；嵌入输入仅计 `input_tokens`。
- 费用：`cost_estimate = (input_tokens × input_price + output_tokens × output_price) / 1_000_000`，价格单位为“人民币元 / 百万 Token”，来自 `model_price_versions`（运营维护，按模型名匹配，版本号写入事件）。未配置价格时 `cost_estimate=0` 且 `price_version=null`，界面显示“未配置参考价”。
- 计费来源映射：对话 `chat`；智能体试运行 `agent_trial`；定时任务 `scheduled_task`；文档嵌入 `kb_ingest_embedding`；文档文本/图片理解（可选增强）`kb_ingest_llm`；查询嵌入 `kb_query_embedding`；重排 `kb_rerank`；问题优化 `kb_query_optimize`；重试产生的调用同样记录。
- 工具调用循环中的每次模型调用均按同一 `source` 写入 `usage_events`，并在每次调用前检查预算/限流；工具执行本身不写 Token 用量（第三方工具/MCP 费用由用户凭据承担）。
- 预算校验：每次计费调用前原子检查月度计数器；`budget_hard_limit=true` 且当月累计 ≥ 预算时拒绝 `QUOTA_EXCEEDED`（前端不创建消息）；若在工具循环中途触达 100%，完成当前已开始的模型调用后不再发起下一轮，向用户返回可见错误并保留已输出内容与已执行工具审计，不撤销既有副作用；并发下用数据库原子累加防穿透。达到 80% 写一条每日最多一次的站内提醒。

## 7. 安全与隐私要求

- 发送给供应商的内容限于完成请求所需最小集合：当前消息、按 D13 装配的系统提示/记忆/项目/检索片段/历史轮数；用户关闭长期记忆时不发送记忆；不向供应商发送用户邮箱、手机号、其他项目内容、API Key 明文（密钥仅 Authorization 头）。
- 请求日志记录元数据（provider、model、状态码、耗时、token、request_id），**不记录请求体与响应正文**；调试采样需在用户同意与脱敏后进行，默认关闭。
- 工具/MCP 调用中的模型请求仅携带工具定义、工具名与截断/脱敏后的工具结果；绝不向供应商发送工具/MCP 凭据、OAuth token、完整参数敏感值或内部表结构。
- 境外供应商启用时：在模型服务页与首次调用前展示数据出境提示与单独同意；未同意不发送任何正文。
- 供应商返回内容视为不可信：Markdown 净化、不执行代码块、不自动打开链接；输出敏感过滤见 D21。

## 8. 与原型差异

原型只保存 `credential.mask` 并明确“演示凭据，不发起真实请求”，模型能力为演示参考值，模型拉取/校验为模拟。生产全部替换为本规范；`demo:true` 与“演示”文案必须删除，模型能力值以真实配置/测试为准，`supports_tools` 仅在真实工具调用联调通过后开启。
