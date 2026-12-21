# D22 · 非功能与可观测性规范

> 指标、阈值均为上线初始参数，用于发布判断与日常运维；上线 2–4 周后依据真实流量与成本校准并记录变更。

## 1. SLO 与错误预算

| 服务 | SLI | SLO（初始） | 说明 |
|---|---|---|---|
| 核心 API（登录后业务接口，不含模型生成等待） | 可用性 = 非 5xx 成功请求 / 总请求 | 月度 99.9% | 计划维护提前公告；4xx 不计入可用性但限流 429 单独统计 |
| 登录验证码 | 发送成功且 60s 内到达比例（以供应商回执+用户成功验证近似） | ≥ 99% | 供应商故障时降级提示与状态公告 |
| 对话流式（首字） | 成功建立 SSE 并在 30s 内收到首个 `delta`（不含供应商侧 429/余额不足等用户可修复错误） | ≥ 99% 成功会话；TTFT P95 ≤ 3.0s（国内合规供应商） | 供应商性能单独按供应商看板监控，不混算 |
| 知识库入库 | 可解析文档最终 `indexed` 比例 | ≥ 98% | 排除用户上传扫描件/损坏文件（标记不支持） |
| 定时任务调度 | 到期任务 60s 内开始执行的比例 | ≥ 99.5% | 含派发延迟 |
| 数据持久性 | 已确认成功的对话/成果/待办写入不丢失 | 年度 ≥ 99.999999% | 依赖数据库 PITR 与备份演练 |
| 工具/MCP 安全底线 | 未确认副作用外部调用数 / 工具调用审计写入覆盖率 | 未确认副作用调用 = 0；审计覆盖 = 100% | 硬性安全 SLO，不设错误预算豁免；审计补偿日志积压即告警 |
| 工具/MCP 执行可用性 | 经平台校验后的工具调用成功数 /（内部/凭据/上游可归因失败除外） | 月度 ≥ 99.5%（不含用户端点/第三方 MCP 自身故障与凭据错误） | 用户配置端点失败单独归类展示，不计入平台可用性但需可见错误 |

- 错误预算消耗：若 30 天滚动窗口消耗 >50%，冻结非必要发布并排查；>100% 触发可靠性复盘（不对外承诺赔偿）。
- RPO ≤15 分钟、RTO ≤4 小时（与 D01/D10 一致），通过演练验证。

## 2. 延迟与性能预算

| 操作 | 目标（P95，参考环境 4C8G API/DB 独立） |
|---|---|
| 普通 CRUD API（列表/详情/更新） | ≤300ms（服务端处理，不含网络） |
| 搜索/过滤列表（带索引） | ≤500ms |
| 登录/刷新 | ≤500ms |
| 搜索测试（不含重排；含嵌入调用） | ≤3s（取决于供应商） |
| 用量汇总（单用户 30 天 ≤10 万事件） | ≤800ms（必要时走预聚合） |
| 流式首字 | 见 SLO；服务端在调用模型前完成检索；检索步骤预算 ≤1.5s（重排 ≤2.5s） |
| SSE 转发额外延迟 | 单块转发开销 ≤20ms |
| 文档解析 | 10 MB 文本类 ≤60s；100 页 PDF ≤3min（不含供应商限速） |
| 工具/MCP 控制面 | 资源 CRUD ≤300ms；确认接口 ≤300ms；MCP 测试/列表 ≤10s（含外部连接）；工具调用平台开销 ≤150ms（不含外部服务耗时） |
| 代码沙箱 | 冷启动到开始执行 ≤5s（目标）；60s 硬超时 |
| 页面 | LCP ≤2.5s、INP ≤200ms、首屏 JS ≤300KB gzip（D18） |

- 压测基线：50 并发流式对话 + 50 RPS 普通 API + 5 个并发文档解析 + 10 个并发 HTTP/MCP 工具调用（契约模拟服务 200ms）+ 10 个并发代码沙箱任务，持续 10 分钟，无错误率显著上升、无队列无限积压、无工具确认丢失、无沙箱超时堆积；形成报告留档（D24）。模型供应商侧用 mock 服务模拟 200ms 首字与 20 tokens/s；工具/MCP 的 mock 仅用于压测/测试环境，不替代生产真实执行。

## 3. 容量与扩展（初始估算，非承诺）

| 资源 | 1 千 DAU 初始估算 | 扩展方式 |
|---|---|---|
| PostgreSQL | 4C8G，SSD 200 GB；对话/消息/分块年增长按实际估算 | 垂直升配 + 只读副本；大表按时间分区（messages/usage_events/audit_logs） |
| Redis | 2 GB 起（按会话+队列压测校准） | 主从/集群；存会话、限流、锁、幂等缓存、BullMQ 队列，以及带 TTL 的工具确认（120s）、OAuth state（10min）、MCP 会话（30min）；队列/状态不使用无差别淘汰（noeviction），缓存与队列按实例或逻辑库隔离 |
| API | 2 副本 × 2C4G | 水平扩展；SSE 连接数按副本内存与连接上限 |
| Worker | 2 副本 × 4C8G（解析吃 CPU/内存） | 按队列积压水平扩展，解析与嵌入分离部署 |
| tool-runner（代码沙箱） | 按峰值 20 并发 ×（1 vCPU/512MB）规划，至少 5 副本 × 4C8G、每副本并发 ≤4（以压测校准） | 独立节点池 + gVisor RuntimeClass；按沙箱排队与超时率水平扩展；不与 API/DB 共用内核/主机敏感目录 |
| 对象存储 | 按上传量；生命周期清理临时文件 | 无状态扩展 |
| 向量存储（PostgreSQL 19 + pgvector 1.0.0） | 与分块数线性；单条 1536 维 float32 约 6 KB | 按 `embedding_dim` 分区 HNSW；超过 50 万分段先压测再扩容，不引入独立向量库 |

- 限流保护：单用户最大上传总量 50 GB、单库 20 GB、单用户同时进行中的文档处理 2 个；超出排队或拒绝并提示。
- 成本控制：模型调用成本由用户自付（BYOK）；工具/MCP 第三方 API 费用由用户配置的凭据/端点承担；平台自身成本为存储/带宽/解析计算、代码沙箱计算与出站代理流量；平台监控对象存储、带宽、沙箱 CPU/内存与出站流量增长，设置月度预算告警（见 N03）。

## 4. 可观测性三大支柱

### 4.1 结构化日志
- 应用使用 `pino 10.4` 输出 JSON 到 stdout，由日志平台采集；字段：`ts, level, service, env, request_id, trace_id, span_id, user_id_hash, route, method, status, duration_ms, error_code, job_id?, task_id?, run_id?`。
- 禁止记录：Authorization/Cookie/API Key、工具/MCP 凭据、OAuth token、验证码、手机号明文、请求响应正文、文档内容、系统提示词、工具参数/结果正文、OpenAPI 原文；手机号如需关联仅用 `user_id_hash`。工具相关日志仅记录 `tool_call_id/tool_source/tool_name/status/duration_ms/error_code/result_bytes`。
- 级别：ERROR（需人工关注）、WARN（可恢复异常、降级）、INFO（状态变更摘要，不含正文）、DEBUG 仅开发环境。
- 日志保留：热存 30 天，归档 180 天；导出/下载日志本身需授权与审计。

### 4.2 指标（Prometheus/OpenTelemetry）
- **RED**：每个路由 `http_requests_total{route,method,status}`、`http_request_duration_seconds`、`http_errors_total{code}`；SSE 单独 `sse_active_connections`、`sse_ttft_seconds`、`sse_duration_seconds`、`sse_aborted_total`。
- **模型网关**：`model_requests_total{provider,model,source,status}`、`model_latency_seconds`、`model_tokens_total{type=input|output}`、`model_cost_estimate_cny_total`、`provider_circuit_state`、`budget_blocked_total`。
- **工具/MCP/沙箱**：`tool_calls_total{source,tool,status}`、`tool_call_duration_seconds{source}`、`tool_confirm_total{decision}`、`mcp_connections_total{transport,status}`、`mcp_tool_calls_total{status}`、`sandbox_runs_total{language,status}`、`tool_rate_limited_total`、`tool_blocked_total{reason}`、`tool_audit_compensation_pending`。`tool` 标签仅用有限模板/固定枚举（如 `web_search`、`run_code`、`http_tool`、`mcp_tool`），禁止动态工具名高基数；确需排障放日志/trace。
- **知识库**：`kb_ingest_jobs_total{status}`、`kb_ingest_duration_seconds`、`kb_chunks_created_total`、`kb_search_duration_seconds{mode}`、`kb_search_empty_total`、`kb_reindex_duration_seconds`。
- **队列/调度**：各队列 `queue_depth`、`queue_oldest_age_seconds`、`job_failures_total{queue,type}`、`job_retries_total`、`scheduler_delay_seconds`、`task_run_total{status}`、`scheduler_lag_seconds`。
- **用量/成本**：`usage_events_total{source}`、`usage_tokens_total{source}`、`usage_cost_estimate_cny_total`、`budget_utilization_ratio`（分桶匿名统计，不按用户打标签）。
- **数据库/基础设施**：连接池使用率、慢查询数、复制延迟、磁盘、CPU/内存、对象存储错误率、Redis 命中率。
- 基数控制：禁止把 `user_id`、`conversation_id`、`kb_id`、`task_id` 作为指标标签（放日志/trace）；`route` 用路由模板而非真实路径。

### 4.3 分布式追踪
- OpenTelemetry（Node.js 26 运行时）自动埋点 HTTP/DB/Redis/HTTP 客户端；手动 span：`auth.verify`、`budget.check`、`context.assemble`、`kb.search`、`kb.embed`、`kb.rerank`、`model.chat`、`sse.stream`、`task.execute`、`doc.ingest`、`tool.execute`、`tool.confirm.wait`、`mcp.connect`、`mcp.call`、`sandbox.run`、`oauth.exchange`；span 属性仅含来源/状态/耗时/错误码，不含工具参数、结果正文与凭据。
- span 属性不含正文与密钥；采样生产 10%（错误与慢请求 100% 采样，tail sampling 或等价），trace 保留 7 天。

## 5. 仪表盘与告警

| 仪表盘 | 内容 |
|---|---|
| 总览 | 可用性、错误预算、RPS、5xx、P95、队列积压、活跃 SSE、进行中任务数 |
| 模型与成本 | 各供应商成功率/延迟/429/超时，Token 与估算成本趋势，预算阻断次数 |
| 知识库 | 入库成功率、失败原因分布、处理耗时、搜索耗时/空结果率、重建任务 |
| 调度与队列 | 到期派发延迟、任务成功/失败、重试、死信、最老任务年龄 |
| 工具与沙箱 | 各来源工具调用成功率/耗时、确认批准/拒绝/超时数、MCP 连接失败与刷新失败、沙箱并发/超时率/冷启动、SSRF 拦截数、配额触发数 |
| 数据库 | 连接、慢查询、锁等待、复制延迟、磁盘增长 |

告警（初始阈值，接入值班渠道；每条告警对应 D24 处置手册条目）：
- P1：核心 API 5xx 比例 5 分钟 >2%；SSE 建立失败率 5 分钟 >5%；数据库主库不可用；调度延迟 P95 >60s 持续 5 分钟，或 `scheduled` 队列积压 >100 / 最老任务 >5 分钟；对象存储写入失败率 >1%；**工具/MCP 审计写入失败或补偿日志积压 >0**；出站 SSRF 拦截突增（如 5 分钟 >20 次或较 7 日均值 5 倍）。
- P2：登录验证码成功率 10 分钟 <95%；其他队列最老任务 >10 分钟；文档/重建失败率 15 分钟 >10%；单供应商熔断打开；磁盘使用 >80%；备份任务失败；**工具调用错误率 10 分钟 >20%；沙箱超时率 10 分钟 >10%；MCP 连接失败率 10 分钟 >20%；tool-runner 不可用但 API 仍可服务**。
- P3：预算阻断次数突增（较 7 日均值 3 倍）；死信 >0；证书 14 天内到期。
- 告警必须包含：现象、影响、仪表盘链接、处置手册链接；禁止在告警消息中携带用户正文或手机号。

## 6. 健康检查与状态

- `/health/live` 仅检查进程；`/health/ready` 检查数据库、Redis、必要依赖配置；**用户配置的工具/MCP 故障、`tool-runner` 或工具出站代理不可用不使核心 API 变为 not ready**，由独立内部探针、指标、断路器与明确错误提示处理；不暴露版本号与内部拓扑给公网（可限制内网）。
- 用户侧系统状态：不设公开状态页的首发，故障时在登录页/应用顶部 Banner 如实提示“模型服务暂时不可用/维护中”，不伪造正常。

## 7. 业务与质量观测（非用户级追踪）

- 每日聚合（匿名、不可定位到个人正文）：DAU/新增、对话成功率、首字延迟分位、检索空结果率、引用使用率、文档入库成功/失败分布、定时任务成功率、导出/导入成功数、删除/注销完成数、工具调用成功率/拒绝率/超时率、MCP 连接成功分布、沙箱超时率（不按用户打标签）。
- 用户反馈：帮助与反馈提交保存到 `feedback` 工单（含用户 ID、文本 ≤2000 字、页面、时间；可选联系方式 ≤120 字），处理状态与响应时限在隐私政策/帮助页如实说明；反馈内容不用于模型训练，除非另行明确同意。
- 任何产品对外宣称的效果/准确率/节省时间等指标，必须有真实测量与口径，不以内部演示数据代替。

## 8. 验收关联

AC-44～AC-46、AC-51、AC-52、AC-55～AC-58；发布观察与回滚触发见 D24；评测见 D14。