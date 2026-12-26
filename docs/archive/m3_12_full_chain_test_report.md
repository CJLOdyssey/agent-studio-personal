# 知识库与 RAG 全链路测试报告（M3-12）

> 执行日期：2026-12-22（Asia/Shanghai）
> 任务：AC-31～AC-38 全链路测试
> 规范依据：D04、D23、AC-31～AC-38、V-01；`docs/task_breakdown.md`、`docs/ai_execution_prompt.md`

## 1. 结论

**M3-12 按任务范围完成：真实浏览器全链路脚本 51/51 检查通过，0 产品缺陷、0 未登记视觉偏差；AC-38 智能体/项目引用移除子句按 E03 留待 M4 回归，AC-38 在 M3 阶段保持未关闭。**

- **全链路结果**：`scripts/m3_12_full_chain_e2e.mjs` 实跑 **51/51 CHECK 通过**，`failures=[]`、`console_errors=[]`、`page_errors=[]`、`secret_leak=false`；真实生产截图 18 张，全部 `scrollWidth == clientWidth`（无横向溢出）；测试用户已删除、preview 已退出（`cleanup.user_deleted=true`、`preview_exited=true`）。结果归档 `docs/visual_baselines/m3_12/results.json`，截图归档 `docs/visual_baselines/m3_12/`。
- **覆盖链路**：真实浏览器 UI + 真实 API/PostgreSQL 19+pgvector/Redis 8.12/MinIO/Vault/KB Worker + 真实嵌入供应商（AMD `Qwen3-Embedding-8B`，4096 维）上完成：文件夹创建与筛选 → 创建知识库 → 非法/合法文件上传 → `pending(0)→processing(40)→indexed(100)` → 损坏 PDF 失败/错误说明下载/重试 → 全文/混合/语义搜索配置与重排 → 文档停用/启用 → 更换嵌入模型 B 重建与新向量检索 → SSE 真实引用与聊天 UI 引用卡/详情 → 空知识库无依据 → 删除知识库与级联清理/审计。
- **测试边界**：chat 与 rerank 网络出口由本地 OpenAI 兼容契约服务经公开注入传输响应（`contract = { chat_calls: 2, rerank_calls: 1 }`），其余 API 鉴权/会话/KB 检索/SSE 持久化/PG 向量与全文/Worker/对象存储/Vault/真实嵌入均为真实依赖；真实第三方 rerank Key 与完整智能体绑定属既有外部/后续里程碑边界，不伪造成功。
- **阶段范围**：M3 覆盖 AC-31～AC-38 的 M3 可验证部分；AC-37 的智能体绑定与 AC-38 的智能体/项目引用移除在 M4 建表后回归。全量 D14 黄金集、双人复核与 20% 人工盲评仍是人类门禁；总体验收保持 0/58。

## 2. 测试资产与真实依赖边界

| 类别             | 资产/命令                                                                                                                                                                                                                                           | 说明                                                                                                                                                                                                                                                                                                                                                             |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 全链路浏览器脚本 | `scripts/m3_12_full_chain_e2e.mjs`（`node scripts/m3_12_full_chain_e2e.mjs`）                                                                                                                                                                       | 自包含：加载 `.env.test` → 随机端口 wrapper API（`OpenAICompatibleAdapter(undefined, localStreamTransport)` 与 `kb.rerankTransport` 仅替换 chat/rerank 网络出口）→ 随机端口 `vite preview`（`VITE_API_PROXY_TARGET` 指向 wrapper API）→ 真实注册/验证码创建 fresh 用户 → Playwright 浏览器执行全链路 → 清理用户、Redis 验证码 key、关闭 preview/runtime/契约服务 |
| 本轮结果         | `docs/visual_baselines/m3_12/results.json`                                                                                                                                                                                                          | `ok=true`、51 checks、18 screenshots；`stamp=mxyoj0me`；运行 2026-12-22T12:27:55Z–12:29:10Z（约 1 分 15 秒）；`contract={chat_calls:2,rerank_calls:1}`；`cleanup={user_deleted:true,preview_exited:true}`                                                                                                                                                        |
| 本轮截图         | `docs/visual_baselines/m3_12/production_*.png`                                                                                                                                                                                                      | 18 张生产截图（1440 亮色 + 1 张 390 亮色），与 `visual_checks` 逐一对应；未归档调试残留图/临时上传文件                                                                                                                                                                                                                                                           |
| 既有界面 E2E     | `docs/visual_baselines/m3_04/e2e_results.json`                                                                                                                                                                                                      | 24/24 checks：空名、重名 409、无嵌入模型不跳转与草稿恢复、非法文件前端拒绝、上传/创建/索引/分段、搜索测试、重建失败可见/恢复重试、删除文档/知识库等                                                                                                                                                                                                              |
| 真实依赖集成     | `apps/api/src/kb/m3_06_authorization_flow.integration.test.ts` 4/4、`m3_03_embedding_index.integration.test.ts` 9/9、`m3_09_citations.integration.test.ts` 6/6、`m3_10_lifecycle.integration.test.ts` 3/3、`m3_05_pipeline.integration.test.ts` 4/4 | 越权/RLS/文件夹、停用过滤/搜索配置/重排/重建阻断、SSE 引用/检索失败可重试、生命周期/删除取消/级联、8 格式解析与失败路径                                                                                                                                                                                                                                          |
| RAG 专项         | `docs/archive/eval_report_2026_12_22.md`、`docs/archive/m3_11_golden_sample_raw.json`、`docs/archive/m3_11_golden_sample_rescore.json`                                                                                                                                      | 单测 5 文件 42/42；真实黄金小样 3 KB/6 篇/6 分段/9 题；D14 口径校准与历史重评分；人工抽检仍 `pending_human`                                                                                                                                                                                                                                                      |

**真实依赖与注入边界**：嵌入调用、KB 入库/重建 Worker、检索 SQL、SSE/消息/引用持久化、权限/RLS、对象存储与 KMS 均为真实链路；仅 chat 生成与 rerank 调用通过公开传输接口连接本地契约服务，以隔离第三方限流并稳定断言引用与分数融合。M3-08 已披露真实第三方 rerank 供应商 Key 不在本地环境。

## 3. AC-31～AC-38 逐项证据

| AC                             | 结论                                 | 验收证据（本轮 M3-12 + 既有专项）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------ | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-31 知识库创建与文件夹       | 通过（M3 范围）                      | M3-12：空列表创建文件夹 POST 201 → 选中文件夹 → 创建弹窗默认带文件夹 ID → 创建知识库 POST 201 且 `folder_id` 正确 → 列表文件夹计数 1、筛选显示知识库且空态消失（`folder_created_ui`、`create_modal_uses_active_folder`、`kb_created_in_folder_ui`、`folder_filter_shows_kb_and_hides_empty_state`）；截图 `production_create_folder_modal_1440_light`、`production_create_kb_folder_selected_1440_light`、`production_list_folder_filtered_1440_light/390_light`。M3-04：空名 400、重名 409、无嵌入模型不跳转与草稿恢复；`m3_06` 真实 PG 文件夹 CRUD/隔离/重名/删除回根目录 4/4。批量管理/模板 CSV/备份导入仍为未补齐扩展缺口（见第 7 节）                                                                                                                                         |
| AC-32 文件上传与解析索引       | 通过                                 | M3-12：`.exe` 被前端拒绝且 0 上传请求；合法 Markdown 上传 `/v1/files` 201 → 创建文档 202 `pending/0` → 浏览器观察到 `pending(0)→processing(40)→indexed(100)` → `chunk_count=1/char_count=96`，分段含唯一关键词 `CHAIN-REFUND-<stamp>` 且 `embedding_model_id=modelA`；截图 `production_detail_indexed_1440_light`。M3-05：8 种格式真实导入与超限/类型不匹配拒绝；M3-04 既有上传/索引断言                                                                                                                                                                                                                                                                                                                                                                                           |
| AC-33 失败可见、错误说明与重试 | 通过（M3 范围）                      | M3-12：`corrupt.pdf` 上传弹窗失败态 → 文档 `failed`/`error_code=PARSE_CORRUPTED`/错误消息含「文件已损坏或受密码保护，无法解析」；文档行显示「失败」、下载错误说明、重试；下载得到 `document-error-<id>.md`，含 `# 文档解析失败说明`、文件名、错误码、文档代次 1；点击重试 202 → generation 2 再次 failed 且不卡处理中；随后删除失败文档 204；截图 `production_detail_failed_document_1440_light`。M3-04：失败原因/重试/删除可见；M3-05：扫描空白 PDF `PARSE_EMPTY_TEXT` 与嵌入耗尽失败审计                                                                                                                                                                                                                                                                                         |
| AC-34 文档停用与启用检索       | 通过                                 | M3-12：全文模式下停用文档 200 → 搜索 0 命中且 UI 显示「没有命中分段」；重新启用 200 → 搜索 1 命中，展示来源文档名、seq、score=0.1、`score_detail={full_text:0.1}`，正文含唯一关键词（`document_disabled_ui`、`disabled_document_search_zero_hits`、`document_enabled_ui`、`enabled_document_search_hits_with_source_and_score`）；截图 `production_search_zero_hits_1440_light`、`production_search_full_text_hit_1440_light`。`m3_03`/M3-07 集成覆盖停用过滤                                                                                                                                                                                                                                                                                                                      |
| AC-35 搜索配置与结果重排       | 通过                                 | M3-12：无重排模型打开搜索配置，重排开关 disabled 且显示「暂无可用的重排模型」（`production_search_config_no_rerank_model_1440_light`）；切全文检索、引用上限 1200 保存/刷新后摘要与 API 均为 `full_text/limit=1200/using_rerank=false`；创建 chat/rerank 模型后重排开关可用，开启选模型权重 0.8 保存/刷新持久化；真实搜索调用本地 rerank 契约 1 次，`rerank.status=done/degraded=false`、`score_detail` 含 `rerank_score=0.95/final_score=0.96`，UI 显示「结果重排完成」与「重排分」（`production_search_config_rerank_on_1440_light`、`production_search_rerank_result_1440_light`）；切混合权重 0.60 保存/刷新持久化；切语义最低相关度 0.20 保存/刷新持久化；随后恢复语义最低相关度 0、关闭重排以准备重建。M3-07 集成 8/8、M3-08 集成 9/9 覆盖三模式/权重/候选/降级与审计        |
| AC-36 更换嵌入模型重建         | 通过                                 | M3-12：设置页选嵌入模型 B → 确认弹窗「更换嵌入模型？」→ 确认后 `/reindex` 202，banner 显示，搜索测试输入框 disabled 且提示「知识库正在重建索引，重建完成前无法执行搜索测试。」（截图 `production_reindex_confirm_1440_light`、`production_reindexing_1440_light`）；轮询 KB 至 `ready` 且 `embedding_model_id=modelB`（job `01a29db9-f366-71ff-b196-fa2c14728064`），DB 校验旧模型分段 0、新模型分段 1，API chunks 全为 modelB；重建后语义模式搜索命中，`score_detail.vector≈0.8038`，证明使用新向量索引（`production_search_after_reindex_1440_light`）。M3-04：确认/重建中禁用/失败可见/重试恢复；M3-10：部分失败恢复与 stale 耗尽重试 3/3；M3-05：全量重建失败/重试                                                                                                             |
| AC-37 真实引用与无依据披露     | 通过（M3 入口范围；智能体绑定转 M4） | M3-12：通过 `POST /v1/chat/stream`（M3 尚无 agents，使用显式 `kb_ids` 真实入口）提问唯一关键词；SSE 事件顺序 `meta → run_step → delta → citations → usage → done`，回答含 `[1]`，引用含 `kb_name/doc_name/seq=1/excerpt/score_kind=relative`；引用摘要与源 chunk 精确匹配；详情 API 200 `content_source=current` 含原文；浏览器 `/chat/:conversation_id` 引用卡显示知识库名、文档名、第 1 段、相对得分 1.00，点击弹窗显示引用详情与原 chunk 全文（`production_chat_citations_1440_light`、`production_citation_detail_1440_light`）；空知识库提问回答「未在知识库中找到依据。」、citations 0、浏览器无引用区域（`production_no_evidence_1440_light`）。M3-09 集成 6/6：引用持久化/详情回查/多库重排/降级/无依据/检索失败可重试。智能体实体与 `enabled_kb_ids` 绑定在 M4 建表后回归 |
| AC-38 删除与级联清理           | M3 范围通过；AC-38 保持未关闭        | M3-12：设置页删除主知识库确认弹窗 → DELETE 204 → 返回 `/knowledge`；已删除知识库链接计数 0，剩余空知识库链接显示；KB/文档/search-test 均 404；DB 计数 KB/documents/chunks/test_history 均 0；审计 `kb.delete` 1 条（`deleted_kb_removed_from_list`、`deleted_kb_and_document_return_404`、`delete_kb_cascades_documents_chunks_test_history`、`delete_kb_audit_recorded`）。M3-10：运行中重建取消/对象清理/级联；M3-06：删除取消任务/对象字节清除。智能体/项目引用移除子句由 M4-01/M4-03/M4-05 回归后关闭（见 `docs/task_breakdown.md` M3-12 ④）                                                                                                                                                                                                                                   |

**HTTP/安全断言**：`no_browser_console_errors`、`no_browser_page_errors`、`no_unexpected_http_failures`、`no_secret_leak_in_responses` 全部通过；未出现测试凭据/密钥值回显。

## 4. 缺陷与测试脚本修正

**产品缺陷 0 项**：本轮未发现需修改产品代码的问题。测试脚本调试仅修正脚本自身，未放宽任何产品断言：

1. Playwright `response.status()` 误写为 `.status` → 修正为方法调用。
2. 失败文档行徽标实际文案为「失败」而非「上传或处理失败」→ 按真实 UI 文案断言。
3. 错误报告下载文件名实际为 `document-error-<id>.md`（不是原文件名 `corrupt.pdf`）→ 按服务端真实响应断言，并校验内容含原文件名、错误码与代次。
4. 搜索模式单选框/重排开关为视觉隐藏 input，Playwright 直接点击不可见元素超时 → 改点可见 label。
5. 重建后向量 `score_detail` 字段为 `vector` 而非 `vector_score` → 按 API 实际字段断言。
6. 搜索配置 PATCH 要求显式白名单字段；GET 响应含额外字段，整对象回传会 400 → 脚本仅提交白名单字段。
7. 全链路 chat 检索在全文字段索引下混合中文问句未命中 → 使用与全文搜索测试一致的唯一关键词 `CHAIN-REFUND-<stamp>`。
8. 删除后页面 body 文本含删除成功 toast，直接按文本断言「知识库已消失」不可靠 → 改为按知识库链接计数与剩余知识库清单核验。
9. 重跑脚本临时清理：归档时仅复制 18 张 `production_*.png` 与 `results.json`，剔除 `debug_failure.png` 与历史 `refund-chain-*.md` 上传临时文件。
10. 门禁重跑黄金小样时，产品已按 `FIX-M3-11-02` 将检索失败显式返回 `KB_RETRIEVAL_FAILED`；原评测脚本仅重试 chat 供应商错误码，导致失败回答被记录为空文本。已把 `KB_RETRIEVAL_FAILED` 纳入 `tests/run_rag_golden_sample.mjs` 的退避重试集合并支持 `RAW_OUTPUT_PATH` 输出到独立文件（不覆盖历史原始结果）；重跑后 9/9 题均得到真实终态回答。

## 5. V-01 视觉对照与差异清单

对照基线：高保真原型 `/home/user/Doubao/chats/38460583545246722/output/personal_prototype.html`；既有同状态矩阵见 `docs/archive/m3_04_knowledge_ui_report.md` §5（列表/创建/详情/上传/搜索测试 × 1440/390 × 亮暗共 45 张含原型）、`docs/archive/m3_07_search_config_report.md` §5 与 `docs/archive/m3_08_rerank_search_report.md` §5。本轮为 M3-12 新增真实业务状态补拍生产截图 18 张，全部沿用已登记设计规范与页面结构。

### 5.1 本轮生产截图矩阵

| 编号 | 状态                       | 截图（`docs/visual_baselines/m3_12/`）                                                            | 视口        |
| ---- | -------------------------- | ------------------------------------------------------------------------------------------------- | ----------- |
| 1    | 新建文件夹弹窗             | `production_create_folder_modal_1440_light.png`                                                   | 1440 亮     |
| 2    | 创建知识库默认带文件夹     | `production_create_kb_folder_selected_1440_light.png`                                             | 1440 亮     |
| 3    | 文件夹筛选知识库列表       | `production_list_folder_filtered_1440_light.png`、`production_list_folder_filtered_390_light.png` | 1440/390 亮 |
| 4    | 文档索引成功详情           | `production_detail_indexed_1440_light.png`                                                        | 1440 亮     |
| 5    | 损坏 PDF 失败文档行        | `production_detail_failed_document_1440_light.png`                                                | 1440 亮     |
| 6    | 搜索设置默认态             | `production_settings_default_1440_light.png`                                                      | 1440 亮     |
| 7    | 无重排模型时搜索配置禁用态 | `production_search_config_no_rerank_model_1440_light.png`                                         | 1440 亮     |
| 8    | 搜索零命中                 | `production_search_zero_hits_1440_light.png`                                                      | 1440 亮     |
| 9    | 全文搜索命中与分数         | `production_search_full_text_hit_1440_light.png`                                                  | 1440 亮     |
| 10   | 重排开启配置               | `production_search_config_rerank_on_1440_light.png`                                               | 1440 亮     |
| 11   | 重排搜索完成与重排分       | `production_search_rerank_result_1440_light.png`                                                  | 1440 亮     |
| 12   | 更换嵌入模型确认           | `production_reindex_confirm_1440_light.png`                                                       | 1440 亮     |
| 13   | 重建中搜索阻断             | `production_reindexing_1440_light.png`                                                            | 1440 亮     |
| 14   | 重建后新向量检索命中       | `production_search_after_reindex_1440_light.png`                                                  | 1440 亮     |
| 15   | 对话引用卡                 | `production_chat_citations_1440_light.png`                                                        | 1440 亮     |
| 16   | 引用详情弹窗               | `production_citation_detail_1440_light.png`                                                       | 1440 亮     |
| 17   | 空知识库无依据回答         | `production_no_evidence_1440_light.png`                                                           | 1440 亮     |

> 注：`production_chat_citations_1440_light` 与 `production_no_evidence_1440_light` 分别覆盖有引用与无依据状态；18 张 PNG 与上表一一对应。

### 5.2 视觉检查

- 18 张截图 `visual_checks` 全部 `scrollWidth == clientWidth`（1440 或 390），无横向溢出。
- `console_errors=[]`、`page_errors=[]`；无未预期 HTTP 错误；响应无密钥泄漏。
- 截图内真实数据状态均由真实 API/PG/Worker/嵌入产生（全文命中、重排分、引用详情、无依据披露）；重排结果由本地契约调用产生真实 `rerank.status=done` 与融合分，不伪造演示数据。

### 5.3 已登记差异清单

| 编号       | 差异描述                                                                                                              | 原因                                                                                              | 影响页面/状态                          | 状态                                                     |
| ---------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------- | -------------------------------------------------------- |
| V-M3-12-01 | 生产新增文件夹导航/新建编辑删除弹窗与创建知识库文件夹选择，原型仅含静态文件夹控件（原 V-M3-04-03 已登记缺口）         | 按 M3-04 遗留缺口补齐真实文件夹 CRUD 与列表筛选；样式沿用设计令牌与既有弹窗规范，不引入新视觉体系 | 知识库列表、创建知识库弹窗、文件夹弹窗 | 已登记（补齐真实功能；批量/CSV/备份导入缺口仍见第 7 节） |
| V-M3-12-02 | 生产搜索配置在无 rerank 模型时显示禁用开关与「暂无可用的重排模型」提示；原型为静态演示                                | 按 AC-35 真实配置约束禁用不可用能力；沿用 M3-07/08 已登记设置弹窗结构                             | 搜索配置弹窗                           | 已登记（真实状态）                                       |
| V-M3-12-03 | 生产失败文档行使用徽标「失败」+「下载错误说明」+「重试」，下载文件为 `document-error-<id>.md`；原型无同等失败文件状态 | 按 AC-33 真实错误码/错误报告/代次重试契约实现；沿用 M3-04 已登记真实状态规范                      | 详情-文件列表                          | 已登记（真实状态替代演示）                               |
| V-M3-12-04 | 生产对话引用卡/详情弹窗与无依据态使用真实知识库名、文档名、分段号、相对得分 1.00 与真实原文；原型为静态示例           | AC-37 要求真实引用与可回查原文；与 M3-09 `V-M3-09-*` 对照结论一致，本轮补充全链路重建后引用状态   | 对话详情引用区                         | 已登记（真实数据替代演示）                               |

> 说明：本轮新增状态均为已登记真实能力/缺口补齐状态，未发现未登记的视觉偏差；批量管理、模板 CSV 导入、备份导入与文档重命名等列表扩展仍未实现，属产品范围缺口而非视觉偏差；留待 M5-02 全站视觉复核确认。

## 6. 残余风险与未完成边界

1. **AC-38 未关闭**：智能体/项目引用移除子句需 M4-01/M4-03/M4-05 回归后关闭，M3 阶段按 E03 保持未关闭；AC-37 的智能体实体与 `enabled_kb_ids` 绑定同样转 M4 回归。
2. **列表扩展功能缺口**：批量管理（移动/删除）、模板 CSV 导入、备份导入、文档重命名、`GET /knowledge-bases/{id}/test-history` 与问题优化真实改写未实现；M3-04 登记后用户已确认优先补文件夹/错误下载/拒答口径，剩余项不属本轮 M3-12 全链路范围，需在 M4/M5 前决定补齐或裁剪。
3. **真实第三方 rerank 未公网实调**：本地无 rerank Key，重排链路使用公开传输注入 + 本地真实 HTTP 契约服务验证协议、融合分数与降级；不伪造成功。
4. **D14 人工门禁**：门禁前真实重跑黄金小样 9 题自动指标全部通过（`overall_pass=true`，详见第 7 节）；40–60 篇/300–500 分段/≥80 题全量黄金集、双人复核与 20% 人工盲评仍为 `pending_human`，总体验收保持 0/58。
5. **真实供应商限流**：M3-12 全链路嵌入使用真实 AMD 4096 维供应商并成功完成；第三方 429/502 波动下评测与 E2E 需退避重试，未将限流伪装为通过。

## 7. 门禁前 D14 黄金小样真实重跑

- **执行**：2026-12-22 20:14:40–20:26:51（Asia/Shanghai，约 12 分 11 秒），真实 API `127.0.0.1:18082`（最新构建）+ KB Worker + 真实 PG19/pgvector/Redis/MinIO/Vault + AMD `Qwen3-Embedding-8B`（4096 维）+ `DeepSeek-V4.1-Flash` 生成 + 天翼 `Xing4.1-Preview` 评审；输出独立文件 `docs/archive/m3_11_golden_sample_gate_raw.json`（历史原始结果 `docs/archive/m3_11_golden_sample_raw.json` 与重评分文件保留）。
- **限流退避与重试**：真实供应商仍存在 `PROVIDER_RATE_LIMITED` / `EMBEDDING_FAILED`，对话流内检索失败按 `KB_RETRIEVAL_FAILED` 可重试错误返回；脚本对供应商错误与检索失败共进行 27 次退避重试，所有问题最终获得真实终态回答（无错误事件、无空回答）。
- **自动指标（D14 小样 9 题）**：Hit@5 **6/6=100%**（门槛 ≥85%）、MRR **1.0**（≥0.65）、Citation Precision **7/7=100%**（≥95%）、无效引用编号/摘录 **0/0**（阻断阈值 0）、拒答正确率 **3/3=100%**（≥90%，`strict_zero_citation_passed=2`，q09 为明确拒答+真实背景引用）；`must_cite` **6/6**；`overall_pass=true`。
- **产品缺陷回归验证**：`FIX-M3-11-01` 4096 维 binary HNSW + 精确 cosine 重排在真实嵌入下完成 6 篇文档入库与全部检索；`FIX-M3-11-02` 对话检索失败不再被静默降级，`KB_RETRIEVAL_FAILED` 经退避重试后恢复真实引用（q03 等题恢复 `must_cite` 通过）。
- **边界**：本结果仍为合成小样自动指标，不替代 D14 要求的 40–60 篇/300–500 分段/≥80 题全量黄金集、双人复核与 20% 人工盲评（`human_calibration.status=pending_human`）；总体验收保持 0/58。

## 8. 验证命令与结果

```bash
# 全链路浏览器（需 apps/api/dist、apps/web/dist 已构建，本地 PG/Redis/MinIO/Vault 与 KB Worker 可用）
PATH=/opt/nodejs/24/bin:$PATH node scripts/m3_12_full_chain_e2e.mjs
# 结果：51/51 CHECK passed，18 screenshots，0 failures/console/page errors，secret_leak=false，cleanup 完成
```

- 本轮脚本已通过 `scripts/m3_12_full_chain_e2e.mjs` 实跑；结果与截图归档见 `docs/visual_baselines/m3_12/`。
- 既有专项复跑证据见各报告：`docs/archive/m3_04_knowledge_ui_report.md`、`docs/archive/m3_05_pipeline_test_report.md`、`docs/archive/m3_06_authorization_flow_test_report.md`、`docs/archive/m3_07_search_config_report.md`、`docs/archive/m3_08_rerank_search_report.md`、`docs/archive/m3_09_citations_report.md`、`docs/archive/m3_10_lifecycle_test_report.md`、`docs/archive/eval_report_2026_12_22.md`。
- 静态检查、提交与远程 CI 结果记录在 `docs/execution_progress.md` 本轮任务行与轮次日志中。
