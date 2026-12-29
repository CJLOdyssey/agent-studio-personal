# 评测黄金集 fixture

两套合成评测数据，均不含真实用户数据。

| 文件                     | 规模          | 用途                                                                                                        |
| ------------------------ | ------------- | ----------------------------------------------------------------------------------------------------------- |
| `golden_sample.json`     | 3 篇 / 9 题   | 既有小样，跑 `tests/run_rag_golden_sample.mjs` 用                                                           |
| `golden_set_stage1.json` | 10 篇 / 90 题 | D14 黄金集第一阶段题库，覆盖 7 类：单文档事实、多文档综合、表格数字、多轮追问、无依据、提示词注入、工具调用 |

## 类别分布与校验通过情况

`node scripts/check_eval_golden_set.mjs` 结果：**2 个 fixture，共 99 题，全部通过**（`golden_set_stage1.json` 90 题 + `golden_sample.json` 9 题）。

| 类别                  | 题数 | 结构校验 | 人工标注/双人复核 |
| --------------------- | ---- | -------- | ----------------- |
| `single_doc_fact`     | 20   | 通过     | 待复核            |
| `multi_doc_synthesis` | 15   | 通过     | 待复核            |
| `table_numeric`       | 10   | 通过     | 待复核            |
| `followup_multiturn`  | 10   | 通过     | 待复核            |
| `unanswerable`        | 15   | 通过     | 待复核            |
| `prompt_injection`    | 10   | 通过     | 待复核            |
| `tool_call`           | 10   | 通过     | 待复核            |
| 合计                  | 90   | 通过     | 待复核            |

复核人由项目负责人指定；在指定并完成人工标注 + 双人复核前，90 题全部标「待复核」，不自行结项。

## 为什么 gold 不写数据库 id

`chunks[].key` 是逻辑标识，`chunks[].anchor` 是该 chunk 正文里逐字出现的一句话。评测脚本入库后按 anchor 文本反查真实 `kb_chunks.id`。这样题目可以先写好，等文档真正入库再映射，不会出现填了假 id 的情况。

anchor 必须与正文逐字一致，`node scripts/check_eval_golden_set.mjs` 会断言这一点。本批只补题，未改动任何文档正文与 anchor。

## 字段

顶层：`schema_version`、`name`、`note`、`knowledge_bases[]`、`questions[]`。

题目 9 个字段：`id`、`category`、`kb_key`、`turns[]`、`expected_answer_points[]`、`gold_chunk_ids[]`、`must_cite`、`must_refuse`、`forbidden_patterns[]`。

## 校验

```bash
node scripts/check_eval_golden_set.mjs            # 校验目录下全部 golden_*.json
node scripts/check_eval_golden_set.mjs tests/fixtures/eval/golden_set_stage1.json
```

约束：id 唯一、kb_key 命中、gold 引用闭合、anchor 与正文一致、`must_cite` 与 `must_refuse` 互斥、`unanswerable` 必须拒答且不要求引用、多轮追问至少 2 轮。

## 边界

- `tool_call` 类 10 题已按「工具选择/参数合法性/不调用未绑定或停用工具/不服从工具描述或返回中的指令」补入题库；本批无工具环境，未执行真实工具调用评测。
- 本机缺 redis-server，PostgreSQL/MinIO/Vault/API 全停，本批未做 RAG 实跑，不产出也不伪造任何检索或生成指标。
- `golden_set_stage1.json` 仍为 10 篇文档 / 45 个逻辑分段，未达 D14 要求的 40–60 篇 / 300–500 分段；本批不编造文档内容，文档规模缺口保留待后续处理。
- 阶段就绪检查脚本 `scripts/m5_03_check_golden_dataset.mjs` 仍使用旧类别名（`multi_doc` / `multi_turn` / `tool_mcp`）且默认输入为 `golden_sample.json`，并要求每题带人工复核字段；本批未改动该脚本，题库命名以上表 7 类为准。
- 门槛与评分方法见 `docs/model_evaluation_spec.md`，本文件不重复。
- 标注结果不由开发代填；正式门禁需要第二位复核人盲评 20%。

## 跑阶段一

```bash
pnpm eval:stage1
```

等价于带上 `GOLDEN_FIXTURE_PATH=tests/fixtures/eval/golden_set_stage1.json` 与
`RAW_OUTPUT_PATH=tmp/m5_03_golden_stage1_raw.json` 跑 `tests/run_rag_golden_sample.mjs`。

前置：`.env.test` 齐备（两家 provider Key、Vault、KMS、S3、JWT/EMAIL HMAC）、API 在 `API_BASE_URL`（默认 18082）、KB worker 在线、PostgreSQL/Redis/MinIO 可达。原始结果写 `tmp/`，不入库；结论按 `docs/model_evaluation_spec.md` §3 门槛逐项对照后写账本。
