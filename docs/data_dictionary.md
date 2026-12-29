# D07 · 数据字典与字段约束

> 数据库基线（2026-12-21 锁定）：**PostgreSQL 19 + pgvector 1.0.0**（不使用独立向量库）。所有 `id uuid PK` 默认值为 PostgreSQL 19 内置 `uuidv7()`；JSONB 仅用于确实半结构化的配置；全文索引使用内置 `tsvector` + GIN（中文由应用侧 bigram 分词写入）。所有表默认含 `id uuid PK`（除注明）与 `created_at/updated_at timestamptz`。API JSON 使用本表字段名（snake_case）。长度按 Unicode 码点计数。

## 1. 通用约定与枚举

- 字符串默认 `NOT NULL`（空串不合法），时间统一 `timestamptz`（UTC 存储，接口 ISO 8601 毫秒）。
- 所有用户数据表含 `user_id uuid NOT NULL REFERENCES users(id)` 并建索引 `(user_id, ...)`；开启 PostgreSQL RLS。
- 布尔默认值在字段中注明；枚举用 `CHECK` 或数据库 enum。
- 通用字段：`version integer NOT NULL DEFAULT 1` 用于乐观锁（更新成功 `+1`）；`deleted_at` 仅用于需要保留 tombstone 的对象（本版业务对象除账号外均硬删除，不设通用软删）。

| 枚举                          | 值                                                                                                                                                                                                                             |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `model_type`                  | `chat` / `embedding` / `rerank`                                                                                                                                                                                                |
| `project_status`              | `active` / `archived`                                                                                                                                                                                                          |
| `todo_status`                 | `todo` / `doing` / `done`                                                                                                                                                                                                      |
| `todo_priority`               | `high` / `medium` / `low`                                                                                                                                                                                                      |
| `todo_repeat`                 | `none` / `daily` / `weekly` / `monthly`                                                                                                                                                                                        |
| `task_status`                 | `active` / `paused`                                                                                                                                                                                                            |
| `task_run_status`             | `queued` / `running` / `succeeded` / `failed` / `canceled`                                                                                                                                                                     |
| `document_status`             | `pending` / `processing` / `indexed` / `failed`                                                                                                                                                                                |
| `conversation_status`         | `idle` / `replying` / `replied` / `failed`                                                                                                                                                                                     |
| `message_role`                | `user` / `assistant`                                                                                                                                                                                                           |
| `message_status`              | `streaming` / `complete` / `stopped` / `failed`                                                                                                                                                                                |
| `notification_type`           | `success` / `info` / `warning` / `danger`                                                                                                                                                                                      |
| `usage_source`                | `chat` / `agent_trial` / `scheduled_task` / `kb_ingest_embedding` / `kb_ingest_llm` / `kb_query_embedding` / `kb_rerank` / `kb_query_optimize`（数据库类型保留历史值 `model_test` 以兼容既有记录，应用层不再接受或提供该来源） |
| `job_status`                  | `queued` / `running` / `succeeded` / `failed` / `canceled`                                                                                                                                                                     |
| `resource_type`               | `skill` / `prompt` / `tool` / `mcp`（四类全部开放；`mcp` 即外部服务）                                                                                                                                                          |
| `tool_kind`                   | `builtin` / `sandbox` / `http_api` / `custom`（对应原型内置工具/沙箱工具/内部 API/自定义工具）                                                                                                                                 |
| `tool_auth_type`              | `none` / `api_key` / `bearer`                                                                                                                                                                                                  |
| `auth_location`               | `header` / `query`                                                                                                                                                                                                             |
| `mcp_transport`               | `streamable_http` / `sse`                                                                                                                                                                                                      |
| `mcp_auth_type`               | `none` / `api_key` / `oauth2`                                                                                                                                                                                                  |
| `mcp_connection_status`       | `pending` / `connected` / `error`                                                                                                                                                                                              |
| `oauth_status`                | `not_required` / `pending` / `authorized` / `revoked` / `error`                                                                                                                                                                |
| `tool_call_status`            | `pending` / `approved` / `denied` / `expired` / `running` / `succeeded` / `failed` / `blocked` / `canceled`                                                                                                                    |
| `tool_risk_level`             | `read_only` / `side_effect`                                                                                                                                                                                                    |
| `integration_credential_kind` | `tool_api_key` / `mcp_api_key` / `mcp_client_secret` / `mcp_access_token` / `mcp_refresh_token`                                                                                                                                |

## 2. 账号与设置

### 2.1 `users`

| 字段                                                      | 类型/约束                                                      | 说明                                                                                         |
| --------------------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `id`                                                      | uuid PK                                                        | 用户                                                                                         |
| `email`                                                   | varchar(254) UNIQUE NOT NULL                                   | 标准化小写邮箱，应用层加密存储；仅在发送验证码/安全通知时解密，界面脱敏为 `a***@example.com` |
| `email_hash`                                              | bytea UNIQUE NOT NULL                                          | 邮箱 HMAC-SHA256（KMS pepper），用于查重/风控，注销后保留哈希                                |
| `status`                                                  | enum `active/disabled/pending_deletion/deleted`，默认 `active` | —                                                                                            |
| `terms_version` / `privacy_version` / `ai_notice_version` | varchar(20) NULL                                               | 最近同意版本                                                                                 |
| `agreed_at`                                               | timestamptz NULL                                               | 同意时间                                                                                     |
| `password_hash`                                           | text NULL                                                      | 可选；`scrypt` 派生哈希（随机盐、参数与哈希），仅服务端校验使用，不返回接口/日志/导出        |
| `password_updated_at`                                     | timestamptz NULL                                               | 最近一次设置或重置密码时间                                                                   |
| `disabled_reason`                                         | varchar(200) NULL                                              | 仅 `disabled`                                                                                |
| `deletion_requested_at` / `deletion_due_at`               | timestamptz NULL                                               | 注销预约与到期                                                                               |
| `last_login_at`                                           | timestamptz NULL                                               | —                                                                                            |
| `failed_attempts`                                         | smallint 默认 0                                                | 历史验证码暴力尝试计数（现行计数与锁定主要存 Redis，按验证码用途隔离）                       |
| `locked_until`                                            | timestamptz NULL                                               | —                                                                                            |

### 2.2 `auth_sessions`

`id uuid PK`、`user_id`、`refresh_token_hash bytea UNIQUE`、`expires_at`、`last_seen_at`、`revoked_at NULL`、`ip_hash bytea NULL`、`user_agent_hash bytea NULL`、`created_at`。索引 `(user_id, revoked_at, expires_at)`；最多 5 个未吊销会话。

### 2.3 `user_settings`（`user_id` PK）

| 字段                       | 类型/默认                                         | 约束                                                                |
| -------------------------- | ------------------------------------------------- | ------------------------------------------------------------------- |
| `theme`                    | `light/dark/system`，默认 `light`                 | —                                                                   |
| `default_model_id`         | uuid NULL REFERENCES models                       | 必须为用户可用 chat 模型或 NULL                                     |
| `global_instructions`      | text，默认见 D03 2.11                             | ≤2000 字符                                                          |
| `memory_enabled`           | boolean 默认 true                                 | —                                                                   |
| `sensitive_filter_enabled` | boolean 默认 true                                 | —                                                                   |
| `auto_cleanup_enabled`     | boolean 默认 false                                | —                                                                   |
| `auto_cleanup_days`        | smallint 默认 180                                 | ∈ {90,180,365}                                                      |
| `monthly_token_budget`     | bigint 默认 0                                     | 0–100,000,000,000                                                   |
| `budget_hard_limit`        | boolean 默认 false；用户设置预算 >0 时默认置 true | 预算为 0 时必须 false；关闭时需二次确认                             |
| `audit_retention_days`     | smallint 默认 180                                 | ∈ {90,180,365}                                                      |
| `version`                  | integer 默认 1                                    | ≥1；PATCH `/settings` 乐观锁 `If-Match` 与响应返回，每次实际变更 +1 |

### 2.4 `assistant_memories`

`id`、`user_id`、`content varchar(120)`（3–120 字，去除首尾空白）、`created_at`、`updated_at`。同一用户最多 20 条（事务内 `SELECT count(*) FOR UPDATE` 用户行或 `user_settings` 行）；重复内容拒绝。

## 3. 模型服务

### 3.1 `providers`

| 字段                               | 类型/约束                                | 说明                                                                                                     |
| ---------------------------------- | ---------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `id`                               | uuid PK                                  | —                                                                                                        |
| `user_id`                          | uuid                                     | —                                                                                                        |
| `name`                             | varchar(40)                              | 显示名，用户内唯一（不区分大小写）；预设厂商用固定显示名，自定义为别名                                   |
| `alias`                            | varchar(24) NULL                         | 自定义别名，≤24，禁 `" ' < > \``；预设为 NULL                                                            |
| `vendor_option`                    | varchar(40)                              | 目录键：`openai`、`deepseek`、`custom_openai_compatible` 等                                              |
| `base_url`                         | varchar(2048) NULL                       | 自定义必填；HTTPS 443 公网地址，禁止 IP/内网/私网解析，每次出站固定已校验 IP；预设为空使用适配器默认地址 |
| `credential_ciphertext`            | bytea NULL                               | AES-256-GCM 密文（禁止明文/可逆编码）                                                                    |
| `credential_iv` / `credential_tag` | bytea NULL                               | 12 字节 nonce / 16 字节 GCM tag，拆分存储                                                                |
| `credential_dek_wrapped`           | text NULL                                | Vault Transit 封装的随机 DEK（`vault:vN:...`）                                                           |
| `credential_kms_key_id`            | varchar(100) NULL                        | 封装 DEK 使用的 KMS key 标识；轮换后用于识别旧信封                                                       |
| `key_hint`                         | varchar(24) NULL                         | 仅末 4 位，如 `••••5.4`；不可还原                                                                        |
| `key_status`                       | `active/disabled/invalid`，默认 `active` | 替代原型 `credential.status`                                                                             |
| `verified_at`                      | timestamptz NULL                         | 最近校验成功时间                                                                                         |
| `last_error_code`                  | varchar(40) NULL                         | 最近调用/校验错误码                                                                                      |
| `version`                          | int 默认 1                               | —                                                                                                        |

### 3.2 `models`

| 字段                      | 类型/约束                          | 说明                                                                             |
| ------------------------- | ---------------------------------- | -------------------------------------------------------------------------------- |
| `id`                      | uuid PK                            | —                                                                                |
| `user_id` / `provider_id` | uuid                               | provider 删除级联                                                                |
| `name`                    | varchar(100)                       | 用户内全局唯一（不区分大小写，跨类型）；用于展示与请求默认值                     |
| `model_key`               | varchar(128)                       | 发给供应商的模型标识；同供应商内唯一                                             |
| `type`                    | `chat/embedding/rerank`            | 创建后不可改                                                                     |
| `status`                  | `enabled/disabled`，默认 `enabled` | —                                                                                |
| `capabilities`            | jsonb，默认 `{}`                   | 见下表；未知/未配置字段缺省                                                      |
| `embedding_dim`           | integer NULL                       | `type=embedding` 必填，1–16384；被文档引用后不可改                               |
| `tested_at`               | timestamptz NULL                   | 最近调用成功                                                                     |
| 默认模型                  | —                                  | 不设 `is_default` 列；默认对话模型以 `user_settings.default_model_id` 为唯一权威 |

`capabilities` 允许键：

| 键                                                         | 类型                        | 约束                                                                                               |
| ---------------------------------------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------- |
| `context_window`                                           | integer                     | ≥1，可选                                                                                           |
| `max_output_tokens`                                        | integer                     | ≥1 且 ≤ `context_window`（若两者都有）                                                             |
| `supports_reasoning`                                       | boolean                     | 可选                                                                                               |
| `reasoning_levels`                                         | array<{value,label}>        | 仅 `supports_reasoning=true`；value 非空、唯一                                                     |
| `supports_temperature`                                     | boolean                     | 可选                                                                                               |
| `temperature_min` / `temperature_max` / `temperature_step` | number                      | 默认 0 / 2 / 0.1；`min < max`                                                                      |
| `temperature_requires_reasoning_off`                       | boolean                     | 默认 false                                                                                         |
| `context_tiers`                                            | array<{value,label,tokens}> | 可选；value 唯一，tokens 正整数                                                                    |
| `supports_vision`                                          | boolean                     | 默认 false                                                                                         |
| `supports_streaming`                                       | boolean                     | 默认 true；false 时前端在连接前提示将一次性返回，不伪称流式                                        |
| `supports_tools`                                           | boolean                     | 默认 false；仅声明 true 的模型可绑定/调用工具与 MCP；声明后必须通过适配器真实 tool_calls 能力测试  |
| `max_tokens`                                               | integer                     | 嵌入模型单条输入上限，≥1，可选；知识库问答对索引按它限定尺寸                                       |
| `max_batch_size`                                           | integer                     | 嵌入模型单请求最多条数，1–2048，可选；worker 未配置时回落 32，硬上限 2048                          |
| `max_batch_tokens`                                         | integer                     | 嵌入模型单请求合计 tokens，≥1，可选；设置前必须先设 `max_batch_size`，worker 按累计 token 提前拆批 |

## 4. 知识库与文件

### 4.1 `files`（对象存储元数据）

`id uuid PK`、`user_id`、`purpose enum(kb_document|project_file|chat_attachment|export|backup)`（`backup` 由 `POST /files` 真实上传 ZIP，≤200 MB，写入 24 小时 `expires_at`，不占知识库/项目/附件配额）、`object_key varchar(512)`（不含用户输入，`{user_id}/{purpose}/{uuid}`）、`original_name varchar(255)`、`ext varchar(16)`、`mime varchar(100)`、`size_bytes bigint`（0–524,288,000 对文档/资料/附件；导出另计）、`sha256 char(64)`、`status enum(uploading|ready|deleted|expired)`、`expires_at timestamptz NULL`、`created_at`。`(user_id, sha256, purpose, size_bytes)` 可建普通索引用于去重提示，不强制唯一。

### 4.2 `kb_folders`

`id`、`user_id`、`name varchar(100)`（同一父级唯一）、`description varchar(200) NULL`、`parent_id uuid NULL`（首发仅一层：必须 NULL；预留层级）、`created_at`、`updated_at`。

### 4.3 `knowledge_bases`

| 字段                        | 类型/约束                                          | 说明                                                          |
| --------------------------- | -------------------------------------------------- | ------------------------------------------------------------- |
| `id` / `user_id`            | uuid                                               | —                                                             |
| `folder_id`                 | uuid NULL REFERENCES kb_folders ON DELETE SET NULL | 删除文件夹时移回根目录                                        |
| `name`                      | varchar(30)                                        | 用户内唯一                                                    |
| `description`               | varchar(200) NULL                                  | —                                                             |
| `embedding_model_id`        | uuid NOT NULL REFERENCES models                    | 必须 `type=embedding` 且可用                                  |
| `agent_model_id`            | uuid NULL                                          | 必须 `type=chat`（文本理解模型），可空                        |
| `vlm_model_id`              | uuid NULL                                          | 必须 `type=chat` 且 `capabilities.supports_vision=true`，可空 |
| `status`                    | `ready/reindexing`，默认 `ready`                   | 重建时 `reindexing`                                           |
| `reindex_job_id`            | uuid NULL                                          | 当前重建任务                                                  |
| `reindex_from_model_id`     | uuid NULL                                          | 旧嵌入模型（用于审计/恢复提示）                               |
| `search_config`             | jsonb NOT NULL                                     | 见 4.4，默认值见下                                            |
| `created_at` / `updated_at` | timestamptz                                        | —                                                             |

`search_config` 默认：`{"search_mode":"mixed","embedding_weight":0.5,"using_rerank":false,"rerank_model_id":null,"rerank_candidate_num":30,"rerank_weight":0.5,"limit":5000,"similarity":0,"query_extension":false,"query_extension_model_id":null,"query_extension_prompt":null}`。约束：`search_mode ∈ {embedding, full_text, mixed}`；`embedding_weight ∈ [0.1,0.9]`；`rerank_candidate_num ∈ [10,100]` 且为 10 的倍数；`rerank_weight ∈ [0.1,1]`；`limit ∈ [100,20000]` 整数；`similarity ∈ [0,1]`；`using_rerank=true` 时必须指向可用的 `type=rerank` 模型（`rerank_model_id`），否则 `VALIDATION_ERROR`；`query_extension=true` 时 `query_extension_model_id` 必须为可用 chat 模型。

### 4.4 `kb_documents`

| 字段                           | 类型/约束                               | 说明                                                                    |
| ------------------------------ | --------------------------------------- | ----------------------------------------------------------------------- |
| `id` / `user_id` / `kb_id`     | uuid                                    | kb 删除级联                                                             |
| `file_id`                      | uuid NULL                               | 空白文档为空；上传文件非空                                              |
| `name`                         | varchar(80)                             | 同知识库唯一（不区分大小写），含扩展名（空白文档默认 `.md`）            |
| `source_type`                  | `upload/blank/csv_import/backup_import/website` | `website` 为网站抓取同步生成的资料                                     |
| `size_bytes`                   | bigint                                  | ≤524,288,000                                                            |
| `status`                       | `pending/processing/indexed/failed`     | —                                                                       |
| `enabled`                      | boolean 默认 true                       | 仅 `indexed` 时可参与检索                                               |
| `chunk_mode`                   | `auto/custom/qa`，默认 `auto`           | 分段模式                                                                |
| `chunk_size` / `chunk_overlap` | integer NULL                            | `custom` 时：chunk_size 200–4000 字符，overlap 0–min(500, chunk_size/2) |
| `chunk_count`                  | integer 默认 0                          | 已生成分段数                                                            |
| `char_count`                   | integer 默认 0                          | 提取文本字符数                                                          |
| `error_code` / `error_message` | varchar(40)/varchar(300) NULL           | 用户可读说明（脱敏）                                                    |
| `generation`                   | integer 默认 1                          | 每次重建自增，用于取消旧任务写回                                        |
| `created_at` / `updated_at`    | timestamptz                             | —                                                                       |

### 4.5 `kb_chunks`

`id uuid PK`、`user_id`、`kb_id`、`document_id`（级联删除）、`generation integer`、`seq integer`（文档内从 1 开始，`(document_id,generation,seq)` 唯一）、`content text`（1–16000 字符）、`token_count integer ≥1`、`enabled boolean 默认 true`、`embedding_model_id uuid NOT NULL`、`embedding_dim integer NOT NULL`、`embedding vector`（无 typmod 的可变维列，pgvector 1.0.0）、`metadata jsonb`（`{page, heading, row, qa_question}` 可空）、`search_tsv tsvector`（全文索引，GIN；中文由应用侧 bigram 分词后写入，不依赖额外分词扩展）、`created_at`。索引：`(kb_id, document_id, enabled)`；向量检索按 `embedding_dim` 建表达式/分区 HNSW 索引，查询必须同时过滤 `user_id`、`kb_id`、`embedding_model_id` 与 `embedding_dim` 为知识库当前模型；pgvector 1.0 默认开启 HNSW 迭代索引扫描，带距离过滤的查询需按 D12 第 10 节评估执行计划。

### 4.6 `kb_test_history`

`id`、`user_id`、`kb_id`（级联删除）、`query varchar(512)`、`config_snapshot jsonb`、`results jsonb`（命中数组，最多保存 20 条，每条含 `chunk_id/doc_id/doc_name/seq/score/excerpt/score_detail`）、`duration_ms integer`、`created_at`。每知识库保留最近 20 条，超出由插入事务删除最旧。

### 4.7 `kb_websites`

网站抓取同步的站点配置与增量状态（每个知识库下 `normalized_url` 唯一）。字段：`id`、`user_id`、`kb_id`（联合外键归属 `knowledge_bases`，级联删除）、`url varchar(2048)`、`normalized_url varchar(2048)`、`selector varchar(200) NULL`、`document_id uuid NULL REFERENCES kb_documents ON DELETE SET NULL`、`content_hash varchar(64) NULL`（归一化正文 sha256，用于跳过无变化重训）、`last_status varchar(16) NULL`（`synced/unchanged/empty/failed`）、`last_error_code varchar(40) NULL`、`last_error_message varchar(300) NULL`、`last_attempt_at timestamptz NULL`、`last_synced_at timestamptz NULL`、`created_at`、`updated_at`。索引 `(kb_id, user_id, updated_at DESC, id DESC)`；启用 RLS（按 `app.user_id` 隔离），运行时角色仅 `SELECT/INSERT/UPDATE/DELETE`。抓取只允许 HTTPS 443 且经平台 `validateOutboundUrl` 校验（禁 IP 字面量与保留网段、DNS 校验、同源至多 2 次跳转、响应体上限），同步请求内按归一化 URL 去重。

## 5. 智能体与资源

### 5.1 `resources`

`id`、`user_id`、`type resource_type`（`skill/prompt/tool/mcp` 四类全部开放）、`name varchar(30)`（同用户同类型唯一）、`description varchar(200) NULL`、`content text NULL`（仅 skill ≤20000 字；prompt ≤8000 字；tool/mcp 必须为 NULL）、`status enum(enabled,disabled) 默认 enabled；mcp 固定 enabled（启用由 connection_status 表达，PATCH status 返回 VALIDATION_ERROR）`、`version integer 默认 1`、`created_at`、`updated_at`。提示词变量须为平铺的 `{{ name }}`（允许变量名两侧空白），变量名匹配 `^[A-Za-z_][A-Za-z0-9_]*$`，每个 `{{` 必须有对应 `}}` 且禁止嵌套/多余 `}}`，同名变量最多出现 20 次。资源响应中的 `reference_count` 为派生态，不落库：skill 统计 `agents.skill_ids` 包含该资源的条数，prompt 统计 `agents.prompt_id` 等于该资源的条数。资源类型创建后不可修改；tool/mcp 的专属字段落 5.2/5.3，不在 `resources` 内保存凭证或大体积配置。

### 5.2 `tools`（`resource.type=tool` 的 1:1 扩展）

主键复用 `resource_id`（`uuid PK REFERENCES resources(id) ON DELETE CASCADE`），无独立 id。字段：

| 字段                                                      | 类型/约束                                                                             | 说明                                                                                                                                                                  |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `user_id`                                                 | uuid                                                                                  | RLS 与归属校验                                                                                                                                                        |
| `kind`                                                    | `tool_kind`                                                                           | `builtin/sandbox/http_api/custom`；对应原型内置/沙箱/内部 API/自定义工具                                                                                              |
| `source_type`                                             | `enum(template,openapi_url,openapi_paste,manual)`                                     | 创建来源；更新可改配置不可改 `kind`                                                                                                                                   |
| `source_url`                                              | varchar(2048) NULL                                                                    | `openapi_url` 时的 HTTPS 文档地址（保存前校验 SSRF）                                                                                                                  |
| `base_url`                                                | varchar(2048) NULL                                                                    | `http_api/custom` 执行基地址；生产必须 HTTPS                                                                                                                          |
| `openapi_schema`                                          | jsonb NULL                                                                            | 已校验的规范化 OpenAPI/Swagger 文档；原始文本 ≤512 KB，禁止外部 `$ref` 远程解引用                                                                                     |
| `builtin_adapter`                                         | varchar(40) NULL                                                                      | `builtin` 适配器名，如 `web_search`；`sandbox` 为 `code_runner`；其余 NULL                                                                                            |
| `auth_type`                                               | `tool_auth_type` 默认 `none`                                                          | 工具鉴权类型                                                                                                                                                          |
| `auth_location` / `auth_key_name`                         | `auth_location NULL` / `varchar(100) NULL`                                            | `api_key` 位置与参数名；`bearer` 固定 Authorization 头                                                                                                                |
| `tool_definitions`                                        | jsonb NOT NULL 默认 `[]`                                                              | 归一化操作数组 `{name,description,method,path,risk_level,parameters_schema}`；最多 50 个，单个 Schema ≤32 KB，总量 ≤128 KB；name 匹配 `^[A-Za-z_][A-Za-z0-9_]{0,63}$` |
| `last_test_status` / `last_tested_at` / `last_error_code` | `enum(untested,succeeded,failed) 默认 untested` / timestamptz NULL / varchar(40) NULL | 测试或调试最近结果；错误码脱敏                                                                                                                                        |
| `created_at` / `updated_at`                               | timestamptz                                                                           | —                                                                                                                                                                     |

- `builtin/sandbox` 的 `base_url/source_url/openapi_schema NULL`；`sandbox` 工具定义固定为 `run_code`（语言 `python3.12|node26`，参数 Schema 服务端内置）；`http_api/custom` 的 `base_url` 必填。
- 风险分级约束：HTTP `GET/HEAD` 且无请求体为 `read_only`；其余方法为 `side_effect`；`sandbox` 固定 `side_effect`；`builtin web_search` 为 `read_only`。

### 5.3 `mcp_servers`（`resource.type=mcp` 的 1:1 扩展）

主键复用 `resource_id`（`uuid PK REFERENCES resources(id) ON DELETE CASCADE`）。字段：

| 字段                                                          | 类型/约束                                                   | 说明                                                                                                                        |
| ------------------------------------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `user_id`                                                     | uuid                                                        | RLS 与归属校验                                                                                                              |
| `transport`                                                   | `mcp_transport` 默认 `streamable_http`                      | `streamable_http` 默认；`sse` 为旧版 HTTP+SSE 兼容；不支持 stdio                                                            |
| `endpoint_url`                                                | varchar(2048)                                               | 生产必须 HTTPS，长度 ≤2048，保存/测试/调用前均做 SSRF 校验                                                                  |
| `auth_type`                                                   | `mcp_auth_type` 默认 `none`                                 | 无需授权 / API Key / OAuth 2.0                                                                                              |
| `auth_location` / `auth_key_name`                             | `auth_location NULL` / `varchar(100) NULL`                  | API Key 注入位置与参数名（默认 Authorization）                                                                              |
| `oauth_client_id` / `oauth_scopes`                            | `varchar(200) NULL` / `varchar(500) NULL`                   | OAuth Client ID 与空格分隔 scope；Client Secret 可空（PKCE 公共客户端）                                                     |
| `oauth_authorize_url` / `oauth_token_url`                     | `varchar(2048) NULL`                                        | 元数据发现或经校验的缓存端点；禁止内网地址                                                                                  |
| `oauth_status`                                                | `oauth_status` 默认 `not_required`                          | OAuth 授权状态；非 OAuth 资源为 `not_required`                                                                              |
| `connection_status`                                           | `mcp_connection_status` 默认 `pending`                      | `pending` / `connected` / `error`，仅 `connected` 可被智能体绑定                                                            |
| `tools_cache`                                                 | jsonb NOT NULL 默认 `[]`                                    | `[{name,description,input_schema,enabled}]`；最多 100 个工具，单个 Schema ≤64 KB、描述 ≤1000 字；新发现工具 `enabled=false` |
| `tools_cached_at` / `server_name` / `server_protocol_version` | timestamptz NULL / `varchar(100) NULL` / `varchar(30) NULL` | `tools/list` 缓存时间（1 小时有效）与服务器信息                                                                             |
| `last_connected_at` / `last_tested_at` / `last_error_code`    | timestamptz NULL / timestamptz NULL / varchar(40) NULL      | 最近连接/测试结果（脱敏）                                                                                                   |
| `created_at` / `updated_at`                                   | timestamptz                                                 | —                                                                                                                           |

- 约束：`auth_type=oauth2` 时 `oauth_client_id` 必填；`auth_type=api_key` 时 `auth_location/auth_key_name` 必填；`connection_status=connected` 时 `tools_cache` 必须至少包含 1 个工具（`MCP_TOOLS_EMPTY` 时为 `error`）。OAuth state/PKCE verifier 与短期 Streamable HTTP 会话 ID 仅存 Redis，有 TTL，不落库、不跨用户共享。

### 5.4 `integration_credentials`

| 字段                             | 类型/约束                                    | 说明                                                                                                                                                                    |
| -------------------------------- | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id` / `user_id` / `resource_id` | uuid                                         | `resource_id REFERENCES resources(id) ON DELETE CASCADE`；仅 tool/mcp 资源                                                                                              |
| `kind`                           | `integration_credential_kind`                | 工具/MCP 凭据分类，每资源每 kind 至多一行                                                                                                                               |
| `ciphertext` / `iv` / `tag`      | bytea                                        | AES-256-GCM 信封加密（与 `providers` 同一 KMS 体系）；`iv` 固定 12 字节、`tag` 固定 16 字节；禁止明文/可逆编码；AAD 为 `integration-credential:v1:{resource_id}:{kind}` |
| `dek_wrapped`                    | text NOT NULL                                | KMS 信封包装后的数据密钥（`vault:vN:...`），不可逆                                                                                                                      |
| `kms_key_id`                     | varchar(100) NOT NULL                        | 加密使用的 KMS 密钥标识（如 `transit/agentstudio`）                                                                                                                     |
| `key_hint`                       | varchar(20)                                  | 掩码提示（如末 4 位），绝不返回完整值                                                                                                                                   |
| `expires_at`                     | timestamptz NULL                             | OAuth access token 过期时间                                                                                                                                             |
| `status`                         | `enum(active,invalid,revoked)` 默认 `active` | 鉴权失败/撤销状态                                                                                                                                                       |
| `created_at` / `updated_at`      | timestamptz                                  | —                                                                                                                                                                       |

唯一索引 `(resource_id, kind)`；RLS 开启；API 响应永不返回 `ciphertext/iv/tag`；删除资源级联删除密文。OAuth 刷新与 API Key 更新仅在执行器内存解密，使用后释放引用。

### 5.5 `tool_calls`

| 字段                                          | 类型/约束                                         | 说明                                                                        |
| --------------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------- |
| `id`                                          | uuid PK                                           | 即 API/SSE 中的 `call_id`                                                   |
| `user_id`                                     | uuid                                              | 归属与 RLS                                                                  |
| `conversation_id` / `message_id`              | uuid NULL                                         | 正式对话调用关联；删除对话/消息级联删除；试运行可为空                       |
| `agent_id` / `task_run_id`                    | uuid NULL                                         | `ON DELETE SET NULL`；定时任务运行关联                                      |
| `source`                                      | `enum(builtin,sandbox,http_api,custom,mcp)`       | 调用来源                                                                    |
| `tool_resource_id` / `mcp_resource_id`        | uuid NULL                                         | `ON DELETE SET NULL`；保留 `tool_name` 快照                                 |
| `tool_name`                                   | varchar(100)                                      | 工具/操作名；MCP 工具名                                                     |
| `risk_level`                                  | `tool_risk_level`                                 | 读写分级，服务端判定                                                        |
| `status`                                      | `tool_call_status`                                | `pending/approved/denied/expired/running/succeeded/failed/blocked/canceled` |
| `confirmation_status`                         | `enum(not_required,approved,denied,expired)`      | 仅 `side_effect` 可能为 approved/denied/expired；只读为 not_required        |
| `arguments_redacted`                          | jsonb NULL                                        | 脱敏参数摘要（敏感值掩码、长文本截断，序列化 ≤2 KB）；不存完整参数          |
| `arguments_hash`                              | char(64)                                          | 参数规范化 JSON 的 SHA-256，用于审计关联                                    |
| `result_summary` / `result_bytes`             | varchar(500) NULL / integer 默认 0                | 脱敏结果摘要与截断前字节数；不存原始大结果                                  |
| `error_code` / `duration_ms`                  | varchar(40) NULL / integer NULL                   | 脱敏错误码与耗时                                                            |
| `confirmed_at` / `created_at` / `finished_at` | timestamptz NULL / timestamptz / timestamptz NULL | 确认与执行时间                                                              |

索引 `(user_id, created_at DESC, id DESC)`、`(conversation_id, created_at) WHERE conversation_id IS NOT NULL`、`(user_id, created_at) WHERE conversation_id IS NULL`（试运行孤立调用）。待确认状态主记录在 Redis（`tool_confirm:{call_id}`，TTL 120 秒）并落本表 `pending`；超时置 `expired`、用户拒绝置 `denied`、停止/断连/清理置 `canceled`；任何非批准路径都绝不执行。正式对话调用随对话/消息删除级联清理；试运行调用 `conversation_id/message_id` 均为空，按用户 `user_settings.audit_retention_days`（默认 180 天）由维护任务清理并保留审计。试运行绑定工具/MCP 走真实执行与确认状态机，`conversation_id/message_id` 为空；拒绝/超时/停止/断连分别落 `denied/expired/canceled` 且不执行外部请求。

### 5.6 `agents`

| 字段                                    | 类型/约束                                         | 说明                                                                                                                               |
| --------------------------------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `id` / `user_id`                        | uuid                                              | —                                                                                                                                  |
| `name`                                  | varchar(30)                                       | 用户内唯一；禁 `" ' < > \`` 与控制字符                                                                                             |
| `description`                           | varchar(200) NULL                                 | 新建弹窗选填                                                                                                                       |
| `icon`                                  | varchar(20) NULL                                  | 图标键或首字                                                                                                                       |
| `system_prompt`                         | text 默认 `''`                                    | ≤8000 字                                                                                                                           |
| `model_id`                              | uuid NULL REFERENCES models ON DELETE SET NULL    | 为空=跟随默认模型                                                                                                                  |
| `model_params`                          | jsonb 默认 `{}`                                   | 允许键 `thinking_level`(string)、`temperature`(number)、`max_tokens`(int ≥1)、`context_tier`(string)；按模型能力校验，不支持则移除 |
| `history_turns`                         | smallint 默认 6                                   | 0–50 整数                                                                                                                          |
| `kb_ids`                                | uuid[] 默认 `{}` 或关联表 `agent_kbs`             | 最多 10 个；删除知识库时移除                                                                                                       |
| `skill_ids`                             | uuid[] 默认 `{}` 或 `agent_skills`                | 仅 status=enabled 生效                                                                                                             |
| `tool_ids`                              | uuid[] 默认 `{}` 或关联表 `agent_tools`           | 最多 20 个 `type=tool` 且 `status=enabled`；删除工具时解绑                                                                         |
| `mcp_ids`                               | uuid[] 默认 `{}` 或关联表 `agent_mcps`            | 最多 10 个 `type=mcp` 且 `connection_status=connected`；删除 MCP 时解绑                                                            |
| `prompt_id`                             | uuid NULL REFERENCES resources ON DELETE SET NULL | 必须 `type=prompt`                                                                                                                 |
| `created_at` / `updated_at` / `version` | timestamptz / integer                             | 乐观锁；PATCH 可带 `If-Match` 或 `version`                                                                                         |

说明：`agent_kbs`/`agent_skills`/`agent_tools`/`agent_mcps` 关联表外键级联删除并带 `user_id` 便于隔离；使用数组时删除须事务清理。原型中的 `desc/updated/autoSchedule/autoTrigger` 不进入生产表（`description` 对应“说明”）；原型的 `tools/mcp` 绑定由 `tool_ids/mcp_ids` 承接。工具暴露总量限制见 D13 第 3 节（最多 64 个、≤32 KB、≤8,000 tokens 估算）。

## 6. 项目

### 6.1 `projects`

`id`、`user_id`、`name varchar(30)`（用户内唯一）、`description varchar(80) NULL`、`instructions varchar(1000) NULL`、`icon varchar(20)`（服务端按名称首字生成，客户端不可设）、`tone enum(blue,green,amber,purple)`（新建按用户项目数轮换）、`status project_status 默认 active`、`archived_at timestamptz NULL`、`created_at`、`updated_at`、`version`。

接口 `Project` 的 `kb_ids`（来自 `project_kbs`）与 `counts`（`total_todos/todo/doing/done/conversations/artifacts/files` 聚合）为只读派生字段，不落库；项目不绑定默认智能体或默认模型（无 `agent_id/model_id` 字段）。

### 6.2 `project_files`

`id`、`user_id`、`project_id`（级联删除）、`file_id uuid NOT NULL`、`name varchar(255)`（同项目唯一）、`ext varchar(16)`（必须属于白名单：`txt,md,markdown,json,csv,tsv,log,js,jsx,ts,tsx,py,java,go,html,htm,css,xml,yaml,yml`）、`size_bytes bigint`（≤524,288）、`excerpt text`（≤6000 字符，提取失败为空）、`readable boolean`、`created_at`。每项目最多 10 份（事务计数）。

### 6.3 `project_memories`

`id`、`user_id`、`project_id`（级联删除）、`content varchar(160)`（3–160 字，去空白后非空且不重复）、`created_at`。每项目最多 20 条。

### 6.4 `project_kbs`

`project_id`、`kb_id`、`user_id`、`created_at`；联合主键 `(project_id,kb_id)`；每项目最多 10 个；项目或知识库删除级联。

## 7. 待办、定时任务与成果

### 7.1 `todos`

| 字段                                    | 类型/约束                                         | 说明                    |
| --------------------------------------- | ------------------------------------------------- | ----------------------- |
| `id` / `user_id`                        | uuid                                              | —                       |
| `project_id`                            | uuid NULL ON DELETE SET NULL                      | 项目删除变未归属        |
| `title`                                 | varchar(80)                                       | 必填，去首尾空白后 1–80 |
| `notes`                                 | varchar(1000) NULL                                | —                       |
| `status`                                | todo_status 默认 `todo`                           | —                       |
| `priority`                              | todo_priority 默认 `medium`                       | —                       |
| `due_date`                              | date NULL                                         | 展示为 `YYYY-MM-DD`     |
| `repeat`                                | todo_repeat 默认 `none`                           | —                       |
| `repeat_of`                             | uuid NULL REFERENCES todos(id) ON DELETE SET NULL | 生成来源                |
| `linked_conversation_id`                | uuid NULL ON DELETE SET NULL                      | 关联对话                |
| `completed_at`                          | timestamptz NULL                                  | 仅 `done` 非空          |
| `created_at` / `updated_at` / `version` | —                                                 | —                       |

唯一约束：部分唯一索引 `(repeat_of, due_date) WHERE repeat_of IS NOT NULL` 防止重复生成。**无 `reminder` 字段。**

### 7.2 `todo_subtasks`

`id`、`todo_id`（级联删除）、`title varchar(80)`（1–80）、`done boolean 默认 false`、`position integer`（0 起）；每待办最多 20 条。

### 7.3 `scheduled_tasks`

| 字段                                    | 类型/约束                                      | 说明                                                                    |
| --------------------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------- |
| `id` / `user_id`                        | uuid                                           | —                                                                       |
| `project_id`                            | uuid NULL ON DELETE SET NULL                   | —                                                                       |
| `agent_id`                              | uuid NULL REFERENCES agents ON DELETE SET NULL | 为空=跟随默认                                                           |
| `name`                                  | varchar(30)                                    | 用户内唯一（不区分大小写）                                              |
| `prompt`                                | varchar(1200)                                  | 必填，去空白后非空                                                      |
| `schedule_kind`                         | `daily/weekdays/weekly/monthly`                | 5 个预设或自定义计划使用的四类规则                                      |
| `schedule_time`                         | char(5) `HH:mm`                                | 00:00–23:59；预设值：08:30 / 09:00 / 09:00 / 17:00 / 09:00              |
| `schedule_weekday`                      | smallint NULL                                  | `weekly` 必填 1–7（1=周一，7=周日）                                     |
| `schedule_day`                          | smallint NULL                                  | `monthly` 必填 1–28                                                     |
| `schedule_preset`                       | varchar(30)                                    | 5 预设键之一、自定义计划 `custom` 或历史恢复值 `custom_recovered`；见下 |
| `timezone`                              | varchar(40) 默认 `Asia/Shanghai`               | 首发固定 `Asia/Shanghai`                                                |
| `status`                                | task_status 默认 `active`                      | —                                                                       |
| `paused_by_project_archive`             | boolean 默认 false                             | —                                                                       |
| `next_run_at`                           | timestamptz NULL                               | `paused` 为 NULL                                                        |
| `last_run_at`                           | timestamptz NULL                               | —                                                                       |
| `last_run_status`                       | `succeeded/failed/NULL`                        | —                                                                       |
| `created_at` / `updated_at` / `version` | —                                              | —                                                                       |

`schedule_preset` 映射：`daily_0830`、`weekdays_0900`、`weekly_mon_0900`、`weekly_fri_1700`、`monthly_1_0900`、`custom`；`custom` 必须配合合法的 `schedule_kind/schedule_time`（weekly 带 1–7 星期、monthly 带 1–28 日期）；旧数据若仅存中文 `schedule` 文本，迁移时按前缀解析为上述字段并归一化。

### 7.4 `task_runs`

`id`、`user_id`、`task_id`（任务删除级联）、`status task_run_status`、`trigger enum(manual,schedule,retry)`、`attempt smallint 默认 1`（自动重试为 2）、`idempotency_key varchar(120)`、`scheduled_for timestamptz NULL`（计划触发的时间）、`queued_at`、`started_at NULL`、`finished_at NULL`、`duration_ms integer NULL`、`error_code varchar(40) NULL`、`error_message varchar(300) NULL`、`summary varchar(300) NULL`、`conversation_id uuid NULL ON DELETE SET NULL`、`artifact_id uuid NULL ON DELETE SET NULL`、`created_at`。唯一索引 `(task_id, idempotency_key)`；列表查询按 `created_at DESC LIMIT 10`；后台保留 90 天。绑定工具/MCP 的定时任务走真实工具循环：只读工具自动执行并记录 `tool_calls.status=succeeded`，副作用工具不执行并记录 `tool_calls.status=blocked/error_code=TOOL_CONFIRM_REQUIRED`，运行仍成功并保留对话与工具摘要（`FIX-M4-11-01` 已复验）。

### 7.5 `artifacts`

| 字段                                    | 类型/约束                    | 说明                                                                                 |
| --------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------ |
| `id` / `user_id`                        | uuid                         | —                                                                                    |
| `project_id`                            | uuid NULL ON DELETE SET NULL | —                                                                                    |
| `source_conversation_id`                | uuid NULL ON DELETE SET NULL | —                                                                                    |
| `source_todo_id`                        | uuid NULL ON DELETE SET NULL | —                                                                                    |
| `source_task_id`                        | uuid NULL ON DELETE SET NULL | 定时任务来源（新增字段）                                                             |
| `agent_id`                              | uuid NULL ON DELETE SET NULL | —                                                                                    |
| `agent_name_snapshot`                   | varchar(30) NULL             | 历史展示                                                                             |
| `name`                                  | varchar(60)                  | 自动规范 `.md` 后缀；允许同用户重名                                                  |
| `type`                                  | `markdown` 固定              | —                                                                                    |
| `revision`                              | integer 默认 1，≥1           | 当前版本号                                                                           |
| `summary`                               | varchar(200) NULL            | 服务端从正文生成的前 200 个纯文本字符；创建/编辑正文/恢复时更新                      |
| `content`                               | text                         | ≤200,000 字符                                                                        |
| `created_at` / `updated_at` / `version` | —                            | `version` 为乐观锁版本；每次 PATCH/恢复递增（仅改名/项目也递增），与 `revision` 独立 |

### 7.6 `artifact_versions`

`id`、`artifact_id`（级联删除）、`user_id`、`revision integer`、`content text`（≤200,000 字符）、`summary varchar(200) NULL`、`source enum(create,edit,restore,import)`、`created_at`；唯一 `(artifact_id,revision)`；当前版本及历史版本均在此表保留行；每成果保留最新 20 个版本（含当前），超出删除最旧。删除成果同事务将 `task_runs.artifact_id` 置空、删除 `notifications` 中 `link.artifact_id` 指向该成果的通知，并写审计 `artifact.delete`（记录解除关联运行数与删除通知数）。

## 8. 对话与通知

### 8.1 `conversations`

`id`、`user_id`、`project_id uuid NULL`（项目/智能体/任务/待办表在后续里程碑创建后补 `ON DELETE SET NULL` 外键）、`agent_id uuid NULL`、`agent_name_snapshot varchar(30) NULL`、`model_id uuid NULL ON DELETE SET NULL`、`model_name_snapshot varchar(100) NULL`、`kb_ids uuid[] NOT NULL DEFAULT '{}'`（最多 10 个，M3-09 起保存当前知识库选择；M4 接入智能体/项目绑定后与其合并去重）、`task_id uuid NULL`、`source_todo_id uuid NULL`、`title varchar(60)`（默认首条文本前 30 字/附件名）、`status conversation_status 默认 idle`、`last_message_at timestamptz NULL`、`created_at`、`updated_at`、`version`。索引 `(user_id, project_id, updated_at DESC)`、`(user_id, updated_at DESC)`。

### 8.2 `messages`

| 字段                                 | 类型/约束                        | 说明                                                                                                                                                                                                                                                                                                             |
| ------------------------------------ | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id` / `user_id` / `conversation_id` | uuid                             | 对话级联删除                                                                                                                                                                                                                                                                                                     |
| `role`                               | `user/assistant`                 | system 提示不落库展示（如需调试存内部表且不展示）                                                                                                                                                                                                                                                                |
| `content`                            | text 默认 `''`                   | ≤200,000 字符；用户输入 ≤20,000 字符（超出前端限制）                                                                                                                                                                                                                                                             |
| `status`                             | message_status                   | 用户消息完成即 `complete`                                                                                                                                                                                                                                                                                        |
| `attachments`                        | jsonb 默认 `[]`                  | 元素 `{name,size_bytes,chars,excerpt(≤6000)}`，最多 5 个；不包含二进制                                                                                                                                                                                                                                           |
| `citations`                          | jsonb 默认 `[]`                  | 元素 `{index,kb_id,kb_name,doc_id,doc_name,chunk_id,seq,score,excerpt(≤500),score_kind?:relative/rerank,truncated?:true}`，最多 20 条且仅保留正文实际引用的 `[n]`；同时写 `message_citations` 便于核查                                                                                                           |
| `run_steps`                          | jsonb 默认 `[]`                  | 真实步骤：`{step:"retrieve_knowledge/query_rewrite/rerank/generate/tool_call",status:"done/skipped/failed/denied",duration_ms,kb_names?,hit_count?,skipped_kb_count?,failed_kb_count?,model_name?,error_code?,tool_call_id?,tool_name?,source?,risk_level?}`；`tool_call` 仅来自 `tool_calls` 真实记录，不得伪造 |
| `tool_calls`                         | jsonb 默认 `[]`，CHECK 数组      | 本轮消息的脱敏工具调用摘要，与 `tool_calls` 表对应；元素 `{call_id,tool_name,source,risk_level,status,confirmation_status,arguments_summary?,result_summary?,truncated?,error_code?,duration_ms?,created_at}`；不含敏感参数明文、凭据或原始大结果，重载后恢复工具卡片；迁移 `0020_message_tool_calls.sql`        |
| `finish_reason`                      | `stop/stopped/length/error/NULL` | —                                                                                                                                                                                                                                                                                                                |
| `model_name_snapshot`                | varchar(100) NULL                | —                                                                                                                                                                                                                                                                                                                |
| `input_tokens` / `output_tokens`     | integer NULL                     | 流式生成中/失败时为 NULL；完成或停止时写入供应商返回或估算值，`usage_estimated boolean 默认 false`（缺失供应商 usage 置 true）                                                                                                                                                                                   |
| `attempt`                            | smallint 默认 1                  | 失败重试次数                                                                                                                                                                                                                                                                                                     |
| `created_at` / `updated_at`          | timestamptz                      | —                                                                                                                                                                                                                                                                                                                |

### 8.3 `message_citations`

`id`、`message_id`（级联删除，与 `user_id` 组合外键保证同属主）、`user_id`、`ref_index smallint`（1–20）、`kb_id uuid NULL`、`kb_name varchar(200)`、`doc_id uuid NULL`、`doc_name varchar(400)`、`chunk_id uuid NULL`、`chunk_seq integer`、`score numeric(7,4)`（0–1）、`excerpt varchar(500)`、`created_at`；唯一约束 `(message_id, ref_index)`，启用本人 RLS 并授予应用账号 CRUD。知识库/文档/分段删除后保留快照字段，对应外键 `ON DELETE SET NULL`。

### 8.4 `notifications`

`id uuid PK DEFAULT uuidv7()`、`user_id FK users ON DELETE CASCADE`、`type notification_type`（`success/info/warning/danger`）、`title varchar(80)`（非空）、`body varchar(300) NULL`、`read_at timestamptz NULL`、`link jsonb NULL`（对象，`{view, tab, run_id, task_id, artifact_id, conversation_id, todo_id, project_id, kb_id}` 白名单键；`view` 为前端白名单视图字符串，`tab` 为页签字符串，其余为 UUID；对象删除后引用字段置 JSON `null` 或删除通知）、`idempotency_key varchar(120) NULL`、`created_at timestamptz`。部分唯一索引 `(user_id, idempotency_key) WHERE idempotency_key IS NOT NULL` 用于预算 80%/100% 每用户每日每阈值最多一次提醒；列表索引 `(user_id, read_at, created_at DESC, id DESC)` 与 `(user_id, created_at DESC, id DESC)`；启用 RLS（仅本人）并授予 `agentstudio_app` CRUD。`POST /notifications/{id}/read` 跨用户或不存在返回 404；保留最近 200 条或 90 天。API 列表派生 `target_status: available|deleted`（非落库列）：按 `link.view/tab` 与对应对象表校验归属与存在性，无对象 ID 的 `usage/settings` 等视图视为可用；对话清理后 `link.conversation_id=null` 判定为 `deleted`，前端提示“目标已删除”且不跳转。

## 9. 用量、审计与任务

### 9.1 `usage_events`

| 字段                                   | 类型/约束                    | 说明                                                  |
| -------------------------------------- | ---------------------------- | ----------------------------------------------------- |
| `id` / `user_id`                       | uuid                         | —                                                     |
| `request_id`                           | varchar(64) NULL             | 关联一次请求；同一请求多模型调用可共享                |
| `ts`                                   | timestamptz                  | 调用完成时间                                          |
| `model_id`                             | uuid NULL ON DELETE SET NULL | —                                                     |
| `model_name`                           | varchar(100)                 | 快照                                                  |
| `provider_name`                        | varchar(40)                  | 快照                                                  |
| `source`                               | usage_source                 | —                                                     |
| `agent_id`/`task_id`/`conversation_id` | uuid NULL                    | 可空，删除时置空                                      |
| `input_tokens` / `output_tokens`       | bigint ≥0 默认 0             | 每次调用合计（含 `calls` 次）                         |
| `calls`                                | integer ≥1 默认 1            | —                                                     |
| `usage_estimated`                      | boolean 默认 false           | 供应商未返回 usage 时为 true                          |
| `cost_estimate`                        | numeric(18,6) ≥0 默认 0      | 人民币元估算                                          |
| `price_version`                        | varchar(30) NULL             | 价目表版本                                            |
| `status`                               | `succeeded/failed`           | 失败记录 Token 可计入已消耗（供应商计费时），默认计入 |
| `created_at`                           | timestamptz                  | —                                                     |

索引：`(user_id, ts DESC)`、`(user_id, model_name, ts)`、`(user_id, source, ts)`。账本长期保留（账号注销除外），不设 500 条上限（原型限制是本地演示限制）。预算累计口径：当月 `ts` 在 `Asia/Shanghai` 自然月内所有事件 `input_tokens + output_tokens`。试运行写入 `source='agent_trial'`、`conversation_id=NULL`、`agent_id` 为对应智能体，不创建正式对话/消息；清空试运行记录仅清浏览器 `sessionStorage` 并写审计，不删除用量账本。

### 9.2 `audit_logs`（只追加）

`id uuid PK`、`user_id uuid NOT NULL`、`ts timestamptz`、`category varchar(20)`（项目/任务/模型服务/智能体/知识库与资源/工具与外部服务/助手/安全/用量统计/账号/系统）、`action varchar(40)`、`target varchar(200) NULL`（脱敏摘要，不含密钥/正文）、`result enum(success,blocked,failed)`、`ip_hash bytea NULL`、`user_agent_hash bytea NULL`、`request_id varchar(64)`、`metadata jsonb NULL`（仅白名单结构化字段，如 `changed_fields`、`hit_category`）。应用数据库账号仅 `INSERT/SELECT` 权限，无 `UPDATE/DELETE`（清理通过独立特权任务按保留期删除）。导出 CSV 按保留期与筛选。

### 9.3 `async_jobs`

`id`、`user_id`、`type enum(kb_ingest,kb_reindex,kb_export,kb_import,backup_import,user_export,usage_export,audit_export,data_clear,account_delete)`、`status job_status(queued,running,succeeded,failed,canceled)`、`progress smallint 0–100`、`payload jsonb`（仅 ID 与参数，不放密钥）、`result jsonb NULL`、`error_code/error_message NULL`、`attempt smallint`、`max_attempts smallint`、`run_after timestamptz`、`started_at/finished_at NULL`、`created_at/updated_at`。索引 `(status, run_after)`、`(user_id, type, created_at DESC)`；唯一部分索引 `(user_id) WHERE type='account_delete' AND status IN ('queued','running')` 保证同一用户同时只有一个待执行/执行中的注销清理任务。`async_jobs` 启用 RLS（按 `app.user_id` 隔离），运行时角色仅 `SELECT/INSERT/UPDATE`（无 `DELETE`）；维护 Worker 通过独立 `MAINTENANCE_DATABASE_URL` 执行清理。`account_delete` 任务在注销申请时创建（`max_attempts=5`、`run_after=deletion_due_at`），成功后 `result={job_id, completed_at, deleted_counts, retained:["audit_logs","users.email_hash"]}`：删除 `assistant_memories`、`auth_sessions` 与其他用户任务，`users` 转为匿名墓碑（`status='deleted'`、`email=''`，保留 `email_hash`、`created_at` 与注销时间），`audit_logs` 按留存期保留并追加 `account_delete_completed` 完成记录；撤销注销时把 `queued/running` 任务置 `canceled`。 数据权利任务：导出/导入任务的 `payload` 记录 `idempotency_key` 与 `request_hash`（同用户同类型 24 小时内幂等重放，请求体不一致返回 `409 CONFLICT`）；`user_export` 成功 `result={file_id, expires_at, size_bytes, sha256, download_url, download_url_expires_at, expired, bundle_id, counts, exported_at}`，`audit_export` 结果附加 `filter` 与 `row_count`，`backup_import` 结果 `{bundle_id, imported_counts, skipped_duplicates, imported_at, notes, warnings, duplicate_bundle}`；`data_clear` 使用维护连接在事务内删除业务表、将文件对象写入 `cleanup_jobs(resource_type='file')`、保留账号/设置/供应商/模型/会话/审计/清理任务，结果 `{job_id, completed_at, deleted_counts, queued_object_deletions, retained}` 并写 `data_cleared` 审计；`audit_export` 过滤范围受当前账号 `audit_retention_days` 限制；`files` 中导出/备份文件 24 小时过期后由维护 Worker 删除对象并置 `status='expired'`，追加 `export_file_expired` 审计。

### 9.4 `usage_monthly_budget_counters`

`user_id uuid FK users ON DELETE CASCADE`、`month char(7)`（`YYYY-MM`，Asia/Shanghai 自然月）、`tokens_used bigint ≥0`（已完成计费 Token）、`reserved_tokens bigint ≥0`（进行中请求的预占 Token）、`reserved_updated_at timestamptz NULL`（15 分钟未更新的预占视为过期归零）、`created_at/updated_at timestamptz`，主键 `(user_id, month)`；RLS 仅本人，`agentstudio_app` 具 CRUD。预检在 `user_settings` 行锁与 counter 行锁事务内按 `usage_events` 对账后预占 `min(剩余可用, 估计输入 Token)`，完成时同事务把预占转为实际用量并写 80%/100% 通知，失败/停止释放预占；月切换以 `Asia/Shanghai` 计算。

### 9.5 `outbox`（事务性发件箱）

`id bigserial PK`、`aggregate_type varchar(40)`、`aggregate_id uuid`、`event_type varchar(60)`、`payload jsonb`（仅 ID 与参数，不放密钥/正文）、`status enum(pending,published,failed)` 默认 `pending`、`attempt smallint` 默认 0、`available_at timestamptz` 默认 `now()`、`published_at timestamptz NULL`、`last_error varchar(300) NULL`、`created_at`。索引 `(status, available_at)`；投递器至少一次投递，业务消费者以幂等键去重。

### 9.6 `cleanup_jobs`（对象/向量补偿删除）

`id uuid PK`、`user_id`、`resource_type enum(file,chunk,vector,export,backup)`、`resource_id varchar(120)`、`object_key varchar(512) NULL`、`status enum(pending,processing,succeeded,failed)` 默认 `pending`、`attempt smallint` 默认 0、`next_run_at timestamptz`、`last_error varchar(300) NULL`、`created_at`、`updated_at`。索引 `(status, next_run_at)`；成功后置 `succeeded`，保留 30 天供排查。

### 9.7 `model_price_versions`（用户侧参考价格表）

`id uuid PK`、`version varchar(30) UNIQUE`、`model_name varchar(100)`（匹配 `usage_events.model_name` 快照）、`input_price numeric(18,6)`（人民币元/百万输入 Token）、`output_price numeric(18,6)`（人民币元/百万输出 Token）、`embedding_price numeric(18,6) NULL`（人民币元/百万输入 Token，仅嵌入）、`rerank_price numeric(18,6) NULL`（按供应商计费方式折算；无法折算时为 NULL，费用显示“未配置参考价”）、`effective_from timestamptz`、`source_url varchar(500) NULL`、`created_by uuid NULL`、`created_at`。价格发生变更时新增行并生成新 `version`，历史 `usage_events.price_version` 不回溯重算；只允许运营通过受控脚本/管理流程维护并写审计。

### 9.8 `feedback`（用户反馈）

`id uuid PK`、`user_id uuid NOT NULL`、`content varchar(2000)`（必填，去空白后 1–2000 字）、`page varchar(200) NULL`（来源页面/路由）、`contact varchar(120) NULL`（可选联系方式）、`created_at timestamptz`。只接收用户主动提交；不存储浏览器 UA/IP 明文（风控哈希走审计）；运营处理在内部工单系统完成，不回写用户内容。保留期由法务在隐私政策确认（建议 ≤1 年，D21/N02）；每个用户每小时最多提交 5 条。

## 10. 原型→生产字段迁移要点

| 原型字段                                                                             | 生产处理                                                                                                               |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `PROVIDERS[].credential{mask,status,demo}`                                           | 拆为 `credential_ciphertext/key_hint/key_status`，移除 `demo`                                                          |
| `MODELS[].type`（chat/embed）                                                        | 改为 `chat/embedding/rerank`；`dim` 改名 `embedding_dim`                                                               |
| `KBS[].search` / `chunk` 文案                                                        | 改为 `search_config` 结构化 + `kb_documents.chunk_mode`                                                                |
| `KBS[].docs/searches/synced`                                                         | 派生字段（查询统计），不落库                                                                                           |
| `ws.projects[].kbNames/kbIds/files/memories`                                         | 关系表 `project_kbs/project_files/project_memories` 或受控数组，`kbNames` 不落库                                       |
| `ws.tasks[].schedule/nextRun/agentName`                                              | 拆 `schedule_kind/schedule_time/schedule_weekday/schedule_day`、`next_run_at`、`agent_id`；`nextRun` 文本为派生        |
| `ws.todos[].reminder`                                                                | 删除，不迁移                                                                                                           |
| `agents.autoSchedule/autoTrigger`                                                    | 删除/不迁移（原型的展示型占位字段）；`skills`→`skill_ids`、`tools`→`tool_ids`、`mcp`→`mcp_ids`、`promptId`→`prompt_id` |
| `RESOURCES.tools/mcp` 种子 `status:enabled/connected`、`demo` 与假 `mcp.example.com` | 不迁移任何种子/凭据；用户新建后为 `pending/disabled`，测试连接/授权成功才可执行；模板仅含元数据，不含假地址            |
| `formData.runCode`、工具调试“演示成功”、OAuth“模拟完成授权”                          | 全部替换为真实沙箱/HTTP/MCP/OAuth 流程；禁止 `demo` 与模拟授权状态                                                     |
| `convs.*.date/group`、`messages.artifactId/demo`                                     | 不迁移；`date/group` 由时间派生，`demo` 禁止存在                                                                       |
| `auditTableHtml`、`workspace` 整包快照                                               | 不迁移；改为 `audit_logs` 与受控导出格式                                                                               |
| `usage.events[].demo/legacy`                                                         | 不迁移；新事件 `usage_estimated` 仅表示 Token 估算                                                                     |
