# G02 · 追踪矩阵与复查记录

> 用途：证明原型事实 → 生产要求 → 文档 → 验收的闭环，并记录复查发现与修复。任何范围/接口/字段变化须更新本矩阵。

## 1. 文档完整性与映射

| 编号 | 文档 | 对应原型域/来源 | 主要验收 | 状态 |
|---|---|---|---|---|
| G00 | `README.md` | 全包索引/裁决/待确认项 | — | 已生成 |
| G01 | `prototype_baseline.md` | HTML 代码取证（视图、状态、种子、弹窗、约束、模拟函数） | — | 已生成 |
| D01 | `prd.md` | 产品范围、决定、非目标、指标 | 全量 | 已生成 |
| D02 | `page_inventory.md` | 视图/弹窗/按钮/页面权限 | AC-53 等 | 已生成 |
| D03 | `business_rules.md` | 项目/待办/任务/成果/知识库/模型/对话规则 | AC-18～49 | 已生成 |
| D04 | `acceptance_criteria.md` | 58 条验收（AC-01～58）+ 9 条原型回归 | 全量 | 已生成 |
| D05 | `content_and_terminology.md` | 原型文案清理 + 空态/错误/状态定稿 | AC-54 等 | 已生成 |
| D06 | `account_and_permissions.md` | 原型本地遮罩 → 真实账号、注销、导出导入 | AC-01～06, 47, 48 | 已生成 |
| D07 | `data_dictionary.md` | 所有实体字段/约束/原型迁移 | AC-23～49 | 已生成 |
| D08 | `api_contract.md` + `openapi.yaml` | API 总表、错误、SSE 工具事件与确认、幂等 | AC-07～49, 55～58 | 已生成 |
| D09 | `file_and_kb_spec.md` | 知识库上传/解析/分块/错误/生命周期 | AC-17, 31～38 | 已生成 |
| D10 | `architecture_and_deployment.md` | 拓扑、环境、出站、备份、容量 | AC-50～54 | 已生成 |
| D11 | `ai_integration_spec.md` | 真实模型直连、密钥、适配器、重试、用量 | AC-07～15, 44～46 | 已生成 |
| D12 | `knowledge_base_rag_spec.md` | 混合检索、RRF、重排、引用、多库合并 | AC-31～38 | 已生成 |
| D13 | `prompt_agent_tool_spec.md` | 提示词装配、智能体、模板变量、工具/MCP 真实执行、确认、沙箱、SSRF | AC-39～43, 55～58 | 已生成 |
| D14 | `model_evaluation_spec.md` | 黄金集、指标门槛、专项评测、认证清单 | 发布门禁 | 已生成 |
| D15 | `design_tokens.json` + `style_guide.md` | 亮暗令牌原值 + 收敛规范 | AC-53 | 已生成 |
| D16 | `component_spec.md` | 组件清单、状态、交互约束 | AC-53 等 | 已生成 |
| D17 | `layout_accessibility_spec.md` | 5 断点、核心页面适配、WCAG AA | AC-53 | 已生成 |
| D18 | `frontend_engineering_spec.md` | 前端结构、API/SSE 工具事件、确认卡片、渲染安全、性能 | AC-21, 54～58 | 已生成 |
| D19 | `backend_engineering_spec.md` | 分层、事务、幂等、Outbox、RLS、工具/MCP 执行器、沙箱、日志 | AC-49～51, 55～58 | 已生成 |
| D20 | `scheduled_jobs_async_spec.md` | 调度算法、执行、重试、幂等、异步任务、清理、后台只读/副作用工具规则 | AC-25～28, 32, 36, 58 | 已生成 |
| D21 | `security_compliance_spec.md` | 威胁模型、密钥/工具凭据、SSRF、XSS、沙箱、内容安全、隐私、AI 标识 | AC-14, 21, 49～50, 55～58 | 已生成 |
| D22 | `nonfunctional_observability_spec.md` | SLO、延迟、容量、工具/MCP/沙箱观测、日志/指标/追踪/告警 | AC-44～46, 52, 55～58 | 已生成 |
| D23 | `test_quality_spec.md` | 测试分层、本地定向/远程 CI、工具/MCP/沙箱安全测试、门禁、缺陷分级 | AC-54～58 | 已生成 |
| D24 | `release_rollback_runbook.md` | 上线检查单、灰度、回滚、断路器、工具/MCP/沙箱故障 runbook | AC-52, 54～58 | 已生成 |
| N01 | `project_plan.md` | 阶段 M0–M5、AI 进度驱动执行机制（方案 A、M0–M5 任务与 2 小时心跳）、角色、依赖、风险、治理 | — | 已生成 |
| N02 | `legal_compliance_pack.md` | 法规事项、数据映射、第三方清单、协议大纲、确认单 | 上线门禁 | 已生成 |
| N03 | `vendor_and_cost_register.md` | 供应商、成本公式、控制、待填报价 | 上线门禁 | 已生成 |

## 2. 原型能力 → 生产能力追踪

| 原型事实（G01） | 原型局限/风险 | 生产要求 | 文档 | 验收 |
|---|---|---|---|---|
| 本地登录遮罩 | 无真实认证 | 手机号验证码、会话轮换、注销冷静期、导出/导入 | D06/D07/D08 | AC-01～06, 47, 48 |
| localStorage 快照 | 明文、无并发、无备份 | 服务端数据库 + 对象存储 + 迁移 + 备份 | D07/D10/D19 | AC-49, 52 |
| `auditTableHtml` innerHTML | 导入型 XSS、不可审计 | 结构化只追加审计 + 保留期 + 导出 | D07/D19/D21 | AC-49 |
| 演示供应商/`credential.mask`/`demo:true` | 密钥不可用/安全风险 | KMS 信封加密、key_hint、真实校验、审计、清理种子 | D11/D21 | AC-07～09, 15, 54 |
| `fetchModels`/`verifyKey` 模拟 | 假校验 | 真实模型列表与连接测试 | D11 | AC-07～09 |
| `mockReply` 本地回复 | 无真实模型 | 真实 SSE 流式、停止、重试、错误映射、用量 | D11/D08 | AC-10～12 |
| 模型能力“演示参考值” | 错误参数风险 | 能力显式配置、调用前校验、未知不发送 | D07/D11/D13 | AC-40 |
| 知识库定时器模拟索引与估算分块 | 假索引 | 真实解析/分块/嵌入/全文索引 + 状态机 + 重试 | D09/D20 | AC-32, 33 |
| 假搜索分数与耗时 | 不可信引用 | 真实 RRF/重排/引用后处理/搜索测试 | D12 | AC-35～37 |
| `rerankModelId` 只能选对话模型 | 假重排 | 新增 `rerank` 模型类型，未配置不允许开启 | D07/D12 | AC-35 |
| 更换嵌入模型直接覆盖 | 向量空间混用 | `reindexing` + 重建 + 期间禁止检索 | D03/D07 | AC-36 |
| 工具/MCP 种子“已连接/已启用”、模拟 OAuth | 虚假能力、安全风险 | **首发完整真实开放**：四类资源页签、真实工具/MCP 测试连接、OpenAPI/Swagger 导入、API Key/OAuth 2.0 PKCE、副作用人工确认、SSRF 出站、凭据加密、配额与审计；不迁移种子、无假地址/模拟授权；后台任务仅只读工具自动执行 | D01/D02/D03/D07/D08/D10/D13/D18/D19/D21/D22/D23/D24 | AC-42, 43, 55～58 |
| 原型沙箱“代码执行”占位 | 无真实隔离 | `tool-runner` 独立进程 + gVisor runsc（或 ADR 批准 Firecracker）；无网络、非 root、只读根、seccomp、资源/时长限制、不持久化 | D10/D13/D19/D21/D22/D23/D24 | AC-57 |
| 原型 OAuth 本地弹窗/MCP 假连接 | 无真实授权与连接 | MCP Streamable HTTP 默认 + 旧版 HTTP+SSE；真实 `tools/list` 缓存、OAuth state/PKCE、token 加密与刷新/撤销；新发现工具默认停用 | D07/D08/D13/D19/D21/D23 | AC-56 |
| 智能体“更多设置”占位 | 假开关 | 移除；定时任务由工作台真实配置 | D02/D03/G01 | AC-25, 43 |
| 对话附件仅记录文件名 | 伪上下文 | 仅接受可读文本/代码，超限即拒绝 | D09/D03 | AC-17 |
| 敏感词“示例敏感词”正则 | 假防护 | 服务端规则集 + 版本审计 + 输出过滤 + 不记原文 | D03/D21 | AC-21 |
| 用量演示价格、仅 500 条、只提醒 | 成本失控 | 全来源真实账本 + 价格版本 + 原子预算硬阻断 | D07/D11/D22 | AC-44～46 |
| 定时任务手动模拟 | 不自动运行 | 真实调度器 + Worker + 幂等 + 自动重试 1 次 + 90 天后台保留 | D20 | AC-25～28 |
| 审计“留存 180 天”仅文案 | 假保留 | 用户可选 90/180/365，后台清理 | D03/D20 | AC-49 |
| 项目/待办/成果规则 | 多数可沿用 | 保留并补齐重复日期月末、并发、ID 关联 | D03/D07 | AC-18～24, 29, 30 |
| 令牌 + 大量硬编码、20+ 断点 | 样式漂移 | 单一令牌 JSON + 5 断点 + 组件规范 | D15/D16/D17 | AC-53 |
| 演示主线 demo 视图 | 非生产功能 | 移除 | D02/D05 | AC-54 |
| 原型 9 条已修复交互 | 回归风险 | 固化为 UI 回归用例 | D04 第 9 节 | AC-53 |

## 3. 用户关注点覆盖核对（“字段/组件/样式/接口/遗漏”）

| 关注点 | 必须回答的问题 | 对应文档 | 核对结果 |
|---|---|---|---|
| 字段约束 | 每张表/每个对象的字段、类型、长度、默认值、唯一性、级联、原型差异 | D07（含 10 节迁移表）、D03 | 已覆盖：账号/设置/供应商/模型/知识库/文档/分块/智能体/资源/项目/资料/记忆/待办/子任务/任务/运行/成果/版本/对话/消息/引用/通知/用量/审计/异步任务/价格版本/Outbox/清理任务；原 `reminder`/`retry`/`notify` 已明确不迁移；原型全部 `maxlength` 均已对照并在生产变更处说明（如知识库内文档重命名 50→80、定时任务计划结构化） |
| 接口契约 | 端点、方法、入参、出参、错误码、SSE、幂等、分页、状态码 | D08 + `openapi.yaml` | 已覆盖：认证/设置/导出导入/文件/供应商/模型/KB/文档/分块/智能体/资源/项目/待办/定时任务/成果/对话/上下文装配（仅总表说明，运行时由请求参数决定）/用量/通知/审计/异步任务 |
| 组件约束 | 组件清单、变体、状态、键盘/焦点/ARIA、弹窗关闭返回焦点、查看对话先关弹窗 | D16、D17 | 已覆盖基础+业务组件、嵌套弹窗禁止、移动端成果弹窗单行与更多菜单向上、看板移动替代 |
| 样式约束 | 颜色/字体/间距/圆角/阴影/动效/主题/断点 | D15 + `design_tokens.json`、D17 | 已覆盖亮暗令牌原值、对比度、硬编码清理、5 断点、`prefers-reduced-motion` |
| 模型直连 | 密钥如何存、是否经前端、供应商适配、超时重试、错误映射、用量 | D11、D07、D08 | 已覆盖；明确境外默认关闭 |
| 真实知识库检索 | 文件解析、分块、嵌入、混合检索、重排、引用、重建、多库合并、无结果 | D09、D12、D20 | 已覆盖；嵌入空间隔离与多库不可比处理已写明 |
| 先做个人版 | 单用户、数据隔离、无团队/权限、无支付 | D01、D03、D06、D07 | 已覆盖；BYOK 与不收费为产品决定 |
| 正式上线 | 合规、AI 标识、备案、法务、安全、监控、发布回滚、评测 | D14、D21、D22、D23、D24、N01–N03 | 已覆盖；未伪造已完成评测/备案/报价，均列为上线门禁待办并有默认执行方案 |
| 工具与 MCP（决定 A） | 工具/MCP/沙箱是否真实开放、凭据、确认、SSRF、配额、后台任务边界 | D01 P-04/D13/D07/D08/D10/D18/D19/D20/D21/D22/D23/D24/N02/N03 | 已覆盖：四类工具+网页搜索/沙箱/HTTP/OpenAPI/MCP 完整开放；`TOOL_EXECUTION_ENABLED=true` 仅故障断路器；确认 TTL 120s、工具配额 120/h、并发 2、每消息 8 轮/4 call、总时长 600s；凭据加密且不入模型/导出/日志/沙箱；无假连接/模拟授权/预置种子；N02/N03 已补第三方清单与成本归属 |

## 4. 内部一致性核对清单（全部检查）

| 检查项 | 核对依据 | 结果 |
|---|---|---|
| 24 份开发文档、3 份非开发材料、治理文件齐全 | 第 1 节表 | 通过 |
| 所有文档引用的文档编号存在（D01–D24、N01–N03、G00–G02） | 全文检索交叉引用 | 通过（已修正 `D-N02` 等写法） |
| 默认值一致：自动清理 180（90/180/365）、内存上限 20 条（3–120 字）、项目资料 10 份/512 KB/6000 字/20 记忆、待办 80/1000/20×80、任务 30/1200、成果 60/版本 20、智能体 30/8000/记忆轮数 0–50、KB 名称 30、文档 80、预算上限 1e11、审计 180（90/180/365） | D03/D05/D07/D09/D11/D20 对照 | 通过 |
| 预算语义：预算为 0 不限制且硬限制关闭；设置预算 >0 后默认开启硬限制（80% 提醒、100% 阻断新计费调用，已发起调用允许完成） | D01 P-07、D03 2.11、D05、D07 `budget_hard_limit`、D10 环境变量、D11 6、D02 预算弹窗、G01、AC-45/46 对照 | 通过（第 4 轮修正） |
| 模型类型：chat/embedding/rerank 在 D01/D03/D07/D08/D11/D12 一致 | 跨文档对照 | 通过 |
| 计划预设 5 个、每月 1–28、Asia/Shanghai、手动重试/自动重试 1 次、历史 10 条/后台 90 天 | D03/D07/D20/AC-25～28 | 通过 |
| 工具/MCP 首发完整真实开放（A 方案）：D01 P-04、D02 3.6、D03 2.11/2.12、D13 v1.4、D04 AC-42/43/55–58、D18 四页签、D24、N01–N03、README、G01 | 跨文档对照 + 旧关闭口径扫描 | 通过（第七轮统一修正；无 `ENABLE_TOOL_EXECUTION=false` 保持关闭、无隐藏工具/MCP 页签、无工具 API 403） |
| 删除级联：D03 第 3 节表与 D07 外键规则、AC-19/30/38 一致 | 跨文档对照 | 通过 |
| 原型回归 9 条（D04 第 9 节）与 G01 第 4 节 14 条差异说明一致 | 对照 | 通过（第 5 轮核对并修正归档禁用范围、面板位置与入口删减） |
| 接口路径在 D08 总表、`api_contract.md` 与 `openapi.yaml` 一致（核心路径） | 脚本比对 + 人工 | 通过：**94 paths、134 operations、52 schemas、无缺失 `$ref`（第 7 轮校验）** |
| 跨文档字段/枚举一致：`key_status`、待办状态/优先级/重复、定时计划字段与预设、任务/作业状态、成果 `revision/version`（无 `source_snapshot`）、消息 `finish_reason/status`、通知 `read_at/link`、审计字段（中文类别）、`usage_source`、`SearchConfig`、`Document`（含 `size_bytes`）、`Project`（无 `agent_id/model_id`）、`Agent`（含 `version`、`tool_ids/mcp_ids`）、`Resource`（四类、无 `tags`）、`ToolDetail/McpDetail/ToolCallSummary`、`Memory/ProjectMemory`、`File.purpose` | D07 对照 `openapi.yaml` 与 D03/D08/D09/D11/D12/D13/D22/D24 | 通过（第 7 轮补工具/MCP/OAuth/确认字段与枚举核对） |
| 技术基线一致（2026-12）：D10 锁定 Node.js 26.15 LTS / TS 7.1 / React 19.3 / Vite 8.4 / NestJS 12 ESM / Fastify 5.12 / PostgreSQL 19 / pgvector 1.0.0 / Redis 8.12 / BullMQ 6.9 / Vitest 5.1 / Playwright 1.66 / oxlint 1.98；工具基线 `@modelcontextprotocol/sdk 1.32.3` / `@apidevtools/swagger-parser 13.1.0` / `yaml 2.9.1` / gVisor；D07/D12/D18/D19/D20/D21/D22/D23/D24/N01/N03 口径一致，无 ESLint/Jest/Python 等旧栈残留 | 全文检索 + 版本脚本 | 通过（第 7 轮复查） |
| 跨文档关键数值一致：工具定义 64 个/32KB/8000 tokens；智能体 tool_ids 20/mcp_ids 10；OpenAPI 原文 512KB、操作 50、单 Schema 32KB、总定义 128KB；MCP 工具 100/描述 1000 字；每消息 8 轮/每轮 4 call；工具 30s/沙箱 60s/连接 10s/确认 120s；外部响应 2MB/模型可见 32KB；配额 120 次/小时、并发 2、单 MCP 60 次/分钟；SSE 无工具 300s/含工具 600s；沙箱 1 vCPU/512MB/64MB/64 PIDs/60s；AC-55～58 | D04/D07/D08/D10/D11/D13/D18/D19/D20/D21/D22/D23/D24 对照 | 通过（第 7 轮统一核对） |
| 文件命名均小写下划线（`docs/` 内文件），无中文/空格文件名 | `ls docs/` 检查 | 通过 |
| JSON 文件合法（`design_tokens.json`） | `python -m json.tool` | 通过 |
| YAML 合法（`openapi.yaml`） | YAML 解析器校验 | 通过 |

## 5. 复查记录（2026-12-21）

| 轮次 | 范围 | 发现 | 处理 |
|---|---|---|---|
| 第 1 轮：事实核对 | G01 对照 HTML 行号与关键函数 | ① 原型“更多设置”的定时任务/触发条件/虚拟机不是真实功能；② 更换嵌入模型不重建索引；③ 切换嵌入模型直接覆盖；④ 附件不支持时仍作为伪附件发送；⑤ 导入直接写回 `auditTableHtml` | 全部写入 G01 差异与 D03/D09/D13/D20 的禁用/替换规则；AC-17/36/43 覆盖 |
| 第 2 轮：字段/规则一致 | D03/D05/D07/D09/D11/D12/D20/D21/D22/AC 交叉核对 | ① 知识库内文档重命名原型上限 50 与 D07 的 80 不一致；② 成果/项目删除级联描述需与对话/任务/通知统一；③ 预算“仅提醒”与正式上线防超支冲突；④ 混合检索 `similarity` 是否生效需明确；⑤ 多知识库不同嵌入模型不可比较未说明；⑥ 上传文件附件 `text/*` 与代码后缀边界；⑦ `D-N02` 错字 | ① 明确生产统一为 80（含扩展名）并在 G01/D07 标注差异；② 在 D03 第 3 节给出完整级联表并在 D07 写明外键 `ON DELETE SET NULL/CASCADE`；③ 定案预算 >0 时默认硬限制（D01 P-07/D03 2.11/AC-46）；④ D12 第 4 节写清仅语义或重排时生效；⑤ D12 第 6 节独立检索+库内归一化+统一重排；⑥ D09 第 1 节与 D03 2.10 统一白名单；⑦ 修正引用 |
| 第 3 轮：上线门禁/遗漏扫描 | D01/D11–D24/N01–N03/G02 | ① 缺少 AI 生成内容标识要求；② 境外供应商数据出境风险未显式阻断；③ 定时任务多副本并发/停机补跑/运行中归档边界需明确；④ 删除后备份恢复可能“复活”已注销数据；⑤ 定价/供应商费用不可编造；⑥ 评测/备案/报价不得写成已完成 | ① D21 7.4 + N02 第 6 节 + AC-54；② D01 P-03/D11 第 1 节/D21 7.2/N02 第 8 节；③ D20 2.2–2.4 写明租约式派发、补跑 60 分钟窗口、唯一索引、运行中归档处理；④ D21 7.5 写明备份 30 天与恢复重放删除清单；⑤ N03 全表“待询价”仅给公式；⑥ D14 第 7 节、N02 第 7–8 节、N03 第 7 节显式列为待执行/待填，不伪造结果 |
| 第 4 轮：跨文档字段/枚举与 OpenAPI 对齐 | D01/D03/D04/D05/D06/D07/D08/D09/D10/D11/D12/D13/D18/D22/D24/README/G02/`openapi.yaml` | ① `openapi.yaml` 仍使用旧枚举/字段（`key_status`、待办 `p0-p3/open/weekdays`、定时预设与计划字段、任务/作业状态、成果/版本/消息/通知/审计结构、`SearchConfig`、`Recent` 等）；② D09 残留 `U+FFFD`/预签名/`kb_ingest_llm`/裁剪引用/逻辑删除/CSV 行数；③ D10 环境变量 `BUDGET_HARD_LIMIT_DEFAULT`、预签名直传、调度每分钟、不存在的消息端点；④ D11 `reasoning_effort`、`streaming=false`、缺 `model_test`/`kb_ingest_llm`；⑤ D12 问句式草稿；⑥ D06 用户字段/刷新 Cookie/退出所有设备/冷静期登录/导出包 2GB；⑦ D08 `/files` purpose、定时字段、审计范围、chunk 异步响应、流式错误状态；⑧ D05 成果删除文案与错误码；⑨ D18 流式中断状态；⑩ D22/D24 告警阈值；⑪ D07 缺 `model_price_versions/outbox/cleanup_jobs` 与枚举项；⑫ README 物理文件数与复查说明 | 逐项修正：D13 单一裁剪顺序；D09 第 3.1 节 `U+FFFD`、取消直传、计费来源、硬删除措辞、错误码；D03 待办去重、流式中断状态、`reindex_from_model_id`、`key_status`、模板变量、预算默认；D04 AC-05/07/10/12/20/24/30/42/47/53；D06 `terms_version/agreed_at/failed_attempts/locked_until`、Cookie 仅刷新、移除 logout-all、冷静期语义、恢复默认范围、导出导入统一 200 MB；D07 补枚举与三张表、清理冲突字段；D08 错误表、文件 purpose、定时字段、审计范围、SearchConfig/Document 说明、SSE 错误状态；`openapi.yaml` 按 D07 全量重写 schemas 与 paths 并校验通过（87 paths/127 operations/32 schemas/无缺失 `$ref`）；D10 环境变量/上传/调度/移除不存在端点与状态页；D11 SSRF、`thinking_level`、`supports_streaming`、计费来源；D12 重排降级确定性表述；D18 `stopped`/`failed` 区分；D22/D24 告警与 D20 对齐；D05 文案；README 文件数与第 4 轮说明；本矩阵同步 |
| 第 5 轮：HTML 原型与文档再次核对 | `personal_prototype.html` 对照 G01/D01/D02/D03/D04/D05/D07/D08/D16/D17/D18/`openapi.yaml` | ① D02 写对话首页“最近对话 8 条 + 查看全部”与项目详情“右栏含最近对话（5 条）”、hero 计数/操作、项目弹窗图标色调、成果预览编辑切换等与原型不符；② D02/D04 把归档禁用范围写成原型已全部禁用（原型仅禁对话/新建待办/新建任务），生产需明确扩展至资料/记忆/知识库；③ 原型对话有本地“重新生成”、智能体创建有“AI 代写”且必选模型、技能有 ZIP/AI 生成/附件、无可用模型时不可创建，G01 未完整记录且 D02/D03 未说明删减；④ 反馈入口在 D02/N02/D22 被写为保存工单，但缺 D07 表与 D08/OpenAPI 接口；⑤ OpenAPI 残留 `Project.agent_id/model_id`、`Resource.tags`、`Artifact.source_snapshot`、`AuditLog` 英文类别、`Agent.icon`/固定思考档位、Project PATCH 可改 `icon/tone/status`、Artifact PATCH 可传 `summary` 却缺 `project_id`；⑥ D03 自动重试错误码写成 `RATE_LIMITED`、删任务/成果清理通知措辞含二选一草稿；⑦ D01 TTFT 行写超时 60s 与 D11 的 30s/300s 冲突；重试“幂等防重复计费”表述不准确；⑧ D04 AC-06 导出含用量/审计汇总与 D06 不一致、AC-30 称待办引用成果、AC-41 称清空试运行写审计；⑨ D05 敏感设置名与归档文案、D16/D17 对话首页“260px 最近对话列”和项目两栏顺序、D18 “仅”措辞 | 逐项修正：D02 按原型重写对话首页、项目详情/弹窗、成果、智能体新建、技能、用量来源/预算、通知筛选、审计范围、反馈入口；G01 补全原型事实与 14 条删减/调整；D03 统一重试错误码、补齐智能体创建/模型理解引用清理/技能范围/成果删除清理；D01 对齐超时与重试计量；D04 修正 AC-06/21/30/41 与回归 #1；D05 对齐敏感设置名与归档提示；D06 不变（导出以 D06 为准）；D07 补 `feedback` 表、`agents.version`、项目派生字段说明；D08 补 `/feedback`、项目与成果 PATCH 字段；`openapi.yaml` 增 `/feedback`、修复 Project/Resource/Artifact/AuditLog/Agent/Document 等 schema 并校验通过（88 paths/128 operations/32 schemas/无缺失 `$ref`）；D16/D17/D18 对齐布局与措辞；README/G02 同步第 5 轮。
| 第 6 轮：2026-12 最新技术栈锁定与全量复查 | D06/D07/D08/D09/D10/D12/D18/D19/D20/D21/D22/D23/D24/N01/N03/README/G02 | ① 原技术栈为 React 18/TypeScript 5/Node 22/PostgreSQL 16/Redis 7 参考基线，落后于 2026-12 稳定线且允许 Python/FastAPI、Qdrant、RabbitMQ/Celery 多栈并存；② D18/D23 仍写 ESLint/Jest/pytest/Supertest/Dredd，D19 写 ORM 可选，缺少 ESM/Fastify/pgvector 1.0 约束；③ D07 写 `pgcrypto`/`uuid-ossp` 与 `zhparser`/`pg_bigm` 可选，D12 全文分词方式未锁；④ D20 队列实现未锁，D22/N03 向量库“可选独立向量库”，D24/N01 未校验运行版本，D21 依赖升级节奏与 D10 不一致；⑤ pgvector 1.0 迭代索引扫描与 BullMQ 6 PostgreSQL backend 等新变化未评估 | ① D10 第 2 节锁定全栈 TypeScript 基线及精确版本/升级规则，明确预发布与替代栈不进入基线；② D18/D19 改为锁定栈，补 ESM、Zod 4 Standard Schema、Fastify 5 SSE、pino 10、`pg` 参数化 SQL、`uuidv7()`，移除 ESLint/Jest/pytest；③ D07/D12 改用 PostgreSQL 19 + pgvector 1.0、内置 `tsvector`/GIN + 应用侧 bigram，并写明 HNSW 迭代扫描验证与回退处置；④ D20 锁定 BullMQ 6.9 + Redis 8.12 且不使用 PG backend；D22/N03/N01/D24/D21 统一运行版本、容量、采购、上线检查与升级节奏；⑤ D09 文本提取章节引用 D10 锁定解析库与隔离要求；D23 更新测试工具链与容器镜像版本；`openapi.yaml`/`design_tokens.json` 校验通过（88 paths/128 operations/32 schemas、无缺失 `$ref`），旧栈词扫描仅剩“不采用/已移除”说明；全量 Markdown 表格列数校验 0 处不匹配（顺带修复 D06/D08 表格内未转义竖线导致的列错位）；README 与 G02 同步 v1.3。

| 第 7 轮：用户决定 A — 工具/MCP 首发完整真实开放 | D01–D04/D07/D08/`openapi.yaml`/D10/D11/D13/D14/D18–D24/N01–N03/README/G01/G02/D05/D06/D15/D16/D17 | ① 前一版错误设定工具/MCP 首发关闭、隐藏页签、`403 FEATURE_DISABLED`、`ENABLE_TOOL_EXECUTION=false`，与用户“首发完整真实开放”的决定冲突；② 工具类型、MCP 传输/鉴权、沙箱、确认、SSRF、凭据、配额与错误码未完整定义；③ D24 仍有 `ENABLE_TOOL_EXECUTION=false 保持关闭`，N01–N03、G01/G02、README、D05/D06/D16/D17 未同步；④ OpenAPI 仅 88 paths/128 operations/32 schemas，缺工具/MCP/OAuth/confirm 接口与 schema；⑤ D04 认证目标缺工具/MCP/沙箱验收 | ① 全面撤回关闭口径：D01 P-04 改为首发完整真实开放，D02 四页签可见，D03/D13/D18 真实执行与确认，D24 改为 `TOOL_EXECUTION_ENABLED=true` 仅故障断路器；② D13 重写 v1.4（工具四类、Tavily 基线、OpenAPI 解析、MCP SDK/SSE/OAuth、调用循环、风险分级、120s 确认、gVisor 沙箱、SSRF、KMS 凭据、配额、审计）；③ D07 新增 tools/mcp_servers/integration_credentials/tool_calls 与枚举；D08/`openapi.yaml` 增 6 个路径与 20 个 schema，校验 94/134/52、缺失 `$ref` 0；D04 新增 AC-55～58（58 条）；④ D10/D11/D14/D18/D19/D20/D21/D22/D23/D24、N01–N03、G01/G02、README、D05/D06/D16/D17 同步发布、评测、前端、后端、安全、观测、测试、法务、成本与文案；⑤ 旧口径与关键数值全库扫描通过，`design_tokens.json` 合法 |
## 6. 待团队回填/确认（不阻断开发启动，阻断上线）

- D14 评测实测数据与报告链接（含工具调用/MCP 注入专项）；
- gVisor/Firecracker 节点池报价、可用性与隔离基线验证（运维/安全）；
- 网页搜索适配器（Tavily 基线）合规评估/单独同意或境内替代确认（产品/法务）；
- N02 法务确认结论与备案材料编号；
- N03 供应商正式报价与合同；
- D24 发布日、发布负责人与各角色具体人员；
- N01 排期（确认人力与目标日期后回填）；
- `openapi.yaml` 如团队采用代码生成，需在首次实现后与本文档做双向核对并记录差异。

## 7. 变更记录

| 版本 | 日期 | 变更 | 作者 |
|---|---|---|---|
| v1.0 | 2026-12-21 | 初版：基于原型基线完成 24 份开发文档 + 3 份非开发材料 + 治理文件，完成三轮复查 | 产品/文档整理 |
| v1.1 | 2026-12-21 | 第 4 轮跨文档字段/枚举/OpenAPI 对齐：修正预算语义、账号会话、文件与调度、模型与 RAG、告警阈值、D07 缺表与 OpenAPI 全量 schema/path；校验 87 paths/127 operations/32 schemas | 产品/文档整理 |
| v1.2 | 2026-12-21 | 第 5 轮 HTML 原型与文档再次核对：修正页面描述、归档禁用、入口删减、反馈接口与表、OpenAPI 字段与约束；校验 88 paths/128 operations/32 schemas | 产品/文档整理 |
| v1.3 | 2026-12-21 | 第 6 轮 2026-12 最新技术栈锁定：D10/D18/D19 锁定 Node.js 26.15/TS 7.1/React 19.3/Vite 8.4/NestJS 12 ESM/Fastify 5.12；D07/D12 升级 PostgreSQL 19 + pgvector 1.0；D20/D22/D23/D24/N01/N03/D21 同步版本、工具、采购、发布检查与升级规则；校验接口契约与令牌通过 | 产品/文档整理 |
| v1.4 | 2026-12-21 | 第 7 轮用户决定 A：工具执行与 MCP 首发完整真实开放。重写 D13 v1.4；同步 D01/D02/D03/D04（AC 54→58）/D07/D08/`openapi.yaml`/D10/D11/D14/D18/D19/D20/D21/D22/D23/D24/N01–N03/README/G01/G02/D05/D06/D15/D16/D17；清除关闭/隐藏/假连接口径；校验 OpenAPI 94 paths/134 operations/52 schemas、缺失 `$ref` 0 | 产品/文档整理 |