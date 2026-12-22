# M3-10 知识库生命周期、重建与删除闭环验收报告

> 执行日期：2026-12-22（Asia/Shanghai）
> 任务：E03 M3-10 知识库生命周期、重建与删除闭环（依赖 M3-03、M3-07）
> 规范依据：E03 M3-10、D12、D20、AC-36、AC-38 与 `docs/test_quality_spec.md`

## 1. 结论

M3-10 已完成：新增真实依赖集成测试 `apps/api/src/kb/m3_10_lifecycle.integration.test.ts`（3 个用例），在本机真实 PostgreSQL 19 + pgvector、Redis 8.12、MinIO、Vault 2.2.2、API 与 Worker 构建产物（`kb_ingest.js`/`kb_reindex.js`）上验证知识库重建与删除生命周期，并修复 1 项产品缺陷：

1. **部分重建失败可恢复**：双文档知识库切模型重建时，第一篇文档已切换到新模型、第二篇嵌入持续失败，任务记录 `retry_scheduled`/`EMBEDDING_FAILED` 且可通过 `GET /v1/jobs/:id` 观察；知识库保持 `reindexing`、搜索继续 `409 KB_REINDEXING`、旧模型分段不变且不写失败终态审计；重试后只重建未完成文档（首篇不重复嵌入），全部完成后切换 `ready`、全部分段为新模型维度、搜索恢复并写成功审计与查询用量。
2. **stale 耗尽超时失败可见、有审计且可重试**：重建任务处于 `running`、`attempt=3/max=3` 且超时后由 `reindexRunner.sweep()` 置为 `failed`/`INGEST_TIMEOUT`（`finished_at` 非空），补写 `kb.reindex.failed` 审计（`request_id=job:<id>`、`kb_id`、`error_code=INGEST_TIMEOUT`、`attempt=3`）；知识库保持 `reindexing`、搜索继续 409、旧模型分段保持不变；随后重新调用重建 API 返回 202 新任务，成功处理至 `ready` 并恢复搜索。
3. **运行中重建任务被删除取消且数据级联清除**：重建 Worker 在嵌入调用处被受控门闩阻塞时删除知识库返回 204，KB/文档/暂存/分段/测试历史/pending outbox/活跃任务全部清零，2 个文件 `deleted` 且 `cleanup_jobs` 成功 2 条，对象存储字节被删除；运行中的 `kb_reindex` 任务变为 `canceled`/`CANCELED`/`finished_at` 非空；`kb.delete` 与 `kb.jobs.canceled` 审计记录文档数、取消数与任务类型/ID；删除后 KB、文档、分块、搜索、文件下载与再次删除均 404；释放门闩后 Worker 返回 `reason: 'canceled'`，不恢复数据、不写成功审计、不覆盖取消状态。

测试结果 **3/3 通过（tests 7.75s，Duration 32.46s）**；发现并修复**产品缺陷 1 项**（stale 重建耗尽缺少 `kb.reindex.failed` 审计），其余为测试资产修正 2 项。本轮无 UI 改动，不涉及 V-01 截图门禁；总体验收保持 0/58，AC-38 因智能体/项目引用表尚未建立保持未关闭。

## 2. 范围决策与跨里程碑承接

E03 原 M3-10 验收包含「智能体与项目引用移除」，但 `agents`/`projects` 及关联表属于 M4（M4-01 智能体、M4-03 项目），M3 阶段无表可验证；若等待 M4 建表将形成 M3 门禁与 M4 的循环依赖。按 `docs/ai_execution_prompt.md` 的文档矛盾处理规则，本轮已在 `docs/task_breakdown.md` 同步拆分边界并记录本决策：

- M3-10 在当前 schema 内完成并验证：重建状态机与阻断、部分失败恢复、stale 耗尽失败审计与重试、删除数据级联、运行中任务取消与审计、对象清理、再访问 404 与集成测试。
- 「删除知识库时移除智能体/项目引用」子句转由 **M4-01（智能体知识库绑定）** 与 **M4-03（项目知识库关联）** 建表时实现，并由 **M4-05** 集成回归；**AC-38 在 M4 回归前保持未关闭**，M3-12 同步记录该未关闭说明，不提前宣称 AC-38 完整通过。
- 可回滚：该拆分仅同步任务书与验收边界，不改变 AC-38 文本；若后续决定 M3 阶段必须验证引用移除，可在 M4 建表后补做跨里程碑回归而不破坏现有实现。

## 3. 测试资产与可复现性

| 资产     | 位置                                                                                                                                                     | 说明                                                                                                                                                                               |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 集成测试 | `apps/api/src/kb/m3_10_lifecycle.integration.test.ts`                                                                                                    | 3 个真实依赖集成用例：部分重建失败恢复、stale 耗尽审计与重试、运行中重建删除取消与级联                                                                                             |
| 产品修复 | `apps/worker/src/kb_reindex.ts`                                                                                                                          | `runKbReindexSweep` 的 stale 耗尽分支改为事务内按 `status='running'` 条件更新并补写 `kb.reindex.failed` 审计；非耗尽分支仅在真实更新到任务时计入 `recovered`，避免并发竞态下误计数 |
| 运行入口 | `package.json` `test:integration:m3`、`.github/workflows/ci.yml`                                                                                         | `test:integration:m3` 顺序追加 M3-10；CI 新增独立 M3-10 集成测试 step                                                                                                              |
| 测试边界 | 真实 API `inject`、真实 PG/Redis/MinIO/Vault、Worker dist `kb_ingest`/`kb_reindex`、本地真实 HTTP `/embeddings` 契约服务经公开 `EmbeddingTransport` 注入 | 不替换服务层；部分重建、stale 超时与运行中取消用真实 Worker `processJob`/`sweep` 确定性驱动；删除请求走真实公开 HTTP API 与对象存储；无 mock 成功                                  |

运行前停止本地常驻 KB Worker 以避免争抢共享队列，测试结束恢复；集成测试使用状态轮询与受控 deferred/门闩而非固定等待，并在退出时清理测试用户、文件、outbox、审计、对象存储对象与 Redis 限流 key。

## 4. 验收证据

| 验收点                         | 测试场景                                                                                                    | 关键断言与结果                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 重建阻断与部分失败可见         | 双文档知识库（模型 A dim4）触发重建至模型 B dim8，首篇成功后第二篇嵌入持续返回 503                          | 重建 202 且任务 `queued/attempt 0/max 3`；KB `reindexing`、模型 B、`reindex_from_model_id=模型 A`、`reindex_job_id` 指向任务；`search-test` 返回 `409 KB_REINDEXING` 且测试历史不增加；首次 `processJob` 返回 `reason: retry_scheduled`/`errorCode: EMBEDDING_FAILED`；`GET /v1/jobs/:id` 返回 `queued/attempt 1/error_code=EMBEDDING_FAILED`；首篇文档 generation=2 且分块全部模型 B dim8，第二篇 generation=1 且分块保持模型 A dim4，分块总数不变；写 1 条 `kb.document.reindexed` 审计、0 条 `kb.reindex.failed` 终态审计 |
| 部分失败恢复且不重复已成功文档 | 恢复嵌入后重试同一任务                                                                                      | `processJob` 返回 `processed=true/documents=1`；任务 `succeeded/attempt 2/progress 100/result.embedding_dim=8/documents_reindexed=1`；首篇文档 generation 保持 2 且嵌入调用次数不再增加，第二篇 generation=2；KB `ready` 并清空 `reindex_from_model_id/reindex_job_id`；全部分块模型 B dim8、模型 A 0；`kb.reindex` 成功审计 1 条、`kb.document.reindexed` 共 2 条、失败审计 0；`search-test` 200 命中首篇，历史 2 条，模型 B 查询用量记录存在                                                                               |
| stale 耗尽超时失败可见与审计   | 重建任务置 `running/attempt=3/max=3` 且 `started_at` 超时 1 小时，执行 `reindexRunner.sweep()`              | `sweep.recovered≥1`、`enqueued=0`；任务 `failed/attempt 3/error_code=INGEST_TIMEOUT/error_message=知识库重建超时，请重试/finished_at` 非空；`GET /v1/jobs/:id` 同样可见；KB 保持 `reindexing` 并仍指向失败任务，`search-test` 409，分段保持模型 A；`kb.reindex.failed` 审计 1 条且 `result=failed`、`target=知识库名`、`request_id=job:<id>`、metadata `kb_id/error_code=INGEST_TIMEOUT/attempt=3`                                                                                                                           |
| 超时失败后可重新发起重建       | 对仍处于 `reindexing` 的 KB 再次调用重建 API                                                                | 返回 202 新任务（ID 不同、`queued/attempt 0/max 3`），KB `reindex_job_id` 指向新任务；`kb.reindex.start` 审计累计 2 条；`processJob` 成功后任务 `succeeded/attempt 1/progress 100/result.embedding_dim=8/documents_reindexed=1`，KB `ready`、文档 generation=2、全部分块模型 B dim8、搜索 200 命中；`kb.reindex` 成功审计 1 条且保留先前 1 条失败审计                                                                                                                                                                        |
| 运行中重建取消与删除级联       | 双文档 KB 创建 1 条测试历史后触发重建，Worker 在嵌入调用处被门闩阻塞时调用 `DELETE /v1/knowledge-bases/:id` | 阻塞期间 KB `reindexing`、搜索 `409 KB_REINDEXING`、测试历史仍 1；删除返回 204；KB 行/文档/暂存/分块/测试历史/pending outbox/活跃任务均 0；2 个文件 `status=deleted`、`cleanup_jobs` 成功 2 条；对象存储字节读取均失败；运行中 `kb_reindex` 任务 `status=canceled/error_code=CANCELED/error_message=已取消/finished_at` 非空；`kb.delete` 审计 metadata `document_count=2/canceled_job_count=1`，`kb.jobs.canceled` 审计 metadata `count=1/job_ids=[job.id]/job_types=['kb_reindex']`，`kb.reindex.start` 1 条               |
| 删除后再访问与 Worker 竞态安全 | 删除后立即访问资源；释放门闩等待运行中的 Worker 返回并再次核对                                              | KB、文档详情、分块列表、搜索测试、文件下载、再次 DELETE 均 404；释放门闩后 `processJob` 返回 `processed=false/reason=canceled/errorCode=CANCELED`；Worker 返回后 KB/文档/暂存/分块/历史/活跃任务仍为 0，任务保持 `canceled` 且 `finished_at` 不变，无 `kb.reindex`/`kb.document.reindexed` 成功审计，无对象重建                                                                                                                                                                                                              |

## 5. AC 覆盖与未关闭项

| AC                 | 本轮证据                                                                                                                                                                 | 状态                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| AC-36 更换嵌入模型 | 重建阻断搜索、部分失败后旧模型分段保持不变、重试只处理未完成文档并恢复、stale 耗尽失败审计与重新发起重建；M3-03/M3-05/M3-06 已补成功切换、失败重试耗尽与向量维度证据     | M3 数据层/API 证据已补齐；AC 完整关闭待 M3-12 统一判定；真实第三方嵌入未公网实调（见残余风险）      |
| AC-38 删除知识库   | 运行中重建任务取消与审计、文档/分段/测试历史/pending outbox/活跃任务清零、对象清理、再访问 404、Worker 取消竞态安全；M3-03/M3-05/M3-06 已补成功/失败任务取消与多场景级联 | **部分通过，保持未关闭**：智能体与项目引用移除需 M4-01/M4-03 建表并 M4-05 回归，已在 E03 承接并记录 |

## 6. 缺陷与修正记录

### 6.1 产品缺陷（1 项，已修复）

- **stale 重建任务耗尽时缺失失败审计**：`runKbReindexSweep` 对 `attempt >= max_attempts` 的 stale `kb_reindex` 任务仅更新 `async_jobs` 为 `failed/INGEST_TIMEOUT`，未写 `kb.reindex.failed` 审计，与 `processKbReindexJob` 正常耗尽路径不一致，导致失败闭环缺少审计证据。修复：新增 `markStaleReindexFailed`，在 `app.user_id` 事务上下文中按 `status='running'` 条件更新任务并仅在更新成功时插入 `kb.reindex.failed` 审计（含知识库名、`error_code=INGEST_TIMEOUT`、`attempt`、`request_id=job:<id>`）；非耗尽分支同样只在真实更新任务后计入 `recovered`，避免并发取消/完成时误计数。RED 证据：首次运行测试 2 在断言失败审计处得到 `[]`（期望 1 条）；修复并重建 Worker dist 后同一测试 GREEN。

### 6.2 测试资产修正（2 项）

1. `Idempotency-Key` 使用含中文知识库名导致 `400 VALIDATION_ERROR`（`Idempotency-Key invalid`）→ 改为 ASCII 随机键。
2. 删除级联 SQL 中 `files.id` 误用文档 ID 参数 `$3::uuid[]` 导致 `deleted_files=0` → 文件 ID 改用独立 `$5::uuid[]` 参数；修正后级联断言通过。

## 7. 残余风险与未覆盖项

1. 真实第三方嵌入公网实调仍受本地凭据限制；本轮与既有 M3 测试一致，使用本地真实 HTTP `/embeddings` OpenAI 兼容契约服务并通过公开 `EmbeddingTransport` 注入，真实执行 Vault/API/Worker/数据库/对象存储/审计路径，无服务层 mock。
2. 为确定性控制失败/超时/取消边界，部分重建、stale 耗尽和运行中取消通过真实 Worker `processJob`/`sweep` 直接驱动；首次失败轮转、重试成功与失效恢复的完整 BullMQ Worker 路径已由 M3-03/M3-05 集成测试覆盖。
3. AC-38 的智能体/项目引用移除未在 M3 验证，已转 M4-01/M4-03/M4-05；M3-12 需保留该未关闭项，待 M4 回归后关闭 AC-38。
4. 重建失败后知识库仍保持 `reindexing` 并保留失败任务 ID（与既有正常耗尽路径语义一致），任务错误通过 `/v1/jobs/:id` 可见，重新调用重建 API 可创建新任务；本轮已验证该重试路径，不改变既有状态机。
5. 本轮无 UI 改动，不新增 V-01 视觉对照基线。

## 8. 验证命令与结果

- 集成测试定向：`RUN_INTEGRATION=1 node --env-file=.env.test ./node_modules/vitest/vitest.mjs run apps/api/src/kb/m3_10_lifecycle.integration.test.ts` → **Test Files 1 passed，Tests 3 passed（tests 7.75s，Duration 32.46s）**。
- 受影响回归：`RUN_INTEGRATION=1 node --env-file=.env.test ./node_modules/vitest/vitest.mjs run apps/api/src/kb/m3_05_pipeline.integration.test.ts` → **Test Files 1 passed，Tests 4 passed（35.70s）**。
- 静态与构建门禁在提交前执行并记录到 `docs/execution_progress.md`。
- 提交与远程 CI：实现/测试/报告提交 `3940fb3`；首轮 CI run `51019507273` 因 M3-10 step 使用 `run: |` 将命令与测试路径拆成两条命令，导致执行无路径 `vitest run` 误跑全量并发生并发互扰（14 failed），该 step 失败与 M3-10 用例本身无关。修复提交 `5d032d0` 改为 `run: >-` 后，远程 CI run `51020607193`（https://github.com/CJLOdyssey/agent-studio-personal/actions/runs/51020607193）`quality-gate` 与 `integration-tests` 双 job success，M3-10 独立 step 通过。
