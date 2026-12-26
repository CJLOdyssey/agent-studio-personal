# M3-05 解析、分块、嵌入流水线集成测试报告

> 执行日期：2026-12-22（Asia/Shanghai）
> 任务：E03 M3-05 解析、分块、嵌入集成测试（依赖 M3-01～M3-04）
> 规范依据：E03 M3-05、D09 §3.2/§4、D20、AC-31/AC-32/AC-36/AC-38（数据层）与 `docs/test_quality_spec.md`

## 1. 结论

M3-05 已完成：新增真实依赖集成测试 `apps/api/src/kb/m3_05_pipeline.integration.test.ts`（4 个用例，本机真实 PostgreSQL 19 + pgvector 1.0.0 + Redis 8.12 + MinIO + Vault 2.2.2 + API + Worker + 本地真实 HTTP `/embeddings` 契约服务，经公开 `EmbeddingTransport` 仅替换网络出口），用可复现真实 fixture 覆盖 8 种支持格式的合法文件、损坏 PDF、扫描件 PDF、超限/不支持/类型不匹配文件，验证 `pending → processing → indexed/failed` 状态流转、`chunk_count`/`char_count`、分段/向量/全文/用量/审计/outbox 写入、嵌入失败队列退避重试恢复、重建失败重试耗尽与 stale running 超时恢复。测试结果 **4/4 通过**，未发现需要修改生产代码的产品缺陷；M3-03 报告遗留的 `kb_reindex` 失败重试与超时恢复无集成覆盖缺口已闭环。本轮无 UI 改动，不涉及 V-01 截图门禁；总体验收仍 0/58。

## 2. 测试资产与可复现性

| 资产 | 位置 | 说明 |
|---|---|---|
| 集成测试 | `apps/api/src/kb/m3_05_pipeline.integration.test.ts` | 4 个用例：多格式全链路、非法/损坏/扫描件、嵌入队列重试、重建失败重试与 stale 恢复 |
| 真实 fixture | `apps/api/src/kb/fixtures/pipeline/` | 10 个文件：`warranty.pdf`、`shipping_guide.docx`、`pricing_sheet.xlsx`、`onboarding_deck.pptx`、`faq.html`、`orders.csv`、`return_policy.md`、`notes.txt`、`corrupt.pdf`、`scanned_blank.pdf` |
| fixture 生成脚本 | `scripts/generate_kb_pipeline_fixtures.mjs` | 使用本地 `jszip`、`exceljs` 与内置 PDF writer 确定性生成上述 fixture；`pricing_sheet.xlsx` 含 `SUM(C2:C3)` 公式缓存结果 598，`faq.html` 含 script/style/iframe 噪声以验证清理，`warranty.pdf` 为两页含重复页眉以验证页眉去重 |
| 运行入口 | `package.json` `test:integration:m3`、`.github/workflows/ci.yml` | 新增独立 M3-05 集成步骤，按顺序在 M3-03 后、M3-09 前执行；与其它 KB 集成测试分进程串行，避免共享队列相互抢占 |

## 3. 验收覆盖矩阵

| 验收点 | 测试场景 | 关键断言与结果 |
|---|---|---|
| 合法文件全链路与状态流转 | 用嵌入请求门控阻塞首个 `warranty.pdf`，观察中间态后释放；随后上传其余 7 个格式 fixture，由真实 outbox sweep 与 BullMQ Worker 处理 | 创建后 `pending/progress 0/chunk_count 0/char_count 0/generation 1`、outbox `pending`；`sweep` 后进入 `processing`（进度 20–90、job `running/attempt 1/max 3`、`kb_chunks=0`），释放后 `indexed/progress 100/error null`；8 个文档全部 `indexed`、`chunk_count>0`、`char_count>0`；outbox `published` 且 `published_at` 非空；每个任务 1 条成功 `kb_ingest_embedding` 用量且 token>0；每个文档有成功 `kb.document.indexed` 审计；KB `document_count=8`、`chunk_count` 等于各文档 `chunk_count` 之和 |
| 多格式解析正确性 | 8 个真实 fixture 的暂存提取文本与元数据 | PDF 含 `24 months`/`proof of purchase`，两页重复页眉 `ACME WARRANTY TERMS` 被清理，`page_count=2`；DOCX 含 `配送说明`/`三至五个工作日`/`SHIPPING-GUIDE-2026`；XLSX 含 `SKU-ALPHA`/`199`/`SKU-BETA`/`399`/`合计`/`598` 且 `sheet_count=1`；PPTX 含两页标题与正文；HTML 含 `常见问题`/`SHIPPING FAQ`/`七天无理由换货` 且不含 `SCRIPT-NOISE`/`IFRAME-NOISE`/`color: red`；CSV/MD/TXT 含各自唯一关键词 |
| `chunk_count`、向量与全文写入 | 每个文档查询分段 API 与数据库聚合 | API 分段数等于 `chunk_count`、`seq` 从 1 连续递增、内容非空且 `token_count≥1`；全部 `embedding_model_id=modelA`、`embedding_dim=4`；DB 中 `vector_dims(embedding)=4`、`embedding IS NOT NULL`、`search_tsv IS NOT NULL` 的分段数均等于 `chunk_count`；`PATCH search-config` 为 `full_text` 后 `POST search-test` 查询「退款申请」命中 `return_policy.md` 分段 |
| 超限/非法文件拒绝 | `oversize.md`（`1 MiB + 1`）、`installer.exe`、MIME 不匹配的 `notes.txt` | 分别返回 `413 FILE_TOO_LARGE`、`400 UNSUPPORTED_FILE_TYPE`、`400 UNSUPPORTED_FILE_TYPE`；`files` 表数量前后不变，不产生文档与任务 |
| 损坏 PDF 与扫描件失败处理 | `corrupt.pdf`（合法 PDF 头但内容损坏）、`scanned_blank.pdf`（空白页无文本层） | 均进入 `failed`、`progress=20`、`generation=1`、`chunk_count=0`、`char_count=0`；错误码分别为 `PARSE_CORRUPTED`（说明含「损坏」）与 `PARSE_EMPTY_TEXT`（说明含「扫描件」）；job `failed/attempt 1/max 3`；无 `kb_document_staging`、无 `kb_chunks`、无 `usage_events`、有 `kb.document.ingest_failed` 失败审计与 Markdown 错误说明附件（含文件名、错误码、文档代次）；损坏 PDF 原文件下载与上传字节一致 |
| 解析失败手动重试 | 对损坏 PDF 调用 `POST /v1/documents/:id/retry` | 返回 202：`processing`、`generation 2`、错误清空、`chunk_count/char_count 0`、`progress 0`；新 job `queued/attempt 0/max 3`、新 outbox `pending` 且 `payload.job_id` 指向新 job；处理中再次重试返回 409；重跑仍 `failed`（代次 2，错误说明含「文档代次：2」），文档总数不变且无分段残留 |
| 嵌入队列重试与恢复 | 注入持续 503（`failRemaining=100`）后恢复 | 首次处理后 job `queued/attempt 1/EMBEDDING_FAILED`、文档保持 `processing`、`chunk_count=0`、无分段、无成功用量，且至少发生 3 次嵌入请求（批次瞬时重试）；恢复后 `run_after` 到期由 `sweep` 重新入队，同一 job `attempt 2/succeeded/progress 100`，文档 `indexed`，分段、向量、全文、1 条成功用量与 token 均写入 |
| 重建失败重试与耗尽 | 两文档 KB 触发换模型重建至 modelB（维度 8），注入持续 503 连续执行三 attempt | 重建中 KB `reindexing`、`reindex_job_id=job1`、`embedding_model_id=modelB`、`reindex_from_model_id=modelA`，`search-test` 返回 `409 KB_REINDEXING`；前两次 `retry_scheduled/EMBEDDING_FAILED`，job 分别 `queued/attempt 1` 与 `attempt 2`；第三次 `failed/attempt 3` 且 `finished_at` 非空；新增 `kb.reindex.failed` 审计（`kb_id`/`error_code`/`attempt=3`）；KB 保持 `reindexing` 且仍指向 job1，旧 modelA 分段数量不变、无 modelB 分段、搜索继续 409 |
| 重建失败后 API 可重试 | 失败后再次调用 `POST /v1/knowledge-bases/:id/reindex` | 返回 202 新 `kb_reindex` job（id 不同于 job1、`queued/max 3`），KB 仍 `reindexing`、`reindex_job_id=job2`、`reindex_from_model_id=modelA` |
| stale running 超时恢复与索引切换 | 将 job2 置为 `running/attempt 1` 且 `started_at` 早于 1 小时，调用 `reindexRunner.sweep()` | `sweep` 返回 `recovered≥1/enqueued≥1`；Worker 恢复执行后 job2 `succeeded/attempt 2/progress 100`，`result.embedding_dim=8`、`result.documents_reindexed=2`；KB `ready`、`embedding_model_id=modelB`、`reindex_from_model_id/reindex_job_id=null`；全部分段切至 modelB、`embedding_dim=8`、`vector_dims(embedding)=8` 且 modelA 分段为 0；两文档 `generation+1`；`kb.reindex` 成功审计 1 条、`kb.document.reindexed` 2 条且保留 1 条失败审计；重建后 `search-test` 200 命中退款分段并产生 modelB 查询用量 |

## 4. 执行记录与环境说明

- 环境：本地真实 PostgreSQL 19 + pgvector 1.0.0、Redis 8.12、MinIO、Vault 2.2.2；Node v24.24.0（CI 锁 Node 26.15.1）。
- 运行前停止本地常驻 KB Worker（避免争抢共享 `kb_ingest`/`kb_reindex` 队列），运行后恢复；集成测试使用精确轮询等待状态而非固定 sleep。
- 命令：`RUN_INTEGRATION=1 node --env-file=.env.test ./node_modules/vitest/vitest.mjs run apps/api/src/kb/m3_05_pipeline.integration.test.ts`
- 结果：**Test Files 1 passed，Tests 4 passed（约 36s 测试执行，总耗时约 62s）**；全部用例退出时清理测试用户、文档、outbox、审计、对象存储文件与限流 Redis key。
- 外部 API 边界：未使用真实第三方嵌入 Key，沿用 M3-03/M3-09 方式启动本地真实 HTTP `/embeddings` OpenAI 兼容契约服务并注入公开 `EmbeddingTransport`；生产代码路径未改，无 mock 服务层或伪造成功。
- 观察（非产品缺陷）：本机首次冷加载 `exceljs` 解析 XLSX 约 13s，测试 harness 初始 15s 解析超时将触发重试，因此测试 runner 使用 `timeoutMs=60000`；生产默认 `KB_PARSE_TIMEOUT_MS=1800000`（30 分钟），不受影响。

## 5. 缺陷清单

### 5.1 产品缺陷

本轮测试未发现生产代码缺陷，未修改 `apps/`、`packages/` 生产源码；新增内容仅为集成测试、真实 fixture、生成脚本、测试运行入口与报告/账本。

### 5.2 测试资产缺陷与修正

1. 初版用例在文档刚进入 `processing` 即同步断言嵌入请求已到达，存在调度时序竞态 → 增加对门控嵌入调用的轮询等待，稳定观察 `processing` 中间态、`running` 任务与 0 分段后再释放。
2. 初版 PDF fixture 断言包含每页重复页眉 `ACME WARRANTY TERMS`，实际解析器按既定规则清理跨页重复页眉 → 修正为断言正文关键词存在且重复页眉被移除，并保留两页 fixture 覆盖该清理行为（非产品缺陷）。
3. 初版测试变量 `pdfDoc` 声明在 `try` 块内、块外使用触发 `ReferenceError` → 提升声明后通过。
4. 测试 harness 15s 解析超时与本地冷加载 ExcelJS 约 13s 叠加导致偶发超时重试 → 测试 runner 调至 60s 并记录环境观察；生产默认值无需改动。

### 5.3 残余风险与未覆盖项

1. 真实第三方嵌入/重排供应商公网实调仍受本地凭据限制；本轮通过本地真实 HTTP 契约服务 + 公开传输注入验证 API/Worker/Vault/DB/队列完整链路并已披露，真实供应商维度与限流行为留预发或真实 Key 冒烟。
2. `kb_reindex` stale running 且 `attempt >= max_attempts` 时由 sweep 直接置 `failed/INGEST_TIMEOUT`（不新增 `kb.reindex.failed` 审计）的分支尚未单独集成覆盖；本任务未修改该生产逻辑，建议在后续知识库生命周期/失败审计测试中补齐。
3. 扫描件 PDF 按既定契约失败为 `PARSE_EMPTY_TEXT`，不包含 OCR；OCR 不在当前范围。
4. 本轮无前端/API 契约改动，不新增 V-01 视觉基线；端到端 UI 流程与越权矩阵归 M3-06 与 M3-04 既有证据。
5. `GET /v1/knowledge-bases/{id}/test-history`、问题优化真实改写、M3-04 文件夹/批量/模板 CSV/备份导入/错误说明下载 UI 等既有缺口不在本任务范围。

## 6. 下一任务

M3-06 知识库流程与越权测试（依赖 M3-01～M3-04 均 `done`，当前唯一可领取；覆盖跨用户 KB/文档/分块 404、创建/上传/失败重试/重建/删除 E2E 证据）。M3-10 仍因依赖 M4 `agents`/`projects` 引用移除为 `todo`，M3-11/M3-12 未解锁。