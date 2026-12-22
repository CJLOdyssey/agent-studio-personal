# M3-06 知识库流程与越权测试报告

> 执行日期：2026-12-22（Asia/Shanghai）
> 任务：E03 M3-06 知识库流程与越权测试（依赖 M3-01～M3-04）
> 规范依据：E03 M3-06、D09、D12、D21、AC-04/AC-31/AC-32/AC-33/AC-36/AC-38 与 `docs/test_quality_spec.md`

## 1. 结论

M3-06 已完成：新增真实依赖集成测试 `apps/api/src/kb/m3_06_authorization_flow.integration.test.ts`（3 个用例），在本机真实 PostgreSQL 19 + pgvector、Redis 8.12、MinIO、Vault 2.2.2、API 与 Worker 构建产物（`kb_ingest.js`/`kb_reindex.js`）上验证：

1. **未登录访问矩阵**：知识库、文档、分块、文件共 21 个路由探测全部返回 `401 UNAUTHENTICATED`，资源快照前后一致、无副作用。
2. **跨用户非泄露 404 矩阵**：用户 B 访问用户 A 的 18 个资源端点（知识库、文档、分块、文件下载）均返回 `404 NOT_FOUND`；逐条与随机不存在 UUID 的响应比较，`status/code/message` 完全一致并校验中文错误消息；`GET /v1/knowledge-bases` 仅返回 B 的资源；直接以 `agentstudio_app` 用户 B 上下文执行 RLS 查询，A 的知识库/文档/分块均为 0 行；攻击前后资源快照完全一致；A 原文件下载仍为 302 且分段内容未变。
3. **创建→上传→失败重试→重建→删除 E2E**：覆盖空名 400、创建 201、重名 409；上传真实 Markdown 文档进入 `pending` 并写 outbox；注入嵌入持续 503 后真实 BullMQ/Worker 首次失败 `EMBEDDING_FAILED` 并调度重试，经真实 Worker `processJob` 推进 attempt 2/3 至终态 `failed`（代次 1、chunk/staging 为 0、progress 中间值），错误说明附件内容完整且原对象字节不变；恢复嵌入后手动重试 202（代次 2）、并发重试 409、新任务与 outbox 创建，`sweep` 后 Worker 成功处理至 `indexed`（chunk_count/char_count>0、模型 A dim4 向量/全文索引、重试与成功审计、成功用量 token>0）；切换全文模式搜索命中「退款申请」；更换模型触发重建 202（`reindexing`、模型 B dim8、阻断搜索 409 且无嵌入调用），`reindexRunner.processJob` 成功后恢复 `ready`、全部分段切到模型 B dim8、旧模型分段 0、代次 3、重建审计完整；切换 embedding 模式搜索命中并产生查询用量；上传第二个待删文档后删除知识库 204，级联清除 KB/文档/暂存/分段/测试历史/pending outbox，活跃任务取消并记录 `CANCELED`，2 个文件 `deleted` 且 `cleanup_jobs` 成功，对象存储字节不存在，删除与任务取消审计元数据正确，再访问全部 404。

测试结果 **3/3 通过（约 10.5s 测试执行，总耗时 35.14s）**；产品缺陷 0，未修改 `apps/`、`packages/` 生产源码。本轮无 UI 改动，不涉及 V-01 截图门禁；总体验收仍为 0/58，未提前宣称任一完整 AC 关闭。

## 2. 测试资产与可复现性

| 资产         | 位置                                                                                                                           | 说明                                                                                                                                                                                       |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 集成测试     | `apps/api/src/kb/m3_06_authorization_flow.integration.test.ts`                                                                 | 3 个真实依赖集成用例：未登录路由矩阵、跨用户非泄露 404 与 RLS 矩阵、完整生命周期 E2E                                                                                                       |
| 复用 fixture | `apps/api/src/kb/fixtures/pipeline/return_policy.md`、`corrupt.pdf`                                                            | 复用 M3-05 已入库可复现真实 fixture，不新增二进制资产                                                                                                                                      |
| 运行入口     | `package.json` `test:integration:m3`、`.github/workflows/ci.yml`                                                               | `test:integration:m3` 在 M3-05 与 M3-09 之间加入本测试；CI 新增独立 M3-06 集成 step                                                                                                        |
| 测试驱动边界 | 真实 API `inject`、真实 PG/Redis/MinIO/Vault、Worker `kb_ingest`/`kb_reindex`、本地真实 HTTP `/embeddings` OpenAI 兼容契约服务 | 仅通过公开 `EmbeddingTransport` 注入网络出口；首次失败由真实 outbox+BullMQ Worker 触发，attempt 2/3 与重建由真实 worker `processJob` 直接驱动以确定性控制退避与状态，不绕过服务/持久化路径 |

运行前停止本地常驻 KB Worker 以避免争抢共享队列，测试结束恢复；集成测试使用状态轮询而非固定等待，并在退出时清理测试用户、文件、outbox、审计、对象存储对象与 Redis 限流 key。

## 3. 验收覆盖与 AC 证据

| AC / 验收点                          | 测试场景                                                                                                                                                                       | 关键断言与结果                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-04 未登录 401                     | 未携带 `Authorization` 探测 21 个 KB/文档/分块/文件路由（创建/列表/详情/删除/重建/search-config/search-test/documents/retry/error-report/chunks/PATCH/DELETE/upload/download） | 全部返回 `401 UNAUTHENTICATED`；资源快照前后完全一致                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| AC-04 跨用户不泄露 404               | 用户 B 以用户 A 的真实 ID 与随机不存在 UUID 成对访问 18 个端点                                                                                                                 | 18 个端点均 `404 NOT_FOUND`，真实 ID 与随机 UUID 的 `status/code/message` 三元组逐一完全相同；错误消息分别为「知识库不存在或无权访问」「文档不存在或无权访问」「分块不存在或无权访问」「文件不存在或无权访问」                                                                                                                                                                                                                                                                                                                                                                         |
| AC-04 列表、RLS 与无副作用           | B 查询列表/按 A 名称搜索；直接以 `agentstudio_app` 用户 B 上下文查询 A 的 KB/doc/chunk；攻击前后资源快照对比                                                                   | 列表仅含 B 自己的 KB，按 A 名称搜索为空，B 自有 KB/search-config 正常 200；RLS 直查 A 的 KB/文档/分块均 0 行；快照一致（KB 行、文档、分段、文件、测试历史、任务、outbox、审计计数、对象哈希、嵌入调用次数）；A 原文件下载仍 302、分段正文未变                                                                                                                                                                                                                                                                                                                                          |
| AC-31 创建知识库（API 子句）         | 空名创建、合法创建、重名创建、列表隔离                                                                                                                                         | 空名 400 `VALIDATION_ERROR`；创建 201；重名 409 `CONFLICT`；列表隔离见上                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| AC-32 上传与异步解析（API/数据层）   | 上传真实 `return_policy.md` 创建文档，通过真实 outbox/队列处理                                                                                                                 | 创建响应 `pending`、generation 1、chunk/char/进度 0；outbox `pending`；恢复嵌入并 `sweep` 后真实 Worker 处理至 `indexed`、progress 100、chunk_count>0、char_count>0，分段 seq 连续且向量/全文非空；非法文件与解析失败子句由 M3-01/M3-02/M3-05 证据覆盖，前端轮询/展示由 M3-04 证据覆盖                                                                                                                                                                                                                                                                                                 |
| AC-33 失败说明与重试（API/数据层）   | 注入嵌入持续 503，首次真实 Worker 失败后推进 attempt 2/3 至耗尽，检查错误说明、原文件哈希与手动重试恢复                                                                        | job `failed` attempt 3 `EMBEDDING_FAILED` 且 `finished_at` 非空；文档 `failed`、generation 1、chunk/staging 为 0、progress 5 且 0<progress<100；错误说明 200 Markdown 含「文档解析失败说明」「refund_policy.md」「EMBEDDING_FAILED」「文档代次：1」「处理尝试次数：3」「原始文件未被修改」及「嵌入服务暂时不可用」；失败审计 attempt 3；对象存储字节哈希与上传内容一致；`POST retry` 202 清空错误并升代次 2、并发重试 409、新 job queued attempt 0、新 outbox pending；重试后真实 Worker indexed、`kb.document.retry` 审计 1 条与成功审计、1 条 `kb_ingest_embedding` 成功用量 token>0 |
| AC-36 更换嵌入模型重建（API/数据层） | 全文模式搜索命中后调用 reindex 切模型 B(dim8)，检查阻断、Worker 重建与恢复后用 embedding 模式搜索                                                                              | reindex 202：KB `reindexing`、模型 B、`reindex_from_model_id` 模型 A、返回 job id；期间 `search-test` 409 `KB_REINDEXING` 且无嵌入调用；`reindexRunner.processJob` 成功 result `embedding_dim=8`/`documents_reindexed=1`；KB `ready` 并清空 from/job，文档 generation 3，全部分段模型 B dim8、模型 A 分段 0，`kb.reindex` 成功审计与 `kb.document.reindexed` 审计；切换 embedding 模式 similarity 0 后查询命中，模型 B 查询用量 +1，测试历史 ≥2；重建失败重试/耗尽由 M3-05 证据覆盖                                                                                                    |
| AC-38 删除知识库（数据层子句）       | 上传第二个待删文档后删除 KB，再访问资源并核对级联、任务取消、对象清理与审计                                                                                                    | DELETE 204；KB/search-config/文档/分段/文件下载及再次 DELETE 全部 404；KB/docs/staging/chunks/test_history 计数 0、pending outbox 0、活跃任务 0；2 个文件 `status=deleted` 且 `cleanup_jobs` succeeded=2；待删文档任务 `canceled`/`CANCELED`/`finished_at` 非空；2 个对象存储字节均不存在；`kb.delete` 审计 metadata `document_count=2`/`canceled_job_count=1`；`kb.jobs.canceled` 审计 metadata count 1、job_types `['kb_ingest']` 且含 pending job id；智能体/项目引用移除子句仍属 M4（见遗留项）                                                                                    |

## 4. 执行记录与环境说明

- 环境：本地真实 PostgreSQL 19 + pgvector、Redis 8.12、MinIO、Vault 2.2.2；Node v24.24.0；API 与 Worker 使用当前仓库构建产物。
- 命令：`RUN_INTEGRATION=1 node --env-file=.env.test ./node_modules/vitest/vitest.mjs run apps/api/src/kb/m3_06_authorization_flow.integration.test.ts`
- 结果：**Test Files 1 passed，Tests 3 passed（tests 约 10.53s，Duration 35.14s）**。
- 提交与远程 CI：实现/报告提交 `4ab95d7` 已推送 `develop`；远程 CI run `51014533857`（https://github.com/CJLOdyssey/agent-studio-personal/actions/runs/51014533857）`quality-gate` 51s + `integration-tests` 3m10s 双 job success，CI 日志 M3-06 独立 step 实跑 `Test Files 1 passed / Tests 3 passed`（4.86s）。
- 嵌入边界：未使用真实第三方嵌入 Key；启动本地真实 HTTP `/embeddings` OpenAI 兼容契约服务并通过公开 `EmbeddingTransport` 注入，真实执行 API/Worker/Vault/预算/DB/队列/审计/对象存储路径，无服务层 mock 或伪造成功，已披露未做公网实调。
- 本轮无生产源码/前端改动，无 UI 变更，不新增 V-01 视觉基线。

## 5. 缺陷清单

### 5.1 产品缺陷

本轮测试未发现生产代码缺陷，未修改 `apps/`、`packages/` 生产源码；新增内容仅为集成测试、测试脚本入口、CI step 与报告/账本。

### 5.2 测试资产缺陷与修正

1. 快照 SQL 假设 `knowledge_bases` 表有 `document_count`/`chunk_count` 实际列；实际由 `KB_COLUMNS` 子查询派生 → 改为聚合子查询。
2. 快照 SQL 假设 `files` 表有 `updated_at`；实际无该列 → 改用 `created_at`。
3. 嵌入失败重试调度后文档 progress 为 5（派生自最新 job progress）而非 ≥20 → 断言调整为 `progress > 0 && progress < 100`。
4. 删除级联查询 `payload->>'kb_id' = $1` 因同一参数用于 UUID 比较导致 `text = uuid` 推断错误 → 改为 `$1::text`。

### 5.3 残余风险、未覆盖项与既有缺口

1. 真实第三方嵌入公网实调仍受本地凭据限制；本轮用本地真实 HTTP 契约服务注入传输验证完整链路并披露，真实供应商限流/维度行为留预发或真实 Key 冒烟。
2. 未实现路由 `PATCH /v1/knowledge-bases/{id}`、`GET /v1/knowledge-bases/{id}/test-history`、文件夹/批量/模板 CSV/备份导入不在现有 21 路由矩阵内，未做越权探测；`POST /v1/knowledge-bases/{id}/documents` 以请求体 `file_id` 引用他人文件时按既有通用输入校验语义拒绝，未作为 404 对象端点纳入矩阵（不泄露文件存在性）。
3. AC-31 文件夹子句（M3-04 已登记 V-M3-04-03）、AC-33 错误说明下载 UI、AC-38 智能体/项目引用移除（待 M4 建表，M3-10 跟踪）仍未关闭；不提前关闭任何完整 AC。
4. 测试为确定性推进嵌入重试 attempt 2/3 与重建任务，直接调用真实 Worker `processJob`；attempt 1 首次失败和重试恢复均由真实 outbox/BullMQ `sweep` 驱动，生产代码路径未替换。

## 6. 下一任务

M3-06 完成后，M3 剩余 M3-10（依赖 M3-03/M3-07 已 done，但验收含 M4 `agents`/`projects` 引用移除，仍为 `todo` 待下轮评估实现边界）、M3-11（依赖 M3-07～M3-10）、M3-12（依赖 M3-04、M3-07～M3-10）均未满足全部依赖，当前暂无 ready 任务；下一轮需评估 M3-10 的数据级联/取消任务部分与 M4 引用解绑边界，或按阻塞清单请求人类确认 AC 缺口处置。
