# D10 · 系统架构与部署规范

> 目标：在不绑定具体云厂商的前提下锁定可落地的技术选型与强制边界。**密钥不落前端、模型调用只走服务端、重任务异步化、用户数据强隔离、可观测与可回滚**五条不可替换。
> 技术基线冻结日期：**2026-12-21**；本章版本为截至该日官方最新稳定线，具体补丁版本写入 lockfile，升级规则见第 2 节。

## 1. 逻辑架构

```text
[浏览器 SPA（React 19.3 + Vite 8.4 构建）]
   │ HTTPS / JSON / SSE / multipart
   ▼
[CDN + WAF + 反向代理 / API Gateway]
   │  ├─ 静态资源（前端构建产物，CSP）
   │  └─ /v1/* → [应用 API 服务：Node.js 26 LTS + NestJS 12 + Fastify 5（无状态，≥2 副本）]
   │                 ├─ 鉴权 / 限流 / 预算中间件
   │                 ├─ 业务服务：账号/设置、供应商与模型、知识库、智能体、资源（工具/MCP）、项目/待办/定时任务/成果、对话、用量、审计
   │                 ├─ 模型网关（适配器、超时重试、SSE 转发、工具调用循环、用量采集）
   │                 └─ 工具/MCP 执行模块（MCP SDK、HTTP/OpenAPI 执行器、OAuth/凭据解密、确认状态、配额）
   │
   ├─ [PostgreSQL 19 主库 + 只读副本（可选）] ← 事务数据、RLS、全文检索（tsvector/GIN）、pgvector 1.0、工具/MCP 配置与 tool_calls/审计
   ├─ [Redis 8.12]                            ← 限流/验证码/幂等缓存/预算计数缓存 + BullMQ 6 队列 + 工具确认/ OAuth state/MCP 会话短期缓存
   ├─ [对象存储 S3 兼容]                      ← 上传文件、导出包、备份（服务端加密、私有桶）
   ├─ [Worker（≥2 副本，BullMQ 6）]            ← 文档解析/分块/嵌入、重建索引、定时任务执行、导出/导入/清理、重试；复用同一工具/MCP 执行模块
   ├─ [tool-runner（内部专用，gVisor/Firecracker）] ← 一次性代码沙箱，无公网入口、无出站网络、无数据库/Redis/密钥
   └─ [外呼出口网关 / 固定出口 IP + 工具出站代理] → 模型供应商 API、重排 API、邮件发送服务、用户配置的 HTTPS 工具/MCP/OAuth 端点（每次 SSRF 校验）
```

- 所有模型与嵌入/重排调用必须由 API 服务或 Worker 内的**模型网关**发起，前端不接触供应商域名与密钥。
- 所有工具/MCP 执行由 API/Worker 的服务端工具模块发起；`tool-runner` 仅经内部 mTLS/私网接口接收一次性任务，无公网入口；工具/MCP 凭据仅在执行器内存解密注入，不进入模型消息、前端、沙箱或日志。
- SSE：客户端用 `fetch` + `ReadableStream`（支持 POST 与 `Authorization`），API 网关关闭响应缓冲（`X-Accel-Buffering: no`），空闲超时 ≥ 300 秒；含工具调用总时长 600 秒，网关读写超时与优雅排空需 ≥ 650 秒。
- 向量库锁定为 **PostgreSQL 19 + pgvector 1.0.0**（首发不引入 Qdrant 等独立向量库）：
  - 不同维度向量使用无 typmod 的 `vector` 列，按 `embedding_dim` 建表达式/分区 HNSW 索引，查询强制过滤 `user_id`、`kb_id`、`embedding_model_id` 与 `embedding_dim`；向量元数据与权限以 PostgreSQL 为准。
  - pgvector 1.0 默认启用 HNSW 迭代索引扫描；带距离过滤的查询需在预发以 `EXPLAIN ANALYZE` 验证计划，按实测设置 `hnsw.iterative_scan` 并记录，避免性能回退缩化成全表扫描或漏召回。
- 全文检索锁定为 PostgreSQL 19 内置 `tsvector` + GIN：中文由应用侧 bigram 分词后写入 `search_tsv`，不依赖 `zhparser`/`pg_bigm` 等额外分词扩展。
- 队列使用 **BullMQ 6.9 + Redis 8.12**；虽然 BullMQ 6 新增 PostgreSQL backend，本项目仍使用 Redis backend，避免队列轮询争用主库事务；任务事实来源始终是数据库 `async_jobs`/`task_runs`。

## 2. 技术选型（2026-12 锁定）

| 层 | 锁定选型与版本 | 说明 |
|---|---|---|
| 运行时与包管理 | **Node.js 26.15.1 LTS**、**TypeScript 7.1.2**、**pnpm 12.30.1** | 全栈 TypeScript ESM；统一 pnpm lockfile |
| Web | **React 19.3.1**、**React Router 8.5.5**、**Vite 8.4.4**（Rolldown/Oxc）、**TanStack Query 5.108.9**、**React Hook Form 7.94.0**、**Zod 4.6.7**、**marked 18.4.2**、**DOMPurify 3.5.2** | 纯 SPA，不引入 SSR/RSC；样式使用自研令牌 + CSS Modules；`openapi-typescript 7.13.0` 从 `docs/openapi.yaml` 生成类型 |
| API | **NestJS 12.7.3（ESM）** + **Fastify 5.12.10** + `@nestjs/platform-fastify 12.7.3` + **Zod 4.6**（Standard Schema） | 模块化单体；统一错误包、OpenAPI 契约测试、输入校验 |
| Worker / 队列 | **BullMQ 6.9.0** + **ioredis 6.2.0** + **Redis Open Source 8.12** | 重试、延迟任务、任务调度；数据库 outbox 保证任务事实来源 |
| 主库 | **PostgreSQL 19.0** + **pgvector 1.0.0**；驱动 `pg 8.23.1` | 事务、RLS、全文检索与向量检索同库；`uuidv7()` 内置；数据访问用参数化 SQL + 版本化 SQL 迁移，不引入 ORM |
| 对象存储 | S3 兼容（阿里云 OSS / 腾讯云 COS / MinIO），`@aws-sdk/client-s3 3.1194.0` | 私有桶，服务端生成短时签名 URL |
| 文档解析 | `pdfjs-dist 6.5.438`、`mammoth 1.13.1`、`ExcelJS 4.4.0`、`cheerio 1.2.0`、PPTX OOXML 解析库 | 纯文本提取，扫描件不 OCR；解析在隔离 Worker 子进程/受限容器中执行，限制 CPU/内存/超时 |
| 工具与 MCP | `@modelcontextprotocol/sdk 1.32.3`、`@apidevtools/swagger-parser 13.1.0`、`yaml 2.9.1`；代码沙箱采用 **gVisor（runsc）** 一次性隔离容器（或经 ADR 批准的 Firecracker microVM） | MCP Streamable HTTP 默认/SSE 兼容、API Key/OAuth 2.0 PKCE、OpenAPI 3.x/Swagger 2.0 本地解析（禁外部 `$ref`）、HTTP 工具执行、确认与配额；禁止共享 Docker/宿主机执行代码；见 D13 |
| 模型网关 | 自研适配器：`openai_compatible`、`deepseek`、`qwen`、`zhipu`、`moonshot`、（可选）`anthropic`；使用 Node 26 内置 `fetch` 与 `ReadableStream` | 统一能力接口、超时、重试、错误映射与用量采集，见 D11 |
| 可观测性 | OpenTelemetry + Prometheus + Grafana + 日志平台 + Sentry 类错误上报 + `pino 10.4.0` | 结构化 JSON 日志，脱敏后上报与留档 |
| 质量工具 | **Vitest 5.1.2**、**Playwright 1.66.1**、**oxlint 1.98.0**、Prettier 3.10.3、Spectral、axe-core | 不使用 Jest/ESLint；全量检查在远程 GitHub CI 执行（D23） |

**版本与升级规则：**

1. 上表主/次版本写入 lockfile 与 `engines`/`packageManager`；补丁与安全更新以周为单位评估，禁止同时跨多个主版本升级。
2. 任何主版本替换（如更换框架、数据库或 ORM）须新增 ADR，更新 D10/D18/D19 与 G02，并完成契约测试、E2E、性能基线与恢复演练后才能进入 `develop`。
3. **不采用预发布版本**：Fastify 6（alpha）、Drizzle ORM 1.0（RC）、Node.js 27（alpha）与 TypeScript nightly 不进入基线；不引入 Next.js/SSR/RSC 与 Python/FastAPI 备选栈，避免双语言维护。
4. 安全修复优先级高于版本冻结：出现高危 CVE 时可先升级已锁定的次版本/补丁版本并补跑受影响定向测试，再补 ADR 记录。

## 3. 环境划分

| 环境 | 用途 | 数据 | 密钥 | 访问 |
|---|---|---|---|---|
| `local` | 本机开发 | 容器化 PostgreSQL 19 + pgvector 1.0、Redis 8.12、MinIO；允许种子数据但不可写死演示逻辑 | 本地 `.env`（不入库） | 开发 |
| `dev` | 集成联调 | 可重置；使用测试供应商 Key | 测试密钥 | 内网/SSO |
| `staging` | 预发验收、发布演练 | 与生产同构但数据独立；禁止复制生产真实正文，用合成数据 | 独立预发密钥 | 内网/白名单 |
| `production` | 正式上线 | 仅真实用户数据 | 密钥管理服务（KMS/Vault/云密钥管理）注入 | 公网 + WAF |

- 配置通过环境变量/配置中心注入；`TOOL_EXECUTION_ENABLED=true`（**生产默认开启**，仅用于运维故障断路器，不是隐藏入口的 feature flag）、文件上限、限流阈值、默认预算（`BUDGET_DEFAULT_TOKENS=0`，`BUDGET_HARD_LIMIT_WHEN_BUDGET_SET=true`）、功能开关均为运行时配置，发版可调（敏感开关调整写审计）。
- `local` 环境可用普通容器运行 API/Worker，但代码沙箱必须具备 gVisor/Firecracker runner 才能执行；未安装时 `sandbox` 工具测试返回明确不可用（不伪造成功）。生产环境必须为 `tool-runner` 配置 gVisor RuntimeClass 或独立节点，不得降级为普通共享 Docker。
- 禁止使用生产数据做本地/测试；生产调试只允许看脱敏日志与指标。

## 4. 网络与安全边界

1. **入口**：TLS 1.3 优先、最低 TLS 1.2，HSTS；WAF 开启常见注入/路径穿越规则；仅 443 对外，管理端口与数据库/Redis 不暴露公网。
2. **出站**：模型网关与 Worker 经固定出口/NAT，仅允许白名单域名（供应商 API、邮件发送服务）；模型自定义 Base URL、用户配置的 HTTP 工具、OpenAPI 文档 URL、MCP 服务、OAuth 授权/令牌端点统一走工具出站代理：仅 HTTPS/443、解析全部 A/AAAA 后校验为公网地址（禁止 RFC1918、127/8、169.254/16、::1、fc00::/7、链路本地、组播及云元数据地址），拒绝 IP 字面量与内嵌认证，TLS 保留 SNI，重定向最多 2 跳且每跳重新校验；连接超时 10 秒、响应体上限 2 MB。`tool-runner` 完全无外网访问（含 DNS）。见 D13/D21。
3. **对象存储**：私有桶、禁止公共读、服务端加密；上传统一通过 API（multipart，服务端校验与隔离存储，首发不开放预签名直传）；下载用短时预签名（导出文件 600 秒，其余下载 ≤5 分钟）或 API 代理鉴权。
4. **CSP**：`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`。不允许第三方分析与广告脚本读取正文；如接入错误上报，仅发送脱敏元数据且不包含消息/文档内容。React 19.3 已支持 Trusted Types，是否启用 `require-trusted-types-for 'script'` 需在预发完成兼容性验证后作为加固项上线，未验证前不强制。

## 5. 数据流（关键路径）

### 5.1 对话流式问答
`浏览器 → POST /v1/chat/stream → 鉴权 → 验证预算、限流与模型工具能力 → 加载对话/智能体/项目/设置/工具/MCP → （可选）问题优化/嵌入/检索/重排 → 组装提示词与工具定义 → 模型网关（SSE）→ 增量转发给浏览器 → 若返回 tool_calls：校验参数/暴露集合 → 只读执行或发送 tool_call_pending 等待 POST /v1/tool-calls/{call_id}/confirm（120 秒，SSE 保持）→ 工具执行器/MCP/沙箱 → 截断脱敏结果回填 → 继续模型（≤8 轮）→ 汇总 usage → 写消息/引用/用量/tool_calls/审计 → 发 done`

### 5.2 知识库入库
`浏览器申请上传 → POST /v1/files（API 代理接收并写入对象存储）→ 创建 document(pending) → 入队 kb_ingest → Worker：下载→校验→解析文本→分块→（可选文本理解/图片理解）→嵌入（批量）→写 chunks 与向量/全文索引→标记 indexed/failed → 前端轮询更新`

### 5.3 定时任务
`调度器（每 30 秒扫描到期任务）→ 找到 next_run_at 到期的 active 任务 → 事务内以幂等键创建 task_run(queued) 并推进 next_run_at → 投递执行队列 → Worker 执行（与对话共用模型网关与工具执行模块）→ 只读工具自动执行；副作用工具不执行并记 blocked（TOOL_CONFIRM_REQUIRED）→ 写对话/成果/通知/运行结果`

### 5.4 工具/MCP 执行
`模型 tool_calls → 参数 JSON Schema 与绑定权限校验 → 副作用确认（120 秒）→ 工具模块：内置搜索适配器 / HTTP 工具（OpenAPI/自定义模板+用户凭据）/ MCP（initialize、tools/call、OAuth token 刷新）→ 出站代理 SSRF 校验 → 响应≤2MB、截断≤32KB、脱敏 → 写 tool_calls/审计/指标 → 结果以 nonce 标签回填模型`；`sandbox` 工具转 `tool-runner` 内部接口，无网络、60 秒硬超时，返回退出码与截断 stdout/stderr。

## 6. 可用性与容量（初始参考，非承诺）

- API 服务无状态，≥2 副本跨可用区；滚动发布时 SSE 连接优雅排空（最长 600 秒，网关 ≥650 秒）。
- Worker ≥2 副本；文档解析、嵌入、定时任务使用独立队列与并发上限，避免互相饿死。
- `tool-runner` 独立扩容，每实例并发受 CPU/内存限制；代码执行默认单用户并发 ≤2、60 秒硬超时；初始容量按峰值 20 个并发沙箱实例规划（上线前压测校准，见 D22）。MCP/HTTP 执行使用独立连接超时与上限，避免调用高峰拖垮对话与文件队列。
- 数据库主从/云托管高可用 + PITR；对象存储开启版本与生命周期；Redis 持久化非强要求（可重建状态，但队列任务需可靠投递或 DB outbox）。
- 初始容量基线：注册用户 1 万、日活 1 千、峰值并发对话 50、单文档 500 MB、单库容量 20 GB（按成本与压测校准，见 D22）。
- 向量容量：pgvector 1.0 HNSW 按 `embedding_dim` 分区；单库超过 50 万分段时先告警并压测，再按 D12/D22 评估分区扩容。
- 可用性目标：月度 99.9%（不含第三方供应商不可用时段，但需在界面如实提示故障与降级）。

## 7. 部署与配置清单

- 容器镜像：`web`（Vite 8 静态产物 + Nginx/CDN）、`api`、`worker`、`scheduler`（可与 worker 同镜像不同入口）、`tool-runner`（独立镜像，内无业务密钥/数据库凭证）；API/Worker 基于 **Node.js 26.15 LTS**，NestJS 12 ESM 构建，镜像扫描无高危漏洞；非 root 运行、只读根文件系统（临时目录除外）；生产镜像固定 digest。`tool-runner` 必须运行在启用 gVisor（runsc）的 RuntimeClass 或经 ADR 批准的 Firecracker microVM 节点池，固定镜像 digest，部署 CI 增加 gVisor 兼容性与逃逸基线检查。
- 数据库：PostgreSQL 19 托管实例或容器，安装 **pgvector 1.0.0** 并在发布前核对扩展版本；中文全文检索不安装额外分词扩展。
- 数据库迁移：版本化 SQL 迁移，向前兼容（先加列/双写/切读/删旧列），禁止发布时自动执行不可逆 DDL；`uuidv7()` 由 PostgreSQL 19 内置。
- 必需环境变量（示例，不含真实值）：`DATABASE_URL`（运行时角色，必须非表所有者、`NOSUPERUSER`、`NOBYPASSRLS`，RLS 策略依赖事务级 `app.user_id` 与认证查找专用 GUC）、`MIGRATION_DATABASE_URL`（表所有者/迁移角色，仅迁移与受控运维使用，API 运行时不使用）、`MAINTENANCE_DATABASE_URL`（维护 Worker 专用角色，用于账号注销清理、数据任务跨用户扫描恢复与过期文件清理，不暴露给 API 请求）、`REDIS_URL`、`S3_ENDPOINT/BUCKET/ACCESS_KEY_SECRET`、`KMS_KEY_ID`、`JWT_SIGNING_KEY`、`EMAIL_HMAC_KEY`、`MAIL_PROVIDER_CONFIG`、`MAIL_FROM_ADDRESS`、`EGRESS_PROXY_URL`、`TOOL_EGRESS_PROXY_URL`、`TOOL_RUNNER_URL`、`TOOL_RUNNER_MTLS_CA_PATH`/`TOOL_RUNNER_MTLS_CERT_PATH`/`TOOL_RUNNER_MTLS_KEY_PATH`（与 `TOOL_RUNNER_URL` 同时配置，HTTPS mTLS 客户端证书）、`TOOL_RUNNER_TIMEOUT_MS=65000`、`TOOL_EXECUTION_ENABLED=true`、`TOOL_CONFIRM_TTL_SECONDS=120`、`TOOL_CALLS_PER_HOUR=120`、`TOOL_MAX_CONCURRENCY=2`、`TOOL_RESULT_MAX_BYTES=32768`、`APP_ORIGIN`（对外站点固定 HTTPS 源，用于 MCP OAuth 回调 `https://<domain>/v1/oauth/mcp/callback` 与授权结果跳转，未配置时仅接受 HTTPS 请求来源）、`MCP_OAUTH_AUTHORIZE_URL`/`MCP_OAUTH_TOKEN_URL`（可选，OAuth 元数据发现失败时的 HTTPS 回退端点，需同时配置）、`MAX_UPLOAD_MB=500`、`BUDGET_DEFAULT_TOKENS=0`、`BUDGET_HARD_LIMIT_WHEN_BUDGET_SET=true`、`OTEL_EXPORTER_OTLP_ENDPOINT`、`SENSITIVE_FILTER_RULES_PATH`（可选，敏感过滤自定义词表 JSON 文件，按 mtime 热更新并记录规则版本）。
- 数据库权限与 RLS：迁移/表所有者角色负责 DDL；运行时角色按表最小授权（`audit_logs` 仅 `INSERT/SELECT`，无 `UPDATE/DELETE/TRUNCATE`，清理由特权任务执行）。角色与密码由部署环境注入，不入仓；`users`、`auth_sessions`、`assistant_memories`、`audit_logs`、`async_jobs`、`files` 已启用 RLS，业务请求在事务内用 `set_config('app.user_id', ..., true)` 设置隔离上下文。维护 Worker 使用独立 `MAINTENANCE_DATABASE_URL` 连接执行跨用户清理（账号注销到期删除/匿名化、数据任务扫描/超时恢复、过期导出文件清理，写最终审计），该凭据仅注入 Worker 环境，不用于 API 运行时请求。
- Worker 进程入口：`worker` 为基础 BullMQ 队列 Worker；`maintenance:worker` 负责账号注销到期清理与过期 `files` 对象清理；`data:worker` 负责 `async_jobs` 数据权利任务（`user_export`/`audit_export`/`backup_import`，`kb_export` 待 M3 知识库上线），每 30 秒以维护连接 sweep 补发 `queued` 任务与超时恢复，实际任务处理使用运行时连接 + RLS 用户上下文（数据库 `async_jobs` 为事实来源，Redis/BullMQ 仅作唤醒）。
- 健康检查：`/health/live`（进程存活）、`/health/ready`（数据库/Redis 可用）；`tool-runner` 与工具出站代理使用独立内部探针与指标，其故障降级为工具/沙箱错误（明确提示），不使核心 API 变为 not ready；不对外暴露详细依赖信息。

## 8. 备份、容灾与数据生命周期

| 数据 | 备份策略 | 保留 | 恢复目标 |
|---|---|---|---|
| PostgreSQL | 每日全量 + WAL/PITR | 全量 30 天、PITR 7 天 | RPO ≤15 分钟，RTO ≤4 小时（D01 初始目标） |
| 对象存储 | 跨可用区冗余 + 版本控制；关键桶跨区复制可选 | 版本 30 天；导出包 24 小时 | 与数据库一致性核对 |
| Redis | 非持久状态可重建；队列以 `async_jobs` 表为事实来源（outbox） | — | 重启后恢复未完成任务 |
| 日志 | 日志平台热存 30 天，冷存 180 天（脱敏） | 180 天 | 仅排障 |
| 审计 | 按用户设置 90/180/365 天 | 最长 365 天 | 导出可用 |

## 9. 与原型映射

原型为单 HTML + `localStorage`，无服务端。生产保持其视图/路由/交互语义（D02），但所有数据读写迁移到 API 与数据库；原型 `PersonalPrototypeStore` 快照机制仅作参考，不用于生产。
