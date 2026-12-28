# 「添加模型」弹窗字段与提示体系：与时俱进核查

- 检查日期：2026-12-28
- 检查对象：`apps/web/src/features/models/model_form_modal.tsx`（添加/编辑模型弹窗）、`apps/web/src/features/models/provider_wizard.tsx`（供应商弹窗，同族）
- 核查口径：以一手来源（官方设计体系、厂商 API 官方文档）对照本项目字段面与提示做法；每条标信息日期与证据等级。A＝官方文档/标准，B＝官方组织手册，C＝推断。「未获取」＝本次未取到原文。
- 边界：本文件只做核查与缺口登记，不擅自扩大改动范围；是否纳入当前批次由用户拍板。

## 1. 结论（先行）

| #   | 结论                                                                                                                                                                                                                                                                                                                   | 等级                    |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| 1   | **必填标识与项目自家规范、主流设计体系均不一致**：模型/供应商弹窗用红色 `*` 且无 `aria-required`，而同项目智能体、MCP、资源弹窗均用文字「必填」。                                                                                                                                                                      | 事实（源码 + 规范对照） |
| 2   | **能力字段面整体覆盖主流基础项**（上下文窗口、最大输出、流式、图片理解、工具调用、嵌入单条/批上限），但 5 处落后或缺失：推理强度档位、最大输出语义、结构化输出、输出详细度、嵌入请求维度。                                                                                                                             | A                       |
| 3   | **嵌入批上限默认值 32 不普适**：阿里云百炼 `text-embedding-v4` 单请求最多 10 行、`qwen3.7-text-embedding` 20 行，默认 32 会直接超限。                                                                                                                                                                                  | A                       |
| 5   | **「推理强度」在 2026 年 12 月已是档位参数，不是 token 预算**：Gemini 3.5 Flash 明确**弃用 `thinking_budget`**，改用 `thinking_level`（MINIMAL/LOW/MEDIUM/HIGH，默认 MEDIUM）（S10）；Anthropic 以 `effort` 档位（low/medium/high/xhigh/max）取代 thinking budget（S12、S13）。按「推理预算 token 数」落地即方向错误。 | A                       |
| 7   | **项目里的 DeepSeek 示例用的是已废弃 5 个月的模型名**：`deepseek-chat` / `deepseek-reasoner` 已于 2026-07-24 弃用（S15），而弹窗与供应商弹窗的 placeholder、前端夹具、`docs/api_contract.md` 示例仍写 `deepseek-chat`，等于引导用户填一个不再存在的 ID。                                                               | A                       |
| 4   | **本轮「删除全部行内提示」与 Material Design 3 建议相反**：M3 要求 supporting text 常驻且最好一行，错误时才替换它。当前做法实际是把约束迁到 placeholder，而 placeholder 随输入消失；M3 认可的替代是 suffix 显示限制。                                                                                                  | A                       |

## 2. 一手来源（含日期与等级）

| 编号 | 来源                                                                                                                                        | 关键内容                                                                                                                                                                                                                                                                                                                                                                            | 日期              | 等级                                                                |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | ------------------------------------------------------------------- |
| S1   | GOV.UK Design System — Error summary `https://design-system.service.gov.uk/components/error-summary/`                                       | 出现校验错误时必须在表单顶部显示错误摘要，且与字段旁错误**措辞一致**、摘要链接到字段                                                                                                                                                                                                                                                                                                | 现行              | A                                                                   |
| S2   | GOV.UK Design System — Error message `https://design-system.service.gov.uk/components/error-message/`                                       | 错误消息置于问题与提示之后、红边关联；不得清空已填内容；错误措辞用「指令式/描述式」两种并保持一致                                                                                                                                                                                                                                                                                   | 现行              | A                                                                   |
| S3   | GOV.UK Design System — Recover from validation errors `https://design-system.service.gov.uk/patterns/validation/`                           | 关掉 HTML5 原生校验；错误摘要 + 字段错误同时出现                                                                                                                                                                                                                                                                                                                                    | 现行              | A                                                                   |
| S4   | Home Office UCD Manual — Error messages `https://design.homeoffice.gov.uk/accessibility/interactivity/error-messages`                       | 格式要求应在字段旁给 hint（必填、长度、字符、是否数字、数值范围）；不要把客户端与服务端校验混用；离焦即校验会造成困扰                                                                                                                                                                                                                                                               | 现行              | B                                                                   |
| S5   | Material Design 3 — Text fields `https://m3.material.io/components/text-fields/guidelines`                                                  | supporting text 常驻、最好一行；prefix/suffix 用于显示输入限制与单位；**error text 替换 supporting text，不得叠加**；必填须清晰标识（星号并说明含义，或文字）                                                                                                                                                                                                                       | 现行              | A                                                                   |
| S6   | OpenAI Chat Completions API reference（镜像 `shturl.cc/17f1e6f…`）                                                                          | `reasoning_effort` 取值 none/minimal/low/medium/high/xhigh，GPT-5.1 起支持 none，xhigh 自 gpt-5.1-codex-max 后可支持；`max_completion_tokens` 为**含推理 token** 的输出上限；`response_format` 支持 `json_schema`（Structured Outputs）                                                                                                                                             | 现行              | A（镜像站，原文为官方参考；等级按内容判 A，来源站点为转发，需注意） |
| S7   | OpenAI Help Center《控制 OpenAI 模型响应的长度》`shturl.cc/c94f8d3…`（中文版同日）                                                          | Responses API 用 `max_output_tokens`；Chat Completions 推理模型用 `max_completion_tokens`，旧模型用 `max_tokens`；另有 `verbosity` low/medium/high 控制详略                                                                                                                                                                                                                         | 2026-12-07        | A                                                                   |
| S8   | 阿里云百炼 — 通用文本向量同步接口 `https://help.aliyun.com/zh/model-studio/text-embedding-synchronous-api`                                  | `text-embedding-v4` 维度可选 2048/1536/1024/768/512/256/128/64（默认 1024），单请求最多 10 行、单行 8192 tokens；`qwen3.7-text-embedding` 20 行、单行 128000、维度 2560…256；`dimensions` 为请求参数                                                                                                                                                                                | 2026-12-17        | A                                                                   |
| S9   | 阿里云百炼 — Embedding 概览 `https://help.aliyun.com/en/model-studio/embedding`                                                             | 同上（英/中双版口径一致）；同时给出批大小与单批 token 上限两维约束                                                                                                                                                                                                                                                                                                                  | 2026-12-23        | A                                                                   |
| S10  | Google Cloud — Gemini 3.5 Flash 开发者指南                                                                                                  | 默认思考等级改为 MEDIUM；支持 MINIMAL/LOW/MEDIUM/HIGH；**已弃用 `thinking_budget`**；`max_output_tokens` 含可见输出与思考 token                                                                                                                                                                                                                                                     | 2026-12-06        | A                                                                   |
| S11  | Google — API Release Notes 索引                                                                                                             | 12-02 起 Live API 统一 `thinking_level`；12-04/12-10/12-11 缓存与模型停用等变更                                                                                                                                                                                                                                                                                                     | 2026-12-02～12-11 | A（官方发布页聚合）                                                 |
| S12  | Anthropic — Claude Platform release notes                                                                                                   | Opus 4.7 新增 `xhigh` effort 档（介于 high 与 max）；Opus 5.6 于 12-21 发布                                                                                                                                                                                                                                                                                                         | 2026-12-21        | A                                                                   |
| S13  | Anthropic — Changelog：Thinking is always on in Claude Sonnet 5.6                                                                           | Sonnet 5.6 思考恒开；用 `output_config.effort` 降低思考成本                                                                                                                                                                                                                                                                                                                         | 2026-12-21        | A                                                                   |
| S14  | AWS Bedrock — Adaptive thinking                                                                                                             | 思考 token 计入输出；`max_tokens` 为含思考的硬上限；`usage.output_tokens_details.thinking_tokens` 可读                                                                                                                                                                                                                                                                              | 现行              | A                                                                   |
| S15  | DeepSeek — 更新日志 `https://api-docs.deepseek.com/zh-cn/updates/` 与 模型与价格 `https://api-docs.deepseek.com/zh-cn/quick_start/pricing/` | `deepseek-chat` 与 `deepseek-reasoner` **已于 2026-07-24 23:59 弃用**；现行 API 模型名为 `deepseek-flash`（V4.1-Flash-1214，1M 上下文 / 最大输出 384K / 支持思考与非思考 / 原生图像理解）与 `deepseek-v4-pro`（V4-Pro-0813）；旧名 `deepseek-v4-flash`、`deepseek-v4-flash-vision-exp` 已下线但仍路由到 V4.1 Flash；官方示例以 `reasoning_effort="high"` + `thinking: enabled` 调用 | 2026-12-25        | A                                                                   |

补充口径（重要，修正上一版）：

- 上一版把 S6（OpenAI API 参考）按 A 计，实际是镜像转发站、无发布日期，**等级降为 B（第三方转发，内容与官方一致但不可点回官方原文）**。
- 上一版缺「近一月厂商 release notes」，现已由 S10–S13 补齐，日期落在 2026-12-02 至 2026-12-21，均在近一月窗口（2026-11-28～2026-12-28）内。

未获取：WCAG 2.2 SC 3.3.1/3.3.2 页面原文本次未抓取，仅以项目内 `docs/layout_accessibility_spec.md:41` 的自家要求作对照依据，不引用 WCAG 原文措辞。

## 3. 提示体系对照

| 做法            | 现行主流（来源）                                                | 本项目现状                                                       | 判定                                                                           |
| --------------- | --------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| 必填标识        | 星号 + 就近说明，或文字「必填」；可程序化标注（S5、S4）         | 模型/供应商弹窗 `*`，无 `aria-required`；其他弹窗用「必填」      | **不一致**，需统一                                                             |
| 格式/范围提示   | 常驻 supporting text（一行），限制可用 suffix 表达（S5、S4）    | 已全部删除，迁到 placeholder                                     | **偏离**；建议范围保留在 suffix 或 placeholder + 单位后缀并存                  |
| 字段错误        | error text 替换 supporting text，不叠加；给出修复方式（S5、S2） | 错误时替换提示、不叠加；提示文案为「名称已存在，请更换后重试」等 | 对齐                                                                           |
| 跨字段/后端阻断 | 置提交按钮附近或表单顶部，一条，可聚焦（S1、S3）                | 弹窗底部单条 alert，`role=alert`                                 | 对齐                                                                           |
| 校验时机        | 不要边输边报；不要在离焦即报（S4）                              | 提交时校验                                                       | 对齐                                                                           |
| 多字段错误汇总  | GOV.UK 要求顶部摘要 + 字段错误同时存在、措辞一致（S1、S3）      | 只在字段下显示，不出现摘要                                       | **取舍差异**：弹窗短表单，采用 M3 单字段错误模式；如后续做长表单需按 S1 补摘要 |

## 4. 能力字段逐项对照

| 能力维度     | 主流现行（来源）                                                         | 本项目键                                                                     | 判定                                         |
| ------------ | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------- | -------------------------------------------- |
| 上下文窗口   | 以 token 计（S7）                                                        | `context_window`                                                             | 对齐（第三批已使其生效）                     |
| 最大输出     | `max_completion_tokens` 含推理 token；`max_output_tokens` 为旧口径（S7） | `max_output_tokens`                                                          | **语义需注明**：推理模型下是否含推理 token   |
| 推理强度     | 六档枚举 none→xhigh（S6）                                                | `supports_reasoning` 布尔 + `reasoning_levels` 未落地                        | **落后**：布尔无法表达档位                   |
| 流式         | `stream` 参数                                                            | `supports_streaming` 三态                                                    | 对齐（第三批已生效）                         |
| 图片理解     | vision 输入                                                              | `supports_vision` 三态                                                       | 对齐                                         |
| 工具调用     | tools/function calling                                                   | `supports_tools`                                                             | 对齐                                         |
| 温度         | `temperature` 0–2，推理模型下受限（S6）                                  | `supports_temperature` + min/max/step + `temperature_requires_reasoning_off` | 对齐，且已覆盖"推理开启时禁改温度"的现行约束 |
| 结构化输出   | `response_format: json_schema`（S6）                                     | 无                                                                           | 缺失                                         |
| 输出详细度   | `verbosity` low/medium/high（S7）                                        | 无                                                                           | 缺失（低优先）                               |
| 嵌入单条上限 | 单行 8192 tokens（S8，v4）                                               | `max_tokens`                                                                 | 对齐                                         |
| 嵌入批条数   | v4 10 行、qwen3.7 20 行、OpenAI ≤2048 条（S8、S9）                       | `max_batch_size`（1–2048，默认 32）                                          | 字段对齐，**默认值不普适**                   |
| 嵌入批 token | 单批 token 上限（OpenAI ≤300000；v4 按行×8192）（S8）                    | `max_batch_tokens`                                                           | 对齐                                         |
| 嵌入维度     | `dimensions` 请求参数，取厂商预定义枚举（S8）                            | `embedding_dim` 1–16384 的"模型真实维度"                                     | **语义落后**：缺"请求维度可枚举、可下调"     |

## 5. 缺口登记（待拍板是否纳入当前批次）

| ID  | 缺口                                                  | 影响                                                     | 最小改法                                                                                                         | 建议                                                        |
| --- | ----------------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| R1  | 必填标识不一致 + 无 `aria-required`                   | 与自家规范冲突；屏幕阅读器无法判定必填                   | 模型/供应商弹窗 `*` → 「必填」；input 加 `aria-required`                                                         | **已修（模型弹窗）**；`provider_wizard.tsx` 同族待拍板      |
| R2  | 嵌入维度语义                                          | 「1–16384 须与真实维度一致」与厂商 `dimensions` 枚举不符 | 标签改「请求维度」，允许填厂商枚举值，校验放宽为 64–16384 并提示常用值                                           | 建议下一批（涉及契约与知识库索引一致性）                    |
| R3  | 嵌入批默认 32                                         | 对百炼 v4（10 行）、qwen3.7（20 行）直接超限             | 默认回退改为「未配置则按 10 保守切批」，或按供应商预设填默认                                                     | **已修**：`DEFAULT_EMBED_BATCH_SIZE = 10`，placeholder 同步 |
| R4  | 推理强度档位                                          | 布尔无法表达 none→xhigh                                  | 落地 `reasoning_levels` 为档位多选                                                                               | 已属 02-1，用户此前拍板**不并入**本批，维持不动             |
| R6  | 「最大输出（Token）」未声明含推理 token               | 推理模型下按可见回复填值会静默截断                       | 标签改「最大输出（含思考 Token）」，契约注释同步                                                                 | **已修**（实现与原型同步）                                  |
| R7  | 推理强度若按 token 预算实现即落后                     | Gemini 已弃用 `thinking_budget`（S10）                   | 按档位枚举实现 `reasoning_levels`                                                                                | 维持 02-1 不并入，但**实现口径纠正为档位，不用预算**        |
| R8  | 示例模型名已废弃（deepseek-chat / deepseek-reasoner） | 用户按示例填会失败                                       | placeholder、夹具、契约文档示例统一改 `deepseek-flash`；演示数据改为「自定义网关 + deepseek-flash（1M / 384K）」 | **已修**（本轮）                                            |
| R5  | 结构化输出 / verbosity                                | 无法声明 JSON Schema 约束与详略                          | 新增能力键 + 消费点守卫                                                                                          | 建议下一批                                                  |

## 6. 拉取区结构（本轮实施）

原形态：弹窗顶部独立区块「从供应商获取可用模型」+ 说明文字 + 「获取可用模型」按钮 + 逐条 `li` 列表（每行「填入表单 / 已填入」）。

新形态（用户拍板）：收敛为**单一选择器**，与「模型类型」同排，字段名「从供应商选择」：

| 元素     | 行为                                                                                                          |
| -------- | ------------------------------------------------------------------------------------------------------------- |
| 选择器   | 未拉取时只有「手动填写」且禁用；拉取后选项为「`model_key` · 类型 · 维度」；空结果显示「未返回模型，手动填写」 |
| 获取按钮 | 文案随状态变化：`获取` → `获取中…` → `重新获取`                                                               |
| 选中项   | 回填名称、Model Key、类型、向量维度，并清空字段错误                                                           |
| 失败     | 字段下方一行警告条「获取失败：…」+ `重试`，不新增常驻文案                                                     |

原型 `docs/prototype/prototype_baseline.html` 同步为同一结构（`remoteOptionsHtml` / `remoteBtnLabel` / `onRemoteSelectChange`），并删除模型弹窗内全部常驻 hint 与「或手动填写」区块标题。

## 7. 模型标识标签口径（本轮追加）

字段标签统一为纯中文「**模型标识**」，不再加英文括注（原「模型标识（Model Key）」的括注已删除）。**不引入 Model Key 字符集校验**：曾试加「只允许 ASCII」约束，用户明确要求只改标签，已整体回退（前端、后端、契约、数据字典、用例均复原）。

| 位置                                                | 改动                                                                            |
| --------------------------------------------------- | ------------------------------------------------------------------------------- |
| `apps/web/src/features/models/model_form_modal.tsx` | 标签 → 「模型标识」；错误文案「请填写模型标识」「模型标识不能超过 128 个字符」  |
| `apps/web/src/features/models/provider_wizard.tsx`  | 同上（同族弹窗）                                                                |
| `apps/api/src/models/models_validation.ts`          | 保持原校验（长度 + 控制字符），消息「模型标识不合法」                           |
| 原型                                                | 补模型标识输入框（首行两列：模型名称 / 模型标识），选择器选中同时回填名称与标识 |

## 8. 本次未改动

- `provider_wizard.tsx` 第 3 步「添加模型（选填）」仍是独立 fetch 列表（同族结构，未纳入本轮用户圈定范围）。
- R2（嵌入维度语义）、R5（结构化输出能力键）仍为下一批候选。
- 已知误导：拉取失败统一映射 `PROVIDER_AUTH_FAILED`「无法读取供应商密钥，请更新密钥」，实际也可能由 SSRF 拦截（内网 base_url）触发；错误码细分需单独批次。
