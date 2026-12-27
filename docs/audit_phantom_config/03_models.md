# 03 · 模型服务模块配置真实性核验

**结论**：2 处弱假（K8 上下文长度 P2、K9 `supports_streaming` P3），12 个字段行已确认真实，1 项半真实（`reasoning_levels` 只提供选项、不驱动请求，见 02 的 K4）。供应商与模型主字段都被网关真实使用，"弱"在能力声明与运行时行为没有完全对齐。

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

| 字段 | ① 请求体 | ② 落库 | ③ 业务读取 | 判定 |
|---|---|---|---|---|
| `vendor_option`（厂商） | 有 | `providers` | `runtimeBaseUrl`（`apps/api/src/models/provider_models.service.ts:319`）与 `PROVIDER_BY_VENDOR` 决定地址与鉴权形态 | 真实 |
| `base_url`（自定义地址） | 有 | 同上 | `runtimeBaseUrl` 覆盖厂商默认（同 `:319`，调用点 `:626/949`，另有 `:1102/1139/1213/1535`），出站前经 `outbound_url` 做 SSRF 校验 | 真实 |
| `alias`（别名） | 有 | 同上 | 展示层 | 真实（纯展示） |
| `api_key` | 有 | 信封加密（`credential_ciphertext/iv/tag/dek` 等） | chat / kb / worker 出站前解密注入 | 真实 |
| `key_status`（active/invalid/disabled） | 有 | 同上 | 校验模型可用性时先判 `key_status !== 'active'` 即拒（`apps/api/src/kb/knowledge_bases_service.ts:665-672` 同类判定；对话侧 `resolveChatModel` 同源） | 真实 |

### B. 模型与能力声明（`capabilities`）

| 字段 | 界面 | 读取点 | 判定 |
|---|---|---|---|
| `name` / `model_key` / `type` | 添加模型 | 出站 `model` 字段；`type` 决定可绑定场景（chat/embedding/rerank） | 真实 |
| `status`（enabled/disabled） | 模型卡开关 | 选择器与网关过滤（`apps/api/src/kb/knowledge_bases_service.ts:665-672`） | 真实 |
| `max_output_tokens` | 能力折叠区 | `apps/api/src/chat/chat.service.ts:1597-1607` 作为 `max_tokens` 上限裁剪 | 真实 |
| `supports_tools` | 同上 | `apps/api/src/tools/tool_loop_runtime.ts:485`、`apps/api/src/agents/agents_service.ts:404` 双向拦截 | 真实 |
| `supports_temperature` / `temperature_min/max/step` | 同上 | `apps/api/src/chat/chat.service.ts:1590-1596`（仅 `supports_temperature` 为真才透传）+ 前端范围提示 | 真实 |
| `supports_vision` | 同上 | 「图片理解模型」下拉的 SQL 过滤（`apps/api/src/kb/knowledge_bases_service.ts:659`）；但下游 VLM 链路未实现（01 的 K3） | 真实（声明有效，链路已判死） |
| `embedding_dim` | 添加嵌入模型 | `apps/worker/src/kb_embedding.ts:137-156` 校验并作为向量维度；写入 `kb_chunks.embedding_dim`（`apps/worker/src/kb_ingest.ts:455-460`）；检索按维度过滤（`apps/api/src/kb/kb_retrieval.ts:230/278`） | 真实 |
| `reasoning_levels` | 能力折叠区 | 只作为智能体档位选项来源，不驱动请求 | 半真实（见 02 的 K4） |
| `context_window` | 能力折叠区「上下文长度」 | 仅两处：`apps/api/src/models/models_validation.ts:92-95`（最大输出 ≤ 上下文的校验）、`apps/web/src/features/models/constants.ts:71-72`（卡片副标题展示）；不参与上下文预算/截断 | **弱假 K8** |
| `supports_streaming` | **无界面** | 仅 schema（`apps/api/src/models/models_validation.ts:86`）与契约（`packages/contracts/src/models.ts:129`），无读取方 | **弱假 K9** |

---

## 二、不成立项（每条给出唯一结局与验收）

### K8 · 「上下文长度」填了不约束上下文（P2 · 类型②弱）

- **现象**：填 128000 与填 8000，对话上下文预算完全一样——预算由历史条数与 token 估算决定，与 `context_window` 无关。
- **证据链**：`grep -rn context_window apps packages` 仅命中 `apps/api/src/models/models_validation.ts:75/92-95`（schema + 输出上限校验）与 `apps/web/src/features/models/constants.ts:71-72`、`apps/web/src/features/models/model_form_modal.tsx:126/133`（提示与展示）；`apps/api/src/chat/chat.service.ts` 的装配不读该键（历史条数由 `HISTORY_LIMIT` 决定，见 02 的 K5）。
- **三问判定**：请求体有 ✓ / schema 收 ✓ / 落库 ✓ / 业务读取"只用于另一项校验" → ②弱。
- **影响面**：用户以为"填小了会被拒绝或截断"，实际仍可能超发；填大了也不会获得更多上下文。
- **处置**（二选一，批次 A 优先）：
  - **下线**：删该输入框与 schema 键（`max_output_tokens` 的校验随之改为不依赖 `context_window`），卡片副标题去掉"上下文"。
  - **接线（批次 B）**：`resolveChatModel` 一并返回 `context_window`，作为 prompt 装配硬上限（超限从最旧历史开始丢，并在引用面板提示"已裁剪 N 条历史"）；与 02 的 K4 `context_tier` 合并实现（档位本质就是"上下文预算"）。
- **验收**：下线 → 表单无该输入，`grep context_window apps` 只剩契约清理残留；接线 → 设 `context_window=2000` 后长对话出现明确裁剪提示，且不再发送超长 prompt。
- **守卫**：`CAPABILITY_CONSUMERS` 表（见第四章）——`context_window` 若保留，必须登记到"prompt 预算"而非"仅校验"。

### K9 · `supports_streaming` 是死字段（P3 · 类型②弱）

- **现象**：库里能写，界面看不见，行为恒为流式。
- **证据链**：`apps/api/src/models/models_validation.ts:86` 是唯一 schema 命中；`packages/contracts/src/models.ts:129/145` 是契约；`apps/api/src/models/provider_adapter.ts:610` 对话请求恒 `stream: true`（注意：`:489-490` 的 `stream: false` 是"密钥校验 1-token 探针"，与对话路径无关，不能混为一谈）。
- **三问判定**：请求体（API）有 ✓ / schema 收 ✓ / 落库 ✓ / 业务读取 ✗ → ②弱。
- **影响面**：如果有非流式供应商，配置者会以为填 false 就能切换，实际仍然按流式发请求并解析 SSE。
- **处置（批次 A）**：从 schema 与契约删除该键；若确实需要支持非流式供应商，改为在适配器按它切换并补 mock 测试（批次 B）。清理时同步 `apps/web/src/api/api_types.ts` 与导出/导入兼容（旧数据带该键不应导入失败）。
- **验收**：删除后 `grep -rn supports_streaming apps packages` 零命中；导入一份含该键的旧归档仍成功（忽略未知键）。
- **守卫**：能力键集合测试（同 `CAPABILITY_CONSUMERS`）——schema 键必须出现在消费表，否则红。

---

## 三、已确认真实的关键点（回归基线）

1. 密钥信封加密，解密失败给"到模型服务更新密钥"的可执行提示。
2. 出站地址统一走 `safeHttpRequest` + SSRF 校验，`base_url` 覆盖后仍受同一套校验。
3. `resolveChatModel` 三级回落（请求指定 → 用户默认 → 最早启用）与结构化"不可用"错误（含 `action.route = /models`，`apps/api/src/models/provider_models.service.ts:533-575`）。
4. 模型删除前的引用守卫：知识库 `agent_model_id`/`vlm_model_id`、智能体 `model_id`、默认模型 `default_model_id` 都会阻止删除（`apps/api/src/models/provider_models.service.ts:429-444`）。
5. 能力校验有真实失败路径：档位非法、最大输出大于上下文、温度超出区间均返回字段级错误。

## 四、守卫建议

1. **`CAPABILITY_CONSUMERS`**：键 → 消费文件:行 的表，测试断言"schema 键集合 === 表键集合"；新增键不登记即红。K8/K9 处置后同步删表项。
2. **`context_window` 生效用例**（若选接线）：极小上下文 + 多轮历史 → prompt 被裁剪且响应带裁剪标记。
3. **死键清理**：删 `supports_streaming` 时同步契约、`api_types.ts`、导出导入兼容。

## 五、闭环自检

- 计数：字段行 15 行（供应商 5 + 能力 10）＝ 真实 12 行 + 半真实 1 行 + 弱假 2 行。
- 结构：K8/K9 均含 现象 / 证据链 / 三问 / 影响 / 处置 / 验收 / 守卫；K9 特别注明"密钥探针 stream:false"不属于同一路径，避免误读。
- 归属：K8（A 下线 或 B 接线）、K9（A）。
- 交叉引用：K8 ↔ 02 的 K4（`context_tier` 与 `context_window` 是同一件事的两种表达，建议合并处置，避免修两遍）；`supports_vision` ↔ 01 的 K3。
