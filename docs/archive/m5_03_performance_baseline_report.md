# M5-03 D22 性能与容量基线报告（D14 全量评测待人工门禁）

- 执行时间：2026-12-23T20:34:25.276Z ～ 2026-12-23T20:45:04.794Z（UTC；10 分钟混合负载实测 602.17 秒）
- 证据文件：`docs/archive/m5_03_performance_baseline.json`（原始汇总）、`docs/archive/m5_03_golden_dataset_readiness.json`（D14 就绪检查）、本报告
- 结论：**D22 自动化性能/容量基线在本机环境完成且 13 项延迟预算全部通过；D14 全量模型/RAG 评测未执行，因全量黄金集缺少人工标注与双人复核（就绪检查 `ready=false`，15 项缺口）。M5-03 不能标记 `done`，账本记为 `blocked`（human-blocked），未伪造通过结论。**

## 1. 环境与方法

- 运行环境：单台云主机 2 vCPU / 4033 MiB，API、PostgreSQL 19 + pgvector、Redis 8、MinIO、Vault 同机；不是 D22 参考的 4C8G 独立部署，容量结论需在参考环境复测签署。
- 被测服务：编译后的真实 API（`createApp`）与真实 PostgreSQL/Redis/MinIO/Vault；真实 ECS gVisor 沙箱通过 mTLS 隧道连接（`TOOL_RUNNER_URL=https://127.0.0.1:19443`）。
- 仅外部模型供应商与 HTTP/MCP 契约服务使用本地确定性测试桩（D22 允许压测环境使用）：模型首字 200ms、20 tokens/s、每次 40 tokens；HTTP/MCP 契约服务延迟 200ms。未用于生产路径，未关闭或隐藏工具/MCP。
- 压测驱动：50 并发 SSE 持续会话（50 个真实用户会话，遵守每用户 30 次/分钟限流）+ 50 RPS 普通 API + 10 并发 HTTP 工具调用 + 10 并发真实 ECS 沙箱任务 + 5 并发真实解析模块，持续 600 秒。工具/沙箱每用户 120 次/小时配额在压测中每 5 秒定点清除以隔离基础设施容量（共 119 次），避免把限流配额误判为容量瓶颈；SSE 用例中 11 次 429 属真实聊天限流保护，已单列。

## 2. 延迟预算（D22）

| 指标 | 预算 (ms) | P95 实测 (ms) | 样本 | 失败 | 结论 |
| --- | ---: | ---: | ---: | ---: | --- |
| crud_list_resources | 300 | 13.04 | 20 | 0 | 通过 |
| crud_detail_resource | 300 | 5.57 | 20 | 0 | 通过 |
| crud_patch_resource | 300 | 19.10 | 20 | 0 | 通过 |
| search_filter_list | 500 | 9.01 | 20 | 0 | 通过 |
| auth_refresh | 500 | 11.06 | 10 | 0 | 通过 |
| kb_search_test | 3000 | 35.31 | 20 | 0 | 通过 |
| usage_summary_30d | 800 | 8.02 | 20 | 0 | 通过 |
| mcp_test_and_tools_list | 10000 | 437.34 | 10 | 0 | 通过 |
| tool_confirm_deny | 300 | 75.12 | 10 | 0 | 通过 |
| tool_platform_overhead_estimate | 150 | 14.80 | 20 | 0 | 通过 |
| sse_ttft_ms (mock 200ms upstream) | 3000 | 251.14 | 10 | 0 | 通过 |
| sse_chunk_forwarding_overhead_ms (client approximation) | 20 | 0.52 | 10 | — | 通过 |
| sandbox_minimal_run_e2e (cold-start proxy) | 5000 | 244.55 | 5 | 0 | 通过 |

说明：`tool_platform_overhead_estimate` = HTTP 工具调试端到端耗时减去 200ms 契约服务延迟，P95 为 14.80ms；`sse_chunk_forwarding_overhead_ms` 为客户端观测 40 个 delta 平均间隔减 50ms 上游节拍（含调度噪声），P95 为 0.52ms；`sandbox_minimal_run_e2e` 为真实 ECS gVisor 最小 Python 执行端到端耗时，用作冷启动上界代理。

## 3. 10 分钟混合负载结果

| 负载 | 请求/任务数 | 错误 | 耗时/吞吐 | 结论 |
| --- | ---: | ---: | --- | --- |
| 50 并发 SSE | 13298 | 11 (0.08%，11 次为 `RATE_LIMITED` 聊天限流) | TTFT P95 281.42ms；总耗时 P95 2319.21ms；累计 531480 个 delta | 无流错误；限流拒绝率 0.08% 未显著上升 |
| 50 RPS 普通 API | 30000 | 0 | 实达 49.82 RPS；P95 24.53ms，P99 72.75ms | 通过（目标 50 RPS） |
| 10 并发 HTTP 工具 | 27363 | 0 | P50 214.68ms，P95 243.45ms（含 200ms 契约延迟） | 通过 |
| 10 并发 ECS 沙箱 | 21197 | 0（成功 21197，429 忙 0） | P50 158.17ms，P95 323.76ms | 10 并发全部成功，无超时堆积 |
| 5 并发文档解析（解析模块） | 1490（5 并发 worker；每 worker 批次间隔 2s） | 0 | 432000 字节文本；P50 12.35ms，P95 28.69ms | 解析模块无错误；非 KB 入库队列端到端 |

## 4. 偏差、整改项与未覆盖项

- **D22 数值门槛偏差：0 项**（13/13 延迟预算通过；混合负载 API/工具/沙箱/解析 0 错误；SSE 仅 11/13298 为预期聊天限流 429，无上游错误、无确认丢失、无队列无限积压证据）。
- **观测项（非门槛失败）**：SSE 限流拒绝率 0.08%；生产需持续监控 429 比例、SSE 断流率与 P95 TTFT。
- **容量边界与待复测**：当前为单台 2C4G 共享 VM，且 KB 入库队列与嵌入供应商未纳入混合负载（解析基线仅直接调用真实解析模块，2 秒批间隔）。整改：在 D22 参考 4C8G/独立 DB 部署上复跑脚本，将 `PERF_LOAD_SECONDS=600`、真实 worker 入库队列与参考嵌入服务纳入 5 并发解析负载，记录队列深度/积压与 RTO 口径；在此之前不将本基线作为最终上线容量签署。
- **测试替身边界**：仅外部模型与 HTTP/MCP 契约服务为确定性测试桩，符合 D22 压测例外；真实 ECS gVisor 沙箱 21,197 次全部成功；工具/MCP 生产实现未关闭或隐藏。

## 5. D14 模型/RAG 全量评测阻塞与最小人类动作

- 黄金集就绪检查：`ready_for_full_d14_evaluation=false`；当前输入 `/home/user/Doubao/chats/38460788384334850/tests/fixtures/eval/golden_sample.json` 仅 3 个 KB / 6 篇 / 18 分段 / 9 题，人工复核题数 0。
- 缺口（15 项）：文档 6/40–60、分段 18/300–500、题数 9/≥80；7 类题型均不足（单文档 20、多文档 15、表格数字 10、多轮追问 10、不可回答 15、注入 10、工具/MCP 10），缺少 3 类 KB 类型标注，全部题目缺少 `human_review`（不同 annotator/reviewer、approved、reviewed_at）。
- 最小人类动作：提供 D14 全量黄金集 JSON（含 3 个评测 KB：product_manual / policy / data_table；40–60 篇、300–500 分段、≥80 题并按上述分布；每题人工标注 + 双人复核字段），放入仓库后运行 `GOLDEN_FIXTURE_PATH=<path> node scripts/m5_03_check_golden_dataset.mjs`，再以 `GOLDEN_FIXTURE_PATH=<path> RAW_OUTPUT_PATH=docs/m5_03_eval_raw.json node --env-file=.env.test tests/run_rag_golden_sample.mjs` 执行评测；每轮 20% 样本需产品/算法人员盲评并与自动评分校准（一致率 <80% 先修评审提示词）。不得由开发代填人工结果或写成通过。

## 6. 复现命令

```bash
# 1) 启动本地依赖与 ECS 隧道（仅压测环境）；2) 启动 API 压测驱动
node --env-file=.env.test scripts/m5_03_perf_api_harness.mjs
# 3) 执行 10 分钟 D22 基线（默认 600 秒；输出 JSON 与报告证据）
PERF_LOAD_SECONDS=600 PERF_LATENCY_SAMPLES=20 PERF_OUTPUT=docs/archive/m5_03_performance_baseline.json \
  node --env-file=.env.test scripts/m5_03_performance_baseline.mjs
# 4) 校验 D14 黄金集就绪状态
node scripts/m5_03_check_golden_dataset.mjs
```
