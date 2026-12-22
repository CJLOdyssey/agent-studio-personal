# M3-08 重排接入、降级与搜索测试验收报告

> 执行日期：2026-12-22（Asia/Shanghai）
> 任务：E03 M3-08 重排接入、降级与搜索测试（依赖 M3-07）
> 规范依据：D12、D11、D13；AC-34、AC-35、AC-44、AC-46
> 视觉证据：`docs/visual_baselines/m3_08/`（12 张 PNG：生产 8 张 + 原型 4 张）与 `docs/visual_baselines/m3_08/capture_results.json`

## 1. 结论

**M3-08 按 E03 验收标准完成。** 在 M3-07 搜索配置与 RRF 基础上完成真实重排调用链路、确定性降级、用量与审计、搜索测试结果可读化与 V-01 视觉对照：

- 新增 OpenAI 兼容 `/rerank` 客户端（`packages/platform/src/rerank_client.ts`）：请求携带 `model/query/documents/top_n`，支持 `results`、`data`、`output.results` 三种响应包裹，严格校验索引范围/重复/有限分数/结果数量，处理 `usage.prompt_tokens|input_tokens|total_tokens` 缺失估算；对 401/403、404、408/504、429（含 `Retry-After`）、400/422、5xx/网络/超时/非法 JSON 做完整错误映射。分数归一化：全部位于 0–1 时保持原值，否则全部有限分数走 logistic 单调映射到 0–1，非有限值归 0。
- 新增 `KbRerankService`（`apps/api/src/kb/kb_rerank.ts`）：校验模型 `type=rerank`、启用状态、供应商 `key_status=active`，真实 Vault Transit 解密密钥；预算硬限制下与聊天一致的预占/超限判断；真实调用后记账 `usage_events.source='kb_rerank'` 与月度用量计数；401/403 标记供应商 `invalid`。搜索测试接入重排：`using_rerank=true` 时向量召回不做 cosine similarity 预过滤，候选前 `rerank_candidate_num` 条送重排；成功后按 `final = rerank_weight × rerank_score + (1 − rerank_weight) × recall_norm` 融合、按 `rerank_score >= similarity` 过滤，并写入 `score_detail`（保留原召回明细并新增 `recall_score`、`recall_norm`、`rerank_score`、`rerank_weight`、`final_score`）。
- 确定性降级：重排超时/5xx/鉴权失败/429/非法响应/模型不可用或候选为空时，不返回虚假成功：`embedding` 模式按原始余弦 `score >= similarity` 过滤，`mixed` 返回未重排的加权 RRF 结果，`full_text` 返回全文结果；响应顶层返回 `rerank={status:'failed'|'skipped',degraded,...}`，写 `kb_rerank_degraded` 告警日志与 `kb.rerank.degraded` 审计，成功写 `kb_rerank_completed` 日志；历史 `config_snapshot` 记录重排状态、`results` 保存前 50 条摘要，失败不写 `kb_rerank` 用量。
- 前端搜索测试（`search_test_panel.tsx`）：新增重排状态横幅（完成/失败降级/skipped；降级 `role="alert"` 且不展示重排分）、结果卡「第 N 条命中 + 综合得分」、可读得分 chip（重排分/召回分/重排权重/RRF/语义+排名/全文+排名）、底部来源行「来源：{doc_name} · 分段 #N」与「分段 ID {前 8 位}…」（`title` 为完整 `chunk_id`）；未知 `score_detail` 才回退 JSON，不再默认输出原始 JSON。
- 契约同步：`docs/openapi.yaml` search-test 响应新增 `rerank` schema，`docs/api_contract.md` 同步，`pnpm run api:types` 重新生成 `apps/web/src/api/api_types.ts`；`.env.example` 补充 `KB_EMBED_TIMEOUT_MS`/`KB_RERANK_TIMEOUT_MS`。
- 验收证据：定向单测 3 文件 **31/31**（平台 `rerank_client.test.ts` 8 + `kb_search.test.ts` 13 + Web `knowledge_pages.test.tsx` 10）；真实集成 `m3_03_embedding_index.integration.test.ts` **9/9**；V-01 12 张截图 `ok=true`、全部无横向溢出/控制台/页面/HTTP 错误；`format:check`/`lint`/`typecheck`/`api:types:check`/`tokens:check`/`check:process-references`/`check:conventions`/`build` 全通过。
- 范围边界：真实第三方 rerank 供应商 Key 不在本地环境中，集成与 V-01 通过**本地真实 HTTP 契约重排服务 + 注入 `rerankTransport`**走完整请求/校验/Vault/预算/DB/审计链路验证，并已在第 5 节与风险节披露；搜索历史列表接口、问题优化真实改写与上下文引用装配仍归后续任务；总体验收保持 0/58。

## 2. 实现摘要

| 模块 | 文件 | 关键实现 |
|---|---|---|
| 重排客户端 | `packages/platform/src/rerank_client.ts`（新） | `RerankTransport`、`RerankClientError`、`RerankScore`/`RerankRequest`/`RerankResponse`；`requestRerank` POST `/rerank`，默认走 `safeHttpRequest`（SSRF 校验/HTTPS/超时/响应大小上限），支持注入传输；`normalizeRerankScores` 处理 0–1 保持与 logits logistic 归一化；`topN` 范围/正整数校验；错误码 `AUTH_FAILED`/`RATE_LIMITED`/`TIMEOUT`/`UNAVAILABLE`/`VALIDATION`/`MODEL_UNAVAILABLE`/`INVALID_RESPONSE` |
| 融合纯函数 | `packages/platform/src/kb_search.ts`、`index.ts` | 新增 `applyWeightedRerank`：召回分按最大值归一化为 `recallNorm`，按 `rerank_weight` 与归一化重排分融合、`similarity` 按 `rerank_score` 过滤、缺失/重复/越界条目忽略、并列按召回顺序再 id 稳定排序；修正 `RankedSearchCandidate` 可选 `score/order/item` 类型与 `applyWeightedRerank` 类型 |
| 平台配置 | `packages/platform/src/config.ts`、`.env.example` | 新增 `KB_RERANK_TIMEOUT_MS`（1000–60000，默认 10000）；补充 `KB_EMBED_TIMEOUT_MS` 说明 |
| 重排服务 | `apps/api/src/kb/kb_rerank.ts`（新） | `KbRerankService.loadConnection` 事务内 RLS 校验模型与供应商、Vault Transit 解密；`assertBudget` 沿用月度预算硬限制与错误入口；`rerank` 调 `requestRerank`，成功记 `usage_events(source='kb_rerank')` 与 `usage_monthly_budget_counters`；错误映射为 `AppError`（鉴权 502、超时 504、限流 429、模型不可用 503、其余 502），不做自动重试 |
| 搜索测试接入 | `apps/api/src/kb/knowledge_bases_service.ts`、`main.ts` | `KnowledgeBasesService` 实例化 `KbRerankService` 并接受 `rerankTransport`；`KbRuntimeOptions`/`createApp` 透传 `rerankTransport`；KB 查询 LEFT JOIN `models` 取 `rerank_model_name`；空候选返回 `skipped` 不调用重排；成功写融合结果与 `score_detail`；失败 catch 按模式降级、写 `kb_rerank_degraded` 日志与 `kb.rerank.degraded` 审计；`SearchTestResult.rerank?` 与历史快照记录状态；响应/历史与 OpenAPI 一致 |
| API 契约 | `docs/openapi.yaml`、`docs/api_contract.md`、`apps/web/src/api/api_types.ts` | search-test 响应新增可选 `rerank`（`status: done|failed|skipped`、`degraded`、`model_id/model_name`、`duration_ms`、`candidate_count`、`applied_count`、`error_code`）；生成类型同步 |
| 搜索测试前端 | `apps/web/src/features/knowledge/search_test_panel.tsx`、`knowledge.module.css` | `rerankStatusText`/横幅与 `data-testid="kb-rerank-status"`；降级横幅 `role="alert"`；结果得分 chip 行 `aria-label="得分明细"`；来源与分段 ID；现有设计令牌 `--as-color-success-soft`/`--as-color-warning-soft`/`--as-color-accent-soft` 等；未知详情才回退原始 JSON |
| 单测 | `packages/platform/src/rerank_client.test.ts`（新）、`kb_search.test.ts`、`apps/web/src/features/knowledge/knowledge_pages.test.tsx` | 客户端 8 项：logistic 单调归一化、请求体/响应解析与估算、`data`/`output.results` 兼容、入参校验、HTTP 失败与 `Retry-After`、传输超时/网络错误、非法响应拒绝；融合 3 项：加权融合、相似度阈值、重复/越界/并列稳定；Web 2 项：成功状态/得分明细/来源、超时降级 alert 且无重排分 |
| 集成测试 | `apps/api/src/kb/m3_03_embedding_index.integration.test.ts` | 本地真实 HTTP mock server 增加 `/rerank` 分支与 `rerankTransport`；新增综合用例覆盖融合/排序/来源/`kb_rerank` 用量/历史摘要、`similarity` 按重排分过滤、空库 `skipped`、mixed 503 降级、embedding 504/客户端超时降级、禁用模型 `MODEL_UNAVAILABLE` 降级且不发起调用；既有 M3-07 用例补充持久化后关闭重排避免无关外呼 |
| 视觉采集 | `scripts/kb_search_result_visual_capture.mjs`（新） | 真实 API/DB/Worker/Web preview；fresh 用户 + 真实供应商/embedding/chat/rerank 模型 + 3 篇文档真实索引；搜索「退款」成功重排与「退款 降级」503 降级；采集 1440×900/390×844 亮暗 8 张生产图 + 4 张原型图；结束后清理 fresh 用户与 Redis key、不写密钥；移除输出中的 `userId` |

### 2.1 关键实现决策留痕

| 决策 | 备选 | 选择与理由 |
|---|---|---|
| 重排失败是否自动重试 | ① 内部自动重试 1–2 次再降级；② 不自动重试，任何重排调用失败直接确定性降级并记录 | 选 ②：搜索测试是交互请求，失败已有确定性降级路径（返回未重排结果 + 明确 `rerank.status='failed'`/审计/日志），重试会增加延迟、重复计费/用量与不可控等待；错误原因通过 `error_code` 和告警日志可观测，用户可手动再次发起搜索 |
| 重排分数归一化 | ① 一律按 0–1 clamp；② 一律 sigmoid；③ 全部位于 0–1 时保持原值，否则有限值统一 logistic、非有限值归 0 | 选 ③：兼容已校准概率分与原始 logits，且整个响应采用同一种单调映射，避免同一响应内 0–1 与 logits 混合导致排序/阈值失真；非有限值不参与有效打分 |
| 重排模式最低相关度 | ① 向量召回前按 cosine 预过滤；② 召回全部候选重排后按 `rerank_score >= similarity` 过滤 | 选 ②：重排的意义是重新判断语义相关性，预过滤会漏掉 embedding 分低但重排高的候选；同时 `rerank_candidate_num` 限制候选规模；阈值在 `applyWeightedRerank` 中按归一化重排分执行，与 D12 对齐 |
| 失败降级形态 | ① 失败仍返回部分重排结果并标完成；② 失败返回未重排结果，按检索模式降级并显式标注；③ 直接返回错误页 | 选 ②：满足 AC「不返回虚假成功」且保留可用召回；`mixed` 回退 RRF、`embedding` 按原始 cosine `similarity` 过滤、`full_text` 回退全文结果，响应 `rerank` 与历史快照均标记 `failed/degraded`；③ 会丢失已有召回能力 |
| 重排响应顶层扩展 | ① 将错误塞进 `score_detail` 文本；② 新增可选 `rerank` 状态对象；③ 仅在 HTTP 头传递 | 选 ②：类型化状态便于前端明确展示成功/降级/跳过、模型、耗时与错误码，且保持向后兼容（旧结果无 `rerank` 字段仍可读）；同步 OpenAPI/API contract 与生成类型 |
| 无真实第三方重排 Key 的验证方式 | ① 用假成功桩声称真实重排已联调；② 真实 HTTP 契约服务 + 注入 `rerankTransport` 走真实客户端/服务/Vault/预算/DB/UI；③ 跳过重排测试 | 选 ②：不伪造成功；传输层替身只替代外部网络边界，`requestRerank`、分数归一化、`KbRerankService`、预算/用量、审计、搜索测试、前端状态与降级全部真实执行；仍披露未对真实第三方 rerank 供应商做公网实调（外部凭据限制） |

## 3. 验收证据

> 本地验证环境：Node v24.24.0（CI 锁 Node 26.15.1）；真实 PostgreSQL 19 + pgvector、Redis 8.12、MinIO、Vault 2.2.2 dev、API `127.0.0.1:18082`、KB Worker、Web preview `127.0.0.1:14173`；测试使用真实嵌入 API（AMD Qwen3-Embedding-8B 4096 维）；重排使用本地真实 HTTP `/rerank` 契约服务经 `rerankTransport` 注入。本地只跑定向测试，不跑全量测试，全量交远程 CI。

| 证据项 | 命令/文件 | 结果 |
|---|---|---|
| 平台与重排单测 | `node ./node_modules/vitest/vitest.mjs run packages/platform/src/rerank_client.test.ts packages/platform/src/kb_search.test.ts` | 2 文件 **21/21 通过**（`rerank_client.test.ts` 8 + `kb_search.test.ts` 13，含新增 3 项加权融合/阈值/并列测试） |
| Web 知识库组件测试 | `node ./node_modules/vitest/vitest.mjs run apps/web/src/features/knowledge/knowledge_pages.test.tsx` | 1 文件 **10/10 通过**（新增成功重排状态/得分 chip/来源与分段 ID、超时降级 alert 且隐藏重排分 2 项） |
| 组合定向单测复跑 | `node ./node_modules/vitest/vitest.mjs run packages/platform/src/rerank_client.test.ts packages/platform/src/kb_search.test.ts apps/web/src/features/knowledge/knowledge_pages.test.tsx` | 3 文件 **31/31 通过**（最终提交前复跑） |
| 真实依赖集成测试 | `RUN_INTEGRATION=1 node --env-file=.env.test ./node_modules/vitest/vitest.mjs run apps/api/src/kb/m3_03_embedding_index.integration.test.ts` | 1 文件 **9/9 通过**（约 36s；真实 PG19/Redis/MinIO/Vault/API dist/Worker dist；先停本地常驻 KB Worker 避免抢占队列，结束后重启 Worker） |
| 全仓静态检查 | `pnpm run format:check`、`pnpm run lint`、`pnpm run typecheck`、`pnpm run api:types:check`、`pnpm run tokens:check`、`pnpm run check:process-references`、`pnpm run check:conventions` | 全部退出码 0：format 匹配；lint 5 包 0 warnings/0 errors；typecheck 5/5；API 类型与 OpenAPI 一致；设计令牌一致；过程引用扫描 158 个运行时源文件/脚本通过；提交信息规范检查通过 |
| 全仓构建 | `pnpm run build` | contracts/platform/api/worker/web 全部构建通过；Web 193 modules，CSS 116.90 kB、JS 613.24 kB（仅既有的 >500 kB chunk 提示） |
| V-01 真实浏览器采集 | `node scripts/kb_search_result_visual_capture.mjs`（输出 `/tmp/agentstudio_visual/kb_search_result`，归档 `docs/visual_baselines/m3_08/`） | **12 张 PNG** 归档；`capture_results.json` `ok=true`；全部 `no_overflow_*=true`；`no_console_errors/no_page_errors/no_http_failures=true`；成功态状态「结果重排完成（…候选 3 条，保留 3 条，耗时 11 ms）」，降级态「结果重排失败，已降级为未重排结果（…错误码 PROVIDER_UNAVAILABLE，耗时 8 ms）」，`rerank_degraded_role=alert`、`rerank_degraded_score_chips=0` |
| 产品日志证据 | API 运行日志（本地 `/tmp/kb_search_result_api.log`） | 成功请求输出 `{"event":"kb_rerank_completed","step":"rerank","status":"done","candidate_count":3,"applied_count":3,...}`；降级请求输出 `{"level":40,"event":"kb_rerank_degraded","step":"rerank","status":"failed","error_code":"PROVIDER_UNAVAILABLE","candidate_count":3,...}`，与审计/UI 状态一致 |

### 3.1 集成用例覆盖清单（新增/扩展）

| 验收点 | 断言与证据 |
|---|---|
| 重排成功与融合 | 真实 HTTP `/rerank` 返回三路分数后，命中按 `0.8×rerank_score + 0.2×recall_norm` 降序（重排置顶命中排第一、人工审核排最后）；`score_detail` 保留 `rrf/vector_rank/full_text_rank` 且新增 `rerank_score/recall_norm/rerank_weight/final_score`；请求包含 `model/query/documents/top_n=3` 与 Bearer 头 |
| 重排用量与历史 | 成功调用后 `usage_events(source='kb_rerank')` 新增 1 条 `succeeded`、`input_tokens>0`、`usage_estimated=false`；历史 `config_snapshot.rerank` 为 `done`，`results` 含前 50 条摘要及重排 `score_detail` |
| 重排阈值 | `embedding` 模式 `similarity=0.8` 下仅保留 `rerank_score=0.95` 的候选，其余被过滤；验证阈值基于重排分而非原始 cosine |
| 空候选 skipped | 空知识库 `using_rerank=true` 时返回 `rerank={status:'skipped',degraded:false,model_id,...}`，重排 mock 调用 0 次，历史记录 `skipped` |
| mixed 503 降级 | mock `/rerank` 返回 503 后请求仍 200，返回 3 条未重排 RRF 结果且无 `rerank_score`；`rerank.status='failed'`/`degraded=true`/`error_code='PROVIDER_UNAVAILABLE'`；`usage_events(kb_rerank)` 数量不变；`audit_logs(action='kb.rerank.degraded',result='failed')` 含 `model_id/error_code/duration_ms/candidate_count` |
| embedding 504 / 客户端超时降级 | 设置 `KB_RERANK_TIMEOUT_MS=1000` 后 mock 延迟 1600ms 与上游 504 均返回 `failed/degraded`、`error_code='PROVIDER_TIMEOUT'`；按原始 cosine `similarity` 过滤后返回 0 条；写 `kb.rerank.degraded` 审计 |
| 禁用重排模型降级 | PATCH 模型为 `disabled` 后搜索仍 200，返回 3 条未重排结果且 `model_id` 保留、`error_code='MODEL_UNAVAILABLE'`，重排调用次数不增加（不发起外部请求） |
| 搜索历史 | 失败/降级路径历史 `config_snapshot.rerank` 记录失败状态/错误码，成功路径记录模型与耗时；不写成功用量 |

### 3.2 本地服务与清理

- 截图采集期间临时启动注入 `rerankTransport` 的 API wrapper（18082，内置 127.0.0.1:18083 真实 HTTP `/rerank` 契约服务）与本地 Web preview（14173）、KB Worker；采集结束已停止 wrapper 与 mock 服务，恢复常规 API（`PORT=18082 node --env-file=../../.env.test dist/main.js`，监听 18082），Web preview 与 KB Worker 保持运行。
- 视觉采集脚本创建 fresh 用户、真实供应商（`PROVIDER_1_BASE_URL`/`PROVIDER_1_API_KEY`，管理员将 provider 置 `active` 仅用于测试模型）、embedding/chat/rerank 模型、知识库与 3 篇文档（`refund_priority.md`、`refund_policy.md`、`refund_manual_review.md`），等待 Worker 真实索引后采集；结束后删除 fresh 用户并清理 Redis key；仓库与 `capture_results.json` 不含用户 ID、密钥或 `.env.test` 内容。
- 采集脚本注释说明嵌入供应商限流（4 请求/分钟）：3 篇文档索引 + 首次查询已用满请求额度，降级查询前等待 62 秒跨过窗口，避免把供应商 429 误判为重排降级。

## 4. 缺陷修复记录

1. **混合区间归一化错误**：`normalizeRerankScores` 早期按单条目判断导致同一响应内 0–1 与 logits 混用失真；改为整组全在 0–1 才保持，否则所有有限值统一 logistic、非有限值归 0，并补充单测。
2. **`applyWeightedRerank` 类型不匹配**：`RankedSearchCandidate` 的 `score/order/item` 原定义为必填导致 M3-07 的 `fuseWeightedRrf` 结果无法直接传入；改为可选并补齐 rerank 结果类型测试。
3. **`OutboundRequestErrorCode` 测试类型错误**：重排客户端单测使用不存在的 `DNS_FAILURE`，typecheck 检出后改为 `NETWORK`，复跑定向单测与全仓 typecheck 通过。
4. **视觉采集降级查询被嵌入限流阻断**：连续两次查询超过测试嵌入供应商 4 请求/分钟额度导致第二个请求 502 `EMBEDDING_FAILED`（UI 无降级横幅）；脚本在降级查询前等待 62 秒，随后稳定得到真实 `rerank` 503 降级状态并完成 12 张截图。
5. **移动端与原型截图可读性**：390 视口初版截图只显示页面顶部（知识库摘要卡），调整为滚动到 `kb-rerank-status`/`#kbTestResults`；原型主题切换 toast 持续 2.2 秒导致入镜，增加 2.45 秒稳定等待后重拍。
6. **提交前格式化**：`knowledge_pages.test.tsx` 存在 Prettier 差异，`prettier --write` 后 `format:check` 全通过。
7. **采集结果隐私字段**：脚本输出含 `userId`，已从脚本与归档 `capture_results.json` 移除（fresh 用户已清理）。

## 5. V-01 视觉对照与差异清单

对照基线：高保真原型 `/home/user/Doubao/chats/38460583545246722/output/personal_prototype.html`。生产截图来自真实 API/DB/Worker/Web preview（3 篇真实上传并索引的退款文档），原型截图来自同一脚本打开原型知识库详情 → 搜索测试 tab（输入「退款」并执行原型本地演示检索）。两边均覆盖 1440×900 / 390×844 亮暗模式。

### 5.1 同状态并排截图矩阵

| 业务状态 | 生产截图（`docs/visual_baselines/m3_08/`） | 原型截图（同目录） |
|---|---|---|
| 搜索测试 · 重排成功（真实检索 + 综合得分 + 来源） | `production_search_result_rerank_done_{1440,390}_{light,dark}.png`（4） | — |
| 搜索测试 · 重排失败降级（真实 503 → RRF 未重排 + alert） | `production_search_result_rerank_degraded_{1440,390}_{light,dark}.png`（4） | — |
| 搜索测试 · 原型默认演示结果（重排关闭） | — | `prototype_search_result_{1440,390}_{light,dark}.png`（4） |
| 采集检查 | `capture_results.json`（`ok=true`、12 shots、无溢出、无错误） | — |

### 5.2 真实业务状态摘要（生产）

- 成功态：查询「退款」命中 3 个分段，耗时约 1.8s；横幅「结果重排完成（搜索结果截图重排-…，候选 3 条，保留 3 条，耗时 11 ms）」；第 1 条「退款优先处理」综合得分 `0.9680`，得分明细「重排分 0.9600 / 召回分 1.0000 / 重排权重 0.8000 / RRF 0.0163」，来源「`refund_priority.md · 分段 #2`」+ 分段 ID 前 8 位。
- 降级态：查询「退款 降级」命中 3 个分段，耗时约 1.6s；横幅（`role=alert`）「结果重排失败，已降级为未重排结果（…，错误码 PROVIDER_UNAVAILABLE，耗时 8 ms）」；第 1 条得分 `1.0000`、仅显示「RRF 0.0082」chip，无任何「重排分」文本；来源行与分段 ID 仍显示；卡片排序为原始 RRF 顺序（`refund_manual_review.md`、`refund_priority.md`、`refund_policy.md`）。
- 所有 8 张生产截图与 4 张原型截图 `no_overflow_*=true`；`console_errors=[]`、`page_errors=[]`、`http_failures=[]`。

### 5.3 已登记差异清单

| 编号 | 差异描述 | 原因 | 影响页面/状态 | 状态 |
|---|---|---|---|---|
| V-M3-08-01 | 生产搜索测试为知识库详情页内单栏结果 + 右侧知识库摘要卡 + 顶部「文件 / 搜索测试 / 设置」页签；原型为左右双栏（左输入/历史、右参数/结果） | 沿用 M3-04/M3-07 已验收的信息架构与响应式布局，390 视口自动堆叠为单列 | 搜索测试 1440/390 | 已登记（沿用既有设计体系） |
| V-M3-08-02 | 生产新增重排状态横幅（成功绿色 / 降级琥珀色 `role=alert`）与得分 chip 行（重排分/召回分/重排权重/RRF/语义/全文），主分数为「综合得分」；原型默认「结果重排 关闭」，结果为「#N 综合排名 + 语义检索 0.1280」 | 真实重排链路需要在搜索测试中可核对「是否重排、重排分、融合权重、降级原因」；原型为前端演示数据且默认不开启重排，无真实重排状态可对照 | 搜索测试成功/降级 | 已登记（真实数据替代演示） |
| V-M3-08-03 | 生产降级态明确显示「已降级为未重排结果」、错误码与耗时，得分显示归一化 RRF 分（如 `1.0000`）与原始 `RRF 0.0082` chip，且隐藏重排分；原型无降级态 | AC 要求失败不返回虚假成功、记录审计/日志并展示真实降级结果；`得分 1.0000` 为 RRF 最大值归一化分，原始 RRF 值同屏可核对 | 搜索测试降级 1440/390 | 已登记（真实降级状态增强） |
| V-M3-08-04 | 生产结果底部来源行展示「来源：文档名 · 分段 #序号」与「分段 ID 前 8 位…」（悬停完整 ID）；原型仅显示文档图标 + 文件名 + 长度/编辑按钮 | AC 要求搜索测试给出分段来源且可回查；生产暴露分段序号与 chunk_id 便于精确定位，未知详情才回退原始 JSON | 搜索测试所有结果 | 已登记（可追溯性增强） |
| V-M3-08-05 | 原型页面顶部有「演示」提示与参数表（搜索方式/引用上限/最低相关度/结果重排/问题优化）；生产以配置摘要句 + 搜索配置入口呈现，不显示演示提示 | 生产为真实检索与真实配置，D12 禁止演示数据；摘要沿用 M3-07 交互 | 搜索测试页头 | 已登记（沿用 M3-07） |
| V-M3-08-06 | 生产 390 视口将来源行与分段 ID 折行为两行、配置摘要与按钮按容器宽度换行；原型单行文档名 | 窄屏避免横向溢出并保留完整来源信息；采集验证 `no_overflow_*_390_*=true` | 搜索测试 390 | 已登记（响应式适配） |

> 说明：差异均为真实重排/真实检索与既有设计体系适配；未发现未登记的视觉偏差。留待 M5-02 全站视觉复核确认。

## 6. 逐条验收标准核对

| E03 M3-08 验收标准 | 结果 | 证据 |
|---|---|---|
| ① 未选择重排模型时不能开启重排；配置重排模型后搜索测试展示分数与重排结果 | 通过 | 后端 `PATCH search-config` 强制校验 `using_rerank=true` 必须绑定可用 `type=rerank` 模型（M3-07 集成用例，缺失/类型错误 400 `VALIDATION_ERROR`）；M3-08 集成用例真实创建 rerank 模型并配置 `using_rerank=true`、`rerank_weight=0.8`，搜索后返回按融合分排序的 3 条结果、`score_detail.rerank_score/recall_norm/final_score` 与 `rerank` 状态；Web 组件测试「shows rerank status, blended score details and chunk provenance in search test」；V-01 成功态截图 |
| ② 重排超时/失败按文档降级为 RRF 并记录审计/日志，不返回虚假重排成功 | 通过 | 集成用例覆盖：mixed 503 降级返回未重排 RRF 且无 `rerank_score`、`rerank.status='failed'`/`degraded=true`、`usage_events(kb_rerank)` 不增加、`audit_logs(action='kb.rerank.degraded', result='failed')` 含错误码/耗时/候选数；embedding 504 与客户端超时（`KB_RERANK_TIMEOUT_MS=1000`）按原始 cosine `similarity` 过滤并写审计；禁用模型 `MODEL_UNAVAILABLE` 不发外部请求；成功/降级均输出 `kb_rerank_completed`/`kb_rerank_degraded` 结构化日志；Web 测试与 V-01 降级截图验证 `role=alert`、不出现重排分 |
| ③ 搜索测试使用真实检索并给出分段来源 | 通过 | 集成使用真实 PG19+pgvector 全文/向量检索、真实 Vault/预算/DB 与本地真实 HTTP 嵌入/重排契约服务；V-01 生产截图来自真实 API+Worker 索引的 3 篇文档，结果卡展示 `doc_name`、`seq+1`、`chunk_id` 前 8 位（悬停完整值），`rerank_done_source_visible=true`、`rerank_done_has_source_id=3` |
| V-01 截图对照与差异清单 | 通过 | 12 张 PNG + `capture_results.json` 归档；第 5 节矩阵与 V-M3-08-01～06；无溢出/控制台/页面/HTTP 错误 |

## 7. 未完成、范围边界与风险

1. **真实第三方重排供应商实调**：本地环境无真实 rerank Key，集成与 V-01 采用本地真实 HTTP `/rerank` 契约服务 + `rerankTransport` 注入验证完整客户端/服务/前端协议与降级；未对公网第三方 rerank 供应商做端到端实测，属外部环境限制，不伪造成功。
2. **真实嵌入限流**：视觉采集所用 AMD 嵌入模型限流 4 请求/分钟，脚本已显式等待窗口；产品链路的嵌入 429 由既有 `KbEmbeddingService` 重试/错误映射处理，不改变产品行为。
3. **问题优化改写执行**：搜索配置已持久化 `query_extension` 与模型校验，真实查询改写调用仍归后续检索链路任务；本轮未接入。
4. **上下文引用装配**：首条超预算分段截断/`truncated`/500 字 excerpt 与机器人回答引用装配归 M3-09；搜索测试展示完整分段原文。
5. **搜索历史查询接口**：`GET /v1/knowledge-bases/{id}/test-history` 仍未实现（历史已记录供后续任务）；M3-04 遗留的文件夹/批量/模板与备份导入、错误说明下载 UI 缺口不变。
6. **AC 关闭口径**：本轮不提前关闭完整 AC-34/AC-35/AC-44/AC-46，总体验收保持 0/58，待 M3-12 及后续按逐 AC 证据统一判定。
7. **后续 ready**：M3-05（解析、嵌入集成测试）、M3-06（知识库流程与越权测试）保持 `ready`；M3-09 依赖 M3-07～M3-08 已全部 `done`，本轮完成后转为 `ready`。M3-10 的 E03 依赖 M3-03/M3-07 也已满足，但其验收含「智能体与项目引用移除」而 `agents`/`projects` 表尚未建立（M4），留待下轮评估实现边界或记录阻塞。

## 8. 下一任务

M3-08 完成后 M3 进度 **6/12**，下一步可领取任务：

- **M3-09 引用溯源与上下文装配**（推荐：依赖 M3-07～M3-08 均 `done`，核心 RAG 引用链且为 M3-11/M3-12 的前置最短路径）；
- **M3-05 解析、分块、嵌入集成测试**（依赖 M3-01～M3-04，均 `done`；ready）；
- **M3-06 知识库流程与越权测试**（依赖 M3-01～M3-04，均 `done`；ready）；
- M3-10 依赖项已满足但引用移除涉及未建的 M4 表，需下轮先评估。

仍存在的外部阻塞不变：测试域名/HTTPS（P1）、gVisor/Firecracker 节点（M4 前）、真实第三方 rerank 供应商 Key（M3-08 公网实调，不阻塞当前契约/降级验收）、生产 KMS/托管对象存储与法务/备案/渗透/供应商合同/go-no-go（M5）、真实第三方 OAuth 如需。本轮无新增需用户拍板的阻塞。