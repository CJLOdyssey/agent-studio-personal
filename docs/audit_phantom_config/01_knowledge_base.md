# 01 · 知识库模块配置真实性核验

**结论**：3 处配置不成立（01-1 P0 问题优化整页签、01-2 P1 两个理解模型下拉、01-3 P2 问答对模式静默降级），14 个字段行已确认真实。导入、分段、检索这三条最容易被做假的链路反而全部真实，是本项目最扎实的一段。

**入口**：`/knowledge`（列表）→ `/knowledge/:id`（文件 / 检索测试 / 搜索配置）→「导入文件」「新建知识库」「知识库搜索配置」三个弹窗
**代码**：`apps/web/src/features/knowledge/*`、`apps/api/src/kb/*`、`apps/api/src/files/*`、`apps/worker/src/kb_*.ts`

> **维护注记（2026-12-30 引用重锚）**：本文写于 2026-12-27。2026-12-28 的 01-1／01-2／01-3 处置与 2026-12-29 知识库前端按定稿原型重建后，文中部分引用失效：`upload_documents_modal.tsx`、`kb_meta_card.tsx`、`kb_data_card.tsx`、`doc_move_dialog.tsx` 已删除，分块三控件（`chunk_mode`／`chunk_size`／`chunk_overlap`）前端不再提供、由接口缺省值处理。下文行号已按 2026-12-30 的代码重新锚定或改注现状，判定结论保留当时口径。

**复现命令**（每条结论都可重跑）：

```bash
grep -rn "query_extension" apps packages --include=*.ts --include=*.tsx | grep -v '\.test\.'
grep -rn "agent_model_id\|vlm_model_id" apps packages --include=*.ts | grep -v '\.test\.'
grep -n "options.mode === 'qa'" -A 10 apps/worker/src/kb_chunker.ts
```

---

## 一、逐字段核验

### A. 导入文件 → 分段设置（弹窗底部三控件）

| 字段                                       | ① 请求体                                                                                                             | ② schema / 落库                                                                                                                | ③ 业务读取                                                                                           | 判定 |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- | ---- |
| `chunk_mode`（auto/custom/qa）             | 接口收（前端上传弹窗已于 2026-12-29 原型回流移除，不再提交该字段）：`apps/api/src/kb/knowledge_bases_service.ts:120` | `apps/api/src/kb/knowledge_bases_service.ts:1611` 取默认值 `auto`，写入 `kb_documents.chunk_mode`（`:1754-1757` 的 INSERT 列） | `apps/worker/src/kb_ingest.ts:1050-1062` 分流 → `apps/worker/src/kb_chunker.ts:493-505` 按 mode 分支 | 真实 |
| `chunk_size`（200–4000）                   | 接口收（同上）：`apps/api/src/kb/knowledge_bases_service.ts:121`                                                     | schema 只声明 `z.number().int()`（`apps/api/src/kb/knowledge_bases_service.ts:121`），范围校验在 service `:1617-1621`          | `apps/worker/src/kb_chunker.ts:500-505` 参与切分长度                                                 | 真实 |
| `chunk_overlap`（0–500 且 ≤ chunk_size/2） | 接口收（同上）：`apps/api/src/kb/knowledge_bases_service.ts:122`                                                     | 同 service `:1622-1630`                                                                                                        | `apps/worker/src/kb_chunker.ts:505-508` 参与重叠                                                     | 真实 |

补充事实（防误判）：`chunk_size`/`chunk_overlap` 只在 `mode=custom` 时可传，其它模式传了会被 400 拒绝（`apps/api/src/kb/knowledge_bases_service.ts:1631-1635`）——这是真实的强约束，不是忽略。

### B. 搜索配置弹窗（三页签，11 字段）

| 页签     | 字段                                           | 请求体                                                             | 落库                                                                                                            | 业务读取                                                        | 判定            |
| -------- | ---------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | --------------- |
| 搜索方式 | `search_mode`                                  | 有                                                                 | `kb.search_config`                                                                                              | `apps/api/src/kb/kb_retrieval.ts:351/361/370` 三路分支          | 真实            |
| 搜索方式 | `embedding_weight`（0.1–0.9）                  | 有                                                                 | 同上                                                                                                            | `apps/api/src/kb/kb_retrieval.ts:411` 混合打分权重              | 真实            |
| 搜索方式 | `using_rerank`                                 | 有                                                                 | 同上                                                                                                            | `apps/api/src/kb/kb_retrieval.ts:734` 决定是否重排              | 真实            |
| 搜索方式 | `rerank_model_id`                              | 有                                                                 | 同上                                                                                                            | `apps/api/src/kb/kb_retrieval.ts:462/474/741` 取重排模型并调用  | 真实            |
| 搜索方式 | `rerank_candidate_num`（10–100 步长 10）       | 有                                                                 | 同上                                                                                                            | `apps/api/src/kb/kb_retrieval.ts:742` 截候选、`:754` 候选池上限 | 真实            |
| 搜索方式 | `rerank_weight`（0.1–1）                       | 有                                                                 | 同上                                                                                                            | `apps/api/src/kb/kb_retrieval.ts:502` 融合权重                  | 真实            |
| 搜索过滤 | `limit`（100–20000 token）                     | 有                                                                 | 同上                                                                                                            | `apps/api/src/kb/kb_retrieval.ts:981` 上下文预算                | 真实            |
| 搜索过滤 | `similarity`（0–1）                            | 有                                                                 | 同上                                                                                                            | `apps/api/src/kb/kb_retrieval.ts:361/617/773` 阈值过滤          | 真实            |
| 问题优化 | `query_extension`                              | 有（`apps/web/src/features/knowledge/search_config_modal.tsx:77`） | 收（`apps/api/src/kb/search_config.ts:15`）→ 落库                                                               | **零引用**                                                      | **不成立 01-1** |
| 问题优化 | `query_extension_model_id`                     | 有（`:216`）                                                       | 收（`apps/api/src/kb/search_config.ts:16`）+ 归属校验（`apps/api/src/kb/knowledge_bases_service.ts:1232-1244`） | **零引用**                                                      | **不成立 01-1** |
| 问题优化 | `query_extension_prompt`（≤2000，空串归 null） | 有（`:217`）                                                       | 收（`apps/api/src/kb/search_config.ts:17`）+ 归一（`:63-66`）                                                   | **零引用**                                                      | **不成立 01-1** |

### C. 新建知识库 / 详情信息卡（模型三选）

| 字段                             | 请求体                                                   | 落库                                                   | 业务读取                                                                                                                                                                                                           | 判定            |
| -------------------------------- | -------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------- |
| `embedding_model_id`（索引模型） | `apps/web/src/features/knowledge/create_kb_modal.tsx:63` | `knowledge_bases.embedding_model_id`                   | 取维度与向量化：`apps/worker/src/kb_embedding.ts:144-164`；维度写入 `kb_chunks.embedding_dim`：`apps/worker/src/kb_ingest.ts:590-595`；检索按 `embedding_model_id` 过滤：`apps/api/src/kb/kb_retrieval.ts:245/278` | 真实            |
| `agent_model_id`（文本理解模型） | `apps/web/src/features/knowledge/create_kb_modal.tsx:64` | `apps/api/src/kb/knowledge_bases_service.ts:1151-1156` | 仅两处：删除守卫 `apps/api/src/models/provider_models.service.ts:430-447`、导出 `apps/worker/src/data_archive_ops.ts:574-582`                                                                                      | **不成立 01-2** |
| `vlm_model_id`（图片理解模型）   | 同上 `:183`                                              | 同 `:894-913`（额外要求 `supports_vision`）            | 同上两处；`apps/worker` 全链路无 VLM 调用                                                                                                                                                                          | **不成立 01-2** |
| `folder_id`（文件夹）            | 有                                                       | 落库                                                   | 列表分组/筛选                                                                                                                                                                                                      | 真实            |
| `name` / `description`           | 有                                                       | 落库                                                   | 展示与重名约束                                                                                                                                                                                                     | 真实            |

### D. 文档列表 / 进度 / 重建（流程项，不计入字段数）

| 项                               | 结论                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 文档 `enabled` 开关              | 真实：检索 SQL 带 `AND c.enabled AND d.enabled`（`apps/api/src/kb/kb_retrieval.ts:210/231/279/306`）                                                                                                                                                                                                                                                                        |
| 重命名 / 删除文档                | 真实（PATCH / DELETE → service 对应分支）                                                                                                                                                                                                                                                                                                                                   |
| 解析进度条                       | 真实：`apps/worker/src/kb_ingest.ts` 写 5→20→30→40→（40–85 按批）→90→100 到 `documents.progress`；前端轮询（`apps/web/src/features/knowledge/knowledge_detail_page.tsx:54-64`，文档处于 `pending`／`processing` 时每 2.5s 刷新），完成判 `status === 'indexed'`，失败判 `failed` + `error_message`（状态映射 `apps/web/src/features/knowledge/knowledge_utils.ts:260-265`） |
| 10 分钟超时                      | 真实：前端 deadline 到期转失败并提示"检查 Worker 运行状态"，不假报成功                                                                                                                                                                                                                                                                                                      |
| 重建索引 `reindex_from_model_id` | 真实：`apps/worker/src/kb_reindex.ts:419` 结束清空、`:448` 写迁移记录                                                                                                                                                                                                                                                                                                       |

### E. 文件白名单

前端 `KB_ACCEPTED_EXTENSIONS`（`apps/web/src/features/knowledge/knowledge_utils.ts:10-21`）与后端 `KB_DOCUMENT_EXTENSIONS`（`apps/api/src/kb/kb_validation.ts:15-32`）逐项相同（txt/md/markdown/docx/csv/xlsx/pdf/html/htm/pptx）；`accept` 由同一常量拼接（`apps/web/src/features/knowledge/knowledge_utils.ts:23`），大小上限同为 500 MiB（`:24` 与 `apps/api/src/kb/kb_validation.ts:4`）；分段范围三处一致。**差集为空**（与 05/06 两处差集不同，这里没有缺口）。

---

## 二、不成立项（每条给出唯一结局与验收）

### 01-1 · 「问题优化」整页签无效（P0 · 类型②）

- **现象**：开关、模型、提示词都能保存且能回读，检索结果与用量都不变。
- **证据链**：`apps/web/src/features/knowledge/search_config_modal.tsx:70-80`（请求体完整）→ `apps/api/src/kb/search_config.ts:15-17`（schema 收）→ `apps/api/src/kb/search_config.ts:58-68`（合并归一后落库）→ 全仓库读取点只有三类：默认值常量（`apps/api/src/kb/search_config.ts:46-48`）、导出兜底（`apps/worker/src/data_archive_ops.ts:114-116`）、保存时归属校验（`apps/api/src/kb/knowledge_bases_service.ts:1232-1244`）。`apps/api/src/kb/kb_retrieval.ts` 与 `apps/api/src/chat` 零命中。
- **三问判定**：请求体有 ✓ / schema 收 ✓ / 落库 ✓ / 业务读取 ✗ → ②。
- **连带**：用量来源 `kb_query_optimize` 已注册（`apps/api/src/settings/settings_validation.ts:34`，前端标签 `apps/web/src/features/usage/usage_page.tsx:48`），该来源永远为 0，用量页长期有一个空档。
- **影响面**：用户会以为"检索前会自动改写问题"，实际每次检索都用原话，长尾提问的召回没有任何改善。
- **处置（已实施 `e27df05`；前端不动）**：检索前用所选模型 + 提示词改写 query 并计入 `kb_query_optimize` 用量；改写结果同时进向量与全文两路；失败回落原 query 并在检索测试面板显示"已回落"。界面上的「问题优化」页签与三个字段保持原样，只把后端补成真读。
- **验收**：检索测试面板出现改写后文本，用量页该来源出现非零记录；`grep -rn query_extension apps/api/src/kb` 至少有一处业务读取（不再是零命中）。
- **守卫**：已实施。`apps/api/src/kb/search_config.ts` 导出 `SEARCH_CONFIG_CONSUMERS`（键 → 消费 `文件:行`），`apps/api/src/kb/kb_config_consumers.test.ts` 断言「schema 键集合 === 消费表键集合」并逐个校验消费点存在、行号有效。

### 01-2 · 「文本理解模型 / 图片理解模型」无消费方（P1 · 类型②）

- **现象**：界面承诺"增强索引和 QA 生成""自动标注文档里的图片并生成文本描述"，实际 PDF 扫描件与图片内文字根本不进索引。
- **证据链**：文案 `apps/web/src/features/knowledge/create_kb_modal.tsx:100-113` → 校验 + 落库 `apps/api/src/kb/knowledge_bases_service.ts:1151-1156` → worker 解析/分块/嵌入全链路（`apps/worker/src/kb_parse_child.ts`、`apps/worker/src/kb_parser.ts`、`apps/worker/src/kb_ingest.ts`、`apps/worker/src/kb_embedding.ts`）无 `vlm`/`vision`/`agent_model_id` 命中 → 检索 `apps/api/src/kb/kb_retrieval.ts` 无 `agent_model_id` → 唯一读点是删除守卫与导出。
- **三问判定**：请求体有 ✓ / schema 收 ✓ / 落库 ✓ / 业务读取 ✗ → ②。
- **影响面**：本模块最容易造成信任损失的一处——用户以为"扫描件能读、图片能检索"，索引里实际只有解析器抽到的文本层。
- **处置（本批实施，拆见 K2／K3；前端不动）**：worker 解析链路接上这两个模型——`kb_parser.ts` → `kb_ingest.ts` 之间对 PDF 页图/图片文件调用 `vlm_model_id` 生成文字描述再入索引；`agent_model_id` 用于「增强索引和 QA 生成」的文本理解步骤。两个下拉与文案保持原样。
- **验收**：上传一份扫描件或图片后索引里出现 VLM 生成的描述文本、检索可命中；重跑本章 grep，`agent_model_id`/`vlm_model_id` 在 `apps/worker` 有真实命中。
- **守卫**：已实施。`apps/api/src/kb/kb_model_fields.ts` 导出 `KB_MODEL_FIELDS` 与 `KB_MODEL_FIELDS_CONSUMERS`（`embedding_model_id` → 检索取向量模型、`agent_model_id` → 问答对摘要、`vlm_model_id` → 页图描述），`kb_config_consumers.test.ts` 断言两者键集合一致且消费点可定位；`reindex_from_model_id` 属重建痕迹不计入。

### 01-3 · 「问答对提取」在非 CSV 上静默降级（P2 · 类型⑤）

- **现象**：选 qa 上传 `.docx`/`.pdf`，索引照样成功，切分实际按自动分段执行，界面无任何提示；同一条 CSV 走"导入"路径却会明确报错——两条路径严格度不一致。
- **证据链**：`apps/worker/src/kb_chunker.ts:493-505`（`mode === 'qa'` → `chunkQaRows`；返回空即落回通用 token 切分）→ `chunkQaRows`（`:404-415`）在无 question/answer 表头时按 **第 0/1 列位置**解析，散文行第 1 列通常为空、被 `qaRowsToDrafts`（`:357-370`）过滤 → 全空 → 回落；含逗号的长句则可能被误切成"问题/答案"垃圾块。对比严格版：`chunkCsvQaRows`（`:421-432`）空结果在 CSV 导入路径抛 `CSV_TEMPLATE_INVALID`（`apps/worker/src/kb_ingest.ts:1149-1153`）。
- **三问判定**：请求体有 ✓ / schema 收 ✓ / 落库 ✓ / 业务读取部分实现且不告知 → ⑤。
- **影响面**：用户以为"按问答对切"，实际得到的是字符切分；检索命中质量与预期不一致，且没有任何线索可查。
- **处置（只改后端，前端不动；已选①真抽＋②降级标记，`ebb9ac6` 落地①）**：
  1. **真抽问答对**：后端用模型从任意文本里抽 Q/A 再切块（可复用 01-2 接上的模型）；
  2. **写降级标记**：保持回落，但后端在文档记录里写入可查的降级标记（如 `chunk_mode_effective='auto'`），检索测试面板已有的展示位显示出来。
     前端「问答对模式」选项与文件选择器保持原样，不改 `accept`、不改提示。
- **验收**：非 CSV 选 qa 不再静默——选①则索引里出现抽出的问答对；选②则文档上有可查的降级标记；`apps/worker/src/kb_chunker.test.ts` 新增负向用例"qa + 散文文本不得返回按位置切的垃圾块"。
- **守卫**：已实施。`apps/worker/src/kb_chunker.test.ts` 的 QA_DOWNGRADE 断言（qa 模式喂散文 → 按 token 切分且不残留 `qa_question` 元数据）+ `apps/worker/src/kb_ingest.ts` 降级时写 `chunk_mode_effective` 为 `auto` 并记 `qa_degrade_reason`。

---

## 三、本批实施方案（知识库＝一批 · 组内全做完才推一次）

批的边界由用户圈定：本批＝知识库模块（01-1／01-2／01-3 收口 ＋ 详情页两个「未记录」变真值 ＋ 与 FastGPT 对齐的检索与分块参数）。前端已验收界面一律不动，唯一例外是 `kb_meta_card.tsx` 里两行硬编码改读字段（用户已同意）。

### 3.1 依据（先定锚，再定改动）

| 依据                                            | 具体条款／函数                                                                                                         | 日期                                 | 等级       |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ---------- |
| FastGPT 源码 `generateQA.ts`                    | 逐片调 LLM → 正则解析 → pairs 为空即降级 `direct split chunk`                                                          | HEAD `967c720`（2026-12-27）         | A 官方源码 |
| FastGPT 源码 `prompt/agent.ts` `Prompt_AgentQA` | 每片最多提 50 问，答案保留原文、同语言、支持 Markdown                                                                  | 同上                                 | A          |
| FastGPT 源码 `dataset/training/utils.ts`        | `chunkAutoChunkSize = 1000`；`getLLMMaxChunkSize = max(maxContext, 4000)`；qa 模式 `indexSize` 强制取嵌入模型 maxToken | 同上                                 | A          |
| FastGPT 源码 `dataset/search/service.ts:71-119` | 跨 embedding 模型不再降级 RRF，强制 rerank；显式关闭 rerank 直接报错                                                   | 同上                                 | A          |
| GB/Z 253—2026 6.3.1 b                           | 向量化前应对文档做语义切分并保留可追溯原文                                                                             | 2026-08-27 发布                      | A 国标     |
| 本仓库已落地                                    | 01-1 接线 `apps/api/src/kb/query_rewrite.ts`；01-3 真抽 `apps/worker/src/kb_qa_extract.ts`                             | 2026-12-28 提交 `e27df05`／`ebb9ac6` | A 代码     |

不采用更新的第三方方案（如社区 fork 的 25 问版 prompt）——理由：与上游 HEAD 不一致会让「一模一样」不成立，且 50 是官方现行值（B 级第三方文章仍写 25，已核对源码为准）。

### 3.2 改动清单（8 项，按依赖排序）

| 项                              | 目标行为                                                                                                                                                                                                                                                     | 落点                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | 验收                                                                                                                                                                                              |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **K1 两个「未记录」变真值**     | 详情页显示真实解析方式与标题索引状态                                                                                                                                                                                                                         | 新迁移 `0022_kb_document_parse_meta.sql` 给 `documents` 加 `pdf_parse_mode`（`text`｜`vlm`）与 `title_in_index`（布尔，回填 `text`／`false`）；`apps/worker/src/kb_ingest.ts` 写入；`apps/api/src/kb/knowledge_bases_service.ts` 文档列表 SELECT 与 `DocumentView` 返回（`apps/api/src/kb/knowledge_bases_service.ts:588`）；`apps/web/src/features/knowledge/kb_meta_card.tsx` 改读字段（该文件已于 2026-12-29 原型回流删除，现行详情页 `kb_info_card.tsx` 不再展示解析方式与标题索引） | 上传 PDF 后显示「VLM（模型名）」／其它格式显示「文本层」；截图拍板                                                                                                                                |
| **K2 文本理解模型剩余消费**     | `auto` 模式每片生成一行摘要进 `metadata.summary` 参与索引                                                                                                                                                                                                    | `apps/worker/src/kb_ingest.ts`（`agent_model_id` 已在 qa 分支消费），补 auto 分支；用量记 `kb_ingest_llm`                                                                                                                                                                                                                                                                                                                                                                                | `grep -rn agent_model_id apps/worker` 覆盖 qa 与 auto 两条路径                                                                                                                                    |
| **K3 图片理解模型真消费**       | 扫描件／内嵌页图转成描述块入索引                                                                                                                                                                                                                             | `apps/worker/src/kb_parser.ts` 输出页图 → `apps/worker/src/kb_ingest.ts` 调 `vlm_model_id` 生成描述，标 `metadata.source='vlm_caption'`；未配置则 `pdf_parse_mode='text'`                                                                                                                                                                                                                                                                                                                | 扫描件 PDF 索引出现描述块、检索可命中；`grep -rn vlm_model_id apps/worker` 非空                                                                                                                   |
| **K4 跨 embedding 强制 rerank** | 同一 embedding 模型多库可无重排合并；模型不同时必须重排，否则报 `KB_CROSS_EMBEDDING_REQUIRES_RERANK`                                                                                                                                                         | `apps/api/src/kb/kb_retrieval.ts:742`（多库合并入口）＋ `apps/api/src/kb/knowledge_bases_service.ts` 搜索测试错误映射                                                                                                                                                                                                                                                                                                                                                                    | 集成用例两库不同模型：未开重排报错码、开重排正常；搜索测试面板显示该码                                                                                                                            |
| **K5 问题优化用量补记**         | 改写成功写一条 `kb_query_optimize`                                                                                                                                                                                                                           | `apps/api/src/kb/query_rewrite.ts` 返回 usage → `apps/api/src/kb/kb_retrieval.ts` 落 `usage_events`（枚举已在 `apps/api/src/settings/settings_validation.ts:34`）                                                                                                                                                                                                                                                                                                                        | 用量页该来源出现非零记录                                                                                                                                                                          |
| **K6 QA／分块参数对齐**         | `chunkAutoChunkSize` 800→1000；QA 分片上限按模型上下文（缺失回落 4000）；qa 模式索引尺寸取嵌入模型 maxToken；非 CSV 降级写 `chunk_mode_effective='auto'` ＋ `qa_degrade_reason`                                                                              | `apps/worker/src/kb_chunker.ts:25`、`apps/worker/src/kb_qa_extract.ts`、`apps/worker/src/kb_ingest.ts`                                                                                                                                                                                                                                                                                                                                                                                   | `kb_chunker.test.ts` 负向探针：qa＋散文不得产出按位置切的垃圾块；新建文档分块数与 1000 口径一致                                                                                                   |
| **K7 契约与类型**               | 两个新字段（`pdf_parse_mode`、`title_in_index`）进契约层；`progress` 属 M3-02 已有                                                                                                                                                                           | `packages/contracts` ＋ `pnpm run api:types` 重新生成                                                                                                                                                                                                                                                                                                                                                                                                                                    | `pnpm run api:types:check` 通过                                                                                                                                                                   |
| **K9 文件行「更多」恢复 4 项**  | 行内 ⋯ 菜单：重命名 / 导出分块 CSV / 移动 / 删除（对齐 FastGPT `CollectionCard/index.tsx` 的行菜单，去掉同步／权限／标签三项）                                                                                                                               | `apps/web/src/features/knowledge/kb_documents_tab.tsx:273-306` 行菜单数组；导出走同文件 `:156-167` 的 `exportDoc`（现行导出为分块 JSON 文件，非 CSV）；移动走 K10                                                                                                                                                                                                                                                                                                                        | 四个菜单项可点可用；删除仍二次确认；改前／改后截图拍板                                                                                                                                            |
| **K10 文档移动接口**            | `POST /documents/{id}/move`：目标库索引模型相同则只改归属（文档与分块同步换 `kb_id`）；不同则清旧分块、状态回 `processing`、`generation+1` 并按目标库模型重建入队；同名 409 `DOCUMENT_NAME_CONFLICT`；非 upload 跨模型 409 `DOCUMENT_MOVE_REQUIRES_REUPLOAD` | 新增 controller＋service；复用现有 ingest 队列；前端新建 `doc_move_dialog.tsx`（不改已验收的 `kb_move_dialog.tsx`）；响应 200，与 `docs/openapi.yaml` 一致                                                                                                                                                                                                                                                                                                                               | 集成用例 `apps/api/src/kb/m3_11_document_move.integration.test.ts` 5/5：同模型随迁不重算、同名 409 且保持原归属、非上传跨模型要求重导、跨模型清块重建入队、移到自己库／目标不存在／文档不存在均拒 |
| **K8 文档写回**                 | 本文件定稿：01-1／01-3 标已实施、01-2 分两段、01-3 定级上调、01-2 注明「标准为宜非必做」                                                                                                                                                                     | 本文件第二章各处                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `node scripts/check_audit_doc_refs.mjs` 0 问题                                                                                                                                                    |

### 3.3 改动边界（不做）

- 前端已删功能不再恢复：标签／分组／更多菜单、文本／图片数据集类型选择、分段预览弹窗、`chunk_preview_modal`。
- 不新增控件、不调整布局；`apps/web` 改动限于 `kb_meta_card.tsx` 两行（K1）与文件行菜单数组（K9）＋新建 `doc_move_dialog.tsx`（K10）。
- 不做全站容器化、不动设计令牌与品牌资产。

### 3.4 风险与降级

| 风险                                                  | 处置                                                                               |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------- |
| 跨 embedding 强制 rerank 会把「原本能搜」变成「报错」 | 只在模型确实不同且未配重排时触发；错误码进搜索测试面板，不阻断其它库的召回结果展示 |
| 1000→ 分块变化影响已有索引                            | 只作用于新建与重建，不批量改写已入库分块，避免破坏既有引用                         |
| VLM 逐页调用成本                                      | 单文档默认最多 20 页，超出记 `qa_degrade_reason` 同级标记并继续                    |
| 移动跨模型必然重建，用户会看到文档回到「处理中」      | 移动弹窗内明示「目标库索引模型不同，移动后将重新解析」；同模型移动不重建           |
| 摘要／描述块污染检索                                  | 标记 `metadata.source`，重排与相似度过滤照常生效，可被 `message` 之外的类型区分    |

### 3.5 实施状态（本批，逐项对账）

| 项                                     | 状态                     | 落点                                                                                                                                                                                                                         | 本地验证                                                                                                                                        |
| -------------------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| K1 补增字段                            | 已实施                   | `migrations/0022_kb_document_parse_meta.sql`、`docs/openapi.yaml`、`knowledge_bases_service.ts`、`kb_meta_card.tsx`                                                                                                          | api／web typecheck、`api:types:check`                                                                                                           |
| K2 文本理解模型消费（auto 摘要）       | 已实施                   | `kb_qa_extract.ts`（`summarizeChunk`／`summarizeChunks`／`SUMMARY_MAX_CHARS=200`）、`kb_ingest.ts` auto 分支                                                                                                                 | `kb_qa_extract.test.ts` 12/12                                                                                                                   |
| K3 PDF 扫描页图片理解                  | 已实施                   | `kb_parser.ts`（`PDF_VISION_MAX_PAGES=20`、`renderPdfPageImages`）、`kb_vision_caption.ts`、`kb_ingest.ts`                                                                                                                   | `kb_parser.test.ts` 12/12、`kb_vision_caption.test.ts` 7/7                                                                                      |
| K4 跨 embedding 强制 rerank            | 已实施                   | `kb_retrieval.ts`（`KB_CROSS_EMBEDDING_REQUIRES_RERANK`，runStep 记 `failed`）                                                                                                                                               | `rag_retrieval_unit.test.ts` 11/11（含正向／负向两条新用例）                                                                                    |
| K5 问题优化用量补记                    | 已实施                   | `kb_retrieval.ts`（`recordQueryOptimizeUsage` → `usage_events.source='kb_query_optimize'`）                                                                                                                                  | api typecheck                                                                                                                                   |
| K6 分块／QA 参数对齐                   | 已实施                   | `AUTO_CHUNK_TOKENS 800→1000`、`kb_qa_extract.ts` 读 `capabilities.context_window`、`kb_ingest.ts` 按 `max(上下文, 4000)` 切片并写 `chunk_mode_effective='auto'`＋`qa_degrade_reason`                                         | `kb_chunker.test.ts` 9/9、`kb_qa_extract.test.ts` 12/12                                                                                         |
| K6-3 qa 模式 indexSize 取嵌入 maxToken | 已实施（方案①）          | `models_validation.ts` `capabilities.max_tokens`、`model_form_modal.tsx` 单条最大 Tokens、`kb_embedding.ts` `maxTokens`、`kb_ingest.ts` `charBudget`                                                                         | `kb_qa_extract.test.ts` 12/12、web typecheck、表单截图拍板                                                                                      |
| K7 契约与类型                          | 已实施                   | `docs/openapi.yaml` Document 两字段＋`POST /documents/{id}/move`＋`MoveDocumentBody`；`api_types.ts` 重生成                                                                                                                  | `pnpm run api:types:check` 通过                                                                                                                 |
| K9 文件行「更多」4 项                  | 已实施                   | `kb_documents_tab.tsx` 菜单数组（重命名／导出分块／移动／删除）、导出走 `downloadCsv` 全分页                                                                                                                                 | `knowledge_pages.test.tsx` 19/19（菜单顺序与移动弹窗无分隔线守卫）                                                                              |
| K10 文档移动                           | 已实施（含集成用例 5/5） | `knowledge_bases_service.ts`（`moveDocument`）、`knowledge_bases_controller.ts`（`@Post('documents/:id/move')` ＋ `@HttpCode(200)`）、新建 `doc_move_api.ts`＋`doc_move_dialog.tsx`（`Modal dividers=false` 不画上下分隔线） | `m3_11_document_move.integration.test.ts` 5/5（真实 PG／Redis／MinIO／Vault）；顺带修复目标库 `status` 误判（`active`→`ready`）与响应码 201→200 |

**K6-3 实施口径（方案①）**：`models.capabilities` 新增 `max_tokens`（嵌入模型单条输入上限），模型表单对该类型暴露「单条最大 Tokens」并在 `modelSpecText` 显示；`kb_embedding.loadEmbeddingModelConnection` 读出 `maxTokens`，`kb_ingest` 的 qa 分支据此计算 `charBudget`，切片长度取 `max(200, min(MAX_CHUNK_CHARS, max(上下文, 4000), charBudget))`。口径依据：`estimateTokens` 对 CJK 按 1 字符≈1 token 估算，故直接把 maxTokens 当字符预算，保证不超限。未配置时回落原行为。

**K10 实施口径与集成验证**：集成用例建档于 `apps/api/src/kb/m3_11_document_move.integration.test.ts`（5 例串行：同模型随迁、同名冲突、非上传跨模型、跨模型清块重建、负向 404/409），已加入 `package.json` 的 `test:integration:m3` 与 `.github/workflows/ci.yml` 的 M3-11 独立 step。用例编写过程中暴露并修掉两处实现缺陷：（1）`moveDocument` 用 `target.status !== 'active'` 判可用，而 `kb_status` 枚举为 `ready`/`reindexing`，导致任何目标库都被拒——改判 `ready`；（2）`@Post('documents/:id/move')` 缺 `@HttpCode(200)`，实际返回 201 与 openapi 契约不符——补 200。

### 3.6 验证与推送（一次跑完再推）

类型检查（api／worker／web）→ lint → prettier（仅改动文件）→ 定向单测（`kb_qa_extract`、`kb_chunker`、`kb_retrieval`、`query_rewrite`）→ `pnpm run api:types:check` → web build ＋ 元数据卡改前／改后截图（用户拍板）→ 一个提交 → 推一次 develop → `gh run watch --exit-status` 取结果。

## 四、本模块守卫建议（实施任务书）

1. **字段消费表**：已实施。`SEARCH_CONFIG_CONSUMERS`（`apps/api/src/kb/search_config.ts`）与 `KB_MODEL_FIELDS_CONSUMERS`（`apps/api/src/kb/kb_model_fields.ts`），`apps/api/src/kb/kb_config_consumers.test.ts` 断言「键集合 === 消费表键集合」并校验每个消费点指向真实文件与有效行号，新增键不登记即红。
2. **白名单单源**：10 项扩展名收敛到 `@agentstudio/contracts`，前后端同 import；测试断言 `frontendSet === backendSet`（当前相等，作为回归基线）。
3. **qa 严格化**：契约用例 + 负向探针（见 01-3 守卫）。

## 五、闭环自检

- 计数：字段行 19 行 ＝ 真实 14 + 不成立 5 行（01-1 三行、01-2 两行）；另 01-3 是 `chunk_mode` 上的语义降级，按"处"计不另占行，故不成立 3 处。第一章表格逐行可数。
- 结构：三处均含 现象 / 证据链 / 三问判定 / 影响 / 处置 / 验收 / 批次 / 守卫，无缺项。
- 归属：01-1 已实施（`e27df05`）、01-3 已实施（`ebb9ac6`）、01-2 拆为 K2 文本理解与 K3 图片理解两条，一并落在本批。
- 本批口径：知识库模块为一整批，K1—K10 全部做完、本地验证全绿、元数据卡与文件菜单截图拍板通过后，才一个提交推一次 CI；组内不中途推。K6-3 按方案①实施（嵌入 `capabilities.max_tokens` 真消费）。
- 白名单差集为空，依据在 E 节；进度/超时/重建属流程项，单列不混入字段计数。
