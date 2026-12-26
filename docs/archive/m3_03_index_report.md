# M3-03 分块、嵌入、全文/向量索引与重建验收报告

> 执行日期：2026-12-22（Asia/Shanghai）
> 任务：E03 M3-03 分块、嵌入、全文/向量索引与重建（依赖 M3-02、M2-01）
> 规范依据：D09 §3.2/§4、D12、D07、D20、AC-31/AC-32/AC-36/AC-38（数据层）

## 1. 结论

M3-03 已完成并通过定向验收：文档解析后真实分块并写入 `kb_chunks`，调用嵌入模型生成向量、全文 `search_tsv` 与 pgvector HNSW 索引，`chunk_count > 0` 且与可查询分段一致；嵌入批次瞬时失败自动重试、持续失败进入可重试队列并记录错误码，用量按 `kb_ingest_embedding` / `kb_query_embedding` 记账并纳入月预算硬限制；支持手工插入/修改/删除分块并重算向量，修改失败保持旧内容；更换嵌入模型进入 `reindexing`，期间搜索返回 `409 KB_REINDEXING`，重建完成后全部向量切换至新模型并创建对应维度索引；删除知识库级联清理文档/暂存/分段/测试历史/outbox，取消活跃索引与重建任务、登记对象清理任务并写审计。既有 M3-01、M3-02、迁移与账号注销回归通过。AC-31/32/36/38 仅关闭数据层语义，知识库 UI、完整检索配置/重排/引用与 UI 验收分别留 M3-04、M3-07～M3-12，总体验收保持 0/58。

## 2. 实现摘要

| 模块 | 文件 | 关键实现 |
|---|---|---|
| 迁移 | `apps/api/migrations/0011_kb_chunks_indexing.sql` | 新增 `kb_chunks`（doc/kb/user/model 外键、`generation`、`seq`、`content`、`embedding_dim`、`embedding vector`、`search_tsv tsvector`、`metadata`、`enabled`、唯一 `(doc_id, generation, seq)`、维度 CHECK `kb_chunks_embedding_vector_dim_check`）与 `kb_test_history`（搜索模式/配置/结果/耗时）；全文 GIN、按知识库/模型/维度索引、活跃 `kb_reindex` 唯一部分索引；RLS 使用 `nullif(current_setting('app.user_id', true), '')::uuid` 并授予 `agentstudio_app` 最小权限 |
| 平台 | `packages/platform/src/{text.ts,kb_search.ts,embedding_client.ts,embedding_index.ts,embedding_index.ts,outbound_url.ts,provider_credential_cipher.ts,config.ts,index.ts}` | 抽出 CJK/非 CJK token 估算与全文分词：CJK 重叠二元组 + 同位置单字、英文/数字小写整词、`to_tsquery('simple', phrase/AND)`；OpenAI 兼容 `/embeddings` 客户端经 `safeHttpRequest`（`maxBytes`、超时、SSRF/重定向防护），校验数量/维度/有限值/全零/重复索引，解析 `prompt_tokens` 与 `Retry-After`；按维度选择 `vector(n)` / `halfvec(n)` / `sparsevec(n)` HNSW 表达式与索引名；配置默认 `KB_EMBED_BATCH_SIZE=32`、`KB_EMBED_TIMEOUT_MS=60000` |
| 契约 | `packages/contracts/src/kb.ts` | 新增 `KB_REINDEX_QUEUE_NAME='agentstudio-kb-reindex'` 与 `kbReindexQueueJobId`，保持既有错误码目录与重试分类 |
| Worker 分块/嵌入 | `apps/worker/src/{kb_chunker.ts,kb_embedding.ts,kb_reindex.ts,kb_ingest.ts,kb_worker.ts,account_deletion.ts}` | `chunkDocument` 支持 `auto`（约 800 token、重叠 120 token，保留 Markdown 标题/页码元数据，超长块按句/表格行切分）、`custom`（200–16000 字符、重叠 ≤500 且 ≤块长一半）、`qa`（CSV 引号/换行解析，输出 `row/qa_question/source` 元数据，非 QA 回退自动模式），单块硬上限 16000 字符；嵌入按批（默认 32）调用，批次瞬时失败按 `[250,750]ms` 重试 2 次，用量按实际 token 或估算写入 `usage_events` 并累加月预算计数；`kb_ingest` 在解析成功后完成分块+嵌入+`chunk_count` 更新，失败按 `EMBEDDING_MODEL_UNAVAILABLE`（鉴权/模型不存在）/`EMBEDDING_FAILED` 分类重试或终态失败；`createKbReindexRunner` 逐文档生成新代次分块并嵌入新模型，成功后切换文档 generation 与知识库状态；注册 `kb_reindex` 队列 Worker 与 stale 扫描；账号注销清理纳入 `kb_chunks` 等表 |
| API 嵌入与索引 | `apps/api/src/kb/kb_embedding.ts`、`knowledge_bases_service.ts`、`knowledge_bases_controller.ts`、`main.ts` | `KbEmbeddingService` 读取模型/供应商连接（Vault Transit 解密 API Key）、检查月预算硬限制（`QUOTA_EXCEEDED` 语义与预算对账）、调用平台 `requestEmbeddings`、批次失败重试、401/403 标记 provider invalid、错误映射（`PROVIDER_AUTH_FAILED`/`MODEL_UNAVAILABLE`/`EMBEDDING_FAILED`）、写入用量与月计数；服务新增：`listDocumentChunks`（仅 owner、仅当前 generation、seq 游标分页）、`insertChunk`/`updateChunk`/`deleteChunk`（内容 1–16000、锁定文档/知识库校验 generation 与模型一致、`reindexing` 返回 409、同步嵌入、失败保持旧内容、`metadata.manual=true`、重排 seq 与 `chunk_count`、审计 `kb.chunk.*`）、`searchTest`（vector/full_text/mixed，混合检索 RRF k=60、默认权重 0.5 归一化，写 `kb_test_history`，查询嵌入记 `kb_query_embedding`，`reindexing` 返回 409）、`reindexKnowledgeBase`（无文档即时切换模型返回 200；有文档需 `confirm=true`、同模型 400、活跃重建 409、创建 queued `kb_reindex` 任务并置 `reindexing` 返回 202）、`deleteKnowledgeBase`（事务锁知识库、生成文件 `cleanup_jobs`、取消活跃 ingest/reindex、清 pending outbox、级联删除文档/暂存/分段/测试历史、提交后尽力删对象并更新清理任务、审计 `kb.delete`/`kb.jobs.canceled`）；路由 `DELETE /v1/knowledge-bases/:id`、`POST /v1/knowledge-bases/:id/reindex`、`POST /v1/knowledge-bases/:id/search-test`、`GET/POST /v1/documents/:id/chunks`、`PATCH/DELETE /v1/chunks/:id` |
| 测试与 CI | `apps/api/src/kb/m3_03_embedding_index.integration.test.ts`、`m3_02_parse_worker.integration.test.ts`、`packages/platform/src/{embedding_client,kb_search}.test.ts`、`apps/worker/src/{kb_chunker,kb_embedding}.test.ts`、`apps/api/src/infra/migrate.integration.test.ts`、`package.json`、`.github/workflows/ci.yml` | M3-03 集成测试使用本地真实 HTTP OpenAI 兼容 `/embeddings` 测试服务，并通过注入 `EmbeddingTransport` 仅替换网络出口，仍走真实 `requestEmbeddings`、Vault 解密、API/Worker、PostgreSQL 索引/RLS/预算/任务链路；新增 4 个定向单测文件；`test:integration:m3` 与 CI 顺序追加 M3-03 独立 step；迁移集成测试在隔离 schema 的 `search_path` 中加入 `public` 以解析数据库既有 `vector` 扩展类型（对象仍创建于隔离 schema）；M3-02 测试补充嵌入 stub 以适配新分块链路 |

### 2.1 关键实现决策留痕

1. **HNSW 索引表达式按嵌入维度动态选择**：pgvector HNSW 的 `vector` / `halfvec` / `sparsevec` 运算类支持维度上限不同。实现按 `embedding_dim` 选择 `embedding::vector(n)`（≤2000）、`embedding::halfvec(n)`（≤4000）、`embedding::sparsevec(n)`（>4000）与对应 cosine 运算类，索引名包含维度并带唯一约束防止重复创建；重建切换模型时先构建新维度索引，完成后清理旧模型分块与旧索引。相比固定 `vector(4096)` 会把所有知识库绑定到单一维度并拒绝其他嵌入模型，不采用。
2. **检索表达式不依赖额外全文扩展**：未引入 `zhparser`/`pg_jieba` 等外部扩展，采用应用层生成 CJK 重叠二元组 + 单字词位与 `to_tsquery('simple', ...)` 短语/AND 查询，降低部署依赖并保证中文子串与词组可检索；局限是全文检索为词位匹配而非语义分词，M3-07 将在同一索引上补充检索配置与停用文档过滤。
3. **嵌入用量与预算统一记账**：所有嵌入调用统一经 `KbEmbeddingService`（API）或 `apps/worker/src/kb_embedding.ts`（Worker），成功后才写 `usage_events` 与 `usage_monthly_budget_counters`；失败批次不记成功用量，查询嵌入来源 `kb_query_embedding`、入库/重建/手工编辑来源 `kb_ingest_embedding`；预算硬限制在调用前检查，避免超额调用。
4. **重建采用代次隔离与知识库锁**：有文档的知识库重建创建独立 `kb_reindex` 异步任务，先置 `reindexing` 阻断搜索与手工分块，Worker 以新 generation 重建分块，成功后再切换文档当前代次；无文档时无需重建，即时更新 `embedding_model_id` 返回 200。相比同步重建会长时间占用请求并难以恢复，不采用。
5. **测试用本地 OpenAI 兼容服务而非 mock 服务层**：M3-03 集成测试真实启动本地 HTTP `/embeddings` 服务，只通过公开的 `EmbeddingTransport` 注入网络转发，验证真实鉴权头、请求体、Vault 解密、维度校验、重试/失败分类、用量与索引查询；生产路径不使用该注入。真实第三方嵌入供应商本轮未实调，作为残余风险记录。
6. **迁移隔离测试的扩展可见性**：`0001_init.sql` 的 `CREATE EXTENSION IF NOT EXISTS vector` 在数据库已存在 `public.vector` 时不会在当前隔离 schema 重建类型，导致 0011 的 `vector` 列在仅 `search_path=<schema>` 的迁移集成测试中不可见；将测试连接 `search_path` 调整为 `<schema>,public`，既保持对象创建在隔离 schema，又允许复用数据库级 `vector` 扩展，已在本地真实 PG19 验证并通过 11 个迁移及漂移检查。

## 3. 验收证据

> 本地验证环境：真实 PostgreSQL 19 + pgvector 1.0.0 + Redis 8.12 + MinIO + Vault 2.2.2；迁移 `0011_kb_chunks_indexing.sql` 已应用本地数据库。本地 Node v24.24.0（CI 锁 Node 26.15.1），构建/类型检查/集成均在本地通过。

| 证据项 | 命令/文件 | 结果 |
|---|---|---|
| M3-03 集成测试 | `RUN_INTEGRATION=1 node --env-file=.env.test ./node_modules/vitest/vitest.mjs run apps/api/src/kb/m3_03_embedding_index.integration.test.ts` | **7/7 通过**：① 首文档入库分块/嵌入/全文/usage/search-test/历史（`chunk_count > 0`、向量维度与 `vector_dims` 一致、HNSW 索引存在、全文查询命中、`kb_ingest_embedding`/`kb_query_embedding` 记录、search-test 返回分块与分数并写历史、跨用户 404）；② 手工分块插入/修改/失败保护/删除/分页（seq 顺延与恢复连续、`metadata.manual=true`、修改写 usage、嵌入 503 时 PATCH 返回 502 `EMBEDDING_FAILED` 且旧内容不变/不记 usage、跨用户 404）；③ 批次瞬时失败重试（`failRemaining=2` → 第 3 次成功、usage 仅成功后记录）；④ 持续失败进入可重试调度并在下一 attempt 恢复（首次 `retry_scheduled`/`EMBEDDING_FAILED`、attempt=1 queued、恢复后 attempt=2 succeeded、仅 1 条成功 usage）；⑤ 重建到 modelB（无 confirm/同模型/重复重建校验、202 job、`reindexing` 期间 search-test 409 且不调用嵌入、成功切换 KB ready、全部 chunk 为 modelB/新维度、新维度 HNSW 索引存在、文档 generation+1、审计与重建后搜索/query usage/history 正确）；⑥ 删除知识库级联与取消任务（跨用户 DELETE 404、owner DELETE 204、KB/文档/暂存/分块/历史/outbox 全清 0、文件 `deleted`、`cleanup_jobs=1`、ingest/reindex job `canceled`/`CANCELED`/`finished_at` 非空、审计 `kb.delete` 与 `kb.jobs.canceled`、后续 GET/再次 DELETE 404 且不再返回分块）；⑦ 无文档知识库即时切换模型（200 KB ready、无 `kb_reindex` job、删除 204） |
| 定向单元测试 | `node ./node_modules/vitest/vitest.mjs run packages/platform/src/embedding_client.test.ts packages/platform/src/kb_search.test.ts apps/worker/src/kb_chunker.test.ts apps/worker/src/kb_embedding.test.ts` | **4 文件 16/16 通过**：embedding 请求/重排/usage 估算/状态错误码/非法向量/超时网络；CJK 全文索引与查询/维度索引表达式/文本估算；分块自动标题页码/自定义重叠上限/QA CSV；Worker 嵌入客户端错误映射 |
| 目标回归 | `m3_02_parse_worker.integration.test.ts` **4/4**、`m3_01_files.integration.test.ts` **4/4**、`migrate.integration.test.ts` **2/2**、`apps/worker/src/account_deletion_integration.test.ts` **1/1** | 全部通过（M3-02 解析后 `chunk_count > 0` 适配通过；M3-01 上传/幂等/下载/删除不受影响；11 个迁移/漂移/幂等通过；注销清理含新表） |
| 静态门禁 | `pnpm run format:check`、`pnpm run lint`、`pnpm run typecheck`、`pnpm run api:types:check`、`pnpm run tokens:check` | format 全匹配；lint 5 包 0 warnings/0 errors；typecheck 5/5；API 类型与 OpenAPI 一致；设计令牌一致 |
| 构建 | `pnpm run build` | contracts/platform/worker/api/web 全部构建通过；Worker dist 包含 `kb_chunker.js`/`kb_embedding.js`/`kb_reindex.js` 与更新后的 `kb_ingest.js`/`kb_worker.js` |

## 4. 缺陷修复记录

1. 迁移 `0011` 中列级 CHECK 自动命名与表级约束名冲突（`kb_chunks_embedding_dim_check`）→ 表级约束改名 `kb_chunks_embedding_vector_dim_check` 并在本地重建迁移验证。
2. 迁移 `0011` RLS 策略误用 `app.current_user_id` 且未处理空串 → 统一改为 `user_id = nullif(current_setting('app.user_id', true), '')::uuid`，与全库策略一致。
3. 平台 `requestEmbeddings` 传入 `safeHttpRequest` 的参数名错误（`maxResponseBytes` → `maxBytes`），且 `retry-after` 响应头可能为 `string[]` → 修正参数名并兼容数组头解析。
4. Worker `createEmbeddingClient` 未将调用超时传入 `requestEmbeddings` → 使用 `timeoutMs` 回退；移除重建导入的未使用常量；修复 Oxlint 警告。
5. 迁移集成测试隔离 schema 无法解析 `public.vector` 类型导致 `type "vector" does not exist` → 测试连接 `search_path` 改为 `<schema>,public`，对象仍在隔离 schema 内创建，迁移 2/2 通过。
6. M3-03 集成测试删除用例 SQL 中 `cleanup_jobs.resource_id`（varchar）与 `files.id` 共用 uuid 参数导致 `character varying = uuid` → `resource_id = $3::text`；补充 M3-03 测试类型签名与 lint 清理（`Array.from({ length }, () => 0)`），TS7 下确定性向量不再依赖可能触发类型收窄的 fallback 分支。
7. 适配 M3-02 集成测试因新分块链路产生的嵌入调用与 `chunk_count` 断言变化 → 注入确定性 `embedTextsStub` 并断言 `chunk_count > 0`。

## 5. 未完成、范围边界与风险

1. **检索能力边界**：当前 `search-test` 覆盖 vector/full_text/mixed 基础路径与 RRF；三种模式配置持久化、停用文档过滤、最低相关度/引用上限/重排开关仍归 M3-07，重排模型接入与超时降级归 M3-08，引用溯源与上下文装配归 M3-09。
2. **重建失败/超时恢复覆盖**：本轮集成覆盖重建成功、重建期间 409、无文档即时切换与删除取消；`kb_reindex` 失败重试/stale 超时恢复代码已实现但尚未由集成用例覆盖，将在 M3-05/M3-10 或后续定向测试补齐。
3. **真实第三方嵌入供应商**：本轮使用本地 OpenAI 兼容 HTTP 契约服务验证真实 `requestEmbeddings`/Vault/预算/索引链路，未调用 AMD/天翼真实嵌入 Key 做网络冒烟；真实供应商维度与配额行为留预发/真实 Key 冒烟确认。
4. **知识库引用清理边界**：删除知识库已清理文档/分段/索引/历史/outbox/对象清理，并取消活跃任务；智能体/项目引用表尚未建立（M4），其引用移除与计数回归留 M3-10/M4。
5. **OpenAPI 其他检索端点**：`GET /knowledge-bases/{id}/test-history` 已在契约中声明但未在本任务实现，搜索测试历史 UI/接口列表归 M3-07/M3-08。
6. **本任务无 UI 改动**：不涉及 V-01 截图门禁；知识库页面、上传→重建→删除 E2E 与视觉对照归 M3-04。
7. **本地/CI 环境差异**：本地 Node v24.24.0 按锁版依赖完成构建与测试，CI 使用 Node 26.15.1；迁移 0011 依赖 pgvector 扩展（已在本地与 CI PostgreSQL 服务镜像中提供）。

## 6. 下一任务

M3-04 知识库页面与上传→重建→删除 E2E（依赖 M3-01～M3-03 均 `done`，当前唯一 ready；需按 V-01 对照高保真 HTML 保存截图与差异清单）。