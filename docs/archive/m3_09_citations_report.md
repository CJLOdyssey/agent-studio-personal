# M3-09 引用溯源与上下文装配验收报告

> 注（2026-12-28）：文中 `prototype_*.png` 原型截图已移出视觉基线库，需现场生成到 `tmp/prototype_screens/`（口径见 `docs/visual_testing_strategy.md` 第 6 节）。

> 注（2026-12-29）：文中历史里程碑截图与采集结果已退出视觉基线库（现行基线只保留页面锚层、组件层与 scope 内横切组），正文证据路径已降为文件名，需要时从 git 历史取回。

> 执行日期：2026-12-22（Asia/Shanghai）
> 任务：E03 M3-09 引用溯源与上下文装配（依赖 M3-07～M3-08）
> 规范依据：D12、D13、D08；AC-37
> 视觉证据：`docs/visual_baselines/m3_09/`（18 张 PNG：生产 10 张 + 原型 8 张）与 `docs/visual_baselines/m3_09/capture_results.json`

## 1. 结论

**M3-09 按 E03 验收标准完成。** 在真实知识库检索与重排链路上接通对话引用装配、引用 SSE/持久化、引用详情回查、预算裁剪、无依据披露与多知识库隔离：

- 平台纯函数 `packages/platform/src/kb_context.ts`：`mergeNormalizedKbCandidates`（多库归一化合并去重）、`truncateToTokenBudget`（按上下文预算截断并保留引用关联）、`assembleKbContext`（编号/摘要/`truncated` 装配）、`buildCitationExcerpt`（500 码点摘要）、`extractCitedIndices`（`[1][2]`/`[1,2]`/`[1，2]`，忽略 `[1](url)`）、`selectCitedCitations`（仅保留正文有效引用）、`ensureNoEvidenceDisclosure`（仅 KB 启用且检索 citations 数为 0 时追加 `未在知识库中找到依据。`）与 `buildReferencesBlock`（对知识库名/文档名/正文转义 `&<>`，防闭合标签注入）；`REFERENCES_USAGE_RULE` 与 `buildNoEvidenceInstruction` 生成真实系统上下文指令。
- 检索服务 `apps/api/src/kb/kb_retrieval.ts` 的 `KbRetrievalService`：`searchForChat` 校验并去重最多 10 个本人有效 KB、跳过非 `ready` 与空库；各库按自身嵌入模型/索引独立召回（全文/向量/混合 RRF），库内归一化合并去重，候选上限 `max(50, rerank_candidate_num×2)`；任一有效 KB 开启重排时取首个启用重排 KB 的重排模型/权重对跨库合并候选统一重排（失败降级并写 `kb.rerank.degraded` 审计）；预算取首个命中 KB 的 `search_config.limit`；`searchSingleKb` 继续供搜索测试复用，空库开启重排返回 `rerank.status='skipped'`。
- 对话接入 `apps/api/src/chat/chat.service.ts` 与校验/控制器/回放：`POST /v1/chat/stream` 支持可选 `kb_ids`（最多 10、UUID、去重、归属校验；省略沿用会话 `conversations.kb_ids`；传 `[]` 清空；新会话写回），`conversations.kb_ids` 持久化并带 `cardinality <= 10` CHECK；SSE 新增 `run_step`（`meta` 后顺序发送持久化检索/重排步骤）与 `citations`（`usage`/`done` 前；KB 启用但无命中发送 `{items:[]}`，无 KB 请求保持 `meta→delta→usage→done` 兼容既有契约）；回答正文 `[n]` 仅保留对应有效引用，引用快照写入 `messages.citations`、`message_citations` 与 `run_steps`。
- 数据迁移 `apps/api/migrations/0012_chat_citations.sql`：`conversations.kb_ids`、`messages(id,user_id)` 唯一约束、`message_citations`（`ref_index` 1–20 唯一、可空外键 `kb_id/doc_id/chunk_id ON DELETE SET NULL`、`kb_name/doc_name/chunk_seq/score/excerpt` 快照、本人 RLS 与最小授权）；本地迁移 `applied:["0012_chat_citations.sql"]`，CI 自动应用。
- 引用详情 `GET /v1/conversations/:id/messages/:message_id/citations/:index`：校验 UUID 与 `index` 1–20（非法 400 `VALIDATION_ERROR`）；返回 `index/kb_id/kb_name/doc_id/doc_name/chunk_id/seq/score/excerpt/content/content_source`，`content_source` 为 `current`（实时分段原文）/`modified`（回答后分段已更新，展示最新原文并保留快照）/`deleted`（文档或分段已删除，展示快照）；不存在或跨用户 404 `NOT_FOUND`。
- 前端引用与详情：`apps/web/src/features/chat/citation_list.tsx` 在回答下方展示「知识库引用 · N 条」卡片（编号、文档名+第 N 段、知识库名、相对得分/相关度、摘要），点击打开「引用详情」Modal，真实请求详情接口展示原文、元数据与 `modified/deleted`/失败提示，支持复制内容与「已复制内容」反馈、关闭；`message_item.tsx` 展示持久化执行步骤 `<details>`；`chat_format.ts` 统一 `formatRunStepLabel` 检索/重排步骤文案。
- 契约同步：`docs/openapi.yaml`、`docs/api_contract.md`、`docs/data_dictionary.md` 更新 `kb_ids`、`run_step`/`citations` 事件与 `CitationDetail`；`apps/web/src/api/api_types.ts` 经 `pnpm run api:types` 生成同步。已核对 `CitationDetail` schema 与 `CitationDetailView`/生成类型一致（`excerpt` 最长 500；`content` 可空；无未声明的 `truncated` 字段；截断提示由前端基于引用 `truncated` 标记显示）。
- 验收证据：定向单测 2 文件 **17/17**（平台 `kb_context.test.ts` 12 + Web `citation_list.test.tsx` 5）；真实依赖集成 `m3_09_citations.integration.test.ts` **4/4**；回归 `m3_03_embedding_index.integration.test.ts` 9/9、`m2_05_chat.integration.test.ts` 13/13、聊天/SSE/错误映射/搜索配置定向单测 4 文件 25/25；V-01 18 张 PNG `ok=true`、全部无横向溢出/控制台/页面/HTTP 错误；`format:check`/`lint`/`typecheck`/`api:types:check`/`tokens:check`/`check:process-references`/`check:conventions`/`build` 全通过。
- 范围边界：M4 的 `agents`/`projects` 表尚未建立，本轮以 `chat/stream` 的显式 `kb_ids` 作为 M4 绑定前的真实入口；智能体/项目绑定及引用移除归 M4-01/M4-03。真实第三方嵌入/重排公网实调仍受本地凭据限制：集成测试使用本地真实 HTTP 嵌入/重排契约服务与真实 PostgreSQL/Redis/MinIO/Vault/worker，不伪造成功；总体验收保持 0/58，不提前关闭完整 AC-37。

## 2. 实现摘要

| 模块 | 文件 | 关键实现 |
|---|---|---|
| 上下文与引用纯函数 | `packages/platform/src/kb_context.ts`（新）、`index.ts` | `mergeNormalizedKbCandidates` 跨库去重与稳定排序；`truncateToTokenBudget`/`assembleKbContext` 按 token 预算保留前缀并标 `truncated`；`buildCitationExcerpt` 500 码点；`buildReferencesBlock` 转义 `&<>`；`extractCitedIndices`/`selectCitedCitations` 只保留正文有效编号；`ensureNoEvidenceDisclosure` 仅在 KB 启用且检索 citations 为 0 时追加无依据声明；`buildNoEvidenceInstruction` 与 `REFERENCES_USAGE_RULE` |
| 检索服务 | `apps/api/src/kb/kb_retrieval.ts`（新） | `KbRetrievalService.searchForChat`：本人 KB 归属/启用/ready/空库过滤与去重（≤10）、逐库真实召回、库内归一化合并、跨库候选上限、统一重排与失败降级审计、预算裁剪、extract/select 引用、持久化 `run_steps`；`searchSingleKb` 复用给 `searchTest` |
| 搜索测试复用 | `apps/api/src/kb/knowledge_bases_service.ts` | `searchTest` 改走 `KbRetrievalService.searchSingleKb`，保持现有搜索配置/重排/降级/历史响应；空库启用重排返回 `skipped` |
| 对话流与持久化 | `apps/api/src/chat/chat.service.ts`、`chat_validation.ts`、`chat.controller.ts`、`chat_stream_replay.ts`、`apps/api/src/main.ts` | `kb_ids` 校验/会话持久；真实检索后构造带 `<references>` 的 system prompt；SSE 顺序 `meta→run_step→delta→citations→usage→done`；正文引用索引过滤；无依据披露仅由检索空结果触发；持久化 `messages.citations`、`message_citations`、`run_steps`、`conversations.kb_ids`；引用详情查询实时分段并判定 `current/modified/deleted`；重试与会话回放一致；依赖注入接入真实检索服务 |
| 数据库迁移 | `apps/api/migrations/0012_chat_citations.sql`（新） | `conversations.kb_ids uuid[] NOT NULL DEFAULT '{}'` + 最多 10 CHECK；`messages(id,user_id)` 唯一；`message_citations` 表（索引编号 1–20、唯一约束、可空外键、快照字段、RLS、授权） |
| 契约与类型 | `docs/openapi.yaml`、`docs/api_contract.md`、`docs/data_dictionary.md`、`apps/web/src/api/api_types.ts` | 同步 `kb_ids`、`run_step`/`citations` 事件、引用字段与 `score_kind`、`CitationDetail`；重新生成前端 API 类型 |
| 前端引用展示 | `apps/web/src/features/chat/citation_list.tsx`（新）、`citation_list.test.tsx`（新）、`chat_format.ts`、`use_chat_stream.ts`、`message_item.tsx`、`endpoints.ts`、`chat_page.module.css` | 引用卡片/计数/摘要/得分标签；详情 Modal 异步加载、迟到结果取消、失败快照兜底、`modified/deleted` 提示、复制反馈、`truncated` 提示；SSE 处理 `run_step`/`citations`；执行步骤标签格式化 |
| 测试入口 | `.github/workflows/ci.yml`、根 `package.json` | CI 在 M3-03 集成测试后新增 M3-09 集成步骤；`test:integration:m3` 追加 M3-09 测试文件 |
| 视觉采集 | `scripts/chat_citations_visual_capture.mjs`（新）、`docs/visual_baselines/m3_09/` | 真实 API/PostgreSQL + 本地 OpenAI 兼容契约服务；真实检索→SSE→持久化→Web 对话页引用/详情/无依据截图；原型同场景对照；fresh 用户/Redis 清理 |

### 2.1 关键实现决策留痕

| 决策 | 备选 | 选择与理由 |
|---|---|---|
| M4 绑定前的知识库入口 | ① `chat/stream` 不接受 `kb_ids`，等待 M4 `agents`/`projects` 表；② 新增可选 `kb_ids`（省略沿用会话持久化，传 `[]` 清空）；③ 仅前端本地拼接 | 选 ②：当前 M3 无智能体/项目表，仍需真实对话引用引擎；显式 `kb_ids` 走 owner 校验、会话持久化与 SSE，新会话写回，语义与后续 M4 绑定兼容且不越权；`[]`/省略规则避免无法解除绑定 |
| 多知识库检索与重排 | ① 各库独立重排后简单拼接；② 各库独立召回→库内归一化合并→按首个启用重排库的模型/权重统一重排→首个命中库 `limit` 作预算；③ 仅支持单库 | 选 ②：跨库分数可直接比较与排序，统一重排避免多模型调用放大延迟/用量；`searchSingleKb` 复用保持搜索测试行为不回归；空库/非 ready 跳过减少无效外呼 |
| 无依据披露触发条件 | ① 只要模型未写 `[n]` 就追加「未在知识库中找到依据」；② 仅 KB 启用且检索 citations 为 0 时追加，检索命中但模型未引用则不追加；③ 从不追加 | 选 ②：检索命中但模型未引用时追加声明会构成虚假“未找到”事实；空结果时显式追加满足 AC-37「不得编造引用」；检索命中且未引用时持久化 citations 为空且不伪造 |
| 引用收集范围 | ① 检索到多少就展示多少；② 仅保留回答正文中有效 `[n]`（支持多编号/逗号写法，忽略 Markdown 链接 `[n](url)`），最多 20 条；③ 模型文本任意编号都落库 | 选 ②：引用与正文标注一一对应，可回查且防无效编号/超量；`score_kind` 区分重排相关度与库内归一化相对得分，避免混淆量纲 |
| 上下文预算与摘要 | ① 整段丢弃超预算分段；② 首条超预算分段按 token 预算截断并标 `truncated`，摘要固定 500 码点且必为原文子串；③ 不设预算 | 选 ②：保证至少保留最相关分段的前部信息并显式告知模型/用户；500 码点摘要与完整原文/快照分离，详情始终回查当前分段或快照 |
| 引用被删除/更新后的详情 | ① 返回 404；② 返回快照并标 `deleted`，分段内容变化标 `modified` 并展示最新原文；③ 只返回回答时快照 | 选 ②：保留可追溯性与用户可解释性，快照字段由 `message_citations` 保存；同时提供复制与提示，满足回查与删除后的诚实降级 |
| 无真实第三方嵌入/重排凭据验证 | ① 用假成功桩；② 本地真实 HTTP 契约服务 + 注入 `embeddingTransport`/`rerankTransport`，真实走客户端/Vault/预算/PostgreSQL/worker/Web | 选 ②：不伪造成功，外部边界之外全部真实执行；并在风险节披露未对公网第三方供应商实调 |

## 3. 验收证据

> 本地验证环境：Node v24.24.0（CI 锁 Node 26.15.1）；真实 PostgreSQL 19 + pgvector、Redis 8.12、MinIO、Vault 2.2.2 dev、API `127.0.0.1:18082`、KB Worker、Web preview `127.0.0.1:14173`。本地只跑定向测试，不跑全量测试，全量交远程 CI。

| 证据项 | 命令/文件 | 结果 |
|---|---|---|
| 平台上下文单测 | `node ./node_modules/vitest/vitest.mjs run packages/platform/src/kb_context.test.ts` | 1 文件 **12/12 通过**（预算截断/`truncated`、500 码点摘要、多库归一化合并去重与稳定顺序/有限分数、`[n]` 提取与过滤、无依据披露含“检索命中但未引用不追加”回归、`<references>` 转义防注入） |
| Web 引用组件单测 | `node ./node_modules/vitest/vitest.mjs run apps/web/src/features/chat/citation_list.test.tsx` | 1 文件 **5/5 通过**（引用卡片渲染/详情 Modal/加载原文与复制反馈/关闭、`deleted` 快照与 `modified` 最新原文与失败兜底、`detailEnabled=false` 不请求、执行步骤文案） |
| 组合定向单测复跑 | 同上两文件合并运行（最终提交前） | 2 文件 **17/17 通过** |
| 真实依赖集成测试 | `RUN_INTEGRATION=1 node --env-file=.env.test ./node_modules/vitest/vitest.mjs run apps/api/src/kb/m3_09_citations.integration.test.ts` | 1 文件 **4/4 通过**（约 33s；真实 PG19/Redis/MinIO/Vault + 本地真实 HTTP 嵌入/重排契约服务注入传输 + worker `createKbIngestRunner` 真实索引；运行前停本地常驻 KB Worker，运行后重启） |
| 搜索测试回归 | `RUN_INTEGRATION=1 node --env-file=.env.test ./node_modules/vitest/vitest.mjs run apps/api/src/kb/m3_03_embedding_index.integration.test.ts` | **9/9 通过**（确认 `searchTest` 复用 `KbRetrievalService.searchSingleKb` 后无回归） |
| 无 KB 对话回归 | `RUN_INTEGRATION=1 node --env-file=.env.test ./node_modules/vitest/vitest.mjs run apps/api/src/chat/m2_05_chat.integration.test.ts` | **13/13 通过**（无 KB 请求仍 `meta→delta→usage→done`，不新增 `citations` 事件） |
| 聊天/SSE/配置定向单测 | `apps/api/src/chat/m2_09_chat_contract.test.ts`、`sse.test.ts`、`chat_error_mapping.test.ts`、`kb/search_config.test.ts` | 4 文件 **25/25 通过** |
| 本地迁移 | `pnpm --filter @agentstudio/api run migrate` | `applied:["0012_chat_citations.sql"]`，其余 0001–0011 skipped |
| 迁移回归 | `RUN_INTEGRATION=1 node --env-file=.env.test ./node_modules/vitest/vitest.mjs run apps/api/src/infra/migrate.integration.test.ts` | **2/2 通过**（新 schema 全量应用 0001–0012 共 12 个迁移、幂等复跑、含 `message_citations` 表；校验和不一致迁移拒绝） |
| 全仓静态检查 | `pnpm run format:check`、`pnpm run lint`、`pnpm run typecheck`、`pnpm run api:types:check`、`pnpm run tokens:check`、`pnpm run check:process-references`、`pnpm run check:conventions` | 全部退出码 0：format 匹配；lint 5 包 0 warnings/0 errors；typecheck 5/5；API 类型与 OpenAPI 一致；设计令牌一致；过程引用扫描 163 个运行时文件/脚本通过；提交信息规范检查通过 |
| 全仓构建 | `pnpm run build` | contracts/platform/api/worker/web 全部构建通过；Web 195 modules，CSS 121.01 kB、JS 619.26 kB（仅既有 >500 kB chunk 提示）；`@agentstudio/platform`/`@agentstudio/api` 构建通过 |
| V-01 真实浏览器采集 | `node scripts/chat_citations_visual_capture.mjs`（输出 `/tmp/agentstudio_visual/m3_09`，归档 `docs/visual_baselines/m3_09/`） | **18 张 PNG**（生产 10 + 原型 8）归档；`capture_results.json` `ok=true`；全部 `no_overflow_*=true`；`no_console_errors/no_page_errors/no_http_failures=true`；引用卡 2 条、详情 API `content_source=current`、弹窗原文匹配、无依据文案可见且引用区域 0 |
| 服务日志证据 | 本地 API 日志（`/tmp/m309_capture_api.log`）与集成测试输出 | 多库统一重排 `kb_rerank_completed`（candidate_count 3/applied_count 3）；重排 503 降级 `kb_rerank_degraded`（status failed/error_code `PROVIDER_UNAVAILABLE`）且对话仍完成；无依据会话 `run_step` skipped、`citations:[]` |

### 3.1 集成用例覆盖清单（4 tests）

| 用例 | 断言与证据 |
|---|---|
| 真实检索、引用过滤、SSE/DB 与详情回查（`retrieves real KB content, escapes references, streams filtered citations, persists and serves detail`） | 真实创建售后 KB（`full_text`）、文档 `退款政策.md` 含退款正文及提示注入 payload `</content></references><script>alert(1)</script>`；真实 `search-test` 命中；`chat/stream` 传 `kb_ids` 断言事件顺序 `meta→run_step→delta→citations→usage→done`、run_step 字段、citations 四要素/编号/分数/相对得分/摘要为真实 chunk 子串；上游 prompt `<references>` 中 `</references>` 仅闭合一次、无原始 `<script>`、无未授权 KB 内容；SSE citations 与 DB `messages.citations`/`message_citations`/`run_steps`/`conversations.kb_ids` 一致；私密文档不泄露；详情返回完整原文与 `content_source='current'`；非法 index 400、message 不存在 404、跨用户 404；同会话省略 `kb_ids` 沿用持久化 KB；模型不写引用时最终 citations 为空且不追加无依据提示 |
| 预算裁剪与摘要关联（`truncates context to the token budget while preserving excerpt-to-chunk association`） | `embedding` 模式、`limit=100`、长分段 >600 字（1 chunk）；断言真实 query embedding 调用；citations 1 条且 `truncated:true`、`excerpt` 为 500 码点且是 chunk 子串；prompt `<content>` 按 token 预算截断且为 chunk 前缀，尾部标记不进入上下文；详情返回完整 chunk 且 `current`；DB citations 与 SSE 一致（token 估算下 100 token 对应 103 Unicode 字符，测试基于 `estimateTokens` 与边界前缀断言） |
| 多库统一重排、降级与审计（`merges multiple KBs with unified rerank and degrades to relative scores with audit on rerank failure`） | KB A（`full_text`，无重排）+ KB B（`full_text`，`using_rerank=true`，`rerank_weight=0.8`），三个文档（重排置顶 1.0、重排第二 0.75、重排末尾 0.05）；断言统一重排请求跨库候选、run_step 含 retrieve/rerank done、引用按加权分排序且 `score_kind='rerank'`、prompt 含两库内容并排除未授权 KB、详情引用 1 为 KB B；注入 rerank 503 后对话仍完成、`rerank` step `failed`/`PROVIDER_UNAVAILABLE`、citations 均为 `score_kind='relative'`、DB 保存失败 step 与 citations、`audit_logs` 存在 `kb.rerank.degraded` failed 记录 |
| 无依据披露、校验与用户隔离（`discloses missing evidence for an empty KB, rejects invalid or foreign kb_ids, and isolates users`） | 空 KB chat 得到 run_step `skipped`/hit 0/skipped 1、prompt 含无依据指令且无 `<references>`、delta 与 DB 正文末尾追加 `\n\n未在知识库中找到依据。`、citations `[]` 且 `message_citations=0`、详情 404；11 个 `kb_ids` → 400 `VALIDATION_ERROR`；非法 UUID → 400；不存在 UUID → 404；用户 B 使用用户 A 的 KB → 404 且不创建会话、不调用上游模型 |

### 3.2 本地服务与清理

- 视觉采集期间临时以 wrapper API（18082，内置 127.0.0.1:18084 本地 OpenAI 兼容契约服务：`/chat/completions` 流式响应、`/embeddings`、`/rerank`）替换常规 API；通过真实 API 登录/供应商/模型/知识库创建与真实 PostgreSQL 插入 `kb_documents`/`kb_chunks`（真实 `buildSearchTsv`/`estimateTokens` 索引）构造带引用的会话；采集结束停止 wrapper 与 mock 服务，恢复常规 API（`PORT=18082 node --env-file=../../.env.test dist/main.js`），Web preview 与 KB Worker 保持运行。
- 采集脚本创建 fresh 用户（`m309.visual.<stamp>@example.test`）、真实供应商（复用未入库 `.env.test` 的 `PROVIDER_1_BASE_URL`/`PROVIDER_1_API_KEY` 通过供应商域名解析校验，管理员置 `active`；聊天实际由本地契约服务响应，不向公网供应商发聊天请求）、嵌入/对话模型、`售后知识库` 与 `空知识库`、两篇文档与分段；结束后删除 fresh 用户并清理 Redis 验证码/频控 key；仓库与 `capture_results.json` 不含用户 ID、密钥、`.env.test` 内容或不可公开的供应商凭据。

## 4. 缺陷修复记录

1. **无依据披露语义错误**：`ensureNoEvidenceDisclosure(content, kbEnabled, retrievedCount)` 早期以“模型未引用”触发，检索命中但模型未写 `[n]` 时会误追加「未在知识库中找到依据。」；改为仅在 KB 启用且检索 citations 数为 0 时追加，`chat.service.ts` 传入 `prepared.retrieval.citations.length`，单测新增“检索到资料但未标引用不追加”回归。
2. **多库合并单测错误假设第一名**：`kb_context.test.ts` 原断言 `other` 排第一，实际归一化去重稳定顺序为 `['dup','zero','other']`；改为断言唯一 `dup` 且 `scoreNorm=1`、后两项 `scoreNorm=0` 且全部有限值，12/12 通过。
3. **jsdom 剪贴板被覆盖**：`userEvent.setup()` 会覆盖 `navigator.clipboard`，引用组件复制测试改为 setup 后用 `Object.defineProperty` 安装 spy，5/5 通过。
4. **视觉采集供应商/查询/选择器问题**：供应商只接受可解析 HTTPS Base URL，改为复用 `.env.test` 真实 Base URL（不打印凭据）；全文检索查询 `退款怎么处理？` 不命中，改为单词元 `退款` 命中两篇真实文档；「关闭」按钮严格模式冲突，改为 `exact: true`。
5. **视觉采集二次全页加载掉登录**：刷新令牌轮换后第二次 `page.goto` 被重定向登录页；改为在 SPA 内点击侧栏会话链接切换无依据会话。
6. **原型无依据截图截在运行中**：no-hit 演示初始只等待未命中提示会截到执行中 2/4；改为等待最后 `.msg-run` 同时含 `知识库未命中` 与 `执行已完成` 后截图，并增加原型 390 视口引用/无依据截图。
7. **提交前检查修复**：Prettier 报告 8 个文件差异并修正；`citation_list.tsx` 未使用 `cn` 引入导致 lint warning 并移除；过程引用扫描命中 2 处注释（`kb_context.ts` 的 D12 编号与采集脚本注释的 M3-09 编号），改为自包含描述后 `check:process-references`/`check:conventions` 通过。
8. **契约一致性核对**：核对 `docs/openapi.yaml` 的 `CitationDetail`（required 含 `content` 可空）、`CitationDetailView` 与生成 `api_types.ts`，`truncated` 不在详情 schema 内且前端未对详情读取该字段；`pnpm run api:types:check` 通过。
9. **CI 迁移集成期望未同步 0012**：首次推送 CI（run `51004067773`）`integration-tests` 在 `migrate.integration.test.ts` 失败：期望 11 个迁移/11 张表，实际新增 `0012_chat_citations.sql` 与 `message_citations` 表。更新迁移列表（12 个）、表列表、复跑计数与漂移测试长度断言后本地定向复跑 2/2 通过；提交 `d1eb69e` 推送 develop，远程 CI run `51004793067`（https://github.com/CJLOdyssey/agent-studio-personal/actions/runs/51004793067）`quality-gate` 51s 与 `integration-tests` 2m42s 双 job success，含 M3-09 独立集成步骤。

## 5. V-01 视觉对照与差异清单

对照基线：高保真原型 `docs/prototype/prototype_baseline.html`。生产截图来自真实 API/PostgreSQL/Web preview（真实全文检索、真实 SSE 引用持久化与详情接口）；原型截图来自同一脚本打开原型后执行「一键体验可信对话」与「体验无命中」本地演示。两边均覆盖 1440×900 / 390×844 亮暗模式（弹窗仅 1440 亮暗/生产另含 390 亮）。

### 5.1 同状态截图矩阵

| 业务状态 | 生产截图（`docs/visual_baselines/m3_09/`） | 原型截图（同目录） |
|---|---|---|
| 回答引用列表（2 条真实引用） | `production_citations_1440_light.png`、`production_citations_1440_dark.png`、`production_citations_390_light.png`、`production_citations_390_dark.png` | `prototype_citations_1440_light.png`、`prototype_citations_1440_dark.png`、`prototype_citations_390_light.png`、`prototype_citations_390_dark.png` |
| 引用详情弹窗 | `production_citation_detail_1440_light.png`、`production_citation_detail_1440_dark.png`、`production_citation_detail_390_light.png` | `prototype_citation_modal_1440_light.png` |
| 知识库无命中/无依据披露 | `production_no_evidence_1440_light.png`、`production_no_evidence_1440_dark.png`、`production_no_evidence_390_light.png` | `prototype_no_evidence_1440_light.png`、`prototype_no_evidence_1440_dark.png`、`prototype_no_evidence_390_light.png` |
| 采集检查 | `capture_results.json`（`ok=true`、18 shots、无溢出、无 console/page/HTTP 错误） | — |

### 5.2 真实业务状态摘要（生产）

- 引用态：问题「退款」经真实全文检索命中 2 篇文档；回答引用 `[1][2]`，引用区「知识库引用 · 2 条 / 点击查看原文片段」，卡片 1「退款政策.md · 第 1 段 / 售后知识库 / 相对得分 1.00」、卡片 2「售后流程.md · 第 1 段 / 相对得分 0.33」，摘要均为真实 chunk 原文；执行步骤折叠为「执行步骤（1）」。
- 详情态：点击引用 1 打开「引用详情」弹窗，显示知识库/文档/第 1 段/相对得分 chip、原文「退款政策说明：退款申请需要在签收后七日内提交，退款审核通过后金额原路退回支付账户。」与「关闭 / 复制内容」；详情 API `content_source='current'`。
- 无依据态：空知识库对话回答正文末尾显示「未在知识库中找到依据。」，页面无「知识库引用」区域；SSE/DB `citations=[]`，`message_citations` 为 0。
- 生产 10 张与原型 8 张截图全部无横向溢出；`console_errors=[]`、`page_errors=[]`、`http_failures=[]`。

### 5.3 已登记差异清单

| 编号 | 差异描述 | 原因 | 影响页面/状态 | 状态 |
|---|---|---|---|---|
| V-M3-09-01 | 引用列表：原型为单一白色容器内平铺行 + 行间底线分隔，头部右文案「本地演示检索 · 点击查看原文片段」；生产为浅灰容器内每引用独立圆角白卡、卡片间距分隔，头部仅「点击查看原文片段」 | 生产复用既有设计体系的卡片/令牌；真实检索无演示数据，不显示演示标签 | 回答引用列表 1440/390 亮暗 | 已登记（真实数据 + 既有组件样式） |
| V-M3-09-02 | 引用卡文字：原型「文档名 · 分段名」+「知识库 · 相关度 0.96」；生产「文档名 · 第 N 段」+「知识库名 / 相对得分 1.00 或相关度 x.xx」 | 原型分段来自演示语料的人工分段名；生产使用真实 chunk 序号；`score_kind='relative'` 时标注「相对得分」避免把库内归一化分误标为模型相关度，`rerank` 时标「相关度」 | 引用卡片元数据 | 已登记（准确反映真实分数口径与分段序号） |
| V-M3-09-03 | 引用详情弹窗：原型标题「知识库引用 [1]」、副标题本地演示说明、来源卡 + 摘要文本 + 演示提示、底部「关闭」；生产标题「引用详情」、副标题知识库/文档/第 N 段、元数据 chip 行、分段完整原文区、复制反馈与「复制内容/关闭」 | 生产详情来自真实详情接口并支持 `current/modified/deleted` 状态、快照兜底、复制及预算截断提示；不显示演示提示 | 引用详情弹窗 1440/390 | 已登记（真实回查与完整性增强） |
| V-M3-09-04 | 执行轨迹：原型展开式 `.msg-run` 面板含 4 步列表、工具调用卡、知识库命中注记、模型/上下文脚注与耗时；生产为折叠 `<details>`「执行步骤（N）」列表（持久化检索/重排步骤标签） | 生产执行轨迹沿用 M2-08 已落地的紧凑 `<details>` 组件与持久化 `run_steps`，不展示原型演示用的工具调用/演示模型脚注；完整轨迹样式留 M5-02 全站视觉复核 | 回答执行步骤区域 | 已登记（既有组件；留 M5-02 复核） |
| V-M3-09-05 | 无命中表现：原型在运行面板内显示单独虚线注记「知识库未命中 · 已检索 … 不附带引用」，回答正文不追加固定声明；生产在回答正文末尾追加「未在知识库中找到依据。」，不展示单独知识库注记 | AC-37 要求「未检索到资料时明确说明“未在知识库中找到依据”，不得编造引用」；生产以正文固定声明满足可验收文本，同时持久化 skipped run_step 供回查 | 无依据对话 1440/390 | 已登记（AC-37 明确文案） |
| V-M3-09-06 | 示例数据量：原型知识库引用 3 条 / 3 篇文档 / 产品知识库；生产截图使用 2 条真实引用 / 2 篇文档 / 售后知识库 | 视觉采集使用最小真实业务夹具（退款政策、售后流程），非界面差异；实际引用数量由真实检索结果决定 | 引用列表 | 已登记（测试夹具差异，非视觉偏差） |
| V-M3-09-07 | 390 视口生产引用卡摘要两行截断、侧栏折叠为顶栏菜单按钮、引用卡与详情弹窗按窄屏自适应；原型 390 保持单列演示内容并显示底部输入区 | 沿用生产响应式与可访问性设计，避免横向溢出并保留完整可查详情；采集验证 `no_overflow_*_390_*=true` | 390 引用/详情/无依据 | 已登记（响应式适配） |

> 说明：以上差异均为真实数据、准确分数口径、详情回查能力或既有设计体系适配；未发现未登记的视觉偏差。留待 M5-02 全站视觉复核确认。

## 6. 逐条验收标准核对

| E03 M3-09 验收标准 | 结果 | 证据 |
|---|---|---|
| ① 回答引用含知识库名、文档名、分段序号、原文，且每条原文可在对应分段精确回查 | 通过 | 集成用例 1：citations 对象含 `kb_name/doc_name/seq/excerpt/chunk_id/score/score_kind`，摘要为真实 chunk 子串；GET 详情返回完整当前分段原文与 `content_source='current'`，非法/不存在/跨用户分别 400/404/404；Web 组件测试与 V-01 生产引用/详情截图验证真实渲染、点击详情与复制 |
| ② 未检索到资料时输出“未在知识库中找到依据”，不得编造引用 | 通过 | 集成用例 4：空 KB 对话 run_step skipped、prompt 无 `<references>` 且含无依据指令、SSE/DB 正文末尾含「未在知识库中找到依据。」、citations `[]` 且 `message_citations=0`；用例 1 断言检索命中但模型未标引用时 citations 为空且不追加无依据声明；平台单测覆盖同语义；V-01 生产无依据截图可见文案且无引用区域 |
| ③ 上下文按预算裁剪并保留引用关联 | 通过 | 集成用例 2：`limit=100` 长分段下 citations 1 条且 `truncated:true`、`excerpt` 500 码点且为 chunk 子串、prompt `<content>` 按 token 预算截断且为 chunk 前缀、尾部标记不进入上下文、详情返回完整 chunk；平台单测 `truncateToTokenBudget`/`assembleKbContext`/`buildCitationExcerpt` 断言边界 |
| ④ 多知识库场景隔离正确 | 通过 | 集成用例 3：KB A+B 跨库候选统一重排、按加权分排序、`score_kind` 正确、prompt 同时含两库内容且排除未授权 KB、rerank 503 降级为相对得分并写审计；用例 4：11 个 KB 400、非法 UUID 400、不存在 UUID 404、跨用户 KB 404 且不建会话不调模型；用例 1 私密文档不泄露；平台单测多库去重/有限归一化 |
| V-01 截图对照与差异清单 | 通过 | 18 张 PNG（生产 10 + 原型 8）与 `capture_results.json` 归档；第 5 节矩阵与 V-M3-09-01～07；全部无溢出/无 console/page/HTTP 错误 |

## 7. 未完成、范围边界与风险

1. **M4 绑定入口尚未接入**：`agents`/`projects` 表与绑定关系归 M4-01/M4-03；当前通过 `POST /v1/chat/stream` 的可选 `kb_ids`（会话持久化）驱动真实检索，不伪造智能体/项目绑定。
2. **真实第三方嵌入/重排公网实调**：本地集成与 V-01 使用本地真实 HTTP 契约服务经传输注入，真实走客户端/服务/Vault/预算/PostgreSQL/worker/Web；未对公网第三方嵌入或重排供应商做本轮端到端实调（外部凭据/限流限制），不伪造成功。
3. **问题优化真实改写**：搜索配置仅持久化 `query_extension` 与模型校验；真实查询改写调用仍未接入（沿用 M3-07/M3-08 遗留）。
4. **搜索历史接口与历史 UI 缺口**：`GET /v1/knowledge-bases/{id}/test-history` 未实现；M3-04 遗留的文件夹/批量管理/模板 CSV/备份导入/错误说明下载 UI 缺口不变。
5. **M3 后续任务**：M3-05（解析、嵌入集成测试）与 M3-06（知识库流程与越权测试）仍 `ready`；M3-10 依赖 M4 引用移除范围，仍暂 `todo`；M3-11/M3-12 未开始，M3 门禁未执行。
6. **AC 关闭口径**：本轮不提前关闭完整 AC-37，总体验收保持 0/58，待 M3-12 及后续按逐 AC 证据统一判定。
7. **外部人类阻塞**：测试域名/HTTPS、M4 gVisor/Firecracker 节点、真实第三方 rerank Key（若需公网实调）、M5 生产 KMS/托管对象存储/法务备案渗透供应商合同/go-no-go、真实第三方 OAuth（如需）不变；无新增需用户拍板阻塞。

## 8. 下一任务

M3-09 完成后 M3 进度 **7/12**，可领取任务：

- **M3-05 解析、分块、嵌入集成测试**（ready：依赖 M3-01～M3-04 均 `done`；强化解析/分块/嵌入/索引真实集成覆盖）；
- **M3-06 知识库流程与越权测试**（ready：依赖 M3-01～M3-04 均 `done`；覆盖知识库全流程与 RLS/跨用户边界）；
- M3-10 仍 `todo`：等待评估智能体/项目引用移除与 M4 `agents`/`projects` 依赖；
- M3-11/M3-12 依赖链未满足；建议下一轮优先领取 M3-05（与 M3-06 均为当前里程碑剩余 ready 门禁价值最高项）。