# M3-07 混合检索、RRF 与搜索配置验收报告

> 注（2026-12-28）：文中 `prototype_*.png` 原型截图已移出视觉基线库，需现场生成到 `tmp/prototype_screens/`（口径见 `docs/visual_testing_strategy.md` 第 6 节）。

> 注（2026-12-29）：文中历史里程碑截图与采集结果已退出视觉基线库（现行基线只保留页面锚层、组件层与 scope 内横切组），正文证据路径已降为文件名，需要时从 git 历史取回。

> 执行日期：2026-12-22（Asia/Shanghai）
> 任务：E03 M3-07 混合检索、RRF 与搜索配置（依赖 M3-03）
> 规范依据：D12、D07、V-01；AC-34、AC-35
> 视觉证据（历史归档，已退出基线库）：23 张 PNG（生产 17 张 + 原型 6 张）与 `capture_results.json`

## 1. 结论

**M3-07 按 E03 验收标准完成。** 在既有分块/嵌入/全文索引基础上，新增知识库搜索配置读写、文档启停与重命名、加权 RRF 融合与引用预算裁剪，并把配置透传到设置页、搜索测试页与搜索配置弹窗：

- 语义/全文/混合三种模式可在弹窗切换并保存；`GET/PATCH /v1/knowledge-bases/:id/search-config` 持久化到 `knowledge_bases.search_config`，刷新与重新登录后保持；前端组件测试验证刷新后摘要保持，真实集成测试验证数据库落盘与审计。
- 混合检索按 D12 加权 RRF 公式 `rrf(i) = w / (60 + rank_vec(i)) + (1 − w) / (60 + rank_ft(i))` 融合，权重范围 0.1–0.9、缺失一路按 0 处理、按 `rrf` 降序并以「最佳单项名次 → 输入顺序 → id」稳定处理并列；平台单测覆盖排序、权重、单列表、去重与并列处理。
- 停用文档（`enabled=false`）不参与向量与全文检索；重新启用后可命中并返回原文与分数；仅 `indexed` 文档可切换启停，非 `indexed` 返回 409 `CONFLICT`，跨用户/不存在返回 404。
- 引用上限（100–20000，默认 5000）按分段 `token_count` 裁剪结果并至少保留首条超预算分段；最低相关度在语义模式按余弦相似度过滤（0 不过滤、1 无近似命中）；重排开关持久化并校验必须绑定可用 `type='rerank'` 模型，候选上限按 `using_rerank ? max(50, rerank_candidate_num×2) : 50` 生效。
- 真实服务集成测试 8/8 通过（含新增完整检索配置/文档启停/RRF/预算/重命名用例）；定向单测 2 文件 14/14、Web 知识库组件测试 8/8；V-01 真实浏览器采集 23 张截图全部无横向溢出、无控制台/页面错误与 HTTP 失败；差异已登记在第 5 节。
- 范围边界：真实重排模型调用、重排降级与重排分数相关度过滤归 M3-08；问题优化仅完成配置持久化与模型校验，真实改写调用归后续任务；不提前关闭完整 AC-34/AC-35，总体验收保持 0/58。

## 2. 实现摘要

| 模块 | 文件 | 关键实现 |
|---|---|---|
| 搜索配置纯函数 | `apps/api/src/kb/search_config.ts`（新建） | `searchConfigUpdateSchema` 严格校验（模式枚举、权重 0.1–0.9、候选数 10–100 步长 10、重排权重 0.1–1、limit 100–20000、similarity 0–1、prompt ≤2000）；`DEFAULT_SEARCH_CONFIG` 与 D12 默认值一致；`normalizeSearchConfig` 归一化历史/不完整配置；`mergeSearchConfig` 合并 PATCH 并把空白 `query_extension_prompt` 转为 `null`；`resolveCandidateLimit` 计算召回候选上限 |
| 平台检索纯函数 | `packages/platform/src/kb_search.ts`、`index.ts` | `RRF_K=60`；`fuseWeightedRrf` 实现加权 RRF、去重、缺失列表按 0、按 `rrf` 降序、并列按最佳单项名次→`order`→`id`、按最大值归一化 `score`；`selectByTokenBudget` 按 `token_count` 累加裁剪并保留首个超预算分段；导出类型 `RankedSearchCandidate`/`FusedSearchCandidate` |
| 搜索配置 API | `apps/api/src/kb/knowledge_bases_service.ts`、`knowledge_bases_controller.ts` | 新增 `GET /v1/knowledge-bases/:id/search-config`（返回归一化配置 + `updated_at`）与 `PATCH`（事务内 `FOR UPDATE` 读取合并；校验 `using_rerank=true` 必须指向可用 `type='rerank'` 模型、`query_extension=true` 必须指向可用 `type='chat'` 模型，缺失/类型错误返回 400 `VALIDATION_ERROR` 且 details 指定字段；写 `kb.search_config.update` 审计）；配置随知识库归属校验，跨用户 404 |
| 文档启停/重命名 API | 同上 | 新增 `PATCH /v1/documents/:id`，支持 `{name?, enabled?}`（至少一项）；仅 `indexed` 可切换启停，否则 409 `CONFLICT`；`normalizeDocumentName` 保留/补全原扩展名；跨用户/不存在 404；写 `kb.document.update` 审计 |
| `searchTest` 改造 | 同上 | 候选上限使用 `resolveCandidateLimit(config)`；`mixed` 模式向量召回不再按 `similarity` 过滤；`full_text` 模式不调用查询 embedding；单路结果也走加权 RRF 归一化；最低相关度仅在 `embedding` 模式按余弦距离过滤；最终结果以 `selectByTokenBudget` 按配置 `limit` 裁剪；历史 `config_snapshot` 记录完整配置与 embedding 模型/维度 |
| 前端 API 与类型 | `apps/web/src/api/endpoints.ts` | 新增 `SearchConfig`、`SearchConfigUpdate`、`KbDocumentPatchBody` 类型与 `kbApi.getSearchConfig`/`updateSearchConfig`/`updateDocument` |
| 搜索配置弹窗 | `apps/web/src/features/knowledge/search_config_modal.tsx`（新建） | 三页签「搜索方式 / 搜索过滤 / 问题优化」；模式单选卡片；混合权重滑块 + 数值输入（0.1–0.9，联动显示全文 `1−w`）；结果重排开关、可用 rerank 模型选择、候选数 10–100（步长 10）、重排权重 0.1–1；无可用重排模型时开关禁用并给「去模型服务添加」入口（已开启但模型失效时仍可关闭）；引用上限 100–20000 滑块+输入；最低相关度仅 `using_rerank || search_mode==='embedding'` 时显示，否则显示禁用说明；问题优化开关、可用 chat 模型、提示词 ≤2000（空白提交转 `null`）；输入失焦归一化、保存校验与内联错误、保存中禁用关闭/提交 |
| 详情与搜索测试页 | `knowledge_detail_page.tsx`、`search_test_panel.tsx`、`knowledge.module.css`、`knowledge_utils.ts` | 详情新增 `['kb', id, 'search-config']` 查询、设置 tab「搜索配置」摘要区块（模式/权重/重排/引用上限/最低相关度/问题优化）、错误重试与打开弹窗按钮，保存后 `setQueryData` + invalidate + toast；文件表新增停用/启用按钮（仅 indexed 可用）、状态徽标停用时显示灰色「已停用」；搜索测试动态展示当前配置摘要、配置入口与读取失败重试，配置 `updated_at` 变化时清空旧结果；新增 `searchModeLabel`/`searchModeShortLabel` 与响应式样式（≤620px 正文可滚动、底部操作栏固定） |
| 测试 | `packages/platform/src/kb_search.test.ts`、`apps/api/src/kb/search_config.test.ts`（新建）、`apps/api/src/kb/m3_03_embedding_index.integration.test.ts`、`apps/web/src/features/knowledge/knowledge_pages.test.tsx` | 平台单测 10 项、配置单测 4 项；集成新增完整用例；Web 新增搜索配置保存/刷新保持与文档停用/启用状态刷新测试 |
| 视觉采集 | `scripts/kb_search_config_visual_capture.mjs`（新建） | 真实 API/DB 创建 fresh 用户、供应商（管理员置 `key_status=active`）、embedding/chat/rerank 模型、知识库；真实上传并等待 Worker 嵌入索引；浏览器登录真实 Web preview 截图 23 张并采集溢出/控制台/HTTP 检查，结束后清理 fresh 用户 |

### 2.1 关键实现决策留痕

| 决策 | 备选 | 选择与理由 |
|---|---|---|
| 搜索配置存储 | ① 新增独立配置表；② 复用 `knowledge_bases.search_config` JSONB | 选 ②：契约与迁移 `0011` 已预留 `search_config` 字段，D12 默认值集中由 `normalizeSearchConfig` 归一化，避免新增迁移；PATCH 在事务内 `FOR UPDATE` 防止并发覆盖 |
| RRF 并列排序 | ① 仅按 `rrf` 降序、依赖 SQL 顺序；② `rrf` 相同按最佳单项名次→`order`→`id` | 选 ②：单测可确定验证并列处理，跨查询/数据库计划变化保持稳定顺序 |
| 混合模式最低相关度 | ① 对向量原始相似度过滤；② `mixed` 忽略 `similarity` | 选 ②：D12 明确规定混合模式 `similarity` 不生效，界面在混合且未重排时禁用并说明；重排后的 `rerank_score` 阈值在 M3-08 真实重排接入后生效 |
| 重排开关校验 | ① 仅前端禁用；② 后端强制校验模型类型与可用性 | 选 ②：直接 PATCH 也不能开启无模型重排；同时前端在无可用模型时禁用开关并提示去模型服务 |
| 文档启停状态展示 | ① 状态列仍显示「已索引」并另加「已停用」徽标；② 状态列直接显示「已停用」 | 选 ②：与 page_inventory「状态徽标（…已停用）」一致，避免同一单元格重复语义；启用后恢复「已索引」 |
| 引用预算裁剪 | ① 严格丢弃超预算首条（可能 0 结果）；② 保留首条超预算分段并截断后续 | 选 ②：与「确保至少有一条上下文」原则一致；搜索测试展示完整首条原文，最终引用摘要/500 字截断与 `truncated` 标记由 M3-09 上下文装配统一处理 |

## 3. 验收证据

> 本地验证环境：Node v24.24.0（CI 锁 Node 26.15.1）；真实 PostgreSQL 19 + pgvector、Redis 8.12、MinIO、Vault 2.2.2 dev、API `127.0.0.1:18082`、KB Worker、Web preview `127.0.0.1:14173`。本地只跑定向测试，不跑全量测试，全量交远程 CI。

| 证据项 | 命令/文件 | 结果 |
|---|---|---|
| 平台 RRF 与配置单测 | `node ./node_modules/vitest/vitest.mjs run packages/platform/src/kb_search.test.ts apps/api/src/kb/search_config.test.ts` | 2 文件 **14/14 通过**（平台 10：含加权 RRF 排序、权重/单列表/去重、并列 tie-break、权重范围、token budget；配置 4：schema/默认值/merge/trim/candidate limit） |
| Web 知识库组件测试 | `node ./node_modules/vitest/vitest.mjs run apps/web/src/features/knowledge/knowledge_pages.test.tsx` | 1 文件 **8/8 通过**（含弹窗编辑保存、刷新后摘要保持、文档停用/启用按钮与状态刷新） |
| 真实依赖集成测试 | `RUN_INTEGRATION=1 node --env-file=.env.test ./node_modules/vitest/vitest.mjs run apps/api/src/kb/m3_03_embedding_index.integration.test.ts` | 1 文件 **8/8 通过**（新增用例覆盖默认配置、跨用户 404、非法范围/缺失或错误模型 400、PATCH/GET/DB 持久化与审计、混合模式忽略 similarity=1 且返回 RRF score_detail、全文模式不产生查询 embedding 用量、embedding 模式 similarity 1→0 命中 / 0→命中、停用不命中 / 启用命中原文、非 indexed 409、跨用户/未知文档 404、limit=100 裁剪、重命名保留 `.md` 并出现在结果） |
| 全仓静态检查 | `pnpm run format:check`、`pnpm run lint`、`pnpm run typecheck`、`pnpm run api:types:check`、`pnpm run tokens:check`、`pnpm run check:process-references` | 全部退出码 0：format 全匹配；lint 5 包 0 warnings/0 errors；typecheck 5/5；API 类型与 OpenAPI 一致；设计令牌一致；过程引用扫描 155 个运行时源文件/脚本通过 |
| 全仓构建 | `pnpm run build` | contracts/platform/api/worker/web 全部构建通过；Web 193 modules，CSS 115.37 kB、JS 610.82 kB（仅既有的 >500 kB chunk 提示） |
| V-01 真实浏览器采集 | `node scripts/kb_search_config_visual_capture.mjs`（默认输出 `/tmp/agentstudio_visual/kb_search_config`） | **23 张 PNG** 归档；`ok=true`、`no_console_errors/no_page_errors/no_http_failures=true`；所有生产视口 `no_overflow_*=true`；真实设置摘要、真实搜索「退款」命中 1 分段耗时 1,384 ms、文档停用状态均已采集 |

### 3.1 新增集成用例覆盖清单

| 验收点 | 断言与证据 |
|---|---|
| 默认配置与越权 | 新知识库 `GET search-config` 返回 D12 默认值（mixed、0.5、重排关、limit 5000、similarity 0、问题优化关）；用户 B 访问用户 A 知识库返回 404 |
| 配置校验 | 非法权重/limit/候选数、开启重排但无模型、重排模型类型为 chat、问题优化模型类型为 embedding 等返回 400 `VALIDATION_ERROR` 且字段定位 |
| 持久化与审计 | PATCH mixed/权重 0.7/重排 40/limit 5000 后 GET 一致，数据库 `search_config->>'search_mode'='mixed'`、`using_rerank=true`、`rerank_model_id` 落盘，`audit_logs` 存在 `kb.search_config.update` |
| 加权 RRF 与混合模式 | `search-test` 查询「退款」返回命中，`score_detail` 含 `rrf/vector_rank/full_text_rank/vector/full_text`，混合模式即使 similarity=1 仍返回结果 |
| 全文模式不调用 embedding | PATCH `full_text` 后搜索命中且 `score_detail.full_text` 为数值，`usage_events(source=kb_query_embedding)` 数量不变 |
| 最低相关度 | embedding 模式 similarity=1 返回 0 条；similarity=0 返回结果且 `score_detail.vector` 为数值 |
| 文档停用/启用 | PATCH `enabled=false` 后检索不含该文档；`enabled=true` 后命中且 `content` 含「退款」；审计 `kb.document.update` ≥2 条 |
| 状态约束与越权 | pending 文档 PATCH 返回 409 `CONFLICT`；用户 B PATCH 用户 A 文档 404；未知 UUID 404 |
| 引用上限 | 多分段文档 `token_count>100`，limit=100 时结果裁剪为 1 条且保留首条；历史 `config_snapshot.limit=100` |
| 重命名 | `PATCH {name:'退款政策（新版）'}` 返回 `退款政策（新版）.md`，后续检索结果 `doc_name` 同步更新 |

### 3.2 本地服务与清理

- API（`PORT=18082 node --env-file=../../.env.test dist/main.js`）、Web preview（14173）、KB Worker（`dist/kb_worker.js`）均保持运行并服务最新构建产物。
- 视觉采集脚本创建 fresh 用户与真实供应商/模型/文档，等待真实 Worker 嵌入索引后采集；结束后通过管理员连接清理 fresh 用户；未在仓库写入任何凭据或 `.env.test` 内容。
- `capture_results.json` 记录采集检查与 indexed 文档元信息；不包含任何真实密钥。

## 4. 缺陷修复记录

1. **重排开关无模型时仍可点开**：按 component_spec「无可用 rerank 模型时禁用开关并给去模型服务入口」调整为关闭态禁用，开关描述内直接给跳转链接；已开启但原模型失效时仍允许关闭。
2. **文档停用状态重复展示**：文件表状态列原仍显示「已索引」并在副行叠加「已停用」徽标；改为状态列直接显示灰色「已停用」，启用按钮保留在操作列，移除副行徽标与无用样式。
3. **`resolveCandidateLimit` 未使用 lint 告警**：Service 接入候选上限计算后重新通过 API lint（0 warnings/0 errors）。
4. **390 视口弹窗高度**：移动端弹窗正文内部滚动、底部操作栏固定；采集确认 `no_overflow_production_search_config_modal_mode_390_light=true` 与 `query_extension_390_light=true`。
5. **视觉采集脚本过程引用**：脚本命名为语义化 `kb_search_config_visual_capture.mjs`，提交前重新运行 `check:process-references` 通过。
6. **提交标题超过 72 字符**：首次提交标题 76 字符被远程 `Convention checks` 拒绝（实现与集成测试 job 均通过）；后续提交改用 72 字符内规范标题并保持代码树不变，重新触发双 job 验证。

## 5. V-01 视觉对照与差异清单

对照基线：高保真原型 `docs/prototype/prototype_baseline.html`；原型截图由同一采集脚本通过搜索配置弹窗与三页签切换生成。生产/原型均覆盖 1440×900 与 390×844 的亮暗模式弹窗与搜索过滤/问题优化页签。

### 5.1 同状态并排截图矩阵

| 业务状态 | 生产截图（历史归档，已退出基线库） | 原型截图（现场生成，不入库） |
|---|---|---|
| 设置 tab · 搜索配置摘要 | `production_search_config_settings_{1440,390}_{light,dark}.png`（4） | 原型无设置 tab（仅生产真实状态） |
| 搜索配置弹窗 · 搜索方式页 | `production_search_config_modal_mode_{1440,390}_{light,dark}.png`（4） | `prototype_search_config_modal_mode_{1440,390}_{light,dark}.png`（4） |
| 搜索配置弹窗 · 搜索过滤页 | `production_search_config_modal_limit_{1440_light,1440_dark,390_light}.png`（3） | `prototype_search_config_modal_limit_1440_light.png`（1） |
| 搜索配置弹窗 · 问题优化页 | `production_search_config_modal_query_extension_{1440,390}_light.png`（2） | `prototype_search_config_modal_query_extension_1440_light.png`（1） |
| 搜索测试 · 配置摘要与真实结果 | `production_search_config_search_result_{1440,390}_light.png`（2） | 原型无真实检索结果（仅生产真实状态） |
| 文档停用状态 | `production_document_disabled_{1440,390}_light.png`（2） | 原型开关态无真实停用数据（仅生产真实状态） |
| 采集检查 | `capture_results.json`（`ok=true`、23 shots、无溢出、无错误） | — |

### 5.2 真实业务状态摘要（生产）

- 设置摘要：`搜索方式 混合检索 / 权重 向量 0.50 / 全文 0.50 / 结果重排 已开启 / 引用上限 5,000 tokens / 最低相关度 0.00 / 问题优化 未开启`。
- 搜索测试：`查询「退款」命中 1 个分段，耗时 1,384 ms`；结果展示真实 `score_detail`（`rrf`、`vector_rank`、`full_text_rank`、`vector`、`full_text`）。
- 文档停用：列表仅 1 篇 `refund_policy.md`，状态显示「已停用」，操作为「启用/删除」，toast「文档已停用，不再参与检索」。
- 所有生产截图 `no_overflow_*=true`，`console_errors=[]`、`page_errors=[]`、`http_failures=[]`。

### 5.3 已登记差异清单

| 编号 | 差异描述 | 原因 | 影响页面/状态 | 状态 |
|---|---|---|---|---|
| V-M3-07-01 | 生产弹窗标题为「搜索配置」+ 说明副标题，页签无图标；原型为「知识库搜索配置」，页签带图标，按钮为「关闭/完成」 | 生产沿用 M2/M3 设计体系与页面清单「打开搜索配置弹窗」口径，保存按钮明确动作结果；页签结构与原型一致（顶部横向三页签） | 弹窗 · 在线方式/过滤/问题优化 | 已登记（设计体系统一） |
| V-M3-07-02 | component_spec 文字描述「左侧 3 个页签」，高保真原型为顶部横向页签，生产按原型实现顶部页签 | V-01 视觉基线优先；顶部页签在 390 视口更适配 | 搜索配置弹窗 1440/390 | 已登记（按原型；建议后续同步修订 component_spec 文案） |
| V-M3-07-03 | 生产弹窗更宽（约 760px vs 原型约 560px），补充每个配置项说明、数值输入与失焦归一化；390 视口正文内部滚动、底部操作栏固定 | 承载真实可编辑控件与范围说明，降低误填与移动端滚动风险 | 弹窗 1440/390 亮暗 | 已登记（可用性增强） |
| V-M3-07-04 | 生产设置 tab 新增「搜索配置」摘要区块与打开弹窗按钮（位于危险区之前）；原型无设置 tab | page_inventory 要求设置 tab 提供搜索配置入口；真实配置摘要可核对当前生效值 | 详情 · 设置 | 已登记（信息架构增强） |
| V-M3-07-05 | 生产文件表用「停用/启用」按钮 + 灰色「已停用」状态徽标；原型为表格开关控件 | 生产组件与既有删除/查看分段操作列一致，状态列直接表意；仅 indexed 可操作并有说明 | 详情 · 文件 / 文档停用 | 已登记（交互等价，状态更清晰） |
| V-M3-07-06 | 生产引用上限滑块/输入步长为 100；原型滑块 step 为 300 | D12 范围为 100–20000 连续整数区间；100 步长更精细且输入仍可键入任意合法整数 | 搜索过滤页签 | 已登记（精度增强） |
| V-M3-07-07 | 生产搜索测试展示真实命中耗时、命中数、真实 `score_detail` JSON 字符串与配置摘要；原型为静态演示结果 | AC-35 与真实检索要求禁止演示数据；真实结果同时验证配置已生效 | 详情 · 搜索测试 | 已登记（真实数据替代演示） |

> 说明：差异均为按 D12、page_inventory 与真实数据要求的适配；除 V-M3-07-02 属规范文案与原型不一致外，未发现未登记的视觉偏差。留待 M5-02 全站视觉复核确认。

## 6. 逐条验收标准核对

| E03 M3-07 验收标准 | 结果 | 证据 |
|---|---|---|
| ① 语义/全文/混合三种模式可切换并持久化，刷新后保持 | 通过 | 集成用例：PATCH 配置后 GET 与 DB 一致、`audit_logs` 记录；Web 组件测试「edits search configuration through the modal and keeps it after reload」；V-01 设置摘要截图 |
| ② 混合检索按 D12 的 RRF 公式融合，单测覆盖排序与并列处理 | 通过 | `packages/platform/src/kb_search.test.ts` 加权 RRF 公式、权重、单列表、去重、并列 tie-break 与范围校验；集成 mixed 结果 `score_detail.rrf/vector_rank/full_text_rank` |
| ③ 停用文档不参与检索，启用后可命中并返回原文与分数 | 通过 | 集成用例：停用后结果不含 doc1；启用后命中且 `content` 含「退款」、分数存在；Web 组件测试停用/启用按钮与状态刷新；V-01 文档停用截图 |
| ④ 引用上限、最低相关度、重排开关按配置生效 | 通过（重排执行与重排阈值归 M3-08） | 集成：limit=100 裁剪为 1 条且保留首条；embedding similarity=1→0 条、0→命中；重排开启必须绑定可用 rerank 模型（缺失/类型错误 400），候选上限按 `resolveCandidateLimit` 计算；真实重排调用与降级 M3-08 |
| V-01 截图对照与差异清单 | 通过 | 23 张 PNG + `capture_results.json` 归档；第 5 节矩阵与 V-M3-07-01～07；溢出/控制台/页面/HTTP 检查全通过 |

## 7. 未完成、范围边界与风险

1. **M3-08 范围**：真实重排模型调用、超时/失败降级为 RRF 并写审计/日志、`rerank_score` 归一化、重排模式最低相关度阈值与重排分数展示尚未接入。本轮只完成重排开关持久化、可用 rerank 模型强制校验与候选上限生效，不宣称重排已实际运行。
2. **问题优化改写执行**：搜索配置已持久化 `query_extension`、chat 模型与提示词，并校验模型类型/可用性；真实查询改写调用、5s 超时降级、`kb_query_optimize` 用量记录归后续检索链路任务，本轮 `searchTest` 不使用改写。
3. **预算裁剪边界**：`selectByTokenBudget` 保留首个超预算分段原样返回（搜索测试展示完整原文），保证「至少一条上下文」；D12 所述首条截断到 limit 并标记 `truncated=true`、500 字 excerpt 摘要与 `citations` 装配归 M3-09 上下文装配统一实现。
4. **既有缺口不变**：`GET /v1/knowledge-bases/{id}/test-history` 仍未实现（历史已记录但未提供分页/列表接口，归后续搜索测试历史任务）；M3-04 遗留的文件夹/批量/模板与备份导入、错误说明下载 UI 仍未补齐；M3-05/M3-06 仍为 ready。
5. **AC 关闭口径**：本轮不提前关闭完整 AC-34/AC-35（重排执行/阈值与历史接口等子项待 M3-08/后续），总体验收保持 0/58，待 M3-12 及后续按逐 AC 证据统一判定。
6. **本地环境限制**：本地 Node v24.24.0 运行测试/构建（CI 锁 Node 26.15.1）；本地真实 PG19/Redis/MinIO/Vault dev 与真实嵌入 API，无 mock 检索路径；Vault dev 重启会丢失内存密钥属测试环境特性。

## 8. 下一任务

M3-07 完成后 M3 进度 5/12，下一步可领取任务：

- **M3-08 重排接入、降级与搜索测试**（依赖 M3-07，已 `done`；本轮搜索配置与候选上限已就绪，优先推荐）；
- M3-05 解析、分块、嵌入集成测试（依赖 M3-01～M3-04，均 `done`）；
- M3-06 知识库流程与越权测试（依赖 M3-01～M3-04，均 `done`）。

仍存在的外部阻塞不变：测试域名/HTTPS（P1）、gVisor/Firecracker 节点（M4 前）、生产 KMS/托管对象存储与法务/备案/渗透/供应商合同/go-no-go（M5）、真实第三方 OAuth 如需。本轮无新增外部阻塞。
