# 03 · 模型服务模块配置真实性核验

**结论**：本批（第三批）已收口——两个弱假全部接线为真：03-1 `context_window` 驱动上下文裁剪（`apps/api/src/chat/context_budget.ts`）、03-2 `supports_streaming` 驱动流式/非流式两条上游路径（`apps/api/src/models/provider_adapter.ts`）；同时补齐嵌入批预算 03-3（`max_batch_size`／`max_batch_tokens`，`apps/worker/src/kb_embedding.ts`）。能力键消费表 + 键集合守卫已落地（`apps/api/src/models/model_capability_consumers.ts`／`.test.ts`）。仍有一项半真实：`reasoning_levels` 只提供选项、不驱动请求（见 02 的 02-1，按用户拍板不并入本批）。

**入口**：`/models`（供应商卡片、模型卡片、「添加供应商」「添加模型」「密钥校验/更换」弹窗）
**代码**：`apps/web/src/features/models/*`、`apps/api/src/models/*`、`packages/contracts/src/models.ts`

**复现命令**：

```bash
grep -rn "context_window" apps packages --include=*.ts --include=*.tsx | grep -v '\.test\.'
grep -rn "supports_streaming" apps packages --include=*.ts --include=*.tsx | grep -v '\.test\.'
grep -n "stream" apps/api/src/models/provider_adapter.ts | sed -n 1,12p
```

---

## 一、逐字段核验

### A. 供应商（5 项真实）

| 字段                                    | ① 请求体 | ② 落库                                            | ③ 业务读取                                                                                                                                           | 判定           |
| --------------------------------------- | -------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| `vendor_option`（厂商）                 | 有       | `providers`                                       | `runtimeBaseUrl`（`apps/api/src/models/provider_models.service.ts:320-322`）与 `PROVIDER_BY_VENDOR` 决定地址与鉴权形态                               | 真实           |
| `base_url`（自定义地址）                | 有       | 同上                                              | `runtimeBaseUrl` 覆盖厂商默认（同 `:320-322`，调用点 `:628/951`，另有 `:1104/1141/1215/1537`），出站前经 `outbound_url` 做 SSRF 校验                 | 真实           |
| `alias`（别名）                         | 有       | 同上                                              | 展示层                                                                                                                                               | 真实（纯展示） |
| `api_key`                               | 有       | 信封加密（`credential_ciphertext/iv/tag/dek` 等） | chat / kb / worker 出站前解密注入                                                                                                                    | 真实           |
| `key_status`（active/invalid/disabled） | 有       | 同上                                              | 校验模型可用性时先判 `key_status !== 'active'` 即拒（`apps/api/src/kb/knowledge_bases_service.ts:918-925` 同类判定；对话侧 `resolveChatModel` 同源） | 真实           |

### B. 模型与能力声明（`capabilities`）

| 字段                                                | 界面                          | 读取点                                                                                                                                                                                                     | 判定                          |
| --------------------------------------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| `name` / `model_key` / `type`                       | 添加模型                      | 出站 `model` 字段；`type` 决定可绑定场景（chat/embedding/rerank）                                                                                                                                          | 真实                          |
| `status`（enabled/disabled）                        | 模型卡开关                    | 选择器与网关过滤（`apps/api/src/kb/knowledge_bases_service.ts:918-925`）                                                                                                                                   | 真实                          |
| `max_output_tokens`                                 | 能力折叠区                    | `apps/api/src/chat/agent_model_params.ts:63-73` 作为 `max_tokens` 上限裁剪                                                                                                                                 | 真实                          |
| `supports_tools`                                    | 同上                          | `apps/api/src/tools/tool_loop_runtime.ts:485`、`apps/api/src/agents/agents_service.ts:462` 双向拦截                                                                                                        | 真实                          |
| `supports_temperature` / `temperature_min/max/step` | 同上                          | `apps/api/src/chat/agent_model_params.ts:56-62`（仅 `supports_temperature` 为真才透传）+ 前端范围提示                                                                                                      | 真实                          |
| `supports_vision`                                   | 同上                          | 「图片理解模型」下拉的 SQL 过滤（`apps/api/src/kb/knowledge_bases_service.ts:919`）；但下游 VLM 链路未实现（01 的 01-2）                                                                                   | 真实（声明有效，链路已判死）  |
| `embedding_dim`                                     | 添加嵌入模型                  | `apps/worker/src/kb_embedding.ts:144-164` 校验并作为向量维度；写入 `kb_chunks.embedding_dim`（`apps/worker/src/kb_ingest.ts:590-595`）；检索按维度过滤（`apps/api/src/kb/kb_retrieval.ts:245/278`）        | 真实                          |
| `reasoning_levels`                                  | 能力折叠区                    | 只作为智能体档位选项来源，不驱动请求                                                                                                                                                                       | 半真实（见 02 的 02-1）       |
| `context_window`                                    | 能力折叠区「上下文长度」      | `apps/api/src/chat/context_budget.ts:26` 读窗口 → `trimHistoryForContext` 从最旧裁剪历史、`meta.history_trimmed` 与 `run_step:context_trim` 上报；另 `apps/worker/src/kb_qa_extract.ts:202` 用于问答对分片 | 真实（本批接线，原弱假 03-1） |
| `supports_streaming`                                | 能力折叠区「支持流式」三态    | `apps/api/src/chat/chat.service.ts:2291` 取值 → `apps/api/src/models/provider_adapter.ts:211` 决定 `stream:true/false` 与一次性补全解析                                                                    | 真实（本批接线，原弱假 03-2） |
| `max_tokens`                                        | 嵌入区块「单条最大 Tokens」   | `apps/worker/src/kb_embedding.ts:212` 读取并校验单条输入上限                                                                                                                                               | 真实                          |
| `max_batch_size`                                    | 嵌入区块「单请求最多条数」    | `apps/worker/src/kb_embedding.ts:214` 读取 → `resolveEmbedBatchCount` 切批；未配置回落 32、硬上限 2048                                                                                                     | 真实（本批新增 03-3）         |
| `max_batch_tokens`                                  | 嵌入区块「单请求合计 Tokens」 | `apps/worker/src/kb_embedding.ts:217` 读取 → `planEmbedBatches` 按累计 token 提前拆批                                                                                                                      | 真实（本批新增 03-3）         |

---

## 二、不成立项（每条给出唯一结局与验收）

### 03-1 · 「上下文长度」填了不约束上下文（P2 · 类型②弱）

- **现象**：填 128000 与填 8000，对话上下文预算完全一样——预算由历史条数与 token 估算决定，与 `context_window` 无关。
- **证据链**：`grep -rn context_window apps packages` 仅命中 `apps/api/src/models/models_validation.ts:81/111-120`（schema + 输出上限校验）与 `apps/web/src/features/models/constants.ts:75-76`、`apps/web/src/features/models/model_form_modal.tsx:174/133`（提示与展示）；`apps/api/src/chat/chat.service.ts` 的装配不读该键（历史条数由 `HISTORY_LIMIT` 决定，见 02 的 02-2）。
- **三问判定**：请求体有 ✓ / schema 收 ✓ / 落库 ✓ / 业务读取"只用于另一项校验" → ②弱。
- **影响面**：用户以为"填小了会被拒绝或截断"，实际仍可能超发；填大了也不会获得更多上下文。
- **处置（已实施）**：`resolveChatModel` 已返回 `modelCapabilities`；新增 `apps/api/src/chat/context_budget.ts`（`chatContextBudgetFromCapabilities` + `trimHistoryForContext`），对话装配按 `context_window − max_output_tokens − 非历史部分 − 256 安全余量` 从最旧裁剪，`HISTORY_LIMIT=20` 仅作条数上限；裁剪后不以 assistant 开头。响应侧 `meta.history_trimmed` 带裁剪条数，`run_step:{step:'context_trim',label:'已裁剪 N 条历史'}` 作为引用面板提示行并随消息持久化。与 02 的 02-1 `context_tier` 未合并（用户拍板本批不并）。
- **验收**：`apps/api/src/chat/context_budget.test.ts` 6 例——无窗口不裁、超预算从最旧裁、悬空 assistant 一并裁、预算为负全裁、安全余量计入；`tests` 全绿。真实对话设 `context_window=2000` 后长历史出现「已裁剪 N 条历史」。
- **守卫**：`MODEL_CAPABILITY_CONSUMERS.context_window` 指向 `apps/api/src/chat/context_budget.ts:26`（prompt 预算）与 `apps/worker/src/kb_qa_extract.ts:202`，守卫用例核对文件存在、行号有效且该行出现键名。

### 03-2 · `supports_streaming` 是死字段（P3 · 类型②弱）

- **现象**：库里能写，界面看不见，行为恒为流式。
- **证据链**：`apps/api/src/models/models_validation.ts:86` 是唯一 schema 命中；`packages/contracts/src/models.ts:129/145` 是契约；`apps/api/src/models/provider_adapter.ts:219-237` 对话请求恒 `stream: true`（注意：`:622-623` 的 `stream: false` 是"密钥校验 1-token 探针"，与对话路径无关，不能混为一谈）。
- **三问判定**：请求体（API）有 ✓ / schema 收 ✓ / 落库 ✓ / 业务读取 ✗ → ②弱。
- **影响面**：如果有非流式供应商，配置者会以为填 false 就能切换，实际仍然按流式发请求并解析 SSE。
- **处置（已实施）**：`provider_adapter` 新增 `ChatStreamCallOptions.stream`（默认 true）；`supports_streaming === false` 时走 `chatCompletionChunks` 一次性补全，把整段响应拆成与流式等价的 chunks（文本/推理/工具调用/结束原因/用量），上层工具循环与 SSE 输出无需分支；`chat.service` 按 `modelCapabilities.supports_streaming !== false` 传参。能力折叠区新增「支持流式」三态 select（未配置/支持/不支持），嵌入模型禁用。
- **验收**：`apps/api/src/models/provider_adapter_nonstream.test.ts` 3 例——`stream:false` 上游收非流式请求且 chunk 顺序为文本→结束→用量、工具调用整段转递增 index 的 `tool_call_delta` 并推断 `tool_calls` 结束原因、错误 payload 映射 `CONTENT_POLICY_BLOCKED`；流式原有用例（`provider_adapter_stream.test.ts`／`provider_adapter.test.ts`）保持全绿。
- **守卫**：能力键集合测试——`capabilitiesSchema.shape` 键集合 === `CAPABILITY_KEYS` === `MODEL_CAPABILITY_CONSUMERS` 键集合，新增键不登记即红。

### 03-3 · 嵌入批预算两个新字段（B 段 · 本批新增）

- **现象**：`kb_embedding` 单请求批大小硬写 32（clamp 到 64），无视厂商单请求条数/合计 token 限制，超限供应商会整批 400。
- **证据链**：原 `apps/worker/src/kb_embedding.ts` 的 `embedTextsWithUsage` 用 `Math.min(64, input.batchSize ?? 32)` 切批，能力里没有批预算字段。
- **处置（已实施）**：契约 `CAPABILITY_KEYS` 与 `ModelCapabilities` 增 `max_batch_size`／`max_batch_tokens`；`capabilitiesSchema` 收 `max_batch_size`（1–2048 整数）与 `max_batch_tokens`（≥1），`superRefine` 要求「设合计 token 前必须先设条数」，`modelCreateSchema` 增「非 embedding 不得设置两项」；worker 新增 `EMBED_BATCH_HARD_MAX=2048`、`readPositiveIntCapability`、`resolveEmbedBatchCount`（模型值优先 → 调用方 → 默认 32，硬上限 2048）、`planEmbedBatches`（条数 + 累计 token 双预算，单条超预算独占一批）；`kb_ingest`／`kb_reindex` 两处调用传入 `connection.maxBatchSize/maxBatchTokens`；前端嵌入区块新增两输入（1–2048 校验、合计 token 需先填条数）。
- **验收**：`apps/worker/src/kb_embedding.test.ts` 8 例（含条数拆批、token 提前拆批、单条超预算独占、能力读取拒绝非法值与超上限）；`models_validation.test.ts` 覆盖非嵌入设置两项被拒。
- **守卫**：`MODEL_CAPABILITY_CONSUMERS.max_batch_size` → `apps/worker/src/kb_embedding.ts:214`、`max_batch_tokens` → `:217`。

## 三、已确认真实的关键点（回归基线）

1. 密钥信封加密，解密失败给"到模型服务更新密钥"的可执行提示。
2. 出站地址统一走 `safeHttpRequest` + SSRF 校验，`base_url` 覆盖后仍受同一套校验。
3. `resolveChatModel` 三级回落（请求指定 → 用户默认 → 最早启用）与结构化"不可用"错误（含 `action.route = /models`，`apps/api/src/models/provider_models.service.ts:534-576`）。
4. 模型删除前的引用守卫：知识库 `agent_model_id`/`vlm_model_id`、智能体 `model_id`、默认模型 `default_model_id` 都会阻止删除（`apps/api/src/models/provider_models.service.ts:389-449` 的 `cleanupReferences`；**2026-12-29 现状更正**：嵌入/重排模型被知识库引用时改由 `apps/api/src/models/model_reference_guard.ts:44-54` 抛 `409 MODEL_IN_USE` 阻断，删除入口 `provider_models.service.ts:1475-1481`；对话模型、`agent_model_id`/`vlm_model_id`、默认模型与智能体引用改为 `cleanupReferences` 置空并回填默认模型 `:1483`）。
5. 能力校验有真实失败路径：档位非法、最大输出大于上下文、温度超出区间均返回字段级错误。

## 四、守卫建议

1. **`CAPABILITY_CONSUMERS`**（已落地）：`apps/api/src/models/model_capability_consumers.ts` 的 `MODEL_CAPABILITY_CONSUMERS`（16 键 → 消费文件:行），`model_capability_consumers.test.ts` 断言 schema 键集合 === 契约 `CAPABILITY_KEYS` === 表键集合，且每个消费点文件存在、行号未越界、该行确实出现键名；新增键不登记即红。
2. **`context_window` 生效用例**（若选接线）：极小上下文 + 多轮历史 → prompt 被裁剪且响应带裁剪标记。
3. **死键清理**：删 `supports_streaming` 时同步契约、`api_types.ts`、导出导入兼容。

## 五、闭环自检

- 计数：字段行 17 行（供应商 5 + 能力 12）＝ 真实 16 行 + 半真实 1 行（`reasoning_levels`）；原弱假 03-1/03-2 已接线为真，新增 03-3 两字段。
- 结构：03-1/03-2 均含 现象 / 证据链 / 三问 / 影响 / 处置 / 验收 / 守卫；03-2 特别注明"密钥探针 stream:false"不属于同一路径，避免误读。
- 归属：均属第三批（模型服务）：03-1 后端 + 提示行、03-2 后端 + 能力折叠区三态开关、03-3 后端 + 嵌入区块两输入；02-1 按用户拍板不并入。
- 交叉引用：03-1 ↔ 02 的 02-1（`context_tier` 与 `context_window` 是同一件事的两种表达，建议合并处置，避免修两遍）；`supports_vision` ↔ 01 的 01-2。
