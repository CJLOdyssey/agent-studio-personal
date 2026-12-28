# AgentStudio 全项目测试用例目录

- 快照日期：2026-12-25
- 代码基线：develop 分支，含本轮新增测试与静态检查修复
- 权威依据：`docs/test_quality_spec.md`、`docs/acceptance_criteria.md`、`docs/openapi.yaml`、真实测试源码与真实依赖配置
- 口径：本目录由代码扫描自动抽取真实用例标题，不编造、不把计划项写成已通过；所有“通过”结论以本轮远程 CI 与对应证据文档为准。

## 1. 总量口径

| 层级               | 资产                                                         |                                                        数量 | 执行位置                                                                                              |
| ------------------ | ------------------------------------------------------------ | ----------------------------------------------------------: | ----------------------------------------------------------------------------------------------------- |
| 单元 / 组件 / 契约 | Vitest 文件与用例                                            | 90 个文件 / 536 条（523 条静态命名 + 13 条 `it.each` 实例） | 本地定向；远程 CI `quality-gate` 全量，536 passed                                                     |
| 真实依赖集成       | PostgreSQL 19 + pgvector + Redis + MinIO + Vault             |         37 个文件 / 194 条（191 条静态命名 + 3 条条件实例） | 远程 CI `integration-tests` 执行真实依赖集成；2 个沙箱文件的 3 条 full-run 条件用例需真实 gVisor 节点 |
| 浏览器 E2E         | Playwright 脚本断言                                          |                                      11 个脚本 / 360 条检查 | 4 个在远程 CI `browser-e2e`；其余有历史执行证据，环境依赖见第 6 节                                    |
| 视觉 / 无障碍      | M5-02 视觉与 axe 审计                                        |                               29 场景 × 5 视口 = 145 次检查 | 远程 CI `browser-e2e`；报告 `docs/archive/m5_02_visual_a11y_audit_report.md`                          |
| 外部 / 人工门禁    | 预发 PITR、D14 人工黄金集、Docker buildx、外部渗透/法务/运营 |                                                   见第 7 节 | 不可用自动化伪造，保持 `blocked`                                                                      |

## 2. 多维度测试模型

| 维度                 | 核心验证目标                                                 | 主要层级            | 本轮新增/补强位置                                   |
| -------------------- | ------------------------------------------------------------ | ------------------- | --------------------------------------------------- |
| 功能主流程           | 每个 AC 的正常闭环、状态流转与输出                           | 单元、集成、E2E     | 现有 127 文件 + 新增纯逻辑用例                      |
| 边界与负向           | 空值、极值、超长、Unicode、格式错误、状态冲突                | 单元、集成          | 调度/预算/文件/清单/表单/SDK 契约                   |
| 安全与权限           | 跨用户隔离、RLS、CSRF、XSS、SSRF、注入、密钥泄露、开放重定向 | 单元、集成、E2E     | SQL LIKE 转义、路径穿越、UTF-8 攻击面、safeNext     |
| 并发与幂等           | 重复提交、重试、竞态、唯一约束、清理与恢复                   | 真实依赖集成        | 现有集成用例 + 本轮新契约边界                       |
| 契约与兼容           | OpenAPI、Zod schema、类型漂移、严格字段、错误码              | 单元、契约          | 3 个 contracts 测试 + API 校验 schema               |
| 真实依赖与数据一致性 | 真实 PG/Redis/MinIO/Vault/KMS 与 Worker 队列                 | 集成                | CI integration job（当前已覆盖 M1–M4）              |
| UI / 响应式 / 无障碍 | 桌面与移动端布局、键盘焦点、axe、主题与反馈                  | 组件、E2E、视觉审计 | 前端纯工具边界 + CI 视觉审计                        |
| 性能与容量           | 延迟预算、限额、配额、超时与熔断                             | 基线脚本、集成      | `docs/archive/m5_03_performance_baseline_report.md` |
| 审计与可观测         | 审计过滤、留存、脱敏、请求追踪、错误可定位                   | 单元、集成          | `audit_filter.test.ts`、设置校验                    |
| 恢复与发布           | 备份导入导出、PITR、镜像扫描、回滚清单                       | 集成、外部演练      | 本地 PITR 演练报告；预发实测仍 blocked              |

## 3. 模块 × 维度覆盖矩阵

| 模块                               | 用例数 | 覆盖维度（自动标注）                                                                                        | 主要自动化载体                 | 边界/阻塞                                       |
| ---------------------------------- | -----: | ----------------------------------------------------------------------------------------------------------- | ------------------------------ | ----------------------------------------------- |
| M01 契约与数据格式                 |     21 | 契约/格式、负向/边界、安全/权限、并发/幂等/恢复、性能/容量                                                  | 5 文件：21 单元/组件，0 集成   | —                                               |
| M02 平台基础设施与安全             |     42 | 功能/主流程、负向/边界、安全/权限、并发/幂等/恢复、性能/容量、审计/可观测                                   | 6 文件：42 单元/组件，0 集成   | —                                               |
| M03 认证、会话、账号与数据权利     |     39 | 真实依赖集成、并发/幂等/恢复、负向/边界、安全/权限、性能/容量、审计/可观测                                  | 7 文件：17 单元/组件，22 集成  | —                                               |
| M04 模型供应商与凭据               |     41 | 真实依赖集成、安全/权限、功能/主流程、负向/边界、并发/幂等/恢复、性能/容量、契约/格式、UI/展示              | 9 文件：34 单元/组件，7 集成   | —                                               |
| M05 对话、SSE、附件与安全过滤      |    103 | 负向/边界、并发/幂等/恢复、安全/权限、契约/格式、真实依赖集成、性能/容量、功能/主流程、审计/可观测、UI/展示 | 14 文件：60 单元/组件，43 集成 | —                                               |
| M06 项目、待办、定时任务与成果     |     51 | 功能/主流程、负向/边界、真实依赖集成、安全/权限、审计/可观测、并发/幂等/恢复                                | 8 文件：24 单元/组件，27 集成  | —                                               |
| M07 知识库、解析、索引与 RAG       |     52 | 功能/主流程、负向/边界、并发/幂等/恢复、真实依赖集成、安全/权限、审计/可观测、性能/容量、UI/展示            | 11 文件：17 单元/组件，35 集成 | —                                               |
| M08 智能体、资源、工具、MCP 与沙箱 |    105 | 功能/主流程、负向/边界、安全/权限、并发/幂等/恢复、真实依赖集成、审计/可观测、契约/格式、性能/容量          | 15 文件：68 单元/组件，37 集成 | —                                               |
| M09 设置、用量、预算、审计与通知   |     25 | 负向/边界、审计/可观测、安全/权限、真实依赖集成、功能/主流程、性能/容量                                     | 5 文件：22 单元/组件，3 集成   | —                                               |
| M10 API 平台基础、错误与可观测性   |      6 | 功能/主流程、负向/边界、并发/幂等/恢复、真实依赖集成、契约/格式                                             | 2 文件：4 单元/组件，2 集成    | —                                               |
| M11 Worker 异步任务                |     46 | 真实依赖集成、审计/可观测、安全/权限、负向/边界、并发/幂等/恢复、功能/主流程、性能/容量                     | 10 文件：31 单元/组件，15 集成 | —                                               |
| M12 Tool Runner 沙箱执行器         |     13 | 功能/主流程、负向/边界、安全/权限、并发/幂等/恢复                                                           | 4 文件：13 单元/组件，0 集成   | 需真实 gVisor/沙箱节点，2 个集成文件不在托管 CI |
| M13 Web 前端                       |    170 | 安全/权限、UI/展示、负向/边界、并发/幂等/恢复、UI/交互、审计/可观测、性能/容量、契约/格式                   | 31 文件：170 单元/组件，0 集成 | —                                               |

> 上述模块计数按 714 条静态命名用例汇总；M04 另有 13 条 `it.each` 实例、M08 另有 3 条沙箱 full-run 条件实例，明细见 §5.14，合计 730 条运行用例。
>
> 维度由文件名与用例标题关键词自动标注，便于筛选；一条用例可覆盖多个维度，因此维度合计大于用例总数。

## 4. 本轮新增测试用例

| 文件                                                      | 用例数 | 覆盖风险                                                        | 定向执行         |
| --------------------------------------------------------- | -----: | --------------------------------------------------------------- | ---------------- |
| `apps/api/src/audit/audit_filter.test.ts`                 |      7 | SQL 参数化、LIKE 通配符、游标篡改、范围超留存                   | 通过（本地定向） |
| `apps/api/src/files/files_validation.test.ts`             |     11 | 路径穿越、Unicode 文件名、UTF-8 截断、附件 MIME/大小/二进制伪装 | 通过（本地定向） |
| `apps/api/src/scheduled/scheduled_validation.test.ts`     |      7 | 调度形状互斥、周/月边界、Unicode 长度、控制字符                 | 通过（本地定向） |
| `apps/api/src/settings/settings_validation.test.ts`       |      6 | 预算边界、保留策略、If-Match 版本、分页边界                     | 通过（本地定向） |
| `apps/web/src/features/agents/agents_utils.test.ts`       |     10 | 名称/提示词边界、能力裁剪、参数互斥、资源去重                   | 通过（本地定向） |
| `apps/web/src/features/resources/resources_utils.test.ts` |     10 | 资源校验、变量模板边界、搜索、控制字符与冲突映射                | 通过（本地定向） |
| `apps/web/src/lib/auth_config.test.ts`                    |      8 | 邮箱/密码/验证码边界、开放重定向、注销路由、法律文档            | 通过（本地定向） |
| `apps/web/src/lib/errors.test.ts`                         |      4 | 字段错误映射、429 重试提示、网络/服务端兜底                     | 通过（本地定向） |
| `apps/web/src/lib/format.test.ts`                         |      5 | 数字/Token/百分比格式化、非法值兜底                             | 通过（本地定向） |
| `apps/web/src/lib/idempotency.test.ts`                    |      1 | 幂等键格式与唯一性                                              | 通过（本地定向） |
| `apps/web/src/lib/theme.test.ts`                          |      6 | 主题优先级、持久化失败容忍、系统主题监听清理                    | 通过（本地定向） |
| `packages/contracts/src/data_rights.test.ts`              |      6 | 留存上限、备份路径白名单、LIKE 转义、队列幂等 ID                | 通过（本地定向） |
| `packages/contracts/src/sandbox.test.ts`                  |      4 | UTF-8 字节上限、代理对、严格协议字段                            | 通过（本地定向） |
| `packages/contracts/src/scheduling.test.ts`               |      5 | 调度时区、严格大于、周末/月末/跨年、非法规则                    | 通过（本地定向） |

本轮新增 14 个文件 / 90 条用例；未新增依赖、未改动业务契约。详细命令与结果见 `docs/archive/full_test_execution_report.md`。

## 5. 自动化单元 / 组件 / 契约 / 集成用例静态命名索引（714 条）

### M01 契约与数据格式（21 条）

#### `packages/contracts/src/data_rights.test.ts`（6 条，契约，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                                | 维度                            |
| ------- | --------------------------------------------------------------------------------------- | ------------------------------- |
| TC-0001 | rejects ranges longer than the effective retention window                               | 契约/格式、负向/边界            |
| TC-0002 | accepts only fixed manifest names and uuid-shaped conversations, artifacts and KB files | 契约/格式                       |
| TC-0003 | rejects traversal, absolute paths, oversized extensions and unexpected folders          | 契约/格式、负向/边界、安全/权限 |
| TC-0004 | declares credential-shaped fields as dangerous backup keys                              | 契约/格式、安全/权限            |
| TC-0005 | escapes backslash, percent and underscore so user input cannot become a wildcard        | 契约/格式                       |
| TC-0006 | includes attempt number so retries get distinct BullMQ job ids                          | 契约/格式                       |

#### `packages/contracts/src/index.test.ts`（3 条，契约，已自动化 · CI quality-gate）

| ID      | 用例名称                                      | 维度                 |
| ------- | --------------------------------------------- | -------------------- |
| TC-0007 | validates live health                         | 契约/格式            |
| TC-0008 | validates ready health with dependency checks | 契约/格式            |
| TC-0009 | rejects invalid status                        | 契约/格式、负向/边界 |

#### `packages/contracts/src/resources.test.ts`（3 条，契约，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                   | 维度                                 |
| ------- | -------------------------------------------------------------------------- | ------------------------------------ |
| TC-0010 | extracts flat variables with surrounding whitespace and counts occurrences | 契约/格式                            |
| TC-0011 | rejects invalid names and malformed braces with character positions        | 契约/格式、负向/边界、并发/幂等/恢复 |
| TC-0012 | limits each variable name to twenty occurrences                            | 契约/格式、负向/边界                 |

#### `packages/contracts/src/sandbox.test.ts`（4 条，契约，已自动化 · CI quality-gate）

| ID      | 用例名称                                                              | 维度                 |
| ------- | --------------------------------------------------------------------- | -------------------- |
| TC-0013 | accepts supported languages and rejects unknown fields or identifiers | 契约/格式、负向/边界 |
| TC-0014 | enforces the 32 KB limit by UTF-8 bytes, not just string length       | 契约/格式、负向/边界 |
| TC-0015 | restricts exit codes and rejects extra result fields                  | 契约/格式、负向/边界 |
| TC-0016 | validates runner health prerequisites and fixed sandbox budgets       | 契约/格式、性能/容量 |

#### `packages/contracts/src/scheduling.test.ts`（5 条，契约，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                       | 维度                 |
| ------- | ------------------------------------------------------------------------------ | -------------------- |
| TC-0017 | uses Asia/Shanghai wall-clock time and is strictly after the reference instant | 契约/格式            |
| TC-0018 | returns the same weekday before the run time and skips the weekend after it    | 契约/格式            |
| TC-0019 | computes weekly and monthly schedules across month and year boundaries         | 契约/格式、安全/权限 |
| TC-0020 | rejects malformed times and rules that can never match                         | 契约/格式、负向/边界 |
| TC-0021 | exposes all presets as valid inputs and rejects unknown keys                   | 契约/格式、负向/边界 |

### M02 平台基础设施与安全（42 条）

#### `packages/platform/src/config.test.ts`（2 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                      | 维度                 |
| ------- | --------------------------------------------- | -------------------- |
| TC-0022 | parses valid environment and applies defaults | 功能/主流程          |
| TC-0023 | fails fast without echoing secret values      | 负向/边界、安全/权限 |

#### `packages/platform/src/embedding_client.test.ts`（5 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                                        | 维度                      |
| ------- | ----------------------------------------------------------------------------------------------- | ------------------------- |
| TC-0024 | posts an OpenAI-compatible embeddings request and reorders vectors by index                     | 功能/主流程               |
| TC-0025 | estimates usage when the provider omits usage                                                   | 功能/主流程               |
| TC-0026 | maps auth/model/rate-limit/validation statuses to stable error codes                            | 负向/边界、安全/权限      |
| TC-0027 | rejects invalid vectors: wrong count, wrong dimension, non-finite, all-zero and duplicate index | 负向/边界、并发/幂等/恢复 |
| TC-0028 | maps outbound timeout and network errors                                                        | 负向/边界、性能/容量      |

#### `packages/platform/src/kb_context.test.ts`（12 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                                        | 维度                      |
| ------- | ----------------------------------------------------------------------------------------------- | ------------------------- |
| TC-0029 | slices excerpts by Unicode code points and keeps exact substrings                               | 功能/主流程               |
| TC-0030 | truncates to a prefix whose estimated token count fits the budget                               | 安全/权限、性能/容量      |
| TC-0031 | keeps the first over-budget chunk truncated and marks the citation                              | 性能/容量                 |
| TC-0032 | stops later candidates when the next chunk would exceed the budget                              | 性能/容量                 |
| TC-0033 | caps citations at 20 even when budget remains                                                   | 性能/容量                 |
| TC-0034 | does not mutate excerpts when context content is truncated                                      | 功能/主流程               |
| TC-0035 | normalizes each KB by its own maximum and orders by relative score                              | 功能/主流程               |
| TC-0036 | deduplicates chunk ids deterministically and tolerates zero/invalid scores                      | 负向/边界、并发/幂等/恢复 |
| TC-0037 | escapes retrieved content and metadata so closing tags cannot break isolation                   | 功能/主流程               |
| TC-0038 | extracts only valid citation markers and ignores markdown links                                 | 功能/主流程               |
| TC-0039 | filters citations to cited entries and preserves original index numbers                         | 功能/主流程               |
| TC-0040 | appends the exact no-evidence disclosure only when KB is enabled and retrieval returned nothing | 功能/主流程               |

#### `packages/platform/src/kb_search.test.ts`（14 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                                | 维度                      |
| ------- | --------------------------------------------------------------------------------------- | ------------------------- |
| TC-0041 | indexes CJK bigrams and unigrams with positions plus lowercase English words            | 功能/主流程               |
| TC-0042 | builds phrase queries for CJK runs and AND groups for separated keywords                | 功能/主流程               |
| TC-0043 | uses exact vector and halfvec HNSW expressions up to 4000 dims                          | 功能/主流程               |
| TC-0044 | uses binary-quantized HNSW candidates plus full-precision cosine rerank above 4000 dims | 功能/主流程               |
| TC-0045 | counts CJK characters and non-CJK chunks separately                                     | 功能/主流程               |
| TC-0046 | fuses both ranked lists with D12 weights and normalises scores                          | 功能/主流程               |
| TC-0047 | respects asymmetric weights, duplicate ids and missing lists                            | 负向/边界、并发/幂等/恢复 |
| TC-0048 | breaks ties by best single rank, then order, then id                                    | 功能/主流程               |
| TC-0049 | rejects weights outside 0.1–0.9                                                         | 负向/边界                 |
| TC-0050 | selects chunks in order until the budget would be exceeded                              | 性能/容量                 |
| TC-0051 | always keeps the first chunk and handles empty or invalid budgets                       | 负向/边界、性能/容量      |
| TC-0052 | blends normalized rerank scores with max-normalized recall scores                       | 功能/主流程               |
| TC-0053 | filters by rerank score when similarity is positive                                     | 功能/主流程               |
| TC-0054 | ignores missing, duplicate and out-of-range entries and breaks ties stably              | 负向/边界、并发/幂等/恢复 |

#### `packages/platform/src/logger.test.ts`（1 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                          | 维度                   |
| ------- | ------------------------------------------------- | ---------------------- |
| TC-0055 | redacts credentials and tokens in structured logs | 安全/权限、审计/可观测 |

#### `packages/platform/src/rerank_client.test.ts`（8 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                             | 维度                      |
| ------- | -------------------------------------------------------------------- | ------------------------- |
| TC-0056 | preserves scores already in the unit interval                        | 功能/主流程               |
| TC-0057 | maps raw logits monotonically into zero to one                       | 审计/可观测               |
| TC-0058 | posts model, query, documents and top_n then parses scores and usage | 功能/主流程               |
| TC-0059 | accepts data and nested output.results payloads with estimated usage | 功能/主流程               |
| TC-0060 | validates query, documents and top_n before calling the provider     | 功能/主流程               |
| TC-0061 | maps provider HTTP failures and retry-after headers                  | 负向/边界、并发/幂等/恢复 |
| TC-0062 | maps transport timeouts and unavailability to client error codes     | 负向/边界、性能/容量      |
| TC-0063 | rejects malformed or untrustworthy provider responses                | 负向/边界                 |

### M03 认证、会话、账号与数据权利（39 条）

#### `apps/api/src/account/account_deletion_integration.test.ts`（2 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                    | 维度                               |
| ------- | --------------------------------------------------------------------------- | ---------------------------------- |
| TC-0064 | requests deletion, restricts grace period, cancels and re-requests deletion | 真实依赖集成、并发/幂等/恢复       |
| TC-0065 | rejects deletion with a wrong verification code and requires authentication | 真实依赖集成、负向/边界、安全/权限 |

#### `apps/api/src/auth/auth.integration.test.ts`（14 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                                               | 维度                                    |
| ------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------- |
| TC-0066 | stores a hashed 300s verification code and rejects an expired code                                     | 真实依赖集成、负向/边界、安全/权限      |
| TC-0067 | locks the email for 15 minutes after 5 wrong attempts and rejects the correct code                     | 真实依赖集成、负向/边界、安全/权限      |
| TC-0068 | scopes the 60s resend cooldown by verification purpose                                                 | 真实依赖集成、安全/权限                 |
| TC-0069 | enforces 60s resend cooldown plus email hourly and daily send quotas                                   | 真实依赖集成、安全/权限、性能/容量      |
| TC-0070 | enforces the 20 sends per IP per hour quota                                                            | 真实依赖集成、安全/权限、性能/容量      |
| TC-0071 | enforces the 30 sends per device fingerprint per day boundary                                          | 真实依赖集成、负向/边界、安全/权限      |
| TC-0072 | creates a server session, masks email, encrypts DB email and rejects invalid/expired tokens            | 真实依赖集成、负向/边界、安全/权限      |
| TC-0073 | rotates refresh tokens, revokes the session family on reuse, and logs out cleanly                      | 真实依赖集成、安全/权限、审计/可观测    |
| TC-0074 | keeps at most 5 concurrent sessions and evicts the least recently used                                 | 真实依赖集成、安全/权限、并发/幂等/恢复 |
| TC-0075 | registers with a register-purpose code, stores scrypt, and issues no session                           | 真实依赖集成、安全/权限                 |
| TC-0076 | password login succeeds and returns the same generic 401 for unknown, passwordless and wrong passwords | 真实依赖集成、安全/权限、审计/可观测    |
| TC-0077 | supports canonical code-login and keeps purpose isolation against register codes                       | 真实依赖集成、安全/权限、审计/可观测    |
| TC-0078 | resets password with a one-time reset token, ignores unknown emails and revokes all sessions           | 真实依赖集成、安全/权限                 |
| TC-0079 | sends step-up codes for the signed-in email and isolates account_delete from clear_business            | 真实依赖集成、安全/权限                 |

#### `apps/api/src/auth/auth.test.ts`（8 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                          | 维度                 |
| ------- | ------------------------------------------------- | -------------------- |
| TC-0080 | normalizes email with trim and lowercase          | 安全/权限            |
| TC-0081 | rejects invalid email with validation error       | 负向/边界、安全/权限 |
| TC-0082 | masks email as a***@example.com                   | 安全/权限            |
| TC-0083 | hashes email deterministically with HMAC          | 安全/权限            |
| TC-0084 | signs and verifies a token                        | 安全/权限            |
| TC-0085 | rejects expired, tampered and wrong-secret tokens | 负向/边界、安全/权限 |
| TC-0086 | captures codes with test provider                 | 安全/权限            |
| TC-0087 | forbids capture provider in production            | 负向/边界、安全/权限 |

#### `apps/api/src/auth/csrf.test.ts`（4 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                       | 维度      |
| ------- | ------------------------------------------------------------------------------ | --------- |
| TC-0088 | classifies unsafe form content types                                           | 安全/权限 |
| TC-0089 | compares csrf tokens safely                                                    | 安全/权限 |
| TC-0090 | requires same-origin when Origin or Referer is present but allows CLI requests | 安全/权限 |
| TC-0091 | enforces double-submit csrf when a refresh cookie is present                   | 安全/权限 |

#### `apps/api/src/auth/password.test.ts`（5 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                             | 维度                 |
| ------- | -------------------------------------------------------------------- | -------------------- |
| TC-0092 | enforces 8-50 code units without trimming                            | 安全/权限            |
| TC-0093 | rejects common weak passwords case-insensitively                     | 负向/边界、安全/权限 |
| TC-0094 | stores a self-describing scrypt hash and verifies the exact password | 安全/权限            |
| TC-0095 | uses a fresh random salt for each hash                               | 安全/权限            |
| TC-0096 | fails closed on malformed stored hashes                              | 负向/边界、安全/权限 |

#### `apps/api/src/data_rights/data_rights_integration.test.ts`（2 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                                       | 维度                                               |
| ------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| TC-0097 | lists audit logs with filters/cursor, is read-only, and exports consistent CSV                 | 真实依赖集成、审计/可观测                          |
| TC-0098 | creates export jobs with idempotency/rate limits, real signed links, expiry cleanup and import | 真实依赖集成、负向/边界、安全/权限、并发/幂等/恢复 |

#### `apps/api/src/data_rights/m4_10_data_rights.integration.test.ts`（4 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                                                                  | 维度                                 |
| ------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| TC-0099 | exports complete archive without secrets and imports it with new ids and safe normalization                               | 真实依赖集成、安全/权限              |
| TC-0100 | accepts backup uploads end to end and rejects malformed or dangerous archives without partial import                      | 真实依赖集成、负向/边界              |
| TC-0101 | enforces audit retention across list, CSV export and daily cleanup                                                        | 真实依赖集成、安全/权限、审计/可观测 |
| TC-0102 | clears business data only with confirmation + email code, queues object cleanup and retains account/settings/models/audit | 真实依赖集成、审计/可观测            |

### M04 模型供应商与凭据（41 条）

#### `apps/api/src/models/m2_04_security.integration.test.ts`（1 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                      | 维度                    |
| ------- | ----------------------------------------------------------------------------- | ----------------------- |
| TC-0103 | validates OpenAPI responses, returns 404 across users and never leaks secrets | 真实依赖集成、安全/权限 |

#### `apps/api/src/models/model_reference_guard.test.ts`（4 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                                     | 维度        |
| ------- | -------------------------------------------------------------------------------------------- | ----------- |
| TC-0104 | blocks disabling/deleting a provider or model when a knowledge base uses its embedding model | 功能/主流程 |
| TC-0105 | allows the operation when no knowledge base references the models                            | 功能/主流程 |
| TC-0106 | returns zero/allow before the knowledge_bases table exists (M2 stage)                        | 功能/主流程 |
| TC-0107 | skips queries for an empty model list and rejects unsupported table names                    | 负向/边界   |

#### `apps/api/src/models/models.integration.test.ts`（6 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                                    | 维度                                          |
| ------- | ------------------------------------------------------------------------------------------- | --------------------------------------------- |
| TC-0108 | rejects SSRF base URLs, stores KMS envelope ciphertext and never returns secrets            | 真实依赖集成、负向/边界、安全/权限            |
| TC-0109 | validates models, enforces same-name cross-type 409 and blocks invalid-key calls            | 真实依赖集成、负向/边界、安全/权限            |
| TC-0110 | protects the last chat model and returns affected count/default fallback on provider delete | 真实依赖集成                                  |
| TC-0111 | blocks calls for disabled providers and validates duplicate custom aliases                  | 真实依赖集成、并发/幂等/恢复                  |
| TC-0112 | maps provider auth/rate-limit/timeout errors and never records success                      | 真实依赖集成、负向/边界、安全/权限、性能/容量 |
| TC-0113 | rejects an invalid key on verified provider creation without persisting it                  | 真实依赖集成、负向/边界                       |

#### `apps/api/src/models/models_validation.test.ts`（4 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                        | 维度        |
| ------- | --------------------------------------------------------------- | ----------- |
| TC-0114 | validates capabilities constraints from D07                     | 功能/主流程 |
| TC-0115 | enforces embedding dimension rules and cross-type unique inputs | 安全/权限   |
| TC-0116 | rejects immutable fields on model PATCH and empty updates       | 负向/边界   |
| TC-0117 | validates provider aliases, credentials and verify payloads     | 安全/权限   |

#### `apps/api/src/models/openapi_contract.test.ts`（4 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                          | 维度                 |
| ------- | --------------------------------------------------------------------------------- | -------------------- |
| TC-0118 | documents every provider, model, export, import and job operation used by the API | 契约/格式            |
| TC-0119 | documents required request fields for provider, model and export creation         | 契约/格式            |
| TC-0120 | keeps Provider/Model response schemas free of secret or ciphertext fields         | 契约/格式、安全/权限 |
| TC-0121 | allows null Job.result to match queued job responses                              | 契约/格式            |

#### `apps/api/src/models/outbound_url.test.ts`（8 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                             | 维度                 |
| ------- | ------------------------------------------------------------------------------------ | -------------------- |
| TC-0122 | rejects non-HTTPS, IP literals, credentials, non-443 ports and queries               | 负向/边界、安全/权限 |
| TC-0123 | rejects localhost and internal-looking hostnames                                     | 负向/边界            |
| TC-0124 | rejects domains resolving to private, loopback, link-local, metadata or reserved IPs | 负向/边界            |
| TC-0125 | rejects failed or empty DNS resolution                                               | 负向/边界            |
| TC-0126 | accepts a public HTTPS URL on 443 and normalizes trailing slashes                    | 功能/主流程          |
| TC-0127 | classifies blocked IP ranges accurately                                              | 功能/主流程          |
| TC-0128 | allows query strings only for request URLs, never for configured base URLs           | 功能/主流程          |
| TC-0129 | re-validates same-origin redirects and rejects private/IP/cross-origin targets       | 负向/边界、安全/权限 |

#### `apps/api/src/models/provider_adapter.test.ts`（3 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                   | 维度                 |
| ------- | -------------------------------------------------------------------------- | -------------------- |
| TC-0130 | maps malformed, empty and invalid provider responses to stable error codes | 负向/边界            |
| TC-0131 | maps transport timeouts, TLS and network failures to AC-11 error codes     | 负向/边界、性能/容量 |
| TC-0132 | parses Retry-After HTTP-date values for rate limits                        | 负向/边界、安全/权限 |

#### `apps/api/src/models/provider_adapter_stream.test.ts`（8 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                                    | 维度        |
| ------- | ------------------------------------------------------------------------------------------- | ----------- |
| TC-0133 | parses chunk-split SSE events and emits text, reasoning, usage and finish chunks            | 功能/主流程 |
| TC-0134 | sends OpenAI stream request with include_usage and the decrypted bearer token only upstream | 安全/权限   |
| TC-0135 | maps HTTP 401, 429 and 5xx statuses with Retry-After                                        | 功能/主流程 |
| TC-0136 | maps SSE error payloads to provider codes                                                   | 负向/边界   |
| TC-0137 | times out when the first token does not arrive and aborts the upstream request              | 安全/权限   |
| TC-0138 | aborts promptly when the caller stops or disconnects after partial output                   | 功能/主流程 |
| TC-0139 | rejects non-SSE or invalid JSON stream bodies as provider unavailable                       | 负向/边界   |
| TC-0140 | keeps SSRF validation on the production streaming transport                                 | 功能/主流程 |

#### `apps/api/src/models/provider_credential_cipher.test.ts`（3 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                   | 维度                 |
| ------- | -------------------------------------------------------------------------- | -------------------- |
| TC-0141 | round-trips an API key without storing plaintext and uses fresh randomness | 安全/权限            |
| TC-0142 | rejects tampered ciphertext, tag, row swap and incomplete envelopes        | 负向/边界、安全/权限 |
| TC-0143 | validates key format and produces a non-reversible hint                    | 安全/权限、UI/展示   |

### M05 对话、SSE、附件与安全过滤（103 条）

#### `apps/api/src/chat/chat_error_mapping.test.ts`（5 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                           | 维度                      |
| ------- | ---------------------------------------------------------------------------------- | ------------------------- |
| TC-0144 | maps every supported provider adapter error code to the documented envelope        | 负向/边界                 |
| TC-0145 | keeps provider retryability explicit and marks retrieval failures retryable        | 负向/边界、并发/幂等/恢复 |
| TC-0146 | does not leak raw upstream errors or API keys into messages                        | 负向/边界                 |
| TC-0147 | normalizes embedding-only adapter errors to PROVIDER_UNAVAILABLE in chat streams   | 负向/边界                 |
| TC-0148 | passes AppError code/message through while deriving retryability from the code set | 负向/边界、并发/幂等/恢复 |

#### `apps/api/src/chat/chat_rate_limit.test.ts`（5 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                                | 维度                                            |
| ------- | --------------------------------------------------------------------------------------- | ----------------------------------------------- |
| TC-0149 | allows the first 30 requests per 60-second window in the Redis Lua script               | 安全/权限                                       |
| TC-0150 | passes the user-scoped key, millisecond clock, window, limit and unique member to Redis | 负向/边界、安全/权限                            |
| TC-0151 | throws 429 RATE_LIMITED with details and Retry-After when the 31st request is blocked   | 负向/边界、安全/权限                            |
| TC-0152 | normalizes Lua replies to bounded decisions                                             | 安全/权限                                       |
| TC-0153 | builds a contract-compliant 429 error for any retry-after input                         | 契约/格式、负向/边界、安全/权限、并发/幂等/恢复 |

#### `apps/api/src/chat/chat_tool_loop.integration.test.ts`（16 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                                                  | 维度                               |
| ------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| TC-0154 | auto-executes a read-only tool, wraps untrusted output, and persists sanitized summaries                  | 真实依赖集成                       |
| TC-0155 | requires confirmation for a side-effect tool, executes once after approve, and rejects conflicts          | 真实依赖集成、负向/边界            |
| TC-0156 | does not execute a side-effect tool after deny and records the denied outcome                             | 真实依赖集成、负向/边界            |
| TC-0157 | escapes forged untrusted boundaries in tool output and still requires confirmation after prompt injection | 真实依赖集成、安全/权限            |
| TC-0158 | expires a pending confirmation at the 120-second TTL without executing the tool                           | 真实依赖集成                       |
| TC-0159 | claims a sandbox call atomically and cancels approved calls before any instance starts                    | 真实依赖集成                       |
| TC-0160 | executes a sandbox tool once after approval, masks code and returns sanitized results to the model        | 真实依赖集成                       |
| TC-0161 | never starts a sandbox instance when the call is denied, expired, stopped or disconnected                 | 真实依赖集成、负向/边界            |
| TC-0162 | maps a sandbox timeout to SANDBOX_TIMEOUT, completes the turn and allows the next run                     | 真实依赖集成、性能/容量            |
| TC-0163 | truncates oversized sandbox output before returning it to the model and marks it as truncated             | 真实依赖集成、负向/边界            |
| TC-0164 | runs a read-only tool in trial SSE and keeps trial records isolated from conversations                    | 真实依赖集成                       |
| TC-0165 | executes a trial side-effect tool once after approve and keeps no conversation rows                       | 真实依赖集成                       |
| TC-0166 | cancels or denies trial side-effect tools without executing or leaving pending rows                       | 真实依赖集成                       |
| TC-0167 | stops after eight tool rounds and reports TOOL_LOOP_LIMIT_EXCEEDED without executing a ninth              | 真实依赖集成、负向/边界            |
| TC-0168 | stops after the same tool fails three times consecutively                                                 | 真实依赖集成、负向/边界            |
| TC-0169 | returns 429 TOOL_RATE_LIMITED with Retry-After when the hourly tool quota is exhausted                    | 真实依赖集成、负向/边界、性能/容量 |

#### `apps/api/src/chat/chat_usage.test.ts`（3 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                                            | 维度                 |
| ------- | --------------------------------------------------------------------------------------------------- | -------------------- |
| TC-0170 | uses provider-reported usage as exact (not estimated), including exact zeros                        | 功能/主流程          |
| TC-0171 | falls back to prompt/output token estimates and marks usage_estimated when provider usage is absent | 安全/权限            |
| TC-0172 | returns a minimum estimate of 1 token per missing side for empty prompt or output                   | 负向/边界、安全/权限 |

#### `apps/api/src/chat/m2_05_chat.integration.test.ts`（13 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                                                      | 维度                                               |
| ------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| TC-0173 | validates authentication, required Idempotency-Key, strict payload and model availability                     | 真实依赖集成、安全/权限                            |
| TC-0174 | streams meta→delta→usage→done in order, persists messages and writes a chat usage ledger row                  | 真实依赖集成                                       |
| TC-0175 | continues an existing conversation with history, uses the default model, and records TTFT P95                 | 真实依赖集成                                       |
| TC-0176 | marks usage as estimated when provider usage is missing                                                       | 真实依赖集成、负向/边界                            |
| TC-0177 | auto-retries once before any output for 5xx and succeeds without duplicating messages or usage                | 真实依赖集成                                       |
| TC-0178 | maps upstream auth failure to PROVIDER_AUTH_FAILED, marks key invalid and writes no success usage             | 真实依赖集成、负向/边界、安全/权限                 |
| TC-0179 | maps rate limits to PROVIDER_RATE_LIMITED with one safe retry and no success usage                            | 真实依赖集成、负向/边界、安全/权限、并发/幂等/恢复 |
| TC-0180 | maps provider timeouts to PROVIDER_TIMEOUT and releases upstream requests                                     | 真实依赖集成、性能/容量                            |
| TC-0181 | preserves partial output when an upstream error happens after deltas                                          | 真实依赖集成、负向/边界                            |
| TC-0182 | retries a failed assistant message as a new attempt with its own usage row and idempotent replay              | 真实依赖集成、负向/边界、并发/幂等/恢复            |
| TC-0183 | stops an active generation, aborts upstream, persists stopped partial content and dedupes in-progress retries | 真实依赖集成                                       |
| TC-0184 | releases the upstream request and persists stopped content when the client disconnects                        | 真实依赖集成                                       |
| TC-0185 | enforces conversation ownership, rename/delete behavior, strict validation and idempotent replay              | 真实依赖集成、安全/权限、并发/幂等/恢复            |

#### `apps/api/src/chat/m2_06_chat_protections.integration.test.ts`（5 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                                                     | 维度                               |
| ------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------- |
| TC-0186 | blocks sends before creating a conversation when no model is available                                       | 真实依赖集成                       |
| TC-0187 | blocks sensitive input without model calls, audits only categories, and supports toggling + hot reload rules | 真实依赖集成、审计/可观测          |
| TC-0188 | truncates and replaces sensitive model output, persists only safe text and audits only categories            | 真实依赖集成、审计/可观测          |
| TC-0189 | validates settings, enforces budget warning and hard limit, then allows soft limit and raised budget         | 真实依赖集成、负向/边界、性能/容量 |
| TC-0190 | rate limits a user after 30 chat requests per minute with Retry-After without affecting others               | 真实依赖集成、负向/边界、安全/权限 |

#### `apps/api/src/chat/m2_08_attachments.integration.test.ts`（4 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                                | 维度                               |
| ------- | --------------------------------------------------------------------------------------- | ---------------------------------- |
| TC-0191 | uploads text attachments and rejects PDF, empty and oversize files                      | 真实依赖集成、负向/边界            |
| TC-0192 | enforces ownership and the five-attachment per-message limit without calling upstream   | 真实依赖集成、负向/边界、安全/权限 |
| TC-0193 | injects up to the first 6000 characters of each readable attachment and stores metadata | 真实依赖集成、安全/权限            |
| TC-0194 | blocks sensitive content in attachments before creating a message or calling the model  | 真实依赖集成                       |

#### `apps/api/src/chat/m2_09_chat_contract.test.ts`（9 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                                    | 维度                                 |
| ------- | ------------------------------------------------------------------------------------------- | ------------------------------------ |
| TC-0195 | declares the chat stream and retry endpoints, idempotency, body limits and SSE headers      | 契约/格式、负向/边界、并发/幂等/恢复 |
| TC-0196 | defines the unified Error schema and RateLimited Retry-After header                         | 契约/格式、负向/边界                 |
| TC-0197 | documents every SSE error code and keeps the retryable code set aligned                     | 契约/格式、负向/边界、并发/幂等/恢复 |
| TC-0198 | enforces content length, blank rejection, attachment limits, UUID format and strict keys    | 契约/格式、负向/边界、UI/展示        |
| TC-0199 | enforces idempotency key format and 1-60 character conversation titles                      | 契约/格式、并发/幂等/恢复、UI/展示   |
| TC-0200 | emits meta, 200-code-point deltas, usage and done with contiguous seq for completed replies | 契约/格式                            |
| TC-0201 | emits usage and done(stopped) with usage_estimated for stopped replies                      | 契约/格式                            |
| TC-0202 | emits a terminal error event for failed replies and never sends done afterwards             | 契约/格式、负向/边界                 |
| TC-0203 | fills safe defaults for failed replay records and stops immediately on a closed sink        | 契约/格式、负向/边界、并发/幂等/恢复 |

#### `apps/api/src/chat/m4_08_agent_trial_notifications_cleanup.integration.test.ts`（5 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                                       | 维度                               |
| ------- | ---------------------------------------------------------------------------------------------- | ---------------------------------- |
| TC-0204 | validates trial access, boundaries, sensitive input and bound-tool runtime availability        | 真实依赖集成                       |
| TC-0205 | streams real trial with KB citations, skill/system composition and usage without conversations | 真实依赖集成                       |
| TC-0206 | surfaces model failures and releases budget when stopped mid-stream                            | 真实依赖集成、负向/边界、性能/容量 |
| TC-0207 | returns target_status for every notification target and 401 when unauthenticated               | 真实依赖集成、安全/权限            |
| TC-0208 | previews and runs manual cleanup with cascades, preserved artifacts/usage and audit            | 真实依赖集成、审计/可观测          |

#### `apps/api/src/chat/project_context.test.ts`（5 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                                   | 维度                 |
| ------- | ------------------------------------------------------------------------------------------ | -------------------- |
| TC-0209 | merges knowledge base ids in priority order, deduplicates and caps at ten                  | 并发/幂等/恢复       |
| TC-0210 | returns null when the project has no instructions, memories or readable files              | 功能/主流程          |
| TC-0211 | injects instructions, memories and file excerpts in layer order with an untrusted boundary | 负向/边界、安全/权限 |
| TC-0212 | uses a fresh random boundary per request and escapes forged untrusted closing tags         | 负向/边界            |
| TC-0213 | keeps only the first 1000 characters of project instructions                               | 功能/主流程          |

#### `apps/api/src/chat/sensitive_filter.test.ts`（13 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                                               | 维度        |
| ------- | ------------------------------------------------------------------------------------------------------ | ----------- |
| TC-0214 | detects built-in phone, ID card, bank card and API key categories without returning raw text           | 功能/主流程 |
| TC-0215 | returns all hit categories in stable order and the earliest match index                                | 功能/主流程 |
| TC-0216 | keeps only the more specific category for overlapping numeric spans                                    | 功能/主流程 |
| TC-0217 | requires digit and token boundaries to avoid flagging longer ordinary numbers or short keys            | 安全/权限   |
| TC-0218 | does not flag ordinary prose or short numbers                                                          | 功能/主流程 |
| TC-0219 | computes streaming holdback lengths for partial sensitive prefixes                                     | 功能/主流程 |
| TC-0220 | hot reloads custom terms from the configured rules file and keeps previous rules on bad JSON           | 负向/边界   |
| TC-0221 | matches custom terms case-insensitively, trims/dedupes entries and falls back on invalid initial files | 负向/边界   |
| TC-0222 | streams safe prefixes and replaces split API keys without leaking raw characters                       | 功能/主流程 |
| TC-0223 | replaces split phone numbers and drops trailing model text                                             | 功能/主流程 |
| TC-0224 | replaces split formatted bank cards, country-code phones and Bearer keys without leaking prefixes      | UI/展示     |
| TC-0225 | replaces split custom terms case-insensitively after holding the partial suffix                        | 功能/主流程 |
| TC-0226 | flushes ordinary text on finish and enforces the max character budget                                  | 性能/容量   |

#### `apps/api/src/chat/sse.test.ts`（7 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                             | 维度        |
| ------- | ------------------------------------------------------------------------------------ | ----------- |
| TC-0227 | writes SSE headers and exact event/comment framing without buffering                 | 功能/主流程 |
| TC-0228 | sends heartbeat comments and stops them on normal end without firing close listeners | 功能/主流程 |
| TC-0229 | reports a premature client disconnect once and suppresses later writes               | 功能/主流程 |
| TC-0230 | treats response write failures as a closed stream for both events and comments       | 负向/边界   |
| TC-0231 | treats an error event on the response as a disconnect                                | 负向/边界   |
| TC-0232 | assigns a monotonic seq starting at 1 and cannot be overridden by payload data       | 功能/主流程 |
| TC-0233 | keeps incrementing seq locally while suppressing writes after the sink closes        | 功能/主流程 |

#### `apps/api/src/chat/token_estimate.test.ts`（2 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                      | 维度                 |
| ------- | ----------------------------------------------------------------------------- | -------------------- |
| TC-0234 | counts each CJK character as one token and non-CJK as ceil(4 chars per token) | 安全/权限            |
| TC-0235 | returns at least 1 for empty or whitespace-only text                          | 负向/边界、安全/权限 |

#### `apps/api/src/files/files_validation.test.ts`（11 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                            | 维度        |
| ------- | ----------------------------------------------------------------------------------- | ----------- |
| TC-0236 | strips directory traversal, control characters and reserved filename characters     | 安全/权限   |
| TC-0237 | keeps the extension while truncating multibyte names to 255 UTF-8 bytes             | 功能/主流程 |
| TC-0238 | normalizes extension case and bounds extension length                               | 功能/主流程 |
| TC-0239 | allows text and code MIME types with parameters while rejecting images and binaries | 负向/边界   |
| TC-0240 | accepts allowed text/code attachments, including at the exact size ceiling          | 功能/主流程 |
| TC-0241 | rejects unsupported suffix, oversize, empty, disallowed MIME and binary content     | 负向/边界   |
| TC-0242 | decodes text and caps the model excerpt to 6000 characters                          | 功能/主流程 |
| TC-0243 | accepts readable code files and rejects unsupported suffix, MIME and oversize files | 负向/边界   |
| TC-0244 | keeps binary-disguised project files with readable=false and replaces invalid UTF-8 | 负向/边界   |
| TC-0245 | caps excerpts by Unicode code points, including surrogate pairs                     | 功能/主流程 |
| TC-0246 | hashes exact uploaded bytes with SHA-256                                            | 功能/主流程 |

### M06 项目、待办、定时任务与成果（51 条）

#### `apps/api/src/artifacts/artifacts_validation.test.ts`（3 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                        | 维度        |
| ------- | --------------------------------------------------------------- | ----------- |
| TC-0247 | normalizes names to a single .md suffix within 60 characters    | 功能/主流程 |
| TC-0248 | derives a plain-text summary capped at 200 code points          | 功能/主流程 |
| TC-0249 | parses list, version and If-Match inputs with explicit failures | 负向/边界   |

#### `apps/api/src/artifacts/m4_09_artifacts.integration.test.ts`（5 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                                         | 维度                    |
| ------- | ------------------------------------------------------------------------------------------------ | ----------------------- |
| TC-0250 | validates names/content/ownership and creates normalized versioned artifacts                     | 真实依赖集成、安全/权限 |
| TC-0251 | edits with optimistic locking, keeps edit history, restores and caps versions at 20              | 真实依赖集成            |
| TC-0252 | lists/filters/searches with cursor pagination and isolates other users                           | 真实依赖集成            |
| TC-0253 | downloads markdown with AI implicit metadata and correct headers                                 | 真实依赖集成            |
| TC-0254 | deletes artifact and versions while preserving sources, clearing runs and removing notifications | 真实依赖集成            |

#### `apps/api/src/projects/m4_03_projects.integration.test.ts`（7 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                                                        | 维度                                    |
| ------- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| TC-0255 | manages project CRUD, validation, ownership, listing, tones and audit                                           | 真实依赖集成、安全/权限、审计/可观测    |
| TC-0256 | manages project files with upload validation, limits, duplicates, cleanup and memories                          | 真实依赖集成、负向/边界、并发/幂等/恢复 |
| TC-0257 | associates owned knowledge bases and validates replacement semantics                                            | 真实依赖集成                            |
| TC-0258 | injects project instructions, memories, readable files and linked KB retrieval into chat                        | 真实依赖集成、安全/权限                 |
| TC-0259 | blocks archived project writes and continuation with PROJECT_ARCHIVED, supports clearing context, then restores | 真实依赖集成                            |
| TC-0260 | deletes project content and object files while keeping conversations with project_id cleared                    | 真实依赖集成                            |
| TC-0261 | removes project knowledge-base links when the linked knowledge base is deleted                                  | 真实依赖集成                            |

#### `apps/api/src/projects/projects_validation.test.ts`（8 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                                      | 维度           |
| ------- | --------------------------------------------------------------------------------------------- | -------------- |
| TC-0262 | normalizes create input and rejects unknown fields or invalid lengths                         | 负向/边界      |
| TC-0263 | accepts partial updates and never accepts server-managed fields                               | 功能/主流程    |
| TC-0264 | validates project memory length, control characters and whitespace-insensitive duplicates     | 并发/幂等/恢复 |
| TC-0265 | validates project file association input and knowledge base sets                              | 功能/主流程    |
| TC-0266 | parses list query defaults and round-trips cursors bound to the sort mode                     | 功能/主流程    |
| TC-0267 | derives icons, rotates tones deterministically and exposes archived conflict                  | 负向/边界      |
| TC-0268 | accepts text/code suffixes and rejects unsupported types or oversize payloads                 | 负向/边界      |
| TC-0269 | decodes UTF-8 with replacement characters, caps excerpts to 6000 code points and marks binary | 功能/主流程    |

#### `apps/api/src/scheduled/m4_07_scheduled_tasks.integration.test.ts`（12 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                                              | 维度                                    |
| ------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------- |
| TC-0270 | requires auth and isolates lists by owner                                                             | 真实依赖集成、安全/权限                 |
| TC-0271 | validates create inputs and rejects archived projects, foreign bindings and duplicate names           | 真实依赖集成、负向/边界、并发/幂等/恢复 |
| TC-0272 | creates all five presets with matching Shanghai schedule fields and supports update                   | 真实依赖集成                            |
| TC-0273 | creates and updates custom daily/weekdays/weekly/monthly schedules and rejects malformed custom rules | 真实依赖集成、负向/边界                 |
| TC-0274 | pauses/resumes idempotently, recomputes next_run_at and rejects running paused tasks                  | 真实依赖集成、负向/边界、并发/幂等/恢复 |
| TC-0275 | pauses two active tasks on project archive and restores only archive-paused tasks                     | 真实依赖集成                            |
| TC-0276 | supports idempotent run-now, rejects concurrent runs and replays the same record                      | 真实依赖集成、负向/边界、并发/幂等/恢复 |
| TC-0277 | allows manual retry only for failed runs and creates a new manual record                              | 真实依赖集成、负向/边界、并发/幂等/恢复 |
| TC-0278 | returns at most the latest 10 runs with ordering and validates limit                                  | 真实依赖集成、负向/边界                 |
| TC-0279 | deletes task runs and linked notifications while keeping the task record gone                         | 真实依赖集成                            |
| TC-0280 | records audit entries for task mutations                                                              | 真实依赖集成、审计/可观测               |
| TC-0281 | keeps scheduler and executor hooks callable for worker integration                                    | 真实依赖集成                            |

#### `apps/api/src/scheduled/scheduled_validation.test.ts`（7 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                           | 维度        |
| ------- | ---------------------------------------------------------------------------------- | ----------- |
| TC-0282 | normalizes name and prompt and accepts all preset and custom schedule shapes       | 功能/主流程 |
| TC-0283 | counts Unicode code points and rejects control characters and out-of-range lengths | 负向/边界   |
| TC-0284 | rejects unknown fields and invalid identifiers                                     | 负向/边界   |
| TC-0285 | requires exactly one schedule shape and validates custom fields                    | 功能/主流程 |
| TC-0286 | allows an empty partial update and validates each supplied schedule fragment       | 负向/边界   |
| TC-0287 | keeps run history pagination within the fixed 1-10 window                          | 功能/主流程 |
| TC-0288 | maps Zod issues to a structured 400 AppError and recognizes UUIDs                  | 负向/边界   |

#### `apps/api/src/todos/m4_04_todos.integration.test.ts`（3 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                            | 维度                                                 |
| ------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------- |
| TC-0289 | validates create/update inputs, ownership, idempotency and audit metadata           | 真实依赖集成、安全/权限、并发/幂等/恢复、审计/可观测 |
| TC-0290 | filters, searches, sorts and aggregates project counters while preserving isolation | 真实依赖集成                                         |
| TC-0291 | completes recurring todos idempotently and clamps month-end dates                   | 真实依赖集成、并发/幂等/恢复                         |

#### `apps/api/src/todos/todos_validation.test.ts`（6 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                   | 维度        |
| ------- | -------------------------------------------------------------------------- | ----------- |
| TC-0292 | clamps monthly recurrences at month end and rolls over years               | 功能/主流程 |
| TC-0293 | advances daily and weekly recurrences by calendar days and ignores none    | 功能/主流程 |
| TC-0294 | uses the Asia/Shanghai calendar date around UTC midnight                   | 功能/主流程 |
| TC-0295 | normalizes titles and notes and applies defaults                           | 功能/主流程 |
| TC-0296 | rejects invalid dates, control characters, empty titles and unknown fields | 负向/边界   |
| TC-0297 | accepts null clearing on update and rejects unknown fields                 | 负向/边界   |

### M07 知识库、解析、索引与 RAG（52 条）

#### `apps/api/src/kb/kb_validation.test.ts`（4 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                           | 维度           |
| ------- | ---------------------------------------------------------------------------------- | -------------- |
| TC-0298 | accepts supported extensions with matching MIME and magic bytes                    | 功能/主流程    |
| TC-0299 | rejects unsupported extension, MIME mismatch, fake magic, empty and oversize files | 负向/边界      |
| TC-0300 | normalizes document names, preserves extensions and auto-suffixes duplicates       | 并发/幂等/恢复 |
| TC-0301 | validates knowledge base names with control-char and length rules                  | 功能/主流程    |

#### `apps/api/src/kb/knowledge_base_reference_snapshot.integration.test.ts`（1 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                                              | 维度         |
| ------- | ----------------------------------------------------------------------------------------------------- | ------------ |
| TC-0302 | unbinds agents and projects, keeps citation snapshots and allows the project conversation to continue | 真实依赖集成 |

#### `apps/api/src/kb/m3_01_files.integration.test.ts`（4 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                                        | 维度                                 |
| ------- | ----------------------------------------------------------------------------------------------- | ------------------------------------ |
| TC-0303 | enforces KB name uniqueness, ownership and model rules                                          | 真实依赖集成、安全/权限              |
| TC-0304 | uploads valid kb documents to object storage and rejects invalid/oversize files without DB rows | 真实依赖集成、负向/边界              |
| TC-0305 | creates pending documents transactionally with outbox and idempotency                           | 真实依赖集成、并发/幂等/恢复         |
| TC-0306 | enforces ownership on download/delete and cleans up object storage with compensation audit      | 真实依赖集成、安全/权限、审计/可观测 |

#### `apps/api/src/kb/m3_02_parse_worker.integration.test.ts`（4 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                                                       | 维度                                      |
| ------- | -------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| TC-0307 | parses PDF through outbox + BullMQ worker, records staging/progress/audit and is idempotent                    | 真实依赖集成、并发/幂等/恢复、审计/可观测 |
| TC-0308 | fails corrupted and scanned PDFs with clear reasons, leaves no staging, supports error report and manual retry | 真实依赖集成、负向/边界、并发/幂等/恢复   |
| TC-0309 | recovers stale running jobs and re-enqueues without creating duplicate documents                               | 真实依赖集成、并发/幂等/恢复              |
| TC-0310 | auto-retries INGEST_TIMEOUT with backoff up to 3 attempts and manual retry resets attempts                     | 真实依赖集成、并发/幂等/恢复              |

#### `apps/api/src/kb/m3_03_embedding_index.integration.test.ts`（9 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                                  | 维度                                    |
| ------- | ----------------------------------------------------------------------------------------- | --------------------------------------- |
| TC-0311 | indexes chunks with embeddings/fulltext/usage and supports search-test with history       | 真实依赖集成                            |
| TC-0312 | supports manual chunk insert/edit/delete with re-embedding, failure safety and pagination | 真实依赖集成、负向/边界                 |
| TC-0313 | retries transient embedding batches and records usage only after success                  | 真实依赖集成                            |
| TC-0314 | schedules a retryable job when embedding keeps failing and recovers on the next attempt   | 真实依赖集成、负向/边界、并发/幂等/恢复 |
| TC-0315 | reindexes all documents to a new embedding model and blocks search with KB_REINDEXING     | 真实依赖集成                            |
| TC-0316 | deletes a knowledge base with cascade cleanup and cancels active ingest/reindex jobs      | 真实依赖集成                            |
| TC-0317 | persists search config, fuses weighted RRF, respects document enablement and budgets      | 真实依赖集成、性能/容量                 |
| TC-0318 | reranks with weighted blend, threshold, fallback audit and rerank usage                   | 真实依赖集成、审计/可观测               |
| TC-0319 | switches embedding model immediately when a knowledge base has no documents               | 真实依赖集成                            |

#### `apps/api/src/kb/m3_05_pipeline.integration.test.ts`（4 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                                                    | 维度                                 |
| ------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| TC-0320 | ingests real multi-format fixtures through pending, processing and indexed states with vectors and fulltext | 真实依赖集成、UI/展示                |
| TC-0321 | rejects invalid inputs and surfaces corrupted and scanned fixtures without partial index writes             | 真实依赖集成、负向/边界              |
| TC-0322 | schedules queue retries when embedding is unavailable and recovers on the next attempt                      | 真实依赖集成                         |
| TC-0323 | retries failed reindex jobs, records failure audit, and recovers stale running jobs via sweep               | 真实依赖集成、负向/边界、审计/可观测 |

#### `apps/api/src/kb/m3_06_authorization_flow.integration.test.ts`（4 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                                       | 维度                                               |
| ------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| TC-0324 | requires authentication for every knowledge base, document, chunk and file route               | 真实依赖集成、安全/权限                            |
| TC-0325 | returns non-disclosing 404 responses and leaves resources unchanged for cross-user access      | 真实依赖集成、安全/权限                            |
| TC-0326 | manages folders, filters knowledge bases by folder, and moves items to root on folder deletion | 真实依赖集成、安全/权限                            |
| TC-0327 | runs create, upload, failure retry, reindex and cascading delete end to end                    | 真实依赖集成、负向/边界、安全/权限、并发/幂等/恢复 |

#### `apps/api/src/kb/m3_09_citations.integration.test.ts`（6 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                                                        | 维度                                    |
| ------- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| TC-0328 | retrieves real KB content, escapes references, streams filtered citations, persists and serves detail           | 真实依赖集成                            |
| TC-0329 | truncates context to the token budget while preserving excerpt-to-chunk association                             | 真实依赖集成、安全/权限、性能/容量      |
| TC-0330 | merges multiple KBs with unified rerank and degrades to relative scores with audit on rerank failure            | 真实依赖集成、负向/边界、审计/可观测    |
| TC-0331 | returns a retryable SSE error instead of a no-evidence answer when chat embedding fails, then recovers on retry | 真实依赖集成、负向/边界、并发/幂等/恢复 |
| TC-0332 | keeps the retryable retrieval failure semantics for an upstream 429 on query embedding                          | 真实依赖集成、负向/边界、并发/幂等/恢复 |
| TC-0333 | discloses missing evidence for an empty KB, rejects invalid or foreign kb_ids, and isolates users               | 真实依赖集成、负向/边界                 |

#### `apps/api/src/kb/m3_10_lifecycle.integration.test.ts`（3 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                                                  | 维度                                                 |
| ------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| TC-0334 | keeps search blocked after a partial reindex failure and resumes without re-embedding completed documents | 真实依赖集成、负向/边界                              |
| TC-0335 | records a failure audit when a stale reindex exhausts attempts and allows a new reindex retry             | 真实依赖集成、负向/边界、并发/幂等/恢复、审计/可观测 |
| TC-0336 | cancels a running reindex, cascades data removal and records audits when deleting the knowledge base      | 真实依赖集成、审计/可观测                            |

#### `apps/api/src/kb/rag_retrieval_unit.test.ts`（9 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                                        | 维度                   |
| ------- | ----------------------------------------------------------------------------------------------- | ---------------------- |
| TC-0337 | filters disabled documents/chunks and generation mismatch in both recall queries                | 功能/主流程            |
| TC-0338 | passes the 1 - similarity upper bound to embedding recall as a threshold filter                 | 功能/主流程            |
| TC-0339 | falls back to recall rows and audits when rerank fails                                          | 负向/边界、审计/可观测 |
| TC-0340 | degrades with MODEL_UNAVAILABLE without calling rerank when model id is missing                 | 负向/边界              |
| TC-0341 | skips rerank without audit when recall has no candidates                                        | 审计/可观测            |
| TC-0342 | shortlists binary HNSW candidates and reranks with exact cosine for 4096-dimensional embeddings | 功能/主流程            |
| TC-0343 | reranks binary candidates without a similarity bound when the threshold is disabled             | 功能/主流程            |
| TC-0344 | records a failed retrieval step and error code when chat query embedding fails                  | 负向/边界              |
| TC-0345 | keeps a skipped no-evidence retrieval distinct from a failed retrieval                          | 负向/边界              |

#### `apps/api/src/kb/search_config.test.ts`（4 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                | 维度        |
| ------- | ----------------------------------------------------------------------- | ----------- |
| TC-0346 | uses the documented defaults when stored config is missing or malformed | 负向/边界   |
| TC-0347 | validates field ranges and unknown properties                           | 功能/主流程 |
| TC-0348 | merges patches over current values and trims query extension prompts    | 功能/主流程 |
| TC-0349 | resolves retrieval candidate limits from the rerank switch              | 负向/边界   |

### M08 智能体、资源、工具、MCP 与沙箱（105 条）

#### `apps/api/src/agents/agents_validation.test.ts`（18 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                     | 维度                 |
| ------- | ---------------------------------------------------------------------------- | -------------------- |
| TC-0350 | trims and accepts unicode names within 30 characters                         | 功能/主流程          |
| TC-0351 | rejects blank, overlong, control and forbidden characters                    | 负向/边界            |
| TC-0352 | normalizes optional descriptions and enforces the character limit            | 负向/边界            |
| TC-0353 | limits system prompts to 8000 unicode characters                             | 负向/边界            |
| TC-0354 | rejects unknown create fields                                                | 负向/边界            |
| TC-0355 | enforces integer and range constraints for history_turns                     | 功能/主流程          |
| TC-0356 | accepts version in the body and rejects unknown update fields                | 负向/边界            |
| TC-0357 | keeps supported values and trims or removes unsupported values with warnings | 功能/主流程          |
| TC-0358 | removes temperature when the model does not support it                       | 功能/主流程          |
| TC-0359 | removes reasoning and context values the model does not declare              | 功能/主流程          |
| TC-0360 | aligns temperature to the configured step                                    | 功能/主流程          |
| TC-0361 | drops temperature when reasoning mode requires temperature off               | 功能/主流程          |
| TC-0362 | treats null as an explicit reset without warnings                            | 功能/主流程          |
| TC-0363 | reports shape issues for invalid parameter values                            | 负向/边界            |
| TC-0364 | clamps to global bounds when no model is resolved                            | 功能/主流程          |
| TC-0365 | rejects unknown integer max_tokens values outside global limits              | 负向/边界、安全/权限 |
| TC-0366 | deduplicates ids while preserving first occurrence order                     | 并发/幂等/恢复       |
| TC-0367 | parses integer version headers and rejects malformed values                  | 负向/边界            |

#### `apps/api/src/agents/m4_01_agents.integration.test.ts`（3 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                               | 维度                                                 |
| ------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| TC-0368 | validates names, prevents duplicates, enforces ownership and records audits            | 真实依赖集成、安全/权限、并发/幂等/恢复、审计/可观测 |
| TC-0369 | enforces parameter capability bounds, references, history range and optimistic locking | 真实依赖集成                                         |
| TC-0370 | keeps historical name snapshots across rename/delete and unbinds knowledge bases       | 真实依赖集成、安全/权限                              |

#### `apps/api/src/mcp/mcp_client.test.ts`（8 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                                    | 维度                 |
| ------- | ------------------------------------------------------------------------------------------- | -------------------- |
| TC-0371 | defaults new tools to disabled, preserves existing enabled flags and truncates descriptions | 功能/主流程          |
| TC-0372 | caps tool count at 100 and skips schemas larger than 64 KB or names longer than 128 chars   | 契约/格式            |
| TC-0373 | treats cached tools as fresh only within one hour and not from the future                   | 功能/主流程          |
| TC-0374 | maps SSRF/redirect errors to VALIDATION_ERROR with sanitized reasons                        | 负向/边界、安全/权限 |
| TC-0375 | maps 401/403, -32601 and nested causes to stable MCP error codes                            | 负向/边界            |
| TC-0376 | blocks private IP literals and private DNS answers before any outbound transport call       | 功能/主流程          |
| TC-0377 | follows same-origin redirects, preserves queries and rejects cross-origin redirects         | 负向/边界、安全/权限 |
| TC-0378 | enforces the 2 MB response limit and handles 204/streaming bodies                           | 负向/边界            |

#### `apps/api/src/mcp/mcp_connection.integration.test.ts`（7 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                                          | 维度                               |
| ------- | ------------------------------------------------------------------------------------------------- | ---------------------------------- |
| TC-0379 | connects with API key over Streamable HTTP, caches tools and enforces one-hour freshness          | 真实依赖集成                       |
| TC-0380 | maps MCP 401/429/5xx to sanitized errors and treats malicious tool descriptions as untrusted data | 真实依赖集成、负向/边界            |
| TC-0381 | supports query API keys, legacy SSE, empty tools, truncation and rejects invalid credentials      | 真实依赖集成、负向/边界、安全/权限 |
| TC-0382 | blocks private MCP targets before any outbound request                                            | 真实依赖集成                       |
| TC-0383 | completes OAuth 2.0 authorization code + PKCE with encrypted tokens, refresh and revocation       | 真实依赖集成、安全/权限            |
| TC-0384 | supports fallback OAuth endpoints and still deletes when revocation is unavailable or fails       | 真实依赖集成、负向/边界            |
| TC-0385 | enforces validation and ownership boundaries for MCP operations                                   | 真实依赖集成、安全/权限            |

#### `apps/api/src/resources/openapi_import.test.ts`（5 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                       | 维度                 |
| ------- | ------------------------------------------------------------------------------ | -------------------- |
| TC-0386 | parses pasted YAML into normalized, risk-classified operations                 | 契约/格式            |
| TC-0387 | supports Swagger 2.0 with body and query parameters                            | 契约/格式            |
| TC-0388 | rejects malformed YAML, external refs, and invalid specs with VALIDATION_ERROR | 契约/格式、负向/边界 |
| TC-0389 | enforces raw byte size, operation count and schema size limits                 | 契约/格式、负向/边界 |
| TC-0390 | requires HTTPS public URLs and validates API key auth fields                   | 契约/格式、安全/权限 |

#### `apps/api/src/resources/resources.integration.test.ts`（4 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                               | 维度                      |
| ------- | -------------------------------------------------------------------------------------- | ------------------------- |
| TC-0391 | creates, filters and isolates skill and prompt resources with per-type name uniqueness | 真实依赖集成              |
| TC-0392 | validates prompt placeholders, updates with optimistic locking and audits changes      | 真实依赖集成、审计/可观测 |
| TC-0393 | reports referencing agents and unbinds deleted resources with version bumps            | 真实依赖集成              |
| TC-0394 | bulk enables, disables and deletes resources atomically while unbinding agents once    | 真实依赖集成              |

#### `apps/api/src/resources/resources_tool_mcp.integration.test.ts`（6 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                               | 维度                                    |
| ------- | -------------------------------------------------------------------------------------- | --------------------------------------- |
| TC-0395 | creates all four tool kinds, imports OpenAPI and encrypts credentials at rest          | 真实依赖集成、安全/权限                 |
| TC-0396 | keeps MCP pending, rejects status toggles and enforces connected binding               | 真实依赖集成、负向/边界                 |
| TC-0397 | bulk deletes tool and MCP resources after showing references and clears credentials    | 真实依赖集成、安全/权限                 |
| TC-0398 | executes real HTTP/OpenAPI/custom tools and Tavily search with sanitized audit         | 真实依赖集成、审计/可观测               |
| TC-0399 | rejects SSRF targets across HTTP/OpenAPI/MCP and enforces exposure and breaker limits  | 真实依赖集成、负向/边界、安全/权限      |
| TC-0400 | rejects concurrent debug calls beyond the per-user limit and releases slots afterwards | 真实依赖集成、负向/边界、并发/幂等/恢复 |

#### `apps/api/src/resources/resources_validation.test.ts`（6 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                           | 维度        |
| ------- | ------------------------------------------------------------------ | ----------- |
| TC-0401 | trims and length-checks resource names                             | 功能/主流程 |
| TC-0402 | normalizes optional descriptions and enforces the length limit     | 负向/边界   |
| TC-0403 | enforces per-type content limits and validates prompt placeholders | 负向/边界   |
| TC-0404 | parses list filters and rejects unsupported resource types         | 负向/边界   |
| TC-0405 | parses version headers and rejects malformed values                | 负向/边界   |
| TC-0406 | rejects unknown create/update fields and empty bulk selections     | 负向/边界   |

#### `apps/api/src/tools/sandbox_security.integration.test.ts`（9 条，集成，已自动化 · 需沙箱环境）

| ID      | 用例名称                                                                        | 维度                                          |
| ------- | ------------------------------------------------------------------------------- | --------------------------------------------- |
| TC-0407 | serves health over mTLS and rejects missing or unauthorized client certificates | 真实依赖集成、负向/边界、安全/权限            |
| TC-0408 | rejects malformed, oversized and out-of-schema execution requests               | 真实依赖集成、契约/格式、负向/边界、安全/权限 |
| TC-0409 | isolates identity, capabilities, filesystem, network, metadata and environment  | 真实依赖集成、安全/权限                       |
| TC-0410 | enforces the 64 MB workspace limit exactly                                      | 真实依赖集成、负向/边界、安全/权限            |
| TC-0411 | enforces the 512 MB memory limit and cleans up an OOM-killed process            | 真实依赖集成、负向/边界、安全/权限            |
| TC-0412 | enforces the 1 vCPU quota across parallel processes                             | 真实依赖集成、安全/权限、性能/容量            |
| TC-0413 | enforces the cgroup PIDs limit without waiting for the timeout                  | 真实依赖集成、负向/边界、安全/权限、性能/容量 |
| TC-0414 | truncates stdout and stderr at 32 KB without breaking UTF-8 characters          | 真实依赖集成、安全/权限                       |
| TC-0415 | reports zero inflight runs after executions, kills and timeouts                 | 真实依赖集成、安全/权限、性能/容量            |

#### `apps/api/src/tools/tool_definition_limits.test.ts`（2 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                 | 维度      |
| ------- | -------------------------------------------------------- | --------- |
| TC-0416 | measures serialized size and token estimate consistently | 安全/权限 |
| TC-0417 | throws TOOL_DEFINITION_LIMIT_EXCEEDED with usage details | 负向/边界 |

#### `apps/api/src/tools/tool_executor.test.ts`（16 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                                | 维度                 |
| ------- | --------------------------------------------------------------------------------------- | -------------------- |
| TC-0418 | accepts declared fields and rejects missing, unknown and mistyped arguments             | 负向/边界            |
| TC-0419 | validates nested objects, arrays, enums, ranges and patterns                            | 功能/主流程          |
| TC-0420 | substitutes path parameters safely and sends remaining GET arguments as query           | 功能/主流程          |
| TC-0421 | injects API keys in query without allowing arguments to override auth                   | 安全/权限            |
| TC-0422 | wraps OpenAPI request bodies and rejects malformed declared paths                       | 负向/边界            |
| TC-0423 | calls the configured HTTP tool through the shared guard with 30s/10s limits             | 负向/边界            |
| TC-0424 | scrubs API keys echoed by upstream responses and limits model content to 32 KB          | 负向/边界            |
| TC-0425 | maps upstream auth/rate/status/oversize/network errors to sanitized error codes         | 负向/边界、安全/权限 |
| TC-0426 | honors the execution deadline and aborts in-flight transports                           | 功能/主流程          |
| TC-0427 | rejects private DNS resolution, IP literals and internal hosts before any outbound call | 负向/边界            |
| TC-0428 | runs the fixed Tavily web_search adapter with the user credential                       | 安全/权限            |
| TC-0429 | rejects missing search query and missing credentials before requesting upstream         | 负向/边界、安全/权限 |
| TC-0430 | fails closed for sandbox calls that have no runner                                      | 负向/边界            |
| TC-0431 | accepts definitions within 64 items/32 KB/8000 tokens                                   | 安全/权限            |
| TC-0432 | rejects too many definitions, oversized payload and excessive estimated tokens          | 负向/边界、安全/权限 |
| TC-0433 | truncates on UTF-8 byte boundaries and normalizes summaries                             | 功能/主流程          |

#### `apps/api/src/tools/tool_loop_runtime.test.ts`（3 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                             | 维度        |
| ------- | ------------------------------------------------------------------------------------ | ----------- |
| TC-0434 | hides sandbox source code from summaries and stored arguments while keeping language | 功能/主流程 |
| TC-0435 | keeps non-sandbox argument summaries unchanged and still masks sensitive keys        | 功能/主流程 |
| TC-0436 | falls back to a bounded summary when redacted arguments exceed the storage budget    | 性能/容量   |

#### `apps/api/src/tools/tool_quota.integration.test.ts`（4 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                                 | 维度                                    |
| ------- | ---------------------------------------------------------------------------------------- | --------------------------------------- |
| TC-0437 | atomically enforces the per-user concurrency cap under parallel acquire                  | 真实依赖集成、并发/幂等/恢复、性能/容量 |
| TC-0438 | reclaims expired concurrency slots and prevents a stale lease from deleting another call | 真实依赖集成、并发/幂等/恢复、性能/容量 |
| TC-0439 | enforces the hourly user quota, reports Retry-After and isolates users                   | 真实依赖集成、性能/容量                 |
| TC-0440 | enforces the per-MCP minute quota, isolates services and rolls back the concurrency slot | 真实依赖集成、并发/幂等/恢复、性能/容量 |

#### `apps/api/src/tools/tool_runner.integration.test.ts`（4 条，集成，已自动化 · 需沙箱环境）

| ID      | 用例名称                                                                   | 维度                      |
| ------- | -------------------------------------------------------------------------- | ------------------------- |
| TC-0441 | passes config-only sandbox validation through real runner health           | 真实依赖集成              |
| TC-0442 | runs real Python code through mTLS tool-runner and records sanitized audit | 真实依赖集成、审计/可观测 |
| TC-0443 | runs real Node 26 code through the same runner                             | 真实依赖集成              |
| TC-0444 | denies another user access to the sandbox resource                         | 真实依赖集成              |

#### `apps/api/src/tools/tool_runner_sandbox.test.ts`（10 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                             | 维度                 |
| ------- | ------------------------------------------------------------------------------------ | -------------------- |
| TC-0445 | sends code to the injected runner and returns structured JSON with exit code         | 安全/权限            |
| TC-0446 | maps timed_out results and client timeouts to SANDBOX_TIMEOUT                        | 性能/容量            |
| TC-0447 | fails closed with SANDBOX_FAILED when no runner is configured                        | 负向/边界            |
| TC-0448 | rejects code over 32 KB even when the character count is under the JSON schema limit | 契约/格式、负向/边界 |
| TC-0449 | keeps result JSON valid and within the byte budget when both streams are large       | 性能/容量            |
| TC-0450 | does not leak runner error details or host paths to the caller                       | 负向/边界            |
| TC-0451 | returns a non-zero interpreter exit code as an executed result, not an exception     | 功能/主流程          |
| TC-0452 | returns the full JSON unchanged when under budget                                    | 性能/容量            |
| TC-0453 | truncates on UTF-8 boundaries and flags runner-capped streams                        | 功能/主流程          |
| TC-0454 | maps unknown errors to ToolExecutionError instead of rethrowing raw errors           | 负向/边界            |

### M09 设置、用量、预算、审计与通知（25 条）

#### `apps/api/src/audit/audit_filter.test.ts`（7 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                               | 维度                   |
| ------- | -------------------------------------------------------------------------------------- | ---------------------- |
| TC-0455 | defaults to the last 30 days and omits empty query fields                              | 负向/边界、审计/可观测 |
| TC-0456 | rejects invalid enums, unknown fields, overlong queries and ranges exceeding retention | 负向/边界、审计/可观测 |
| TC-0457 | rejects malformed list queries and parses numeric limits from query strings            | 负向/边界、审计/可观测 |
| TC-0458 | round-trips timestamp and UUID through an opaque base64url token                       | 安全/权限、审计/可观测 |
| TC-0459 | rejects tampered JSON, invalid timestamps and non-UUID ids                             | 负向/边界、审计/可观测 |
| TC-0460 | parameterizes every user-controlled field and escapes LIKE wildcards literally         | 审计/可观测            |
| TC-0461 | never treats injection-shaped keywords as SQL syntax                                   | 安全/权限、审计/可观测 |

#### `apps/api/src/audit/audit_rls.integration.test.ts`（3 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                                | 维度                                 |
| ------- | --------------------------------------------------------------------------------------- | ------------------------------------ |
| TC-0462 | writes append-only login/logout audit records with ts, category, action and request_id  | 真实依赖集成、安全/权限、审计/可观测 |
| TC-0463 | returns 404 NOT_FOUND for another user memory id and 401 without auth                   | 真实依赖集成、安全/权限、审计/可观测 |
| TC-0464 | enforces RLS on users, sessions, memories and audit logs with a non-bypass runtime role | 真实依赖集成、安全/权限、审计/可观测 |

#### `apps/api/src/settings/settings_validation.test.ts`（6 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                              | 维度                 |
| ------- | --------------------------------------------------------------------- | -------------------- |
| TC-0465 | accepts supported settings and strict field types at the boundaries   | 功能/主流程          |
| TC-0466 | rejects unknown fields, invalid enum values and out-of-range budgets  | 负向/边界、性能/容量 |
| TC-0467 | accepts weak and quoted positive integer ETags                        | 功能/主流程          |
| TC-0468 | marks malformed or unsafe versions as NaN for the caller to reject    | 负向/边界            |
| TC-0469 | applies defaults and accepts all documented sources                   | 功能/主流程          |
| TC-0470 | coerces event limits and enforces pagination bounds and cursor length | 负向/边界            |

#### `apps/api/src/settings/usage_events.test.ts`（3 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                           | 维度        |
| ------- | ---------------------------------------------------------------------------------- | ----------- |
| TC-0471 | rejects invalid filters and malformed cursors before opening a database connection | 负向/边界   |
| TC-0472 | maps event rows and returns an opaque cursor only when another page exists         | 功能/主流程 |
| TC-0473 | returns no cursor when the result fits in one page and ignores another user filter | 功能/主流程 |

#### `apps/api/src/usage/budget.test.ts`（6 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                                          | 维度                            |
| ------- | ------------------------------------------------------------------------------------------------- | ------------------------------- |
| TC-0474 | treats a zero budget as unlimited (no hard limit, no remaining cap)                               | 负向/边界、性能/容量            |
| TC-0475 | keeps normal below 80% and enters warning exactly at 80%                                          | 性能/容量                       |
| TC-0476 | switches at exactly 100% based on the hard-limit flag and never returns negative remaining tokens | 负向/边界、安全/权限、性能/容量 |
| TC-0477 | normalizes fractional and negative counter inputs and rounds ratios to six decimals               | 性能/容量                       |
| TC-0478 | builds a 429 QUOTA_EXCEEDED error with budget details and recovery actions                        | 负向/边界、性能/容量            |
| TC-0479 | carries the reserved-budget reason when no slice is available                                     | 性能/容量                       |

### M10 API 平台基础、错误与可观测性（6 条）

#### `apps/api/src/errors.test.ts`（4 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                  | 维度                      |
| ------- | ------------------------------------------------------------------------- | ------------------------- |
| TC-0480 | keeps code/message/request_id and omits optional details when undefined   | 功能/主流程               |
| TC-0481 | maps AppError to status, details and Retry-After header                   | 负向/边界                 |
| TC-0482 | does not emit Retry-After for 400/503 AppErrors without retryAfterSeconds | 负向/边界、并发/幂等/恢复 |
| TC-0483 | maps Nest HttpExceptions and hides internal details of unknown errors     | 负向/边界                 |

#### `apps/api/src/infra/migrate.integration.test.ts`（2 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                            | 维度                                    |
| ------- | ------------------------------------------------------------------- | --------------------------------------- |
| TC-0484 | applies all migrations on a fresh schema and is idempotent on rerun | 真实依赖集成、契约/格式、并发/幂等/恢复 |
| TC-0485 | rejects a mutated migration after it was already applied            | 真实依赖集成、负向/边界                 |

### M11 Worker 异步任务（46 条）

#### `apps/worker/src/account_deletion_integration.test.ts`（1 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                                | 维度                      |
| ------- | --------------------------------------------------------------------------------------- | ------------------------- |
| TC-0486 | sweeps due accounts, anonymizes data, keeps audit, cancels active and skips future jobs | 真实依赖集成、审计/可观测 |

#### `apps/worker/src/backup_archive.test.ts`（9 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                         | 维度                      |
| ------- | -------------------------------------------------------------------------------- | ------------------------- |
| TC-0487 | builds an export archive without secrets and parses it back                      | 安全/权限                 |
| TC-0488 | rejects traversal, absolute, backslash, symlink, encrypted and directory entries | 负向/边界、安全/权限      |
| TC-0489 | rejects unexpected entries, duplicate entries, bad JSON and unsupported versions | 负向/边界、并发/幂等/恢复 |
| TC-0490 | rejects prototype-pollution keys, credential fields and script payloads          | 负向/边界、安全/权限      |
| TC-0491 | locks production archive size, file count and ratio ceilings                     | 功能/主流程               |
| TC-0492 | enforces file count, per-file, total and compression ratio limits                | 负向/边界                 |
| TC-0493 | rejects invalid zip buffers and overly deep JSON structures                      | 负向/边界                 |
| TC-0494 | escapes csv cells against formula injection and quotes                           | 安全/权限                 |
| TC-0495 | exports usage events to csv with formula protection and stable columns           | 功能/主流程               |

#### `apps/worker/src/cleanup_jobs.test.ts`（3 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                      | 维度                      |
| ------- | ----------------------------------------------------------------------------- | ------------------------- |
| TC-0496 | deletes claimed objects and marks succeeded including empty keys              | 负向/边界                 |
| TC-0497 | schedules retry with backoff on failure and marks terminal after max attempts | 负向/边界、并发/幂等/恢复 |
| TC-0498 | resets stale processing rows before claiming                                  | 功能/主流程               |

#### `apps/worker/src/kb_chunker.test.ts`（4 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                            | 维度        |
| ------- | ----------------------------------------------------------------------------------- | ----------- |
| TC-0499 | returns no chunks for blank input                                                   | 功能/主流程 |
| TC-0500 | preserves Markdown heading and page metadata in auto mode                           | 功能/主流程 |
| TC-0501 | splits by custom character size with overlap and respects limits                    | 负向/边界   |
| TC-0502 | parses quoted CSV QA rows with headers and falls back to auto when no QA rows exist | 功能/主流程 |

#### `apps/worker/src/kb_embedding.test.ts`（8 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                      | 维度                   |
| ------- | ----------------------------------------------------------------------------- | ---------------------- |
| TC-0503 | returns validated vectors and maps provider usage                             | 功能/主流程            |
| TC-0504 | maps auth and model errors to EMBEDDING_MODEL_UNAVAILABLE with provider hints | 负向/边界、安全/权限   |
| TC-0505 | maps upstream failures and malformed responses to EMBEDDING_FAILED            | 负向/边界              |
| TC-0506 | preserves database error name, code, message and detail with safe truncation  | 负向/边界              |
| TC-0715 | 条数上限优先取模型配置，未配置回落 10 且不超过硬上限                          | 负向/边界、性能/容量   |
| TC-0716 | 按条数拆批，剩余不足一批时单独成批                                            | 功能/主流程、性能/容量 |
| TC-0717 | 按合计 token 提前拆批，单条超预算时独占一批                                   | 功能/主流程、性能/容量 |
| TC-0718 | 能力读取拒绝非正数与超出硬上限的值                                            | 负向/边界              |

#### `apps/worker/src/kb_embedding_index.integration.test.ts`（1 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                             | 维度         |
| ------- | ------------------------------------------------------------------------------------ | ------------ |
| TC-0507 | replaces a legacy sparsevec index with binary HNSW and reranks dense vectors exactly | 真实依赖集成 |

#### `apps/worker/src/kb_parser.test.ts`（11 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                | 维度        |
| ------- | ----------------------------------------------------------------------- | ----------- |
| TC-0508 | parses PDF pages with page ranges and strips repeated headers           | 功能/主流程 |
| TC-0509 | rejects scanned PDFs without a text layer as PARSE_EMPTY_TEXT           | 负向/边界   |
| TC-0510 | rejects corrupted PDFs as PARSE_CORRUPTED                               | 负向/边界   |
| TC-0511 | parses DOCX raw text                                                    | 功能/主流程 |
| TC-0512 | parses PPTX slide XML and notes                                         | 功能/主流程 |
| TC-0513 | parses XLSX sheets and formula result                                   | 功能/主流程 |
| TC-0514 | rejects XLSX workbooks with more than 50 sheets as PARSE_LIMIT_EXCEEDED | 负向/边界   |
| TC-0515 | cleans HTML scripts/styles and strips tags                              | 功能/主流程 |
| TC-0516 | parses CSV, Markdown and TXT with cleaning                              | 功能/主流程 |
| TC-0517 | rejects unsupported extensions and validates helpers                    | 负向/边界   |
| TC-0518 | cleanExtractedText removes repeated short headers for multi-page input  | 功能/主流程 |

#### `apps/worker/src/m4_07_scheduled_tasks.integration.test.ts`（10 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                                                                    | 维度                                               |
| ------- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| TC-0519 | claims a due task once, enqueues via outbox, collapses duplicate delivery and skips stale schedules                         | 真实依赖集成、并发/幂等/恢复                       |
| TC-0520 | recovers queued runs, sweeps idle work and cleans only terminal runs older than 90 days                                     | 真实依赖集成                                       |
| TC-0521 | runs a scheduled task end to end: real provider HTTP boundary, KB citations, conversation, artifact, notification and usage | 真实依赖集成、负向/边界                            |
| TC-0522 | retries the first retryable failure once after 30 seconds as a new retry run, then fails terminally with notification       | 真实依赖集成、负向/边界、并发/幂等/恢复            |
| TC-0523 | fails immediately on non-retryable auth errors, invalidates provider key and writes failure notification                    | 真实依赖集成、负向/边界、安全/权限、并发/幂等/恢复 |
| TC-0524 | cancels queued runs for paused tasks and fails queued runs for archived projects without calling provider                   | 真实依赖集成、负向/边界                            |
| TC-0525 | recovers stale running leases after ten minutes, expires interrupted tool calls and allows the next schedule                | 真实依赖集成                                       |
| TC-0526 | keeps one active run under concurrent scheduler claims and executes duplicate deliveries once                               | 真实依赖集成、并发/幂等/恢复                       |
| TC-0527 | executes read-only scheduled tools automatically and blocks side-effect MCP tools with audit records                        | 真实依赖集成、审计/可观测                          |
| TC-0528 | maps real HTTP provider responses, content arrays, missing usage, status errors and timeout                                 | 真实依赖集成、负向/边界、性能/容量                 |

#### `apps/worker/src/m4_08_conversation_cleanup.integration.test.ts`（2 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                                                             | 维度                      |
| ------- | ---------------------------------------------------------------------------------------------------- | ------------------------- |
| TC-0529 | auto-cleans expired non-replying conversations, cascades tool calls and keeps artifacts/usage/audits | 真实依赖集成、审计/可观测 |
| TC-0530 | purges only expired trial tool calls using each user audit retention window                          | 真实依赖集成、审计/可观测 |

#### `apps/worker/src/worker.integration.test.ts`（1 条，集成，已自动化 · CI integration-tests）

| ID      | 用例名称                                                              | 维度         |
| ------- | --------------------------------------------------------------------- | ------------ |
| TC-0531 | runs a real BullMQ job through Redis and returns the processed result | 真实依赖集成 |

### M12 Tool Runner 沙箱执行器（13 条）

#### `apps/tool-runner/src/config.test.ts`（2 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                               | 维度                 |
| ------- | ---------------------------------------------------------------------- | -------------------- |
| TC-0532 | uses conservative sandbox defaults and maps 1000 milli-CPU to one vCPU | 功能/主流程          |
| TC-0533 | rejects missing mTLS material without echoing secret values            | 负向/边界、安全/权限 |

#### `apps/tool-runner/src/oci_spec.test.ts`（2 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                          | 维度        |
| ------- | --------------------------------------------------------------------------------- | ----------- |
| TC-0534 | builds a read-only, non-root, capability-free gVisor OCI spec with no host mounts | 功能/主流程 |
| TC-0535 | runs Node 26.15 from stdin in module mode                                         | 功能/主流程 |

#### `apps/tool-runner/src/output_buffer.test.ts`（4 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                 | 维度        |
| ------- | ------------------------------------------------------------------------ | ----------- |
| TC-0536 | caps captured bytes and counts every byte                                | 功能/主流程 |
| TC-0537 | does not leave replacement characters when a multi-byte character is cut | 功能/主流程 |
| TC-0538 | breaks an exact boundary without dropping valid characters               | 负向/边界   |
| TC-0539 | drops only trailing incomplete sequences                                 | 功能/主流程 |

#### `apps/tool-runner/src/sandbox_runner.test.ts`（5 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                               | 维度                      |
| ------- | -------------------------------------------------------------------------------------- | ------------------------- |
| TC-0540 | runs one-shot code with isolation flags, truncates each stream to 32 KB, and cleans up | 功能/主流程               |
| TC-0541 | returns the interpreter exit code and records failed runs                              | 负向/边界                 |
| TC-0542 | times out, kills the child, force-cleans the container, and reports timed_out          | 功能/主流程               |
| TC-0543 | rejects excess concurrency and allows a later run after the slot is released           | 负向/边界、并发/幂等/恢复 |
| TC-0544 | fails as infrastructure error when runsc cannot start, with no bundle left behind      | 负向/边界                 |

### M13 Web 前端（170 条）

#### `apps/web/src/api/chat_stream_auth.test.ts`（2 条，前端组件/单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                              | 维度                          |
| ------- | ------------------------------------------------------------------------------------- | ----------------------------- |
| TC-0545 | refreshes once on 401 and retries with the new access token                           | 安全/权限、UI/展示            |
| TC-0546 | surfaces the original 401 envelope when refresh fails without making a second request | 负向/边界、安全/权限、UI/展示 |

#### `apps/web/src/api/sse.test.ts`（10 条，前端组件/单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                                      | 维度                               |
| ------- | --------------------------------------------------------------------------------------------- | ---------------------------------- |
| TC-0547 | parses split frames, CRLF, multiline data, comments and multiple frames per chunk             | UI/展示                            |
| TC-0548 | flushes a trailing frame without a final blank line                                           | UI/展示                            |
| TC-0549 | handles CRLF split across chunks and resets an empty event name to message                    | 负向/边界、安全/权限、UI/展示      |
| TC-0550 | delivers ordered events once and ignores duplicate sequence numbers                           | 并发/幂等/恢复、UI/展示            |
| TC-0551 | maps non-2xx responses into ChatStreamError with code and retry-after                         | 负向/边界、并发/幂等/恢复、UI/展示 |
| TC-0552 | omits Content-Type and body for body-less retry requests                                      | 并发/幂等/恢复、UI/展示            |
| TC-0553 | decodes multi-byte UTF-8 split across network chunks and ignores malformed frames             | 负向/边界、安全/权限、UI/展示      |
| TC-0554 | requires a terminal done/error event and treats premature clean EOF as a network interruption | 负向/边界、UI/展示                 |
| TC-0555 | maps mid-stream read failures and aborts without masking AbortError                           | 负向/边界、UI/展示                 |
| TC-0556 | falls back to Retry-After header or HTTP_ERROR for non-JSON errors                            | 负向/边界、UI/展示                 |

#### `apps/web/src/auth_context.test.tsx`（4 条，前端组件/单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                                      | 维度                                                |
| ------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| TC-0557 | keeps the session on logout failure and clears only after 401 session expiry                  | 负向/边界、安全/权限、UI/交互、UI/展示、审计/可观测 |
| TC-0558 | routes pending-deletion users from business pages to the dedicated pending page               | 安全/权限、UI/交互、UI/展示                         |
| TC-0559 | redirects active users away from the pending page and anonymous users to login with next      | 安全/权限、UI/交互、UI/展示、审计/可观测            |
| TC-0560 | navigates to the intentional login destination when clearing a session from a protected route | 安全/权限、UI/交互、UI/展示、审计/可观测            |

#### `apps/web/src/auth_pages.test.tsx`（6 条，前端组件/单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                                     | 维度                                     |
| ------- | -------------------------------------------------------------------------------------------- | ---------------------------------------- |
| TC-0561 | validates fields and consent, shows all three legal links, and submits password login        | 安全/权限、UI/交互、UI/展示、审计/可观测 |
| TC-0562 | routes pending-deletion users to the pending page after login                                | 安全/权限、UI/交互、UI/展示、审计/可观测 |
| TC-0563 | sends a login-purpose code and logs in with the code                                         | 安全/权限、UI/交互、UI/展示、审计/可观测 |
| TC-0564 | validates local password before calling the API and returns to login with the email in state | 安全/权限、UI/交互、UI/展示、审计/可观测 |
| TC-0565 | sends a password_reset code, keeps the reset token in memory, and confirms the new password  | 安全/权限、UI/交互、UI/展示              |
| TC-0566 | renders the AI notice document from a public link                                            | 安全/权限、UI/交互、UI/展示              |

#### `apps/web/src/auth_store_download.test.ts`（2 条，前端组件/单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                   | 维度                          |
| ------- | -------------------------------------------------------------------------- | ----------------------------- |
| TC-0567 | returns markdown text and parses the attachment filename with auth headers | 安全/权限、UI/展示            |
| TC-0568 | surfaces JSON API errors instead of returning error text as a report       | 负向/边界、安全/权限、UI/展示 |

#### `apps/web/src/components/layout/app_shell.test.tsx`（5 条，前端组件/单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                            | 维度                                     |
| ------- | ----------------------------------------------------------------------------------- | ---------------------------------------- |
| TC-0569 | renders the fixed navigation, skip link, focusable main landmark and route title    | UI/交互、UI/展示                         |
| TC-0570 | shows the unfinished todo badge on workspace navigation and caps it at 99+          | 负向/边界、UI/交互、UI/展示              |
| TC-0571 | syncs the theme preference from account settings and allows collapse/drawer toggles | UI/交互、UI/展示                         |
| TC-0572 | opens the user menu and logs out back to the login route                            | UI/交互、UI/展示、审计/可观测            |
| TC-0573 | keeps the current page and shows an error toast when logout fails                   | 负向/边界、UI/交互、UI/展示、审计/可观测 |

#### `apps/web/src/features/agents/agents_pages.test.tsx`（13 条，前端组件/单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                                      | 维度                                                     |
| ------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| TC-0574 | validates agent name inline and creates a trimmed agent before navigating to detail           | UI/交互、UI/展示                                         |
| TC-0575 | keeps the creation dialog open and shows a field error on duplicate name conflict             | 负向/边界、并发/幂等/恢复、UI/交互、UI/展示、审计/可观测 |
| TC-0576 | filters agents, clears empty search state, and confirms deletion                              | 负向/边界、UI/交互、UI/展示                              |
| TC-0577 | shows empty state and retry banner when loading fails                                         | 负向/边界、并发/幂等/恢复、UI/交互、UI/展示              |
| TC-0578 | blocks autosave on invalid history turns, prompt length and system prompt                     | 负向/边界、UI/交互、UI/展示                              |
| TC-0579 | autosaves with current version, shows backend warnings, and applies normalized values         | UI/交互、UI/展示                                         |
| TC-0580 | hides temperature for a model without temperature support and prunes it when switching models | UI/交互、UI/展示                                         |
| TC-0581 | stops autosave on version conflict and reloads the latest configuration on demand             | 负向/边界、UI/交互、UI/展示                              |
| TC-0582 | enforces at most ten knowledge bases and saves the selected bindings                          | UI/交互、UI/展示                                         |
| TC-0583 | binds a skill, tool and MCP service through the agent detail UI                               | UI/交互、UI/展示                                         |
| TC-0584 | deletes the agent after confirmation and returns to the list                                  | UI/交互、UI/展示                                         |
| TC-0585 | shows an error state for a missing agent                                                      | 负向/边界、UI/交互、UI/展示                              |
| TC-0586 | keeps edits made while a save is in flight dirty and schedules a follow-up save               | UI/交互、UI/展示                                         |

#### `apps/web/src/features/agents/agents_utils.test.ts`（10 条，前端组件/单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                             | 维度                          |
| ------- | ------------------------------------------------------------------------------------ | ----------------------------- |
| TC-0587 | validates names using Unicode code points and forbidden characters                   | 负向/边界、UI/展示            |
| TC-0588 | validates description and system prompt length limits                                | 负向/边界、UI/展示            |
| TC-0589 | parses history turns only from integer strings inside 0-50                           | UI/展示                       |
| TC-0590 | fills safe defaults for missing or malformed capabilities                            | 负向/边界、UI/展示            |
| TC-0591 | filters malformed reasoning levels and context tiers while keeping valid entries     | 负向/边界、UI/展示            |
| TC-0592 | hides reasoning levels when reasoning is unsupported and ignores non-positive limits | 负向/边界、UI/展示            |
| TC-0593 | prunes unsupported parameters and reasoning-conflicting temperature                  | 负向/边界、UI/展示            |
| TC-0594 | warns on invalid or oversized max_tokens values                                      | 负向/边界、安全/权限、UI/展示 |
| TC-0595 | builds only finite and supported parameters and deduplicates bound resources         | 并发/幂等/恢复、UI/展示       |
| TC-0596 | hydrates form drafts from persisted agents and extracts field/conflict errors        | 负向/边界、UI/展示            |

#### `apps/web/src/features/chat/attachments.test.ts`（4 条，前端组件/单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                    | 维度               |
| ------- | ----------------------------------------------------------- | ------------------ |
| TC-0597 | accepts supported text/code attachments within limits       | 负向/边界、UI/展示 |
| TC-0598 | rejects PDF and other unsupported extensions before upload  | 负向/边界、UI/展示 |
| TC-0599 | rejects files larger than 512 KB and empty files            | 负向/边界、UI/展示 |
| TC-0600 | rejects the sixth attachment when five are already selected | 负向/边界、UI/展示 |

#### `apps/web/src/features/chat/chat_composer.test.tsx`（4 条，前端组件/单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                           | 维度                                   |
| ------- | ---------------------------------------------------------------------------------- | -------------------------------------- |
| TC-0601 | offers raise-budget, disable-hard-limit and switch-model entries on QUOTA_EXCEEDED | 负向/边界、UI/交互、UI/展示、性能/容量 |
| TC-0602 | does not render quota actions for unrelated submit errors                          | 负向/边界、UI/交互、UI/展示、性能/容量 |
| TC-0603 | offers the agent selector on a new conversation and reports changes                | UI/交互、UI/展示                       |
| TC-0604 | shows a read-only agent chip inside an existing thread                             | UI/交互、UI/展示                       |

#### `apps/web/src/features/chat/citation_list.test.tsx`（5 条，前端组件/单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                             | 维度                                          |
| ------- | ------------------------------------------------------------------------------------ | --------------------------------------------- |
| TC-0605 | renders traceable citation cards and opens full chunk detail from the detail API     | 并发/幂等/恢复、UI/交互、UI/展示、审计/可观测 |
| TC-0606 | shows the snapshot and deletion notice when the original chunk was deleted           | UI/交互、UI/展示                              |
| TC-0607 | warns when the chunk changed after the answer and keeps the snapshot excerpt visible | UI/交互、UI/展示                              |
| TC-0608 | falls back to the saved snapshot when detail loading fails or is unavailable         | 负向/边界、UI/交互、UI/展示                   |
| TC-0609 | formats retrieval and rerank step payloads with real counts                          | UI/交互、UI/展示                              |

#### `apps/web/src/features/chat/tool_call_cards.test.tsx`（3 条，前端组件/单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                                    | 维度             |
| ------- | ------------------------------------------------------------------------------------------- | ---------------- |
| TC-0610 | shows tool name, source, redacted arguments and countdown, then submits approve or deny     | UI/交互、UI/展示 |
| TC-0611 | hides actions when confirmation expired locally and renders settled results without buttons | UI/交互、UI/展示 |
| TC-0612 | hides confirmation actions for historical stopped exchanges and renders canceled state      | UI/交互、UI/展示 |

#### `apps/web/src/features/knowledge/knowledge_pages.test.tsx`（13 条，前端组件/单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                             | 维度                                        |
| ------- | ------------------------------------------------------------------------------------ | ------------------------------------------- |
| TC-0613 | rejects empty name and duplicate name, and filters vision models by capability       | 负向/边界、并发/幂等/恢复、UI/交互、UI/展示 |
| TC-0614 | navigates folders and creates, edits, and deletes folders with real API calls        | UI/交互、UI/展示                            |
| TC-0615 | assigns the selected folder when creating a knowledge base                           | UI/交互、UI/展示                            |
| TC-0616 | guides to model service without embedding models and restores draft on return        | UI/交互、UI/展示                            |
| TC-0617 | rejects unsupported files immediately without calling the upload API                 | 负向/边界、UI/交互、UI/展示                 |
| TC-0618 | uploads a valid file and shows its real indexed result                               | UI/交互、UI/展示                            |
| TC-0619 | requires confirmation to change embedding model, surfaces failed reindex and retries | 负向/边界、UI/交互、UI/展示                 |
| TC-0620 | edits search configuration through the modal and keeps it after reload               | UI/交互、UI/展示                            |
| TC-0621 | disables and re-enables indexed documents from the file table                        | UI/交互、UI/展示                            |
| TC-0622 | downloads the markdown error report for a failed document and surfaces failures      | 负向/边界、UI/交互、UI/展示                 |
| TC-0623 | deletes a knowledge base after confirmation and returns to the list                  | UI/交互、UI/展示                            |
| TC-0624 | shows rerank status, blended score details and chunk provenance in search test       | UI/交互、UI/展示                            |
| TC-0625 | shows degraded rerank warning and omits rerank scores after timeout                  | UI/交互、UI/展示、性能/容量                 |

#### `apps/web/src/features/knowledge/knowledge_utils.test.ts`（3 条，前端组件/单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                     | 维度               |
| ------- | ------------------------------------------------------------ | ------------------ |
| TC-0626 | accepts supported extension with non-empty size within limit | 负向/边界、UI/展示 |
| TC-0627 | rejects unsupported extension before upload                  | 负向/边界、UI/展示 |
| TC-0628 | rejects empty and oversized files                            | 负向/边界、UI/展示 |

#### `apps/api/src/chat/context_budget.test.ts`（6 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                            | 维度                   |
| ------- | --------------------------------------------------- | ---------------------- |
| TC-0719 | 读取窗口与输出预留，缺失时窗口为 null、预留回落默认 | 负向/边界、性能/容量   |
| TC-0720 | 未声明窗口时不裁剪                                  | 功能/主流程            |
| TC-0721 | 超预算时从最旧开始丢弃并保留时间顺序                | 功能/主流程、性能/容量 |
| TC-0722 | 裁剪后不以 assistant 开头，悬空助手消息一并丢弃     | 负向/边界              |
| TC-0723 | 预算为负时全部裁剪                                  | 负向/边界              |
| TC-0724 | 安全余量计入预算                                    | 功能/主流程、性能/容量 |

#### `apps/api/src/models/model_capability_consumers.test.ts`（3 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                         | 维度                  |
| ------- | ------------------------------------------------ | --------------------- |
| TC-0725 | schema 键集合与契约 CAPABILITY_KEYS 双向一致     | 契约/一致性           |
| TC-0726 | 消费表覆盖全部能力键且每键至少一个消费点         | 契约/一致性、回归守卫 |
| TC-0727 | 每个消费点文件存在、行号未越界且该行出现对应键名 | 回归守卫、静态/引用   |

#### `apps/api/src/models/provider_adapter_nonstream.test.ts`（3 条，单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                           | 维度                   |
| ------- | ------------------------------------------------------------------ | ---------------------- |
| TC-0728 | stream=false 时发一次性补全并按文本/结束/用量产出 chunks           | 功能/主流程、适配/降级 |
| TC-0729 | 工具调用整段返回时拆成递增 index 的 tool_call_delta 并推断结束原因 | 功能/主流程、适配/降级 |
| TC-0730 | 非流式错误 payload 映射为带错误码的适配器异常                      | 负向/边界              |

#### `apps/web/src/features/models/models_dialogs.test.tsx`（10 条，前端组件/单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                                   | 维度                                          |
| ------- | ------------------------------------------------------------------------------------------ | --------------------------------------------- |
| TC-0629 | validates each step, keeps secret masked and saves a custom provider without verification  | 安全/权限、UI/交互、UI/展示、审计/可观测      |
| TC-0630 | verifies a preset provider with a real key and an optional chat model                      | UI/交互、UI/展示、审计/可观测                 |
| TC-0631 | never prefills a full key, validates temporary key, then saves with disabled pending state | UI/交互、UI/展示、审计/可观测                 |
| TC-0632 | enables a disabled provider key without requiring a new secret                             | 安全/权限、UI/交互、UI/展示、审计/可观测      |
| TC-0633 | fetches remote models with retry, fills the form and creates an embedding model            | 并发/幂等/恢复、UI/交互、UI/展示、审计/可观测 |
| TC-0634 | keeps the delete dialog open and shows server rejection when a model is in use             | 负向/边界、UI/交互、UI/展示、审计/可观测      |
| TC-0731 | reports a duplicate name under the field only, without repeating it at dialog level        | 负向/边界、UI/交互、UI/展示                   |
| TC-0732 | reports a server block without field target once at dialog level only                      | 负向/边界、UI/交互、UI/展示                   |
| TC-0733 | disables the batch token budget until a batch size is entered                              | 负向/边界、UI/交互、UI/展示                   |
| TC-0734 | keeps the model form free of inline standing hints                                         | UI/展示、UI/交互                              |

#### `apps/web/src/features/models/models_page.test.tsx`（9 条，前端组件/单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                      | 维度                                                   |
| ------- | ----------------------------------------------------------------------------- | ------------------------------------------------------ |
| TC-0635 | shows a busy loading state and disables add-provider while initial data loads | UI/交互、UI/展示                                       |
| TC-0636 | shows an actionable error state and recovers on retry                         | 负向/边界、并发/幂等/恢复、UI/交互、UI/展示            |
| TC-0637 | shows the budget card error with a retry button                               | 负向/边界、并发/幂等/恢复、UI/交互、UI/展示、性能/容量 |
| TC-0638 | explains empty model and provider states and opens the provider wizard        | 负向/边界、UI/交互、UI/展示                            |
| TC-0639 | filters models, handles no-match state and exposes disabled states            | UI/交互、UI/展示                                       |
| TC-0640 | disables the default-model select while saving and applies the updated value  | UI/交互、UI/展示                                       |
| TC-0641 | shows the 80% warning banner and opens the budget modal from the banner       | UI/交互、UI/展示、性能/容量                            |
| TC-0642 | requires a second confirmation before disabling the budget hard limit         | 负向/边界、UI/交互、UI/展示、性能/容量                 |
| TC-0643 | shows the exceeded-hard-limit banner with an alert role                       | 负向/边界、UI/交互、UI/展示                            |

#### `apps/web/src/features/resources/resources_pages.test.tsx`（7 条，前端组件/单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                                 | 维度                                        |
| ------- | ---------------------------------------------------------------------------------------- | ------------------------------------------- |
| TC-0644 | switches between skills and prompts, filters with search and opens the references dialog | UI/交互、UI/展示、审计/可观测               |
| TC-0645 | opens directly on the prompts tab from the query string                                  | UI/交互、UI/展示                            |
| TC-0646 | validates a new skill, creates it and maps duplicate name errors inline                  | 负向/边界、并发/幂等/恢复、UI/交互、UI/展示 |
| TC-0647 | validates prompt variables and previews recognized variables before creating             | UI/交互、UI/展示                            |
| TC-0648 | edits a prompt with optimistic locking, status and conflict feedback                     | 负向/边界、UI/交互、UI/展示                 |
| TC-0649 | shows the referencing agent count before deleting a skill                                | UI/交互、UI/展示                            |
| TC-0650 | supports batch enable and batch delete with referenced agent counts                      | UI/交互、UI/展示                            |

#### `apps/web/src/features/resources/resources_utils.test.ts`（10 条，前端组件/单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                                | 维度               |
| ------- | --------------------------------------------------------------------------------------- | ------------------ |
| TC-0651 | validates names, descriptions and content limits for skills and prompts                 | 负向/边界、UI/展示 |
| TC-0652 | validates prompt placeholders while allowing plain skill content                        | UI/展示            |
| TC-0653 | exposes variable stats and form error helpers                                           | 负向/边界、UI/展示 |
| TC-0654 | maps tabs by type/key and falls back safely to the first tab                            | UI/展示            |
| TC-0655 | describes skill, prompt, tool and MCP cards including missing nested data               | 负向/边界、UI/展示 |
| TC-0656 | labels tool auth states for none, API key and bearer credentials                        | 安全/权限、UI/展示 |
| TC-0657 | searches names, descriptions, tool definitions and MCP tool metadata case-insensitively | UI/展示            |
| TC-0658 | derives avatar text using Unicode code points                                           | UI/展示            |
| TC-0659 | extracts field errors with backend messages and stable fallbacks                        | 负向/边界、UI/展示 |
| TC-0660 | recognizes resource version conflicts                                                   | 负向/边界、UI/展示 |

#### `apps/web/src/features/resources/tool_mcp_actions.test.tsx`（2 条，前端组件/单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                     | 维度                        |
| ------- | ------------------------------------------------------------ | --------------------------- |
| TC-0661 | runs real connection and tool call tests from the tool modal | UI/交互、UI/展示            |
| TC-0662 | refreshes MCP tools and exposes OAuth authorization entry    | 安全/权限、UI/交互、UI/展示 |

#### `apps/web/src/features/resources/tool_mcp_resources_pages.test.tsx`（6 条，前端组件/单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                                | 维度                                   |
| ------- | --------------------------------------------------------------------------------------- | -------------------------------------- |
| TC-0663 | lists tools with real metadata, searches by endpoint and creates a custom tool          | UI/交互、UI/展示                       |
| TC-0664 | creates an OpenAPI tool from pasted YAML and validates missing schema inline            | 契约/格式、负向/边界、UI/交互、UI/展示 |
| TC-0665 | edits a tool with optimistic locking and keeps existing credentials when value is blank | 安全/权限、UI/交互、UI/展示            |
| TC-0666 | renders MCP pending state, blocks MCP batch status actions and creates an MCP service   | UI/交互、UI/展示                       |
| TC-0667 | edits an MCP service, shows pending notice and toggles cached tool availability         | UI/交互、UI/展示                       |
| TC-0668 | shows MCP validation errors from bulk status or creation without faking success         | 负向/边界、UI/交互、UI/展示            |

#### `apps/web/src/features/workspace/project_detail_page.test.tsx`（4 条，前端组件/单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                           | 维度             |
| ------- | ---------------------------------------------------------------------------------- | ---------------- |
| TC-0669 | shows real project context and routes to project chat, todo and scheduled creation | UI/交互、UI/展示 |
| TC-0670 | opens project creation entries with the project preselected                        | UI/交互、UI/展示 |
| TC-0671 | disables project actions when archived while keeping project editing available     | UI/交互、UI/展示 |
| TC-0672 | archives and restores a project with affected task counts                          | UI/交互、UI/展示 |

#### `apps/web/src/features/workspace/workspace_page.test.tsx`（4 条，前端组件/单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                                                  | 维度                             |
| ------- | --------------------------------------------------------------------------------------------------------- | -------------------------------- |
| TC-0673 | shows unified counts, switches views with the same data and opens a create modal without reminder fields  | UI/交互、UI/展示                 |
| TC-0674 | quick adds a real todo with idempotency key and refreshes summary counts                                  | 并发/幂等/恢复、UI/交互、UI/展示 |
| TC-0675 | moves a card through drag and drop and completes recurring todos through the idempotent complete endpoint | 并发/幂等/恢复、UI/交互、UI/展示 |
| TC-0676 | edits fields, toggles subtasks in the drawer, shows project counts and deletes a todo with confirmation   | UI/交互、UI/展示                 |

#### `apps/web/src/features/workspace/workspace_utils.test.ts`（6 条，前端组件/单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                               | 维度               |
| ------- | ---------------------------------------------------------------------- | ------------------ |
| TC-0677 | derives today from Asia/Shanghai across UTC day boundaries             | 安全/权限、UI/展示 |
| TC-0678 | adds days across month and year boundaries and computes day difference | 安全/权限、UI/展示 |
| TC-0679 | describes overdue, today, tomorrow, upcoming and completed due dates   | UI/展示            |
| TC-0680 | builds Monday-first month grids and shifts months across years         | 安全/权限、UI/展示 |
| TC-0681 | filters unassigned todos and counts only open items                    | UI/展示            |
| TC-0682 | maps archived project conflicts to actionable Chinese copy             | 负向/边界、UI/展示 |

#### `apps/web/src/lib/auth_config.test.ts`（8 条，前端组件/单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                            | 维度                          |
| ------- | ----------------------------------------------------------------------------------- | ----------------------------- |
| TC-0683 | normalizes emails and validates length and shape                                    | 安全/权限、UI/展示            |
| TC-0684 | enforces the 8-50 character password policy and rejects whitespace-only secrets     | 负向/边界、安全/权限、UI/展示 |
| TC-0685 | checks confirmation and six-digit verification codes                                | 安全/权限、UI/展示            |
| TC-0686 | masks the local part of an email for privacy-preserving notices                     | 安全/权限、UI/展示            |
| TC-0687 | keeps same-app relative destinations and falls back to /chat                        | 安全/权限、UI/展示            |
| TC-0688 | never redirects back to auth or password-reset pages                                | 安全/权限、UI/展示            |
| TC-0689 | builds encoded auth links and routes pending-deletion users to the status page      | 安全/权限、UI/展示            |
| TC-0690 | resolves each legal document to a local fallback when no external URL is configured | 安全/权限、UI/展示            |

#### `apps/web/src/lib/errors.test.ts`（4 条，前端组件/单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                    | 维度                                          |
| ------- | --------------------------------------------------------------------------- | --------------------------------------------- |
| TC-0691 | maps structured details and ignores malformed entries                       | 负向/边界、UI/展示                            |
| TC-0692 | returns no field issues for non-API errors or non-array details             | 负向/边界、UI/展示                            |
| TC-0693 | adds retry timing for rate limits and preserves network and server messages | 负向/边界、安全/权限、并发/幂等/恢复、UI/展示 |
| TC-0694 | uses the fallback for unknown errors and identifies API/rate-limit errors   | 负向/边界、安全/权限、UI/展示                 |

#### `apps/web/src/lib/format.test.ts`（5 条，前端组件/单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                   | 维度                          |
| ------- | -------------------------------------------------------------------------- | ----------------------------- |
| TC-0695 | formats token counts with K/M suffixes and em dash for invalid input       | 负向/边界、安全/权限、UI/展示 |
| TC-0696 | formats integers for zh-CN and degrades invalid values safely              | 负向/边界、UI/展示            |
| TC-0697 | formats percentages and invalid ratios predictably                         | 负向/边界、UI/展示            |
| TC-0698 | formats valid dates and returns an em dash for empty or invalid timestamps | 负向/边界、UI/展示            |
| TC-0699 | joins truthy class names and drops empty entries                           | 负向/边界、UI/展示            |

#### `apps/web/src/lib/idempotency.test.ts`（1 条，前端组件/单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                              | 维度                    |
| ------- | ----------------------------------------------------- | ----------------------- |
| TC-0700 | returns RFC 4122 version 4 UUIDs with distinct values | 并发/幂等/恢复、UI/展示 |

#### `apps/web/src/lib/markdown.test.ts`（4 条，前端组件/单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                   | 维度    |
| ------- | -------------------------------------------------------------------------- | ------- |
| TC-0701 | renders safe GFM markdown structures                                       | UI/展示 |
| TC-0702 | strips scripts, event handlers, iframes and javascript links               | UI/展示 |
| TC-0703 | omits remote images and shows a text placeholder instead of loading them   | UI/展示 |
| TC-0704 | hardens external links with target and rel while removing unsafe protocols | UI/展示 |

#### `apps/web/src/lib/theme.test.ts`（6 条，前端组件/单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                                         | 维度               |
| ------- | ------------------------------------------------------------------------------------------------ | ------------------ |
| TC-0705 | accepts known preferences and falls back to system for anything else                             | UI/展示            |
| TC-0706 | resolves explicit preferences independently and system via the media flag                        | UI/展示            |
| TC-0707 | applies the resolved theme and persists the normalized preference by default                     | UI/展示            |
| TC-0708 | does not overwrite stored preference when persistence is disabled and tolerates storage failures | 负向/边界、UI/展示 |
| TC-0709 | reads valid stored preferences and falls back on invalid storage values                          | 负向/边界、UI/展示 |
| TC-0710 | initializes theme, reacts to system changes only in system mode, and cleans up listener          | UI/展示            |

#### `apps/web/src/pages/pending_deletion_page.test.tsx`（2 条，前端组件/单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                             | 维度                             |
| ------- | -------------------------------------------------------------------- | -------------------------------- |
| TC-0711 | exports data during the grace period and can cancel account deletion | 并发/幂等/恢复、UI/交互、UI/展示 |
| TC-0712 | can log out from the pending page                                    | UI/交互、UI/展示、审计/可观测    |

#### `apps/web/src/pages/settings_account.test.tsx`（2 条，前端组件/单元，已自动化 · CI quality-gate）

| ID      | 用例名称                                                                                                   | 维度                          |
| ------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------- |
| TC-0713 | shows masked email and legal links, and requests a clear_business code without asking for email            | UI/交互、UI/展示              |
| TC-0714 | submits account deletion with an account_delete code, clears local state, and shows the login notice state | UI/交互、UI/展示、审计/可观测 |

### 5.14 参数化与条件实例（16 条，补齐 730 条运行用例）

| 来源文件                                                  | 实例                                                                                  | 执行条件/状态                                                 |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `apps/api/src/models/provider_adapter.test.ts`            | `deepseek adapter verifies credentials, lists models and tests chat/embedding/rerank` | `it.each`，CI quality-gate 通过                               |
| `apps/api/src/models/provider_adapter.test.ts`            | `qwen adapter verifies credentials, lists models and tests chat/embedding/rerank`     | `it.each`，CI quality-gate 通过                               |
| `apps/api/src/models/provider_adapter.test.ts`            | `maps HTTP 400 to VALIDATION_ERROR without leaking credentials`                       | `it.each`，CI quality-gate 通过                               |
| `apps/api/src/models/provider_adapter.test.ts`            | `maps HTTP 401 to PROVIDER_AUTH_FAILED without leaking credentials`                   | `it.each`，CI quality-gate 通过                               |
| `apps/api/src/models/provider_adapter.test.ts`            | `maps HTTP 403 to PROVIDER_AUTH_FAILED without leaking credentials`                   | `it.each`，CI quality-gate 通过                               |
| `apps/api/src/models/provider_adapter.test.ts`            | `maps HTTP 404 to MODEL_UNAVAILABLE without leaking credentials`                      | `it.each`，CI quality-gate 通过                               |
| `apps/api/src/models/provider_adapter.test.ts`            | `maps HTTP 408 to PROVIDER_TIMEOUT without leaking credentials`                       | `it.each`，CI quality-gate 通过                               |
| `apps/api/src/models/provider_adapter.test.ts`            | `maps HTTP 422 to VALIDATION_ERROR without leaking credentials`                       | `it.each`，CI quality-gate 通过                               |
| `apps/api/src/models/provider_adapter.test.ts`            | `maps HTTP 429 to PROVIDER_RATE_LIMITED without leaking credentials`                  | `it.each`，CI quality-gate 通过                               |
| `apps/api/src/models/provider_adapter.test.ts`            | `maps HTTP 500 to PROVIDER_UNAVAILABLE without leaking credentials`                   | `it.each`，CI quality-gate 通过                               |
| `apps/api/src/models/provider_adapter.test.ts`            | `maps HTTP 502 to PROVIDER_UNAVAILABLE without leaking credentials`                   | `it.each`，CI quality-gate 通过                               |
| `apps/api/src/models/provider_adapter.test.ts`            | `maps HTTP 503 to PROVIDER_UNAVAILABLE without leaking credentials`                   | `it.each`，CI quality-gate 通过                               |
| `apps/api/src/models/provider_adapter.test.ts`            | `maps HTTP 504 to PROVIDER_TIMEOUT without leaking credentials`                       | `it.each`，CI quality-gate 通过                               |
| `apps/api/src/tools/sandbox_security.integration.test.ts` | `enforces the 60-second timeout and returns exit 124 with timed_out`                  | `it.skipIf(!runFull)`，需真实 gVisor 节点                     |
| `apps/api/src/tools/sandbox_security.integration.test.ts` | `rejects an overlapping run with 429 SANDBOX_BUSY and accepts a later run`            | `it.skipIf(expectMaxConcurrency !== 1)`，需真实单并发沙箱节点 |
| `apps/api/src/tools/tool_runner.integration.test.ts`      | `maps a real 60-second sandbox timeout to SANDBOX_TIMEOUT`                            | `it.skipIf(TOOL_RUNNER_E2E_FULL !== "1")`，需真实 gVisor 节点 |

## 6. 真实浏览器 E2E 与视觉 / 无障碍审计

| 脚本                                             |                        检查数 | 当前 CI                | 历史证据                                                | 依赖与说明                                             |
| ------------------------------------------------ | ----------------------------: | ---------------------- | ------------------------------------------------------- | ------------------------------------------------------ |
| `scripts/agent_trial_notifications_e2e.mjs`      |                            35 | 未在当前 workflow 重跑 | `docs/archive/agent_trial_notifications_ui_report.md`   | 依赖预置 API/Web/Worker 或脚本自托管 API               |
| `scripts/artifacts_e2e.mjs`                      |                            33 | 已接入 browser-e2e     | `docs/archive/artifacts_ui_report.md`                   | 依赖预置 API/Web/Worker 或脚本自托管 API               |
| `scripts/chat_safety_e2e.mjs`                    |                            21 | 未在当前 workflow 重跑 | `docs/archive/m4_12_browser_ac_report.md`               | 依赖预置 API/Web/Worker 或脚本自托管 API               |
| `scripts/data_rights_e2e.mjs`                    |                            17 | 未在当前 workflow 重跑 | `docs/archive/settings_audit_ui_report.md`              | 依赖预置 API/Web/Worker 或脚本自托管 API               |
| `scripts/m3_04_browser_e2e.mjs`                  |                            24 | 未在当前 workflow 重跑 | `docs/archive/m3_04_knowledge_ui_report.md`             | 需真实嵌入供应商配置                                   |
| `scripts/m3_12_full_chain_e2e.mjs`               |                            51 | 未在当前 workflow 重跑 | `docs/archive/m3_12_full_chain_test_report.md`          | 需外部嵌入配置；对话/重排由本地协议服务注入            |
| `scripts/project_context_e2e.mjs`                |                            17 | 已接入 browser-e2e     | `docs/archive/m4_12_browser_ac_report.md`               | 依赖预置 API/Web/Worker 或脚本自托管 API               |
| `scripts/scheduled_tasks_e2e.mjs`                |                            32 | 未在当前 workflow 重跑 | `docs/archive/scheduled_tasks_ui_report.md`             | 依赖预置 API/Web/Worker 或脚本自托管 API               |
| `scripts/tools_mcp_browser_e2e.mjs`              |                            72 | 未在当前 workflow 重跑 | `docs/archive/m4_18_tools_mcp_browser_e2e_report.md`    | 依赖预置 API/Web/Worker 或脚本自托管 API               |
| `scripts/workspace_prototype_regression_e2e.mjs` |                            30 | 已接入 browser-e2e     | `docs/archive/workspace_prototype_regression_report.md` | 依赖预置 API/Web/Worker 或脚本自托管 API               |
| `scripts/workspace_todos_e2e.mjs`                |                            28 | 已接入 browser-e2e     | `docs/archive/m4_12_browser_ac_report.md`               | 依赖预置 API/Web/Worker 或脚本自托管 API               |
| `scripts/m5_02_visual_a11y_audit.mjs`            | 29 场景 × 5 视口 = 145 次检查 | 已接入 browser-e2e     | `docs/archive/m5_02_visual_a11y_audit_report.md`        | 视觉基线、键盘焦点、响应式溢出、axe A/AA/best-practice |

### 6.1 历史未接入 CI 脚本的边界说明

- 4 个当前 CI 脚本已在本轮 CI 中重新执行；其余 7 个脚本在对应里程碑有历史执行报告与产物，本轮未改动其目标模块生产逻辑（仅资源工具控制字符实现等价重构并已由组件/单测复验）。
- `m3_04_browser_e2e.mjs`、`m3_12_full_chain_e2e.mjs` 依赖真实外部嵌入配置，不能在公共 CI 无密钥条件下伪造通过；需要真实密钥的环境重跑。
- `agent_trial_notifications_e2e.mjs`、`scheduled_tasks_e2e.mjs` 含本机原型截图路径依赖，当前托管 CI 未提供该外部原型文件；核心流程已由集成测试与组件测试覆盖。
- 其余脚本自托管临时 API，接入 CI 需额外的端口编排与独立干净数据环境，属于后续测试基础设施增强项，不伪造为已执行。

<details><summary>展开全部 E2E 检查项名称</summary>

### `scripts/agent_trial_notifications_e2e.mjs`（35）

1. provider_created
2. chat_model_created
3. embedding_model_created
4. kb_created
5. kb_full_text_search_config
6. skill_created
7. agent_configured
8. trial_panel_visible
9. trial_answer_rendered
10. trial_citation_rendered
11. trial_usage_rendered
12. trial_duration_rendered
13. trial_real_upstream_prompt
14. trial_saved_in_session_storage
15. trial_usage_event_recorded
16. trial_creates_no_conversation
17. trial_clear_only_browser
18. trial_clear_keeps_usage_and_audit
19. trial_clear_persists_after_reload
20. trial_failure_visible
21. notifications_list_rendered
22. notification_deleted_status
23. notification_deleted_chip
24. notification_deleted_click_toast
25. notification_jump_scheduled_task
26. scheduled_task_focused_from_notification
27. notification_jump_usage
28. cleanup_settings_saved
29. cleanup_preview_one
30. cleanup_deleted_one
31. cleanup_old_conversation_removed
32. notification_target_deleted_after_cleanup
33. cleaned_notification_click_toast
34. no_unexpected_page_errors
35. no_unexpected_http_failures

### `scripts/artifacts_e2e.mjs`（33）

1. project_created
2. source_todo_created
3. empty_state_visible
4. create_artifact_normalized_name
5. preview_shows_ai_implicit_notice
6. artifact_created_in_backend
7. edit_creates_v2
8. history_lists_v2_and_v1
9. restore_creates_v3
10. version_rows_create_edit_restore
11. download_filename_normalized
12. download_contains_implicit_ai_metadata
13. detail_before_conflict_ok
14. concurrent_server_update_succeeds
15. conflict_prompt_and_reload_action
16. conflict_reload_shows_latest
17. final_edit_v5
18. preview_footer_order_matches_prototype
19. second_artifact_created
20. delete_target_created
21. list_shows_project_and_manual_source
22. tab_count_tracks_real_artifacts
23. search_filters_by_name_or_content
24. project_filter_limits_results
25. delete_removes_card
26. delete_cascade_removes_versions_and_notifications
27. delete_keeps_source_todo
28. persisted_after_reload
29. mobile_preview_footer_single_row
30. mobile_more_menu_within_viewport
31. visual_evidence_saved
32. no_unexpected_page_errors
33. no_unexpected_http_failures

### `scripts/chat_safety_e2e.mjs`（21）

1. provider_created
2. model_created
3. settings_default_model_and_filter_on
4. input_block_response_400
5. input_block_alert_visible
6. input_block_does_not_create_conversation
7. input_block_audit_only_category
8. attachment_block_response_400
9. attachment_block_audit_only_category
10. settings_copy_covers_input_attachment_output
11. filter_disable_patch_200
12. filter_disable_audited
13. filter_off_allows_send_and_calls_model
14. filter_enable_patch_200
15. filter_enable_audited
16. output_redacted_in_browser_and_storage
17. markdown_xss_and_javascript_sanitized
18. markdown_external_link_rel_safe
19. no_unexpected_console_errors
20. no_unexpected_page_errors
21. no_unexpected_http_failures

### `scripts/data_rights_e2e.mjs`（17）

1. seed_project_created
2. seed_memory_created
3. seed_retention_365
4. settings_sections_visible
5. settings_instruction_saved
6. settings_memory_added
7. export_job_ui_and_download
8. import_job_ui_and_unique_name
9. settings_reset_ui
10. clear_email_code_sent
11. clear_business_ui
12. audit_rows_visible
13. audit_filter_account_category
14. audit_csv_export_ui
15. no_unexpected_console_errors
16. no_unexpected_http_failures
17. visual_evidence_saved

### `scripts/m3_04_browser_e2e.mjs`（24）

1. ac31_vision_filter
2. ac31_create_kb_http
3. ac31_duplicate_conflict_ui
4. ac32_invalid_file_rejected_client
5. ac32_upload_file_http
6. ac32_create_document_queued
7. ac32_document_indexed_real
8. ac33_chunks_real_content
9. ac32_document_row_indexed
10. ac33_search_test_real
11. ac36_reindex_b_accepted
12. ac36_reindexing_search_disabled
13. ac36_reindex_b_success
14. ac36_reindex_c_accepted
15. ac36_reindex_failure_visible
16. ac36_restore_budget_setting
17. ac36_retry_reindex_accepted
18. ac36_retry_recovery_success
19. ac38_delete_document_http
20. ac38_document_deleted
21. ac38_delete_kb_http
22. ac38_kb_deleted
23. ac31_return_to_knowledge_path
24. ac31_no_embedding_jump_and_draft_restore

### `scripts/m3_12_full_chain_e2e.mjs`（51）

1. folder_created_ui
2. create_modal_uses_active_folder
3. kb_created_in_folder_ui
4. folder_filter_shows_kb_and_hides_empty_state
5. invalid_file_rejected_before_upload
6. valid_file_upload_http
7. document_created_pending_or_processing
8. document_indexed_with_chunks
9. chunks_contain_source_text_and_model
10. document_row_shows_indexed
11. corrupt_pdf_failed_visible_in_upload
12. corrupt_pdf_failed_with_reason
13. corrupt_pdf_row_has_report_and_retry
14. error_report_downloaded_and_readable
15. corrupt_pdf_retry_enqueued
16. corrupt_pdf_retry_failed_again_not_stuck
17. failed_document_deleted
18. rerank_disabled_without_model
19. config_full_text_limit_persisted
20. document_disabled_ui
21. disabled_document_search_zero_hits
22. document_enabled_ui
23. enabled_document_search_hits_with_source_and_score
24. rerank_enabled_with_model
25. rerank_config_persisted
26. rerank_search_uses_local_contract_and_shows_score
27. config_mixed_mode_persisted
28. config_embedding_mode_similarity_persisted
29. reindex_precondition_embedding_mode_ready
30. reindex_accepted
31. search_blocked_during_reindex
32. reindex_completed_model_b
33. reindexed_chunks_use_new_embedding_model
34. search_after_reindex_uses_new_vectors
35. main_kb_config_ready_for_citations
36. chat_stream_has_real_citation_fields
37. citation_excerpt_matches_source_chunk
38. citation_detail_api_returns_current_original
39. no_evidence_chat_discloses_without_citations
40. chat_ui_citation_card_has_required_elements
41. chat_ui_citation_detail_shows_original
42. chat_ui_no_evidence_has_no_citation_cards
43. delete_kb_ui_http
44. deleted_kb_removed_from_list
45. deleted_kb_and_document_return_404
46. delete_kb_cascades_documents_chunks_test_history
47. delete_kb_audit_recorded
48. no_browser_console_errors
49. no_browser_page_errors
50. no_unexpected_http_failures
51. no_secret_leak_in_responses

### `scripts/project_context_e2e.mjs`（17）

1. no_overflow_${name}
2. project_detail_real_context
3. project_detail_actions_enabled
4. project_todo_entry_presets_project
5. project_scheduled_entry_presets_project
6. project_chat_entry_banner
7. recent_conversations_view_all_modal
8. recent_conversations_view_all_search
9. run_history_view_chat_closes_modal
10. archived_project_actions_disabled
11. archived_project_edit_allowed
12. archived_project_chat_blocked
13. restored_project_actions_enabled
14. project_delete_unbinds_objects_and_keeps_task_paused
15. no_console_errors
16. no_page_errors
17. no_http_failures

### `scripts/scheduled_tasks_e2e.mjs`（32）

1. no_overflow_${name}
2. empty_state_honest
3. modal_escape_and_focus_return
4. create_validation_inline
5. preset_modal_has_five_presets_and_custom
6. create_preset_card
7. create_custom_card
8. edit_custom_prefill
9. edit_custom_card
10. pause_ui
11. resume_ui
12. run_history_queued_visible
13. duplicate_run_rejected_ui
14. duplicate_run_only_one_record
15. worker_success_result
16. run_history_success_ui
17. card_last_run_success
18. run_success_db_evidence
19. auto_retry_record_created
20. auto_retry_ui_visible
21. retry_terminal_failure_db
22. failed_history_ui_visible
23. manual_retry_creates_manual_and_succeeds
24. manual_retry_ui_success
25. manual_retry_db_conversation_artifact
26. archive_api_affected_two
27. archive_pause_ui
28. archive_restore_ui
29. no_console_errors
30. no_page_errors
31. no_unexpected_http_failures
32. screenshots_captured

### `scripts/tools_mcp_browser_e2e.mjs`（72）

1. provider_created
2. model_created
3. custom_tool_created_via_ui
4. custom_tool_persisted_with_two_definitions
5. custom_tool_connection_test_ui
6. custom_tool_real_call_ui
7. openapi_tool_created_via_ui
8. openapi_tool_has_two_operations
9. openapi_edit_shows_import_summary
10. mcp_api_key_created_via_ui
11. mcp_api_key_persisted_pending
12. mcp_api_key_connect_test_ui
13. mcp_refresh_tools_ui
14. mcp_tool_enabled_and_saved
15. mcp_connected_card_visible
16. mcp_api_key_never_rendered
17. mcp_oauth_created_via_ui
18. mcp_oauth_persisted_pending
19. mcp_oauth_authorize_redirect_has_pkce_and_state
20. mcp_oauth_token_exchange_pkce_real
21. mcp_oauth_browser_callback_connected
22. mcp_oauth_bearer_used_against_mcp_server
23. mcp_oauth_state_consumed
24. mcp_oauth_authorized_visible_in_ui
25. tool_definition_limit_rejected_and_shown_in_ui
26. over_limit_resource_not_created
27. tool_breaker_blocks_debug_call_ui
28. tool_breaker_audited_blocked_without_secret
29. tool_breaker_recovery_test_ok
30. agent_created
31. agent_bound_model_and_tool
32. chat_agent_selector_visible_and_selected
33. chat_readonly_tool_auto_executed_in_browser
34. conversation_records_agent_snapshot
35. thread_agent_chip_visible
36. confirm_card_pending_in_browser_with_ttl
37. chat_pending_renders_single_exchange
38. confirm_deny_blocks_write_and_persists_audit
39. confirm_deny_restored_after_reload
40. confirm_approve_executes_once_and_persists
41. approved_write_request_body_real
42. confirm_approve_restored_after_reload
43. user_b_browser_resources_list_isolated
44. cross_user_attempts_logged_expected_404_only
45. cross_user_resource_and_agent_ids_all_404
46. cross_user_attempts_did_not_change_owner_data
47. sandbox_tool_created_via_ui
48. sandbox_tool_real_test_call_from_editor
49. agent_bindings_ui_persist_tool_and_mcp
50. trial_readonly_tool_sse_summary
51. trial_readonly_row_isolated_from_conversation
52. trial_confirmation_card_pending
53. trial_deny_executes_nothing_and_is_persisted
54. trial_approve_executes_once_and_confirm_is_idempotent
55. trial_stop_cancels_pending_tool_without_execution
56. trial_disconnect_cancels_and_reload_has_no_half_render
57. trial_confirmation_timeout_recovery_ui
58. trial_mcp_confirmation_card_visible
59. trial_mcp_call_executes_once_and_returns_result
60. trial_failure_readable_with_retry_action
61. trial_retry_recovers_and_adds_exchange
62. no_pending_or_orphan_running_tool_calls_after_trial
63. scheduled_read_task_created
64. scheduled_write_task_created
65. scheduled_readonly_tool_executes_without_confirmation
66. scheduled_read_conversation_shows_tool_result
67. scheduled_side_effect_blocked_without_execution
68. scheduled_blocked_conversation_shows_readable_error
69. api_restart_recovers_persisted_conversation_and_blocked_tool
70. no_page_errors
71. no_dialogs
72. no_unexpected_console_errors

### `scripts/workspace_prototype_regression_e2e.mjs`（30）

1. archive_api_rejects_create
2. archive_api_rejects_move
3. initial_summary_open_count
4. initial_sidebar_tab_summary_counts
5. no_reminder_list_view
6. no_reminder_drawer
7. project_cards_open_counts
8. archive_card_only_readonly_entry
9. archive_project_filter_readonly
10. create_modal_excludes_archived_project
11. no_reminder_create_modal
12. edit_modal_archived_option_is_current_only
13. no_reminder_edit_modal
14. no_reminder_board_view
15. board_footer_button_right_aligned
16. drag_updates_column_and_open_breakdown
17. complete_menu_decrements_open_counts
18. no_reminder_calendar_view
19. mobile_move_menu_updates_status
20. mobile_calendar_swipe_hint_visible
21. artifacts_live_empty_state_and_entry
22. scheduled_live_empty_state_and_entry
23. notifications_live_page
24. recent_conversations_view_all_modal
25. project_open_counts_after_completion
26. api_final_statuses_match_ui
27. api_project_counts_match_ui
28. no_console_errors
29. no_page_errors
30. no_http_failures

### `scripts/workspace_todos_e2e.mjs`（28）

1. initial_open_summary
2. initial_today_focus
3. tab_badge_unified
4. quick_add_default_today
5. quick_add_updates_summary
6. board_drag_moves_status
7. recurring_spawns_next_on_board
8. recurring_keeps_open_count
9. drawer_initial_subtask_progress
10. calendar_contains_today_task
11. calendar_create_preset_date
12. create_modal_no_reminder_field
13. create_modal_project_options
14. edit_modal_no_reminder_field
15. project_open_count_sync
16. archived_project_visible
17. project_card_filters_todos
18. api_subtask_persisted
19. api_recurring_persisted
20. api_edit_persisted
21. api_deleted_absent
22. api_project_counts
23. no_console_errors
24. no_page_errors
25. no_http_failures
26. no_console_errors
27. no_page_errors
28. no_http_failures

</details>

## 7. 人工 / 外部环境门禁（不可自动化伪造）

| 门禁                                                             | 关联 AC / 依据                                       | 当前状态   | 证据或阻塞                                             |
| ---------------------------------------------------------------- | ---------------------------------------------------- | ---------- | ------------------------------------------------------ |
| 预发 PostgreSQL PITR + 对象存储恢复实测（RTO/RPO）               | AC-52；`docs/release_rollback_runbook.md`            | blocked    | 无预发托管 PITR 与对象存储环境；本地演练不等于预发证据 |
| D14 全量黄金集双人复核与人工盲评                                 | `docs/archive/m5_03_golden_dataset_readiness.json`   | blocked    | 需人工复核 15 项缺口；不得以自动评测替代               |
| Docker buildx 原生镜像构建验证                                   | `docs/archive/m5_04_release_gate_precheck_report.md` | blocked    | 当前主机无 Docker，需在具备 buildx 的环境执行          |
| 外部渗透测试、法务协议、生成式 AI 合规、运营上线检查单与回滚收尾 | AC-54；安全/上线门禁                                 | 外部阻塞   | P2-22-03 及 T38 合规/运营事项；不在代码测试范围伪造    |
| ECS 沙箱节点容量/PIDs 语义、SSH 运维路径与 root 密码轮换         | P2-22-01/02                                          | 人工运维项 | 需自有 ECS 侧操作与轮换确认                            |
| 真实第三方 OAuth / 公网 Tavily 联调                              | P2-22-03                                             | 外部阻塞   | 需第三方账号与网络条件，本地不伪造 OAuth 成功          |

## 8. 已知问题与处理

| 项目                                                 | 类型         | 处理                                                                                                                                        | 结果                                                                                               |
| ---------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| 测试用例直接覆盖缺口                                 | 测试质量     | 新增 14 文件 / 90 条边界、安全、契约、前端纯逻辑用例                                                                                        | 本地定向 90/90 通过；远程 CI 全量通过                                                              |
| API/Web/Worker oxlint 8 条 warning                   | 代码质量     | 移除未使用导入/类型/变量；控制字符正则改为 code point 扫描；worker 主机前缀正则改为 `startsWith`（均保持原语义；提交 `693e1a4`、`83d640e`） | 六包/应用 lint 均为 0 warning / 0 error；最终 CI run `51698940357` 通过                            |
| M5-02 键盘发送用例偶发超时 / 认证子路由预期 401 噪声 | 测试稳定性   | 发送前等待发送按钮可用（模型元数据就绪）；增加超时诊断信息；登录子路由预期 401 采集过滤补齐（提交 `6b61176`、`83d640e`）                    | 最终 CI run `51698940357`：29 场景 / 145 视口 / axe 0 serious / console_errors 0 / http_failures 0 |
| 24 个 axe moderate                                   | 无障碍治理项 | 已在 M5-02 报告登记为不阻断项；本轮未伪造为已修复，需在具备浏览器环境时补详情并按严重度治理                                                 | 保持登记                                                                                           |
| 预发 PITR / D14 / buildx / 外部合规                  | 外部门禁     | 无环境与授权条件，保持 blocked，不用 mock 或假通过替代                                                                                      | 保持 blocked                                                                                       |

## 9. 执行报告

本轮实际执行命令、定向测试明细、远程 CI run 链接与结果见 `docs/archive/full_test_execution_report.md`（最终 CI run `51698940357`，提交 `83d640e`，三 job 全绿）。
