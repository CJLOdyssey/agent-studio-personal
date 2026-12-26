# M2-04 契约、越权与密钥泄露测试报告

- 版本：`develop` @ `4f661b9`（基线 `919ae20`）
- 执行日期：2026-12-21（北京时间）
- 执行环境：本地云主机（Node `v24.24.0`、pnpm `12.30.1`、PostgreSQL `19.0` + pgvector `1.0.0`、Redis `8.12.2`、Vault `2.2.2` dev transit、MinIO 本地桶）；远程 GitHub Actions（Node `26.15.1`，`pgvector/pgvector:pg19`、`redis:8.12.2`、`hashicorp/vault:2.2.2`、MinIO 源码构建）
- 关联任务：M2-04（依赖 M1-08、M2-01、M2-02）
- 关联依据：D21、D23、AC-06、AC-49（完整 AC 验收仍待 M4-10 等后续任务）

## 1. 测试结果总览

| 范围 | 命令 | 结果 | 通过/失败/跳过 |
|---|---|---|---|
| OpenAPI 契约与模型定向单测 | `node ./node_modules/vitest/vitest.mjs run apps/api/src/models/openapi_contract.test.ts apps/api/src/models/provider_adapter.test.ts apps/api/src/models/provider_credential_cipher.test.ts apps/api/src/models/models_validation.test.ts apps/api/src/models/model_reference_guard.test.ts apps/api/src/models/outbound_url.test.ts` | 通过 | 6 文件，37 / 0 / 0（其中新增契约测试 4） |
| M2 模型与安全定向集成 | `RUN_INTEGRATION=1 node --env-file=.env.test ./node_modules/vitest/vitest.mjs run apps/api/src/models/models.integration.test.ts apps/api/src/models/m2_04_security.integration.test.ts` | 通过 | 2 文件，7 / 0 / 0（其中新增 M2-04 集成用例 1，内部断言覆盖 40+ 请求/响应） |
| 静态检查与构建 | `pnpm run format:check`、`pnpm run lint`、`pnpm run typecheck`、`pnpm run build` | 通过 | format 通过；lint 5 包 0 警告/0 错误；typecheck 5/5；build 全工作区成功 |
| 远程 CI | GitHub Actions run `50828736464`（https://github.com/CJLOdyssey/agent-studio-personal/actions/runs/50828736464） | 通过 | `quality-gate` success；`integration-tests` success（已包含新增 `m2_04_security.integration.test.ts`） |

说明：本轮按偏好仅运行与改动相关的本地定向测试，未在本地执行全量测试；全量单测/契约/构建与远程集成测试由 `develop` 推送触发的远程 CI 执行并通过。

## 2. OpenAPI 请求/响应契约校验

新增 `apps/api/src/models/openapi_contract.test.ts`（4 用例）与 `m2_04_security.integration.test.ts` 内的动态 OpenAPI 校验器，直接读取 `docs/openapi.yaml` 作为唯一事实源：

- **接口与状态码**：校验 `/providers`（GET/POST）、`/providers/{id}`（PATCH/DELETE）、`/providers/{id}/credential`（PATCH）、`/providers/{id}/verify`（POST）、`/providers/{id}/remote-models`（GET）、`/models`（GET/POST）、`/models/{id}`（PATCH/DELETE）、`/models/{id}/test`（POST）、`/exports`（POST）、`/imports`（POST）、`/jobs/{id}`（GET）均已声明，且实际返回的 200/201/202/204/400/404/409 状态码被显式或 `default` 响应覆盖。
- **请求必填字段**：校验创建供应商必填 `vendor_option`、`api_key`；创建模型必填 `name`、`provider_id`、`model_key`、`type`；创建导出必填 `types`；创建导入必填 `file_id`。
- **响应结构**：运行时按 `docs/openapi.yaml` 的 `Provider`、`Model`、`Job`、`Error` 组件 schema 递归校验必填字段、字段白名单、类型、`enum`、`uuid` 与 `date-time` 格式；本轮实测覆盖：
  - `POST /v1/providers` 201、`GET /v1/providers` 200、`PATCH /v1/providers/{id}` 200 → `Provider`
  - `POST /v1/models` 201、`GET /v1/models` 200、`PATCH /v1/models/{id}` 200 → `Model`
  - `POST /exports` 202（`result: null`）、`POST /imports` 202、`GET /jobs/{id}` 200（含成功导出任务）→ `Job`
  - 跨用户 404 响应 → `Error`
- **敏感字段约束**：`Provider`/`Model` schema 不得声明 `api_key`、`credential_ciphertext`、`credential_iv`、`credential_tag`、`credential_dek_wrapped`、`credential_kms_key_id`、`credential` 字段；`Provider` 保留 `key_hint`/`key_status`，`Model` 保留 `provider_id`/`embedding_dim`。

## 3. 越权隔离矩阵（使用用户 A 的真实资源 ID，以用户 B 令牌访问）

| 请求 | 期望 | 实际 |
|---|---|---|
| `PATCH /v1/providers/{providerId}` | 404 `NOT_FOUND` | 通过 |
| `DELETE /v1/providers/{providerId}` | 404 `NOT_FOUND` | 通过 |
| `PATCH /v1/providers/{providerId}/credential` | 404 `NOT_FOUND` | 通过 |
| `POST /v1/providers/{providerId}/verify` | 404 `NOT_FOUND` | 通过 |
| `GET /v1/providers/{providerId}/remote-models` | 404 `NOT_FOUND` | 通过 |
| `PATCH /v1/models/{modelId}` | 404 `NOT_FOUND` | 通过 |
| `DELETE /v1/models/{modelId}` | 404 `NOT_FOUND` | 通过 |
| `POST /v1/models/{modelId}/test` | 404 `NOT_FOUND` | 通过 |
| `GET /v1/jobs/{jobId}`（用户 A 导出任务） | 404 `NOT_FOUND` | 通过 |
| `POST /v1/imports`（用户 A 的备份 `file_id`） | 404 `NOT_FOUND` | 通过 |

补充断言：用户 B 的 `GET /v1/providers` 与 `GET /v1/models` 均为空；越权矩阵执行后，用户 A 的供应商状态（`alias`、`key_status='invalid'`、`model_count=1`）和模型状态（更新后的名称、`model_key='m204-chat'`、`status='enabled'`）保持不变，确认没有发生跨用户修改或删除。

## 4. 明文凭据泄露扫描

使用测试假密钥 `sk-m204-plaintext-secret-1234567890` 创建供应商、模型并完成用户 A 导出任务与用户 B 跨用户矩阵，扫描范围与结果：

| 扫描面 | 检查内容 | 结果 |
|---|---|---|
| HTTP 响应体 | 所有供应商/模型/导出/导入/任务/错误响应（含 `key_hint`） | 未出现完整密钥；未出现 `credential_ciphertext`、`credential_dek_wrapped`、`vault:vN:` |
| 运行时结构化日志 | 通过 `CreateAppOptions.logger` 注入捕获日志（含 API 与 Worker 日志，日志行数 > 0） | 未出现完整密钥、密文字段或 `Bearer ` 令牌明文 |
| 数据库审计 | `audit_logs` 全量 `row_to_json` 文本扫描（含成功/失败审计） | 未出现完整密钥或密文字段 |
| 数据库凭据列 | `providers.credential_ciphertext` / `credential_dek_wrapped` | 密文字节不含明文密钥；DEK 为 `vault:vN:` 封装 |
| 导出 ZIP 包 | `manifest.json`、`account.json`、`memories.json` 全条目文本扫描 | 未出现完整密钥、`credential_ciphertext`、`credential_dek_wrapped`、`vault:vN:`、`"api_key"`；`manifest.excluded` 明确包含 `provider_credentials`、`tool_mcp_credentials` |

说明：当前 `schema_version=1` 导出包按既有范围只包含账号与长期记忆白名单文件（供应商/模型完整对象导出与导入的重建、脱敏清单由 M4-10 收口），因此本次扫描同时验证了“凭据不入导出包”与“导出白名单不含凭据字段”。

## 5. 发现缺陷与修复

| 编号 | 严重级 | 现象 | 根因 | 修复 | 状态 |
|---|---|---|---|---|---|
| M2-04-D1 | 高 | `PATCH /v1/models/{id}` 对合法名称/字段更新返回 500 `INTERNAL_ERROR`，日志为 `inconsistent types deduced for parameter $4` | `updateModel` SQL 中 `$4` 同时用于 `SET model_key = $4`（varchar 赋值推断）与 `CASE WHEN model_key <> $4`（varchar 比较推断），PostgreSQL 19 报参数类型推断冲突 | `apps/api/src/models/provider_models.service.ts` 两处改为 `$4::text`；新增 M2-04 集成用例对 PATCH 后 200 与字段更新做回归断言 | 已修复并验证 |
| M2-04-D2 | 中 | `docs/openapi.yaml` 的 `Job.result` 仅声明 `object`，但排队任务按数据字典返回 `result: null`，契约校验会误报 | M1 落地时 schema 未同步 `async_jobs.result jsonb NULL` 的可空语义 | 将 `Job.result` 类型改为 `[object, 'null']`，并新增契约单测固定回归 | 已修复并验证 |

当前无未关闭的 M2-04 缺陷。

## 6. 未覆盖与风险说明

- 本次 OpenAPI 校验聚焦 M2 新增/相关接口及 `Provider`/`Model`/`Job`/`Error` 组件顶层字段；`capabilities`、`result` 等自由结构内部字段不做穷举校验，其余全量接口契约统一由后续里程碑契约测试与 CI `pnpm run test` 持续覆盖。
- `imports` 本用例仅验证跨用户 404 与本人备份文件排队 202；真实 ZIP 导入校验仍由 M1-08 `data_rights_integration.test.ts` 承担。
- 前端浏览器 Network 面板真实抓包与 UI 级 XSS/凭据展示检查待 M2-07/M2-08 完成后在 M2-10 浏览器回归中补充；当前已完成源码/构建产物与后端全链路凭据扫描。
- 完整 AC-06 / AC-49 仍为 0/58 计数中的未关闭项，本轮仅交付 M2-04 定义的契约、越权、密钥泄露测试与缺陷证据，不提前关闭 AC。