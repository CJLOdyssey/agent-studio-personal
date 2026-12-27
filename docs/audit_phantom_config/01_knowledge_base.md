# 01 · 知识库模块配置真实性核验

**结论**：3 处配置不成立（01-1 P0 问题优化整页签、01-2 P1 两个理解模型下拉、01-3 P2 问答对模式静默降级），14 个字段行已确认真实。导入、分段、检索这三条最容易被做假的链路反而全部真实，是本项目最扎实的一段。

**入口**：`/knowledge`（列表）→ `/knowledge/:id`（文件 / 检索测试 / 搜索配置）→「导入文件」「新建知识库」「知识库搜索配置」三个弹窗
**代码**：`apps/web/src/features/knowledge/*`、`apps/api/src/kb/*`、`apps/api/src/files/*`、`apps/worker/src/kb_*.ts`

**复现命令**（每条结论都可重跑）：
```bash
grep -rn "query_extension" apps packages --include=*.ts --include=*.tsx | grep -v '\.test\.'
grep -rn "agent_model_id\|vlm_model_id" apps packages --include=*.ts | grep -v '\.test\.'
grep -n "options.mode === 'qa'" -A 10 apps/worker/src/kb_chunker.ts
```

---

## 一、逐字段核验

### A. 导入文件 → 分段设置（弹窗底部三控件）

| 字段 | ① 请求体 | ② schema / 落库 | ③ 业务读取 | 判定 |
|---|---|---|---|---|
| `chunk_mode`（auto/custom/qa） | `apps/web/src/features/knowledge/upload_documents_modal.tsx:186` | `apps/api/src/kb/knowledge_bases_service.ts:1315` 取默认值，写入 `documents.chunk_mode`（`:1451-1455` 的 INSERT 列） | `apps/worker/src/kb_ingest.ts:856-865` 分流 → `apps/worker/src/kb_chunker.ts:434-446` 按 mode 分支 | 真实 |
| `chunk_size`（200–4000） | 同上 `:187-188` | schema 只声明 `z.number().int()`（`apps/api/src/kb/knowledge_bases_service.ts:91`），范围校验在 service `:1318-1327` | `apps/worker/src/kb_chunker.ts:441-446` 参与切分长度 | 真实 |
| `chunk_overlap`（0–500 且 ≤ chunk_size/2） | 同上 `:187-188` | 同 service `:1326-1333` | `apps/worker/src/kb_chunker.ts:446-449` 参与重叠 | 真实 |

补充事实（防误判）：`chunk_size`/`chunk_overlap` 只在 `mode=custom` 时可传，其它模式传了会被 400 拒绝（`apps/api/src/kb/knowledge_bases_service.ts:1335-1338`）——这是真实的强约束，不是忽略。

### B. 搜索配置弹窗（三页签，11 字段）

| 页签 | 字段 | 请求体 | 落库 | 业务读取 | 判定 |
|---|---|---|---|---|---|
| 搜索方式 | `search_mode` | 有 | `kb.search_config` | `apps/api/src/kb/kb_retrieval.ts:336/361/370` 三路分支 | 真实 |
| 搜索方式 | `embedding_weight`（0.1–0.9） | 有 | 同上 | `apps/api/src/kb/kb_retrieval.ts:396` 混合打分权重 | 真实 |
| 搜索方式 | `using_rerank` | 有 | 同上 | `apps/api/src/kb/kb_retrieval.ts:608` 决定是否重排 | 真实 |
| 搜索方式 | `rerank_model_id` | 有 | 同上 | `apps/api/src/kb/kb_retrieval.ts:447/474/741` 取重排模型并调用 | 真实 |
| 搜索方式 | `rerank_candidate_num`（10–100 步长 10） | 有 | 同上 | `apps/api/src/kb/kb_retrieval.ts:615` 截候选、`:754` 候选池上限 | 真实 |
| 搜索方式 | `rerank_weight`（0.1–1） | 有 | 同上 | `apps/api/src/kb/kb_retrieval.ts:487` 融合权重 | 真实 |
| 搜索过滤 | `limit`（100–20000 token） | 有 | 同上 | `apps/api/src/kb/kb_retrieval.ts:794` 上下文预算 | 真实 |
| 搜索过滤 | `similarity`（0–1） | 有 | 同上 | `apps/api/src/kb/kb_retrieval.ts:346/617/773` 阈值过滤 | 真实 |
| 问题优化 | `query_extension` | 有（`apps/web/src/features/knowledge/search_config_modal.tsx:215`） | 收（`apps/api/src/kb/search_config.ts:15`）→ 落库 | **零引用** | **不成立 01-1** |
| 问题优化 | `query_extension_model_id` | 有（`:216`） | 收（`apps/api/src/kb/search_config.ts:16`）+ 归属校验（`apps/api/src/kb/knowledge_bases_service.ts:1219-1231`） | **零引用** | **不成立 01-1** |
| 问题优化 | `query_extension_prompt`（≤2000，空串归 null） | 有（`:217`） | 收（`apps/api/src/kb/search_config.ts:17`）+ 归一（`:63-66`） | **零引用** | **不成立 01-1** |

### C. 新建知识库 / 详情信息卡（模型三选）

| 字段 | 请求体 | 落库 | 业务读取 | 判定 |
|---|---|---|---|---|
| `embedding_model_id`（索引模型） | `apps/web/src/features/knowledge/create_kb_modal.tsx:180` | `knowledge_bases.embedding_model_id` | 取维度与向量化：`apps/worker/src/kb_embedding.ts:137-156`；维度写入 `kb_chunks.embedding_dim`：`apps/worker/src/kb_ingest.ts:455-460`；检索按 `embedding_model_id` 过滤：`apps/api/src/kb/kb_retrieval.ts:230/278` | 真实 |
| `agent_model_id`（文本理解模型） | `apps/web/src/features/knowledge/create_kb_modal.tsx:182` | `apps/api/src/kb/knowledge_bases_service.ts:891-913` | 仅两处：删除守卫 `apps/api/src/models/provider_models.service.ts:429-444`、导出 `apps/worker/src/data_archive_ops.ts:574-582` | **不成立 01-2** |
| `vlm_model_id`（图片理解模型） | 同上 `:183` | 同 `:894-913`（额外要求 `supports_vision`） | 同上两处；`apps/worker` 全链路无 VLM 调用 | **不成立 01-2** |
| `folder_id`（文件夹） | 有 | 落库 | 列表分组/筛选 | 真实 |
| `name` / `description` | 有 | 落库 | 展示与重名约束 | 真实 |

### D. 文档列表 / 进度 / 重建（流程项，不计入字段数）

| 项 | 结论 |
|---|---|
| 文档 `enabled` 开关 | 真实：检索 SQL 带 `AND c.enabled AND d.enabled`（`apps/api/src/kb/kb_retrieval.ts:195/231/279/306`） |
| 重命名 / 删除文档 | 真实（PATCH / DELETE → service 对应分支） |
| 解析进度条 | 真实：`apps/worker/src/kb_ingest.ts` 写 5→20→30→40→（40–85 按批）→90→100 到 `documents.progress`；前端轮询（`apps/web/src/features/knowledge/upload_documents_modal.tsx:120-165`），完成判 `status === 'indexed'`，失败判 `failed` + `error_message` |
| 10 分钟超时 | 真实：前端 deadline 到期转失败并提示"检查 Worker 运行状态"，不假报成功 |
| 重建索引 `reindex_from_model_id` | 真实：`apps/worker/src/kb_reindex.ts:419` 结束清空、`:448` 写迁移记录 |

### E. 文件白名单

前端 `KB_ACCEPTED_EXTENSIONS`（`apps/web/src/features/knowledge/knowledge_utils.ts:10-21`）与后端 `KB_DOCUMENT_EXTENSIONS`（`apps/api/src/kb/kb_validation.ts:7-18`）逐项相同（txt/md/markdown/docx/csv/xlsx/pdf/html/htm/pptx）；`accept` 由同一常量拼接（`apps/web/src/features/knowledge/knowledge_utils.ts:23`），大小上限同为 500 MiB（`:24` 与 `apps/api/src/kb/kb_validation.ts:4`）；分段范围三处一致。**差集为空**（与 05/06 两处差集不同，这里没有缺口）。

---

## 二、不成立项（每条给出唯一结局与验收）

### 01-1 · 「问题优化」整页签无效（P0 · 类型②）

- **现象**：开关、模型、提示词都能保存且能回读，检索结果与用量都不变。
- **证据链**：`apps/web/src/features/knowledge/search_config_modal.tsx:199-218`（请求体完整）→ `apps/api/src/kb/search_config.ts:15-17`（schema 收）→ `apps/api/src/kb/search_config.ts:58-66`（合并归一后落库）→ 全仓库读取点只有三类：默认值常量（`apps/api/src/kb/search_config.ts:46-48`）、导出兜底（`apps/worker/src/data_archive_ops.ts:114-116`）、保存时归属校验（`apps/api/src/kb/knowledge_bases_service.ts:1219-1231`）。`apps/api/src/kb/kb_retrieval.ts` 与 `apps/api/src/chat` 零命中。
- **三问判定**：请求体有 ✓ / schema 收 ✓ / 落库 ✓ / 业务读取 ✗ → ②。
- **连带**：用量来源 `kb_query_optimize` 已注册（`apps/api/src/settings/settings_validation.ts:35`，前端标签 `apps/web/src/features/usage/usage_page.tsx:49`），该来源永远为 0，用量页长期有一个空档。
- **影响面**：用户会以为"检索前会自动改写问题"，实际每次检索都用原话，长尾提问的召回没有任何改善。
- **处置（后端接线，批次 1；前端不动）**：检索前用所选模型 + 提示词改写 query 并计入 `kb_query_optimize` 用量；改写结果同时进向量与全文两路；失败回落原 query 并在检索测试面板显示"已回落"。界面上的「问题优化」页签与三个字段保持原样，只把后端补成真读。
- **验收**：检索测试面板出现改写后文本，用量页该来源出现非零记录；`grep -rn query_extension apps/api/src/kb` 至少有一处业务读取（不再是零命中）。
- **守卫**：`apps/api/src/kb/search_config.ts` 每个键必须在 `SEARCH_CONFIG_CONSUMERS` 表中登记，测试断言"键集合 === 消费表键集合"。

### 01-2 · 「文本理解模型 / 图片理解模型」无消费方（P1 · 类型②）

- **现象**：界面承诺"增强索引和 QA 生成""自动标注文档里的图片并生成文本描述"，实际 PDF 扫描件与图片内文字根本不进索引。
- **证据链**：文案 `apps/web/src/features/knowledge/create_kb_modal.tsx:50-52` → 校验 + 落库 `apps/api/src/kb/knowledge_bases_service.ts:891-913` → worker 解析/分块/嵌入全链路（`apps/worker/src/kb_parse_child.ts`、`apps/worker/src/kb_parser.ts`、`apps/worker/src/kb_ingest.ts`、`apps/worker/src/kb_embedding.ts`）无 `vlm`/`vision`/`agent_model_id` 命中 → 检索 `apps/api/src/kb/kb_retrieval.ts` 无 `agent_model_id` → 唯一读点是删除守卫与导出。
- **三问判定**：请求体有 ✓ / schema 收 ✓ / 落库 ✓ / 业务读取 ✗ → ②。
- **影响面**：本模块最容易造成信任损失的一处——用户以为"扫描件能读、图片能检索"，索引里实际只有解析器抽到的文本层。
- **处置（后端接线，批次 3，需排期；前端不动）**：worker 解析链路接上这两个模型——`kb_parser.ts` → `kb_ingest.ts` 之间对 PDF 页图/图片文件调用 `vlm_model_id` 生成文字描述再入索引；`agent_model_id` 用于「增强索引和 QA 生成」的文本理解步骤。两个下拉与文案保持原样。
- **验收**：上传一份扫描件或图片后索引里出现 VLM 生成的描述文本、检索可命中；重跑本章 grep，`agent_model_id`/`vlm_model_id` 在 `apps/worker` 有真实命中。
- **守卫**：`KB_MODEL_FIELDS_CONSUMERS` 测试——`knowledge_bases` 里每个"语义模型"字段必须有非守卫/非导出的读取点。

### 01-3 · 「问答对提取」在非 CSV 上静默降级（P2 · 类型⑤）

- **现象**：选 qa 上传 `.docx`/`.pdf`，索引照样成功，切分实际按自动分段执行，界面无任何提示；同一条 CSV 走"导入"路径却会明确报错——两条路径严格度不一致。
- **证据链**：`apps/worker/src/kb_chunker.ts:434-446`（`mode === 'qa'` → `chunkQaRows`；返回空即落回通用 token 切分）→ `chunkQaRows`（`:404-415`）在无 question/answer 表头时按 **第 0/1 列位置**解析，散文行第 1 列通常为空、被 `qaRowsToDrafts`（`:357-370`）过滤 → 全空 → 回落；含逗号的长句则可能被误切成"问题/答案"垃圾块。对比严格版：`chunkCsvQaRows`（`:421-432`）空结果在 CSV 导入路径抛 `CSV_TEMPLATE_INVALID`（`apps/worker/src/kb_ingest.ts:866-870`）。
- **三问判定**：请求体有 ✓ / schema 收 ✓ / 落库 ✓ / 业务读取部分实现且不告知 → ⑤。
- **影响面**：用户以为"按问答对切"，实际得到的是字符切分；检索命中质量与预期不一致，且没有任何线索可查。
- **处置（只改后端，前端不动；二选一，需拍板）**：
  1. **真抽问答对**：后端用模型从任意文本里抽 Q/A 再切块（可复用 01-2 接上的模型）；
  2. **写降级标记**：保持回落，但后端在文档记录里写入可查的降级标记（如 `chunk_mode_effective='auto'`），检索测试面板已有的展示位显示出来。
  前端「问答对模式」选项与文件选择器保持原样，不改 `accept`、不改提示。
- **验收**：非 CSV 选 qa 不再静默——选①则索引里出现抽出的问答对；选②则文档上有可查的降级标记；`apps/worker/src/kb_chunker.test.ts` 新增负向用例"qa + 散文文本不得返回按位置切的垃圾块"。
- **守卫**：`apps/worker/src/kb_chunker.test.ts` 的 `QA_DOWNGRADE` 探针 + `apps/api/src/kb` 契约用例"qa 仅 csv"。

---

## 三、本模块守卫建议（实施任务书）

1. **字段消费表**：`SEARCH_CONFIG_CONSUMERS`（键 → 消费文件:行）与 `KB_MODEL_FIELDS_CONSUMERS`，测试断言"schema 键集合 ⊆ 消费表"，新增键不登记即红；01-1/01-2 接线后把消费点补进表里（表项不再为空）。
2. **白名单单源**：10 项扩展名收敛到 `@agentstudio/contracts`，前后端同 import；测试断言 `frontendSet === backendSet`（当前相等，作为回归基线）。
3. **qa 严格化**：契约用例 + 负向探针（见 01-3 守卫）。

## 四、闭环自检

- 计数：字段行 19 行 ＝ 真实 14 + 不成立 5 行（01-1 三行、01-2 两行）；另 01-3 是 `chunk_mode` 上的语义降级，按"处"计不另占行，故不成立 3 处。第一章表格逐行可数。
- 结构：三处均含 现象 / 证据链 / 三问判定 / 影响 / 处置 / 验收 / 批次 / 守卫，无缺项。
- 归属：01-1 → 批次 1（后端接线）；01-2 → 批次 3（需排期）；01-3 → 批次 3（二选一待拍板）。三者都只改后端，前端不动。
- 白名单差集为空，依据在 E 节；进度/超时/重建属流程项，单列不混入字段计数。
