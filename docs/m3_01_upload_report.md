# M3-01 文件上传、类型/大小校验与对象存储验收报告

- 任务：M3-01（依赖 M2-07；验收口径 D09 / D07 / D19 / AC-32）
- 执行时间：2026-12-22（Asia/Shanghai）
- 环境：本地真实 PostgreSQL 19 + pgvector、Redis 8.12、Vault 2.2.2 Transit、MinIO；Node 24 运行本地验证、CI Node 26.15.1
- 结论：M3-01 通过；M3-02 解锁为 `ready`

## 1. 实现范围

1. 迁移 `apps/api/migrations/0009_knowledge_base_files.sql`：新增 `kb_status`/`document_status`/`document_source_type`/`document_chunk_mode`/`outbox_status`/`cleanup_resource_type`/`cleanup_job_status` 枚举，建 `kb_folders`、`knowledge_bases`、`kb_documents`、`outbox`、`cleanup_jobs` 表、名称大小写不敏感唯一索引、RLS 与 `agentstudio_app` 最小授权；嵌入模型外键 `ON DELETE RESTRICT`。
2. 对象存储流式上传：`ObjectStorage.putStream` 支持大文件；`POST /v1/files` 改为逐文件流式 spool + `MeterTransform`（前 8192 字节魔数、SHA-256、大小上限）再上传，支持 `purpose=kb_document|chat_attachment`，无客户端对象路径输入；对象键固定为 `{user_id}/{purpose}/{file_id}`。
3. 文件校验（`kb_validation.ts` 纯函数）：KB 上传支持 `.txt/.md/.markdown/.docx/.csv/.xlsx/.pdf/.html/.htm/.pptx` 按扩展名 + MIME + 魔数校验（PDF `%PDF-`、OOXML ZIP `PK\x03\x04`、文本禁 NUL/伪造二进制头）；单文件默认上限 500 MB（`KB_DOCUMENT_MAX_BYTES`，部署可调低）、单用户总量默认 50 GB（`UPLOAD_QUOTA_BYTES`，超限 403 `FORBIDDEN`）；空文件与非法类型拒绝且不落 DB、不留对象。聊天附件 512 KB 上限保持兼容。
4. 知识库与文档接口（`/v1/knowledge-bases`、`/v1/knowledge-bases/{id}/documents`、`/v1/documents/{id}`）：KB 创建/列表/详情（重名 409、跨用户 404、模型启用与类型校验）；文档创建必须带 `Idempotency-Key`（24h 幂等与请求哈希冲突 409），事务内 `kb_documents.status=pending` + `async_jobs(kb_ingest)` + `outbox(kb.document.ingest)`，同 KB 行锁串行重名并自动 ` (2)`/` (3)` 后缀保留扩展名，chunk_mode/overlap 校验；文档列表游标分页与详情。
5. 下载与删除：新增 `GET /v1/files/{id}/download`，鉴权后仅接受 UUID 查本人 `ready` 文件并 302 到 300 秒预签名 URL（`Cache-Control: no-store`，跨用户/非法路径 404）；删除文档事务内将文件置 `deleted`、取消该文档 queued/running `kb_ingest`、删除 pending outbox 与文档记录，写 `cleanup_jobs` 后尝试删除对象，失败保留 pending/attempt+1/next_run_at +5 分钟补偿；维护 Worker 新增 `processCleanupJobs` 扫描重试并处理超时 `processing` 行；审计写 `kb.create`/`kb.document.create`/`kb.document.delete`。
6. 文档/契约/CI：`docs/openapi.yaml`、`docs/api_contract.md` 同步下载接口并重新生成 `apps/web/src/api/api_types.ts`；新增根脚本 `test:integration:m3`，CI `integration-tests` 增加 M3-01 集成 step；`.env.example` 与 `packages/platform` 配置/单测同步。

## 2. 验收证据

| 验证项 | 命令 | 结果 |
|---|---|---|
| M3-01 集成（真实 PG/MinIO/Vault/Redis） | `RUN_INTEGRATION=1 node --env-file=.env.test ./node_modules/vitest/vitest.mjs run apps/api/src/kb/m3_01_files.integration.test.ts` | 4/4 通过：KB 重名/归属/模型规则；合法 PDF/DOCX/600KB MD/CSV 上传、非法类型/空文件/超限 413、配额 403 且无 DB 行；pending 文档+outbox+async_jobs 事务/幂等冲突/重名后缀/跨用户 404/未知字段 400；下载 302 内容一致/归属 404/任意路径参数被忽略/删除后清理成功且任务 canceled/重复删除 404 |
| 迁移集成（9 个迁移与表清单/漂移） | `RUN_INTEGRATION=1 node --env-file=.env.test ./node_modules/vitest/vitest.mjs run apps/api/src/infra/migrate.integration.test.ts` | 2/2 通过 |
| 附件回归（M2-08） | `RUN_INTEGRATION=1 node --env-file=.env.test ./node_modules/vitest/vitest.mjs run apps/api/src/chat/m2_08_attachments.integration.test.ts` | 4/4 通过（聊天附件流式上传与 512 KB 上限未回归） |
| 账号注销清理回归（worker） | `RUN_INTEGRATION=1 node --env-file=.env.test ./node_modules/vitest/vitest.mjs run apps/worker/src/account_deletion_integration.test.ts` | 1/1 通过（新增 KB/cleanup/outbox 清理计数） |
| 定向单测 | `node ./node_modules/vitest/vitest.mjs run apps/api/src/kb/kb_validation.test.ts packages/platform/src/config.test.ts apps/worker/src/cleanup_jobs.test.ts` | 9/9 通过（KB 校验 4、配置 2、清理任务 3） |
| 工程检查 | `pnpm run api:types:check`、`pnpm run format:check`、`pnpm run lint`、`pnpm run typecheck`、`pnpm --filter @agentstudio/platform run build` | 全部通过 |

测试清理：`m301_*@example.test` 测试用户、文档、文件、outbox、cleanup_jobs 残留均为 0；对象存储已由删除用例清理。

## 3. 本轮缺陷与修复

- 集成测试辅助函数仍按旧位置参数调用 `upload(token, name, mime, content)` → 已统一改为对象参数，测试辅助修正后重跑。
- 集成测试统计 SQL 将 `doc.id` 误作为 `kb_id` 绑定导致文档计数为 0 → 修正参数绑定，复跑通过。
- `listKnowledgeBases`（`created_at:desc`）与 `listDocuments` 游标日期列未与实际排序/查询列一致 → 已按排序日期列编码游标。
- 平台配置/类型变更后 `api:types:check` 因 OpenAPI 新下载路由类型未再生成而失败 → 运行 `pnpm run api:types` 更新 `apps/web/src/api/api_types.ts` 后通过。

## 4. 遗留与风险

- M3-01 只交付后端能力与接口，无 UI 页面，不涉及 V-01 视觉对照（知识库页面为 M3-04）。
- 解析 Worker（PDF/DOCX/MD/CSV 解析、失败重试、进度状态）归 M3-02；当前 `kb_documents` 保持 `pending`，`outbox` 尚无投递消费者。
- AC-32 全链路（上传→解析→索引→搜索→引用）需 M3-02～M3-04 闭环后关闭；总体验收完成度仍按 0/58 记。
- `GET /v1/files/{id}/download` 当前允许下载本人任意 `ready` 文件；后续如细分权限再按场景收紧。