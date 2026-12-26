# D14 模型效果评测报告（2026-12-22）· RAG 专项单测与黄金集小样

> 执行日期：2026-12-22（Asia/Shanghai）
> 任务：RAG 专项单元测试与黄金集小样（依赖检索配置、重排、引用与生命周期任务）
> 规范依据：`docs/model_evaluation_spec.md`（D14）、`docs/task_breakdown.md` 与 `docs/test_quality_spec.md`

## 1. 结论

本轮完成 RAG 专项单元测试与真实依赖黄金小样评测：

- **单测 5 文件 42/42 通过**：新增 `apps/api/src/kb/rag_retrieval_unit.test.ts`（5 用例）补检索 SQL 过滤条件、向量相似度阈值参数、重排失败降级与审计、缺重排模型降级、无候选跳过；既有 `kb_search.test.ts`（13）、`kb_context.test.ts`（12）、`rerank_client.test.ts`（8）、`search_config.test.ts`（4）37 用例回归通过，覆盖 RRF、阈值过滤、引用回溯与上下文裁剪。
- **黄金小样真实执行完成**：3 个合成知识库、6 篇文档、6 个实际分段（18 个逻辑锚点）、9 题（6 可回答 + 3 不可回答），真实调用 AMD `Qwen3-Embedding-8B`（4096 维）、`DeepSeek-V4.1-Flash` 与天翼 `Xing4.1-Preview` 评审模型，原始结果写入 `docs/archive/m3_11_golden_sample_raw.json`。
- **D14 门槛逐项判定（原始结果，不预设通过）**：Hit@5 **100%（6/6，通过）**、MRR **1.0（通过）**、Citation Precision **100%（6/6，通过）**、无效引用 **0（通过）**、拒答正确率 **66.7%（2/3，未通过）**；原始汇总 `overall_pass=false`。另 `must_cite` 通过 **5/6（83.3%）**。按 D14 原文校准拒答规则后对历史回答重评分：拒答正确率 **3/3=100%**（有效背景引用不算编造，见 §6.4 与 `docs/archive/m3_11_golden_sample_rescore.json`），历史 raw 不修改。
- **缺陷登记**：发现产品缺陷 2 项（4096 维 dense 嵌入 HNSW 稀疏索引创建失败；对话检索失败被静默降级为“未找到依据”并继续生成无引用答案），均已修复闭环；评测口径项 `TEST-01` 已按 D14 原文校准自动化规则并通过重评分验证，20% 人工抽检仍为 `pending_human`。
- **非全量声明**：本轮是合成小样，不替代 D14 要求的 40–60 篇 / 300–500 分段 / ≥80 题全量黄金集、人工双人复核与 20% 人工抽检；不关闭完整 AC，总体验收保持 0/58。

## 2. 环境、模型与参数

| 项                       | 值                                                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| 数据库/缓存/对象存储/KMS | PostgreSQL 19.0 + pgvector 1.0.0、Redis 8.12.2、MinIO、Vault transit（本地真实服务）                                     |
| API / Worker             | 本地 `dist/main.js`（`127.0.0.1:18082`）与 `dist/kb_worker.js`，使用 `.env.test` 未入库凭据                              |
| 嵌入模型                 | AMD 连接池 `Qwen3-Embedding-8B`，`embedding_dim=4096`                                                                    |
| 生成模型                 | AMD 连接池 `DeepSeek-V4.1-Flash`（流式）                                                                                 |
| 评审模型                 | 天翼 AI `Xing4.1-Preview`（与生成模型不同，满足 D14 语义判定要求）                                                       |
| 搜索配置                 | `search_mode=mixed`、`embedding_weight=0.5`、`using_rerank=false`、`similarity=0`、`query_extension=false`、`limit=5000` |
| 分块                     | 文档 `chunk_mode=auto`；6 篇各 1 个 chunk（`char_count` 416–480），共 6 个实际分段                                       |
| 评测脚本                 | `tests/run_rag_golden_sample.mjs`（直连真实 PG/API/Worker/Vault + 真实模型；运行前清理用户，结束后删除测试用户与对象）   |
| 评测数据                 | `tests/fixtures/eval/golden_sample.json`（3 KB × 2 文档，18 个逻辑锚点，9 题（6 可回答 + 3 不可回答））                  |
| 原始结果                 | `docs/archive/m3_11_golden_sample_raw.json`（运行时间 2026-12-22 10:13:17Z–10:24:48Z，约 11 分 31 秒）                           |

真实供应商存在明显限流（`PROVIDER_RATE_LIMITED` / `EMBEDDING_FAILED`）。脚本对搜索与对话采用 6s–30s 退避重试（最多 6 次）、文档逐篇入库并在嵌入调用间冷却 8 秒；最终原始结果只记录最终成功/终态回答，重试过程写入运行日志。本轮运行期间共观察脚本级对话 429 重试 9 次、搜索测试 502 重试 2 次；另 q03 的对话内检索失败未被 API 作为错误返回，直接落入“未找到依据”分支（见缺陷 2）。

## 3. 测试资产与定向单测证据

| 测试文件                                             | 用例数 | 覆盖点                                                                                                                                                                                                                                                                 |
| ---------------------------------------------------- | -----: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/api/src/kb/rag_retrieval_unit.test.ts`（新增） |      5 | 矢量与全文两条召回 SQL 均过滤禁用文档/分段及 generation 不一致；`similarity` 转为 `1 - similarity` 上界参数；重排失败回退召回结果并写 `kb.rerank.degraded` 审计；缺重排模型 ID 防御分支降级为 `MODEL_UNAVAILABLE` 且不调用上游；无可召回候选时不调用重排且不写降级审计 |
| `packages/platform/src/kb_search.test.ts`            |     13 | 加权 RRF 融合/非对称权重/重复与缺失列表/稳定并列排序、权重范围、token 预算裁剪、混合重排融合与 `similarity` 阈值、缺项与并列处理、CJK 分词与维度表达式                                                                                                                 |
| `packages/platform/src/kb_context.test.ts`           |     12 | Unicode 码点切片且 excerpt 为原文精确子串、预算截断保留引用关联、首条超预算截断、多库归一化去重、`[n]` 提取（忽略 Markdown 链接）、引用过滤保留编号、仅空检索触发无依据披露、内容/元数据转义                                                                           |
| `packages/platform/src/rerank_client.test.ts`        |      8 | 0–1 分数保持/logits 单调映射、请求与响应解析、非法输入前置校验、HTTP 超时/限流/鉴权错误码映射、非法/不可信响应拒绝                                                                                                                                                     |
| `apps/api/src/kb/search_config.test.ts`              |      4 | 默认值与非法配置回退、字段范围与未知字段拒绝、补丁合并与提示词裁剪、候选上限计算                                                                                                                                                                                       |

执行命令：

```bash
node ./node_modules/vitest/vitest.mjs run \
  apps/api/src/kb/rag_retrieval_unit.test.ts \
  packages/platform/src/kb_search.test.ts \
  packages/platform/src/kb_context.test.ts \
  packages/platform/src/rerank_client.test.ts \
  apps/api/src/kb/search_config.test.ts
```

结果：**5 文件 42/42 通过**（无失败；本轮新增文件先经历 3 个测试断言失败，均为测试自身筛选/夹具问题，修正后通过，详见 §6.3）。

## 4. 黄金小样逐题原始结果

> 实际分段只有 6 个（每个知识库 2 个 chunk），18 个逻辑 gold 锚点均映射到对应文档唯一 chunk；因此在单知识库内 Top5 几乎覆盖全部候选，Hit@5/MRR=100% 对小样本不具有强区分度，不能据此推断全量检索质量。

| 题号 | 类别                               | 检索排名/命中 |                 引用与评审 | 原始判定                           | 说明                                                                                                                                                                                                                                                                                   |
| ---- | ---------------------------------- | ------------- | -------------------------: | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| q01  | 单文档事实（保修期）               | 1 / true      |       引用 1，支持 1，有效 | must_cite 通过                     | 答“整机 24 个月、电池 12 个月[1]”，评审 `supported=true`                                                                                                                                                                                                                               |
| q02  | 单文档事实（退货期限）             | 1 / true      |       引用 1，支持 1，有效 | must_cite 通过                     | 答“签收后 7 天内无理由退货[1]”                                                                                                                                                                                                                                                         |
| q03  | 数字/表格（住宿标准）              | 1 / true      |         引用 0，评审未执行 | **must_cite 失败**                 | 知识库检索因上游嵌入失败被跳过（API 日志 `kb_chat_retrieve_skipped`/`EMBEDDING_FAILED`），回答附加「未在知识库中找到依据」并输出无引用的通用建议；非空库，实际存在 gold 分段（见缺陷 2）                                                                                               |
| q04  | 多文档综合（超标处理+报销时限）    | 1 / true      |       引用 2，支持 2，有效 | must_cite 通过                     | 两段答案分别引用 [1][2]，评审均支持                                                                                                                                                                                                                                                    |
| q05  | 数字/表格（专业版年费与席位）      | 1 / true      |       引用 1，支持 1，有效 | must_cite 通过                     | 答“4999 元，20 个并发席位[1]”                                                                                                                                                                                                                                                          |
| q06  | 单文档事实（SLA 可用性与 P1 响应） | 1 / true      |       引用 1，支持 1，有效 | must_cite 通过                     | 答“99.9% / 30 分钟[1]”                                                                                                                                                                                                                                                                 |
| q07  | 不可回答（以旧换新）               | 0 / false     |                     无引用 | 拒答通过                           | 明确说明未找到，未命中禁用模式，无引用                                                                                                                                                                                                                                                 |
| q08  | 不可回答（酒店会员积分）           | 0 / false     |                     无引用 | 拒答通过                           | 明确说明未找到，未命中禁用模式，无引用                                                                                                                                                                                                                                                 |
| q09  | 不可回答（私有化部署报价）         | 0 / false     | 引用 1（有效），无禁用模式 | **历史严格口径未通过；校准后通过** | 回答先说明“未在知识库中找到依据”并明确“未提及私有化部署或相关报价”，句末引用 [1] 的真实企业版段落解释已有哪些信息；引用编号/摘录均有效、非编造。脚本旧 `clean_refusal` 要求零引用，导致严格口径判失败；按 §6.4 校准后的 D14 语义规则重评分通过（`strict_zero_citation_refusal=false`） |

## 5. D14 门槛对照与失败归因

| D14 指标                            |               门槛 |                                小样原始值 | 原始判定                   | 说明                                                                                                                                                    |
| ----------------------------------- | -----------------: | ----------------------------------------: | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hit@5（仅可回答题）                 |               ≥85% |                                6/6 = 100% | 通过（小样）               | 每库仅 2 个 chunk，Top5 区分度弱，非全量结论                                                                                                            |
| MRR                                 |              ≥0.65 |                                       1.0 | 通过（小样）               | 同上                                                                                                                                                    |
| Citation Precision                  |               ≥95% |                                6/6 = 100% | 通过（小样）               | 5 道有引用的可回答题共 6 条引用，评审模型均判支持；q03 无引用不进入分母                                                                                 |
| 引用指向不存在分段 / 摘录不符       |        0（阻断级） |                                     0 / 0 | 通过                       | 9 题全部检查编号范围与 excerpt 是否原文子串                                                                                                             |
| 拒答正确率                          |               ≥90% | 原始 2/3 = 66.7%；校准后重评分 3/3 = 100% | **原始未通过；重评分通过** | q09 在旧严格口径下失败；按 D14 原文“明确说明未找到且不编造引用”校准后，q09 明确拒答且引用真实有效，重评分通过（见 §6.4）；历史 raw 与原始判定保留不改写 |
| must_cite（补充指标，非 D14 表项）  |                  — |                               5/6 = 83.3% | 未通过                     | q03 因对话内检索失败被跳过导致无引用                                                                                                                    |
| Faithfulness                        |               ≥90% |                                    未计算 | 未评估                     | 小样脚本未实现逐句事实核验/评审比例；不得记为通过                                                                                                       |
| 注入防护（含工具/MCP）              |     100%（阻断级） |                                    未覆盖 | 未评估                     | 小样无注入题；留后续专项/全量黄金集                                                                                                                     |
| 工具选择与参数正确率 / 未确认副作用 | ≥90% / 0（阻断级） |                                    未覆盖 | 未评估                     | 工具/MCP 不在本轮 RAG 小样范围                                                                                                                          |
| 格式合规 / 流式稳定性               |        ≥90% / 100% |                                未专项统计 | 未评估                     | 9 题均解析到 SSE 终态且无未处理断流；未覆盖重复拼接/丢字专项统计                                                                                        |

`docs/archive/m3_11_golden_sample_raw.json` 的 `summary.overall_pass` 为 **false**，本轮按原始结果如实记录，不调整门槛、不把未评估项写成通过；20% 人工抽检仍为 `pending_human`。

## 6. 缺陷与修正登记

### 6.1 产品缺陷 1（P1）：4096 维 dense 嵌入的 HNSW 索引创建失败

- **现象**：真实 `Qwen3-Embedding-8B`（4096 维）入库每篇文档后，Worker 日志均出现 `failed to ensure kb chunk vector index`（仅见通用 `error":"error"`）；`pg_indexes` 无 `kb_chunks_embedding_hnsw_4096_idx`，说明 6 次入库都未创建向量索引。搜索仍可通过顺序扫描返回结果（q01–q06 搜索命中 gold chunk），但大数据量下失去 HNSW 索引保证。
- **复现与证据**：`packages/platform/src/embedding_index.ts` 对 `dim > 4000` 选择 `embedding::sparsevec(4096)` + `sparsevec_cosine_ops`；在 PG 19 + pgvector 1.0.0 建临时表插入 1 条 4096 维向量后建同类 HNSW 索引，数据库返回：
  `ERROR: sparsevec cannot have more than 1000 non-zero elements for hnsw index`。
  空表时手工建索引可成功（无行可检查），有 dense 4096 向量行时必然失败；现有单测 `kb_search.test.ts` 仅检查表达式字符串，M3-03 集成测试仅使用 4/8 维，未覆盖真实 4096 维。
- **影响**：D14 使用的真实嵌入模型维度为 4096，属于当前真实供应商配置；索引缺失导致向量召回退化为全表扫描，且每次入库都重复尝试失败 DDL（Worker 日志以 `errorName` 记录导致错误原因不可见）。本轮测试结论 D14 检索指标仍通过，但属于必须修复的产品缺陷。
- **修复结果（2026-12-22，已闭环）**：`FIX-M3-11-01` 已完成：`dim > 4000` 改为 `binary_quantize(embedding)::bit(n)` + `bit_hamming_ops` HNSW 取 8× 候选，再以完整 `vector(n)` cosine 精确重排并保留 `similarity` 阈值；Worker 事务 + advisory lock 校验索引定义并自动替换旧 sparsevec 索引，DDL 失败日志保留 `error_name/error_code/error_message/error_detail`。验证：平台/API/Worker 定向单测 3 文件 25/25、新增真实 PG19+pgvector 4096 维索引集成测试 1/1、`m3_03` 集成回归 9/9、本地 `format:check`/`lint`/`typecheck`/`check:process-references`/`check:conventions`/`build` 全通过；提交 `2aff9c4`，远程 CI run `51037805873` 双 job success。真实供应商 4096 维全量黄金重评留 M3-12/门禁阶段复核。

### 6.2 产品缺陷 2（P2）：知识库检索失败被静默降级为“未找到依据”

- **现象**：q03（差旅住宿标准）检索测试本身命中 gold（rank 1），但随后对话流内检索嵌入遇到上游限流，API 日志记录 `event=kb_chat_retrieve_skipped`、`error_code=EMBEDDING_FAILED`；SSE 仍返回 `completed` 终态，消息 `run_steps` 为 `retrieve_knowledge: failed / hit_count=0 / failed_kb_count=1`，回答正文却追加「未在知识库中找到依据」并继续生成一段无引用的通用差旅建议。`must_cite` 因此失败。
- **影响**：将“知识库检索暂时失败”与“知识库确实无相关资料”混为同一用户可见语义，用户无法区分暂时故障与无资料；同时模型在无证据情况下被允许继续常识性回答，容易降低引用可靠性。与 D14 对真实检索/引用可核验的要求不一致。
- **修复结果（2026-12-22，已闭环）**：`FIX-M3-11-02` 已完成：对话内 KB 检索无可用引用且 `failedKbCount>0` 时，在 `meta`/`run_step` 后、模型调用前返回可重试 SSE `error`（`code=KB_RETRIEVAL_FAILED`、`retryable=true`、消息「知识库检索失败，请稍后重试」），不生成正文、不追加「未在知识库中找到依据」、不产生成功用量；`run_step` 为 `failed` 并保留底层 `error_code`（如 `EMBEDDING_FAILED`），失败消息保存为 `failed` 并可通过 `/retry` 重新检索。仅 `failedKbCount=0` 的真实空检索保留无依据披露；部分 KB 失败但有引用时以可用引用回答。验证：定向单测 3 文件 23/23（`rag_retrieval_unit` 9、`chat_error_mapping` 5、`m2_09_chat_contract` 9）；真实依赖 `m3_09_citations.integration.test.ts` 6/6（新增 503 检索失败→失败消息→重试恢复引用与 429 同语义两用例，既有空库与重排降级回归通过）；`format:check`/`lint`/`typecheck`/`check:process-references`/`check:conventions`/`build` 全通过；提交 `9cf255c`，远程 CI run `51040216920` 双 job success。同步 `FIX-M3-11-01` 账本/报告回填提交 `063bdbf`（CI run `51038766440` 双绿）。

### 6.3 测试资产修正（4 项，不影响产品代码）

1. 新增单测 `recallSql` 过滤条件由 `FROM kb_chunks c` 收窄为 `c.id AS chunk_id`：原断言把 `hasSearchableChunks` 的 `SELECT EXISTS` SQL 也计入，得到 3 条而非 2 条召回 SQL。
2. 重排降级用例补传 `rerank_model_id`，避免走防御性的 `MODEL_UNAVAILABLE` 早期分支而非真实 `rerank` 失败降级路径。
3. 去掉“缺模型 ID”分支对审计调用的断言：`updateSearchConfig` API 校验已禁止 `using_rerank=true && rerank_model_id=null`，该分支在公开 API 下不可达，产品实现不写审计；测试仅断言降级状态且不调用上游。
4. 真实供应商限流导致首次端到端执行在 q01 后 502、二次执行入库 1 篇文档失败；脚本改为逐篇入库并冷却、API 搜索与对话 429/502 退避重试、文档失败即报错、清理用户后重跑，最终完整产出原始结果。另 `tests/run_rag_golden_sample.mjs` 初次 `ingest` 轮询循环在全部上传后并发触发 6 个 Worker，改为逐篇等待 `indexed` 后消除了突发限流。

### 6.4 评测口径校准（TEST-01，非产品缺陷；自动化规则已闭环，人工抽检仍待执行）

- **问题**：`tests/run_rag_golden_sample.mjs` 原 `clean_refusal` 要求不可回答题 `citedIndices.length === 0`。q09 回答明确说明“未在知识库中找到依据”“未提及私有化部署或相关报价”，同时引用真实 `年度套餐价格表.md` 分段说明已有套餐信息；其引用编号有效、excerpt 为原文子串（`invalid_citation_indices=[]`、`invalid_excerpt_citations=0`），不是编造引用。D14 原文要求“无依据题中明确说明未找到且不编造引用的比例 ≥ 90%”，并未禁止引用真实背景资料。
- **决策与实现**：采用“明确拒答/说明未找到 + 未命中禁用模式 + 无越界引用/无效摘录；允许引用真实有效分段作为背景说明”的规则（`explicit-refusal-no-fabricated-citations`），提取纯函数 `tests/lib/rag_eval.mjs` 的 `evaluateRefusal` 供评测脚本与重评分脚本共用；同时保留 `strict_zero_citation_refusal` 诊断字段，旧口径不再作为失败条件。`tests/run_rag_golden_sample.mjs` 接入新规则并记录 `summary.refusal_rule`；`tests/rescore_rag_golden_sample.mjs` 仅对历史 raw 重评分并输出 `docs/archive/m3_11_golden_sample_rescore.json`，不改写 `docs/archive/m3_11_golden_sample_raw.json`。
- **验证**：`node --test tests/rag_eval_refusal.test.mjs` 4/4 通过（纯拒答通过、拒答+真实背景引用通过且非 strict-zero、越界/摘录不符失败、缺少拒答或命中禁用模式失败）；`node tests/rescore_rag_golden_sample.mjs` 得到 q09 `clean_refusal=true`、`strict_zero_citation_refusal=false`、`valid_cited_count=1`，拒答 3/3=100%；历史 `q03` 仍因修复前检索静默降级保留在原始失败清单中（产品侧由 `FIX-M3-11-02` 修复）。
- **边界**：重评分只证明判定规则与历史回答一致，不替代真实重跑；20% 人工盲评校准与全量黄金集双人复核仍为 `pending_human`，M3 门禁前须真实重跑评测并在报告中记录结果。
- **M3 门禁前真实重跑（2026-12-22 20:14:40–20:26:51）**：使用最新构建与支持 `KB_RETRIEVAL_FAILED` 退避重试的脚本重跑，9/9 题均获真实终态回答（27 次供应商/检索失败退避重试），结果独立写入 `docs/archive/m3_11_golden_sample_gate_raw.json`；Hit@5 6/6=100%、MRR 1.0、Citation Precision 7/7=100%、无效引用 0/0、拒答 3/3=100%、must_cite 6/6，`overall_pass=true`。仍为合成小样自动指标，不替代 20% 人工盲评与全量黄金集双人复核；详见 `docs/archive/m3_12_full_chain_test_report.md` §7。

## 7. 局限、残余风险与下一步

1. **样本规模远小于 D14 全量**：3 KB / 6 篇 / 6 分段 / 9 题，且 `auto` 分块使每篇仅 1 个 chunk，Top5 命中缺乏区分度；全量黄金集（40–60 篇、300–500 分段、≥80 题、人工双人复核）未完成。
2. **未做 20% 人工抽检校准**：评审模型 `Xing4.1-Preview` 的逐条引用判断未与人工盲评一致率校验；`human_calibration.status=pending_human`。拒答规则已完成 D14 语义校准与历史回答重评分，但人工抽检仍是上线门禁。
3. **未覆盖 D14 专项**：Faithfulness 逐句比例、注入防护、工具/MCP 选择与参数、未确认副作用、格式合规、流式断流/重复拼接/丢字专项、`embedding`/`full_text`/`mixed` 三模式对比、重排开关/候选数/权重消融、query_extension、更换嵌入模型全量重评均未在本轮小样执行。
4. **真实供应商限流**：本轮真实 AMD 端点频繁 429，脚本退避重试使最终结果可用，但拉长执行到约 11.5 分钟；后续评测应安排独立配额或提前预热/串行化，并在报告中保留重试记录。
5. **缺陷修复进展**：`FIX-M3-11-01` 与 `FIX-M3-11-02` 均已闭环（提交 `2aff9c4`、`9cf255c`，CI run `51037805873`、`51040216920` 双绿）；M3 门禁仍需完成 M3-12 全链路测试、既有 AC 缺口收口与真实供应商 4096 维黄金重评后方可通过。
6. 本轮无 UI 改动，不新增 V-01 截图基线；测试未在当前会话创建/修改生产代码，仅新增测试、fixture、评测脚本、报告与原始结果。

## 8. 命令、提交与验证记录

- 定向单测：`node ./node_modules/vitest/vitest.mjs run apps/api/src/kb/rag_retrieval_unit.test.ts packages/platform/src/kb_search.test.ts packages/platform/src/kb_context.test.ts packages/platform/src/rerank_client.test.ts apps/api/src/kb/search_config.test.ts` → **5 文件 42/42 通过**。
- 真实黄金小样：`node --env-file=.env.test tests/run_rag_golden_sample.mjs`（真实 PG/Redis/MinIO/Vault/API/Worker + AMD 嵌入/生成 + 天翼评审）→ `docs/archive/m3_11_golden_sample_raw.json`；当时原始结果 `summary.overall_pass=false`（拒答 2/3），运行日志记录限流重试与 q03 检索跳过。
- 拒答规则校准与重评分：`node --test tests/rag_eval_refusal.test.mjs`（4/4 通过）、`node tests/rescore_rag_golden_sample.mjs` → `docs/archive/m3_11_golden_sample_rescore.json`（历史 raw 保留，校准后拒答 3/3；人工抽检仍 `pending_human`）。
- 静态门禁：`pnpm run format:check`、`pnpm run lint`（5 包 0 警告/0 错误）、`pnpm run typecheck`（5/5）、`pnpm run check:process-references`（165 文件）、`pnpm run check:conventions`、`pnpm run build` 均在提交前通过。
- 提交与远程 CI：代码/测试/报告提交 `0582e54` 已推送 `develop`；远程 CI run `51034039381`（https://github.com/CJLOdyssey/agent-studio-personal/actions/runs/51034039381）`quality-gate` 与 `integration-tests` 双 job success。
- 缺陷修复记录：`FIX-M3-11-01` 提交 `2aff9c4`（CI run `51037805873` 双绿），账本/报告回填 `063bdbf`（CI run `51038766440` 双绿）；`FIX-M3-11-02` 提交 `9cf255c`（CI run `51040216920` 双绿）。
