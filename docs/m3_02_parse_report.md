# M3-02 解析 Worker 与错误重试验收报告

> 执行日期：2026-12-22（Asia/Shanghai）
> 任务：E03 M3-02 解析 Worker 与错误重试（依赖 M3-01、M1-03）
> 规范依据：D09 §3 解析/清洗/错误码/进度/超时、D20 §3 与 §5 锁/重试/stale 恢复、AC-32/AC-33、D09 支持格式清单

## 1. 结论

M3-02 已完成并通过定向验收：真实 BullMQ Worker 经 outbox/补投拉取解析任务，将文档状态推进为 `pending → processing → indexed/failed`，`Document.progress` 可查询；损坏 PDF 与无文本扫描 PDF 明确失败并保存可理解原因；失败原因支持 Markdown 错误说明下载；手动重试重置尝试计数并通过 `generation` 防止旧任务写回，不重复创建文档；超时按 D20 退避自动重试最多 3 次；超过超时阈值的 running 任务由维护扫描恢复。当前仅完成「解析 → 清洗文本暂存」，分块、嵌入、全文/向量索引留 M3-03，`indexed` 暂表示解析完成且 `chunk_count=0`，AC-32 全链路尚未关闭。

## 2. 实现摘要

| 模块 | 文件 | 关键实现 |
|---|---|---|
| 契约 | `packages/contracts/src/kb.ts` | 队列名 `agentstudio-kb-ingest`、最大尝试 3 次、退避 `[5,30,120]` 秒、队列任务 ID、D09 错误码目录与 `kbDocumentErrorRetryable`（仅 `INGEST_TIMEOUT/STORAGE_ERROR/EMBEDDING_MODEL_UNAVAILABLE/EMBEDDING_FAILED` 自动重试） |
| 配置/存储 | `packages/platform/src/config.ts`、`object-storage.ts`、`.env.example` | `KB_PARSE_TIMEOUT_MS`（默认 30 分钟）、`KB_PARSE_MEMORY_MB`（默认 2048 MB）；`ObjectStorage.downloadToFile` 将对象流式落到 0600 临时文件 |
| 迁移 | `apps/api/migrations/0010_kb_document_ingest.sql` | `kb_document_staging` 暂存解析/清洗文本、字符数、元数据、parser 版本与代次（RLS + 最小授权）；`async_jobs_active_kb_ingest_doc_uidx` 唯一部分索引保证同一文档同时只存在一个 queued/running `kb_ingest` |
| 解析器 | `apps/worker/src/kb_parser.ts`、`kb_parse_child.ts` | PDF（`pdfjs-dist` 按页提取并保留 `pages` 起止偏移；禁用 worker fetch/系统字体/DOM 字体渲染；无文本 `PARSE_EMPTY_TEXT`、损坏/加密 `PARSE_CORRUPTED`）；DOCX（`mammoth` 原始文本 + ZIP 图片计数）；PPTX（`jszip` + `cheerio` XML 模式读取 slides/notes）；XLSX（`exceljs` 公式取缓存结果，最多 50 sheet、单表 100 万有效单元格，超限 `PARSE_LIMIT_EXCEEDED`）；HTML（移除 script/style/noscript/template/iframe/object/embed/svg 后取正文）；TXT/MD/CSV UTF-8；统一换行/NUL 清理、压缩空行、短重复页眉页脚去除（≥50% 页） |
| Worker | `apps/worker/src/kb_ingest.ts`、`kb_worker.ts`、`apps/worker/package.json` | 维护扫描 `outbox` 中 pending `kb.document.ingest` 并发布到 BullMQ（失败退避、最多 5 次），同时扫描到期 `queued` 任务补投；用户级事务 advisory lock 限制单用户并发 ≤2；文档级 Redis 锁 `doc:{id}:ingest` TTL 35 分钟每 60 秒续期；最小环境变量隔离子进程（`--max-old-space-size`、超时 SIGKILL）；解析库按格式懒加载且子进程写完结果后显式退出，单次 Markdown 子进程从约 4 秒降至约 0.08 秒；进度记录 5（认领）→20（开始解析）→30（清洗完成）→100（暂存+索引完成）；成功事务校验 `generation/status` 后写 staging、文档 `indexed`、任务 `succeeded`、审计 `kb.document.indexed`；失败按错误码决定重新排队或终态 `failed` 并写 `kb.document.ingest_failed`；stale running 超过 36 分钟恢复重排或终态失败；新增脚本 `kb:worker` |
| API | `apps/api/src/kb/knowledge_bases_service.ts`、`knowledge_bases_controller.ts` | `DocumentView.progress` 从最新 `kb_ingest` 任务派生；新增 `POST /v1/documents/{id}/retry`（仅 owner、`failed/indexed` 且无活跃任务，事务内 `generation+1`、清错误与计数、删旧 staging、重置新任务 attempt=0、写 outbox，返回 202 processing）与 `GET /v1/documents/{id}/error-report`（仅 owner、仅 failed，返回 `text/markdown; charset=utf-8` 附件，含文档/原文件名/大小/错误码/原因/失败时间/代次/尝试次数/处理建议） |
| 契约同步 | `docs/openapi.yaml`、`docs/api_contract.md`、`apps/web/src/api/api_types.ts` | `Document.progress`、`/documents/{id}/error-report`、retry 语义同步并重新生成 API 类型 |
| 运维/测试配置 | `apps/worker/src/account_deletion.ts`、`account_deletion_integration.test.ts`、`apps/api/src/infra/migrate.integration.test.ts`、`package.json`、`.github/workflows/ci.yml` | 注销清理纳入 `kb_document_staging`；迁移期望更新为 10 个；M3 集成测试拆分为 M3-01 与 M3-02 独立顺序执行，避免 M3-02 全局 outbox 扫描干扰 M3-01 的 pending 断言 |

### 2.1 关键实现决策留痕

1. **解析结果暂存独立表**：新增 `kb_document_staging`（文档主键一对一），避免在 M3-02 提前引入 `kb_chunks`/向量结构，同时让 M3-03 可直接消费清洗文本与页码/表格元数据；重试或删除时同步清理。候选「把全文塞入 `async_jobs.result`」会放大任务表 JSON 与查询带宽，不采用。
2. **进度派生而非新增文档列**：`Document.progress` 由最新 `kb_ingest` 任务 `progress` 派生（无任务时 `indexed=100` 其余 0），避免两处状态不一致；`GET /documents/:id` 与列表查询保持同一投影。
3. **隔离与资源控制**：解析在独立 Node 子进程中执行，最小环境（仅 PATH/HOME/TMPDIR/NODE_ENV，无数据库/Redis/模型密钥），`cwd` 指向仅本次任务的临时目录，超时 SIGKILL；结果写 0600 JSON 文件而非 IPC 大字符串。PDF.js 关闭 `useWorkerFetch`、`disableFontFace`、`useSystemFonts`，不执行 PDF 内嵌脚本；HTML 不加载外部资源。
4. **懒加载与子进程退出**：实测顶层导入 `exceljs` 等重依赖导致每次子进程空转约 4–8 秒；改为按扩展名动态导入，并在子进程写入结果后显式 `process.exit(code)`，避免第三方库定时器占用沙箱生命周期。该处理仅作用于一次性隔离解析子进程，不影响 Worker 主进程。
5. **至少一次队列 + 幂等认领**：outbox 与到期 queued 任务都投递 BullMQ，任务 ID 为 `kb_ingest_{job}_{attempt}`；DB 认领带 `status='queued' AND run_after<=now() AND attempt<max_attempts` 与唯一活跃索引；重复投递只会得到 `not_due_or_claimed`，不会重复建文档或重复写 staging。
6. **失败分类**：解析类错误（`PARSE_EMPTY_TEXT/PARSE_CORRUPTED/UNSUPPORTED_FILE_TYPE/PARSE_LIMIT_EXCEEDED`）一次失败即终态 `failed`，不自动重试；`INGEST_TIMEOUT/STORAGE_ERROR` 最多 3 次按 5s/30s/120s 退避；用户手动重试创建新任务从 0 次开始，旧任务保留审计历史。缺少原始文件/文件失效记录为永久 `STORAGE_ERROR` 不重试，但对象存储下载异常按可重试 `STORAGE_ERROR` 处理。

## 3. 验收证据

> 本地验证环境：真实 PostgreSQL 19 + Redis 8.12 + MinIO + Vault 2.2.2；本地迁移应用 `0010_kb_document_ingest.sql` 成功且二次执行 skipped。

| 证据项 | 命令/文件 | 结果 |
|---|---|---|
| 解析器单测 | `node ./node_modules/vitest/vitest.mjs run apps/worker/src/kb_parser.test.ts` | 11/11 通过：PDF 两页正文与页码偏移/重复页眉去除、无文本 PDF `PARSE_EMPTY_TEXT`、损坏 PDF `PARSE_CORRUPTED`、DOCX、PPTX slides+notes、XLSX sheet/公式结果、>50 sheet `PARSE_LIMIT_EXCEEDED`、HTML 去 script/style/iframe、CSV/MD/TXT 清洗与空文本、不支持扩展名、重复页眉清洗函数 |
| M3-02 集成测试 | `RUN_INTEGRATION=1 node --env-file=.env.test ./node_modules/vitest/vitest.mjs run apps/api/src/kb/m3_02_parse_worker.integration.test.ts` | **4/4 通过**（真实 API + PG + MinIO + Vault + Redis + 编译后的 worker dist）：① 真实 PDF 经 outbox 发布 + BullMQ Worker 解析为 `indexed`，`progress=100`、`char_count>0`、`chunk_count=0`，staging 文本/`page_count=2`/parser 正确，outbox `published`，审计 `kb.document.indexed` 成功，重复调用返回 `not_due_or_claimed` 且文档仅 1 条；② 损坏 PDF `failed` `PARSE_CORRUPTED`（`progress=20`、attempt=1 不自动重试、无 staging 残留、原文件未改变可下载），`error-report` 返回 Markdown 附件含文档名/原文件/错误码/原因/代次，跨用户 404，非 failed 409；手动 retry 202 `processing`/`generation=2`/新任务 attempt=0/outbox pending/文档总数不变，重试中再次 retry 409，再解析仍失败 generation=2；纯扫描 PDF `failed` `PARSE_EMPTY_TEXT` 原因含“扫描件”；③ 5ms 解析超时连续 3 次：`retry_scheduled`→`queued`（run_after 未来、attempt 1）→attempt 2 `queued`→attempt 3 终态 `failed`/`INGEST_TIMEOUT`、文档 failed；手动 retry 重置 attempt=0、保留旧任务、删除文档取消新任务；④ 人工构造超时 running 任务，`sweep` 恢复重排后 Worker 成功 `indexed`（attempt 2）且不产生重复文档 |
| 目标回归 | M3-01 集成 `4/4`、迁移集成 `2/2`、账号注销 Worker 集成 `1/1` | 全部通过（M3-01 上传/幂等/下载/删除补偿不受 progress/retry/staging 影响；10 个迁移与漂移检查通过；注销清理计数含 `kb_document_staging`） |
| 定向单测 | `kb_parser.test.ts`(11) + `config.test.ts`(2) + `cleanup_jobs.test.ts`(3) + `kb_validation.test.ts`(4) | 4 文件 **20/20** 通过 |
| 静态门禁 | `pnpm run lint`、`pnpm run typecheck`、`pnpm run format:check`、`pnpm run api:types:check` | lint 5 包 0 warnings/0 errors；typecheck 5/5；format 全匹配；API 类型与 OpenAPI 一致 |
| 构建 | contracts/platform/worker/api `build` | 通过；`apps/worker/dist/kb_worker.js` 与 `kb_parse_child.js` 生成 |

## 4. 未完成、范围边界与风险

1. **分块、嵌入、全文/向量索引与重建未实现**：M3-03 将消费 `kb_document_staging` 写入 `kb_chunks`/pgvector/全文索引并让 `chunk_count>0`；在此之前 `indexed` 仅表示「解析与清洗完成」，AC-32 全链路未关闭，总体验收仍 0/58。
2. **扫描件不做 OCR**：纯扫描无文本 PDF 按 D09 明确返回 `PARSE_EMPTY_TEXT` 与可理解提示，不伪造文本。
3. **VLM/OCR、嵌入错误码尚无运行时入口**：契约错误码目录与重试分类已按 D09/D20 预置，`EMBEDDING_*`/`VLM_FAILED`/`MALWARE_DETECTED` 实际产生与重试留 M3-03 与安全扫描任务。
4. **解析保真度边界**：DOCX/PPTX 提取可见文本与备注，不保留样式/复杂表格布局；XLSX 仅输出有效单元格文本与公式缓存结果；HTML 不加载外部资源与图片。大文件 500 MB 的极端内存/耗时仍需在预发压测，当前仅通过配置上限、子进程内存上限、超时与隔离控制风险。
5. **错误说明为服务端生成 Markdown 附件**：内容来自受控字段与固定处理建议，不回显堆栈/对象键/内部路径；后续 UI 下载入口在 M3-04 接入。
6. **本任务无 UI 页面**：不涉及 V-01 高保真截图门禁；知识库文档列表/重试/错误说明交互归 M3-04。
7. **本地与 CI 运行环境**：本地 Node v24.24.0（CI 锁 Node 26.15.1）；PDF 中文文本解析能力取决于 PDF 内嵌字体/ToUnicode 映射，集成测试 PDF 使用 ASCII 标准字体以验证解析链路，中文解析由解析库按字体映射处理，不宣称对所有未嵌字体的中文 PDF 均可正确还原。

## 5. 下一任务

M3-03 分块、嵌入、全文/向量索引与重建（依赖 M3-02 与 M2-01 均 `done`，当前唯一 ready）。
