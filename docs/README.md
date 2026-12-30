# AgentStudio 个人版 · 开发前文档包

> 文档版本：v1.5　|　日期：2026-12-30　|　状态：生产规格与现行规范集（v1.3 之后补充颜色、布局刻度、长列表、国际化、体积预算、UI 体系六份体系规范，并把过程证据归档；v1.5 登记配置真实性审计目录并重锚其代码行引用）
> 适用范围：AgentStudio 个人版正式上线（直连真实模型 API、真实知识库检索、**真实工具执行与 MCP**、单用户个人工作台）
> 文档存放：`/home/user/Doubao/chats/38460788384334850/docs/`。根目录只放**现行规范与治理材料**（47 份 Markdown + `openapi.yaml` + `design_tokens.json` + 2 份对比度数据 + `human_action_checklist.html`）；`docs/prototype/` 放原型基线单文件，`docs/visual_baselines/` 放视觉证据截图，`docs/audit_phantom_config/` 放配置真实性审计（9 份 Markdown，代码行引用由 `scripts/check_audit_doc_refs.mjs` 校验）；里程碑报告、一次性复查与用例集等**过程证据**归档在 `docs/archive/`（63 份 Markdown + 10 份 JSON + 17 份截图与数据），见第 7 节
> 事实来源：`docs/prototype/prototype_baseline.html`（21,371 行 / 1,602,327 字节，单文件 HTML/CSS/JS，sha256 前缀 `9a2f4a62482e1e28`，已发布 release `7721546572681464762`）

## 0. 维护规则（长期维护入口）

本索引与根 `README.md` 的「目录结构」表是仓库目录的**唯一登记处**，由 `scripts/check_docs_layout.mjs`（`pnpm run check:docs-layout`，已并入 CI 的 `check:conventions`）双向校验：登记了不存在的路径、漏登记的文档、份数与原型事实漂移，任一情况都会让 CI 变红。

| 变更                                           | 必须同步                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 新增 / 删除 / 改名 `docs/` 根目录 Markdown     | 第 2 节清单，以及开头引用块的根目录份数                                                                                                                                                                                                                                                                                                                                                   |
| 新增 / 删除 `docs/archive/` 文件               | 开头引用块的 archive 构成（Markdown / JSON / 截图与数据）                                                                                                                                                                                                                                                                                                                                 |
| 新增一级目录，或移动已有目录                   | 根 `README.md` 的「目录结构」表                                                                                                                                                                                                                                                                                                                                                           |
| 改前端渲染（apps/web 样式/组件/布局/字体令牌） | 同批跑 `pnpm run visual:sync`（云主机构建 → 全屏重采 → 差异摘要 → 登记），把 `docs/visual_baselines/pages` 更新到当前 HEAD 并一起提交。golden 只与云主机同源：CI runner 不装 CJK 字体，同一页文字区域逐像素差 1.4%–6.1%，直比 golden 会假红（实测 30 张里 27 张），因此 CI 用同机 base-vs-head 差分判断「前端变了却没同步」；分层与选型见 V01 `visual_testing_strategy.md`                |
| 需要原型对照截图                               | 不入库：运行对应采集脚本写到 `tmp/prototype_screens/`（`PROTOTYPE_SCREENS_OUT` 可覆盖）；`docs/visual_baselines` 下出现 `prototype_*.png` 会被 `check:docs-layout` 判红                                                                                                                                                                                                                   |
| 原型改动并重新登记指纹                         | 第 1 节与第 7.1 节的规模数字和 sha256 前缀，两处都要改                                                                                                                                                                                                                                                                                                                                    |
| 测试文件需要 mock 已存在 mock 的模块           | 不得内联重复注册：替身统一放 `apps/web/src/test/endpoints_double.ts` 与 `auth_context_double.ts`（单例 `vi.fn`），各测试用 `vi.mock(spec, async () => { … await import(…) })` 引入，并在 `beforeEach` 调 `resetEndpointsMock()` / `resetAuthDouble()` 复位；`scripts/check_duplicate_module_mocks.mjs`（`pnpm run check:module-mocks`，已并入 `check:conventions`）零豁免，重复内联直接红 |
| 改动 `docs/audit_phantom_config/` 引用的代码   | 随批重跑 `pnpm run check:audit-doc-refs`（`scripts/check_audit_doc_refs.mjs`，已并入 `check:conventions`），把 `path:line` 引用重锚到现行代码；文件被删除或改名时改注现状与日期（参见 01 文档文首的维护注记），不得保留指向不存在文件的引用                                                                                                                                               |

过程材料（一次性复查、批次报告、用例集）一律进 `docs/archive/`，不进根目录；根目录只放仍在生效的规范与活台账（本期需长期维护的是本索引、`page_inventory.md`、`execution_progress.md`、`traceability_matrix.md`、`test_case_catalog.md`、`release_external_blockers_register.md`）。提交前局部自查可先跑 `pnpm run check:docs-layout`。

## 1. 先看结论

1. 共 **25 份开发文档**（D01–D25）、**3 份非开发上线材料**（N01–N03）、**3 份治理文件**（本索引、原型基线、追踪矩阵）、**2 份工程规范**（`git_conventions.md`、`code_comment_conventions.md`）、**3 份 AI 执行辅助文件**（E01 `ai_execution_prompt.md`、E02 `execution_progress.md`、E03 `task_breakdown.md`），以及实现期补充的 **6 份体系规范**（T01 `color_system_spec.md`、T02 `layout_scale_spec.md`、T03 `long_list_spec.md`、T04 `i18n_spec.md`、T05 `performance_budget.md`、T06 `ui_system_spec.md`）、**2 份现行台账**（`test_case_catalog.md` 用例目录、`release_external_blockers_register.md` 发布阻塞登记）、**1 份发布人工清单**（`human_action_checklist.html`）、**1 份改动验证分级**（L04 `change_verification_playbook.md`）、**1 份视觉测试策略**（V01 `visual_testing_strategy.md`）、**1 份对比度双轨报告**（`contrast_report.md`，生成物）+ 配套登记表 `contrast_registered_exceptions.json`。D08 由 `api_contract.md` + `openapi.yaml` 两个文件组成，D15 由 `design_tokens.json` + `design_tokens_table.md`（令牌可读表）+ `ui_system_spec.md` 三个文件组成；根目录共 47 份 Markdown 与上述非 Markdown 资产，历史过程证据全部在 `docs/archive/`。
2. 高保真 HTML 是**交互与视觉基线，不是生产事实基线**。原型中模型回复、知识库检索/分段、定时任务、工具调用、登录、部分导入导出、用量价格均为本地演示或硬编码；生产必须按本包替换，禁止带演示逻辑上线。
3. 相比原型，上线前必须补齐的关键缺口是：真实账号与会话、服务端持久化、密钥托管与加密、模型 API 适配与流式输出、真实解析/嵌入/混合检索/引用、后台调度与重试、真实用量账本、结构化审计、文件对象存储、限流与成本硬上限、法务与备案材料；以及**真实 HTTP/OpenAPI 工具、MCP（Streamable HTTP/SSE）、代码沙箱（gVisor）、副作用人工确认、SSRF 出站校验、凭据加密与配额审计**。
4. 若只能先做最小单一纵向切片：**邮箱登录 → 配置供应商与模型 → 创建知识库并上传解析 → 创建智能体并绑定知识库 → 对话流式问答与引用 → 保存成果 → 用量与审计 → 隐私与账号注销**。注意：这是开发顺序上的最小切片，不改变 P0 范围；**工具/MCP/代码沙箱首发完整真实开放**（用户决定 A，见 D01 P-04、D13 v1.4），不得以“首发关闭/隐藏”方式实现；不支持持久化 VM/桌面环境与 stdio MCP。

## 2. 文档清单与阅读顺序

| 编号 | 文件                                                                  | 解决什么问题                                                                     | 主要读者                |
| ---- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ----------------------- |
| G00  | `README.md`                                                           | 索引、优先级、通用约定                                                           | 全员                    |
| G01  | `prototype_baseline.md`                                               | 原型有什么、哪些是演示、生产差异                                                 | 产品/研发/测试          |
| D01  | `prd.md`                                                              | 上线范围、用户价值、取舍、非目标                                                 | 全员                    |
| D02  | `page_inventory.md`                                                   | 页面/视图/弹窗/入口清单                                                          | 产品/设计/前端/测试     |
| D03  | `business_rules.md`                                                   | 对象状态、业务规则、边界与恢复                                                   | 产品/前后端/测试        |
| D04  | `acceptance_criteria.md`                                              | 核心场景成功/失败验收                                                            | 产品/测试               |
| D05  | `content_and_terminology.md`                                          | 文案、术语、空态/错误态口径                                                      | 产品/设计/前端          |
| D06  | `account_and_permissions.md`                                          | 登录、会话、资源归属、注销                                                       | 前后端/安全             |
| D07  | `data_dictionary.md`                                                  | 实体、字段、类型、长度、唯一性                                                   | 后端/前端/测试          |
| D08  | `api_contract.md` + `openapi.yaml`                                    | 接口、错误码、SSE 事件契约                                                       | 前后端/测试             |
| D09  | `file_and_kb_spec.md`                                                 | 上传、解析、分块、文件状态                                                       | 后端/算法/测试          |
| D10  | `architecture_and_deployment.md`                                      | 组件拓扑、部署、环境                                                             | 架构/运维/后端          |
| D11  | `ai_integration_spec.md`                                              | 真实模型 API、密钥、适配器、超时重试                                             | 后端/AI/安全            |
| D12  | `knowledge_base_rag_spec.md`                                          | 混合检索、RRF、重排、引用、评测                                                  | 算法/后端/产品          |
| D13  | `prompt_agent_tool_spec.md`                                           | 提示词装配、智能体、技能、**工具/MCP 完整执行与确认、沙箱、SSRF、配额**          | 后端/AI/产品            |
| D14  | `model_evaluation_spec.md`                                            | 模型与 RAG 效果验收评测集                                                        | 算法/测试/产品          |
| D15  | `design_tokens.json` + `design_tokens_table.md` + `ui_system_spec.md` | 颜色/字体/间距/圆角/明暗主题与 UI 体系分层                                       | 设计/前端               |
| D16  | `component_spec.md`                                                   | 组件清单、状态、交互与可访问性                                                   | 设计/前端/测试          |
| D17  | `layout_accessibility_spec.md`                                        | 断点、响应式、键盘与读屏                                                         | 设计/前端/测试          |
| D18  | `frontend_engineering_spec.md`                                        | 前端结构、状态、渲染安全、性能                                                   | 前端                    |
| D19  | `backend_engineering_spec.md`                                         | 服务分层、事务、幂等、数据访问                                                   | 后端                    |
| D20  | `scheduled_jobs_async_spec.md`                                        | 调度、队列、重试、并发、运行历史                                                 | 后端/运维               |
| D21  | `security_compliance_spec.md`                                         | 密钥、SSRF、XSS、隐私、合规控制                                                  | 全员/安全               |
| D22  | `nonfunctional_observability_spec.md`                                 | SLO、容量、日志、指标、告警                                                      | 运维/后端               |
| D23  | `test_quality_spec.md`                                                | 测试分层、环境、CI 门禁                                                          | 测试/研发               |
| D24  | `release_rollback_runbook.md`                                         | 上线检查、灰度、回滚、故障处置                                                   | 运维/研发/产品          |
| D25  | `prompt_versioning_spec.md`                                           | 提示词模板版本化引用：不可变版本、版本锁定、显式升级与回退链                     | 后端/前端/产品          |
| N01  | `project_plan.md`                                                     | 里程碑、AI 进度驱动执行机制（方案 A，每 2 小时心跳）、角色、准入准出             | 项目负责人              |
| N02  | `legal_compliance_pack.md`                                            | 隐私政策/用户协议/AI 说明/提交清单                                               | 法务/产品               |
| N03  | `vendor_and_cost_register.md`                                         | 供应商、价格、成本估算与预算控制                                                 | 运营/财务/后端          |
| G02  | `traceability_matrix.md`                                              | 原型→生产→文档→验收追踪与复查记录                                                | 全员                    |
| S01  | `git_conventions.md`                                                  | Git 分支、提交与 PR 规范；禁止非必要引入开发过程外部描述/编号                    | 全员                    |
| S02  | `code_comment_conventions.md`                                         | 代码注释、命名与全项目过程引用红线；治理文档必要例外                             | 全员/研发/测试          |
| E01  | `ai_execution_prompt.md`                                              | AI 自主执行提示词（进度拉动/定时心跳版，含前后端开发与单元测试 Skill 按需启用）  | 执行 AI/项目负责人      |
| E02  | `execution_progress.md`                                               | AI 执行进度账本（任务、证据、阻塞与下一步）                                      | 执行 AI/项目负责人      |
| E03  | `task_breakdown.md`                                                   | M0–M5 里程碑任务拆分（75 项）、依赖、AC 映射与逐任务验收标准                     | 执行 AI/项目负责人/测试 |
| T01  | `color_system_spec.md`                                                | 颜色体系：调色板色阶、语义层、文字层级与表面对应关系                             | 设计/前端/测试          |
| T02  | `layout_scale_spec.md`                                                | 布局刻度体系：断点、图标、间距、圆角档位与定位值约束                             | 设计/前端/测试          |
| T03  | `long_list_spec.md`                                                   | 长列表渲染策略（CSS 级虚拟化）与阈值                                             | 前端/测试               |
| T04  | `i18n_spec.md`                                                        | 国际化基础层与边界（文案键、日期与数字格式化）                                   | 前端/测试               |
| T05  | `performance_budget.md`                                               | 前端体积预算与超限处置                                                           | 前端/测试/运维          |
| T06  | `ui_system_spec.md`                                                   | UI 体系六层结构、技术选型、硬约束与分期验收                                      | 设计/前端/测试          |
| L01  | `test_case_catalog.md`                                                | 全项目测试用例目录与覆盖矩阵（现行台账）                                         | 测试/研发               |
| L02  | `release_external_blockers_register.md`                               | 发布外部阻塞项登记（现行台账）                                                   | 项目负责人/运维         |
| L03  | `human_action_checklist.html`                                         | 上线人工动作清单（控制台/域名/凭据等不可自动化步骤）                             | 项目负责人/运维         |
| L04  | `change_verification_playbook.md`                                     | 改动验证分级与快速路径：按改动范围跑最小检查，全量留给 CI                        | 全员/研发/测试          |
| V01  | `visual_testing_strategy.md`                                          | 视觉测试五层防线、张数预算、选型与会话口径（组件层 / 页面锚层 / AI triage 边界） | 前端/测试/项目负责人    |

**推荐阅读顺序**：G00 → S01/S02（工程规范）→ G01 → D01 → D02/D03 → D07/D08 → D09–D14 → D15–D20 → D21–D24。

> 工程规范红线：整个项目非必要不得引入开发过程中的外部描述或编号（里程碑/任务/验收/设计文档编号、轮次、账本与自动化流程用语等）；代码、注释、UI 文案、测试、脚本、文件名与 Git 元数据一律适用，治理与追踪文档仅在定义/追溯必要时保留。

## 3. 文档优先级与冲突裁决

1. 用户最新明确决定：**介入真实模型、先做个人版、正式上线、直连 API、接入真实知识库检索、工具执行与 MCP 首发完整真实开放（A 方案）**。
2. 本包中标注“生产决定”的条款；它优先于原型行为。
3. 原型中未被本包改写的视觉、交互、文案。
4. 原型现有代码实现细节仅作证据，不作为生产约束。

当开发发现原型与文档不一致：**不要静默照抄原型**，先查 `prototype_baseline.md` 的差异表和 `traceability_matrix.md`；属于遗漏时提交文档变更记录，再编码。

**原型改动是一条四步链**：改原型 → 回流实现 → 回流文档与守卫 → 截图拍板 → 登记指纹。原型文件的 sha256 与每次变更的「受影响页面 / 文档 / 守卫」清单一并记在 `prototype/baseline_manifest.json`，由 `scripts/check_prototype_baseline.mjs`（已挂进 `pnpm run check:conventions`）校验；只改原型不回流，门禁直接判红。流程与判据见 `prototype/README.md`。

## 4. 全包通用约定

- **ID**：外部可见实体统一使用服务端生成 UUIDv7 字符串；不使用原型中的 `proj_xxx`/`Date.now()` 作为生产主键。
- **时间**：存储与接口用 UTC ISO 8601（毫秒精度）；展示默认 `Asia/Shanghai`；日期型字段（待办 `due_date`）用 `YYYY-MM-DD`，不带时区。
- **长度**：未注明时按 Unicode 码点计数；前端 `maxlength` 仅作体验，服务端必须同规则复验。
- **命名**：代码文件与目录用 `lower_case_with_underscores`；API JSON 字段用 `snake_case`；数据库表用 `snake_case` 复数。
- **金额/成本**：费用单位人民币元，保留 6 位小数存储、展示按 D05；模型单价为“参考价”，由供应商价格表版本号绑定，不代表平台扣费。
- **默认值**：文档中的数值是“上线初始参数”，可由配置中心调整；调整时须同步测试用例和界面文案。凡标注“待确认”的，均给出未确认时的默认执行方案。
- **过程引用**：全项目非必要不得引入开发过程外部描述或内部编号；详见 `git_conventions.md` 与 `code_comment_conventions.md`。
- **禁止事项**：禁止前端持有真实模型密钥、工具/MCP 凭据或 OAuth token；禁止把 `auditTableHtml` 一类 DOM 快照写入数据库；禁止将演示种子（`demo:true`）、假 MCP 连接、`mcp.example.com`、模拟授权、预置工具/MCP 状态带入生产；禁止未实现的按钮以可用样式出现在正式环境；禁止把工具/MCP 凭据写入日志、导出包、模型上下文或沙箱。

## 5. 待确认项与已关闭决策

以下事项不阻断开发启动，但阻断上线；默认值已在对应文档写明。OQ-03 已由用户决定 A 关闭：

| 编号  | 待确认事项                                   | 未确认时默认方案                                                                                                                                                                                                                    | 责任角色        | 详见        |
| ----- | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- | ----------- |
| OQ-01 | 首发邮件发送服务（发信域名/发信地址）        | 已确认使用阿里云邮件推送 DirectMail（华东1 杭州）：发信域名 `mail.odopen.top` 验证通过，发信地址 `noreply@mail.odopen.top` 状态正常，SMTP `smtpdm.aliyun.com:465`；待 SMTP 密码（或 RAM AccessKey）与测试收件邮箱后完成真实发信联调 | 项目负责人/运营 | D06/N03     |
| OQ-02 | 首发可用模型供应商清单与地区                 | 仅启用完成合规评估的供应商；境外供应商默认关闭，需单独告知与同意                                                                                                                                                                    | 法务/产品       | D11/D21/N02 |
| OQ-03 | 是否在首发开放工具执行、第三方 MCP、代码沙箱 | **已关闭：首发完整真实开放（A 方案）**；`TOOL_EXECUTION_ENABLED=true` 默认开启，仅保留运维故障断路器；支持 HTTP/OpenAPI/自定义工具、MCP Streamable HTTP/SSE、gVisor 代码沙箱；不做持久化 VM、stdio MCP、后台预授权副作用工具        | 产品/技术       | D01/D13     |
| OQ-04 | 生成式 AI 服务备案/算法备案适用性            | 由法务在上线前完成评估并取得所需材料                                                                                                                                                                                                | 法务            | N02         |
| OQ-05 | 平台是否收费                                 | 不收费；个人版为 BYOK，用户自付模型供应商费用                                                                                                                                                                                       | 产品/财务       | N03         |
| OQ-06 | 知识库单文件上限是否保持 500 MB              | 服务端硬限制保持 500 MB，部署配置可调低；界面同步展示当前生效值                                                                                                                                                                     | 产品/后端       | D09         |

## 6. 复查状态

已按 `traceability_matrix.md` 完成六轮复查：①原型事实核对；②字段/限制一致性；③上线门禁与遗漏扫描；④跨文档字段、枚举与 OpenAPI 契约对齐；⑤对照 `docs/prototype/prototype_baseline.html` 再次核对页面、字段、入口与接口；⑥按 2026-12 官方最新稳定线锁定技术选型并同步工程、数据、测试、运维文档。

第四轮发现并修复的问题：

- **预算语义**：统一为“月度预算 0 表示不限制且 `budget_hard_limit=false`；用户设置预算 >0 后默认开启硬限制（80% 提醒、100% 阻断新计费调用，已发起调用允许完成）”；同步 D01 P-07、D03 2.11、D05、D07、D10 环境变量、D11、G01、D02 预算弹窗与 AC-45/46，关闭硬限制时文案明确不阻断。
- **数据字典与 OpenAPI 对齐**：`openapi.yaml` 经校验为 OpenAPI 3.1.0、88 paths、128 operations、32 schemas、无缺失 `$ref`；已对齐 D07 的 `key_status=active|disabled|invalid`、`todo status/priority/repeat`、`schedule_preset/schedule_kind/schedule_time/schedule_weekday/schedule_day`、`task_run_status`、`job type/status`、`Artifact revision/version`、`ArtifactVersion source`、`Conversation status`、`Message finish_reason/attachments/usage 字段`、`Notification read_at/link`、`AuditLog ts/target/result/request_id/metadata`、`SearchConfig` 全部键与范围、`Document enabled/chunk_mode/chunk_size/chunk_overlap`、`Resource` 长度、`Memory` 与 `ProjectMemory` 区分、`File.purpose`、`Model.name`、`KBFolder`、`Project tone/icon` 等；D07 新增 `model_price_versions`、`outbox`、`cleanup_jobs` 表定义，`usage_source` 增补 `model_test`/`kb_ingest_llm`，`async_jobs.type` 增补 `usage_export`/`audit_export`，`models.capabilities` 增补 `supports_streaming`。
- **业务规则与验收**：修正 D03 待办重复实例去重、停止/异常中断消息状态、`reindex_from_model_id`、`provider.key_status`、预算默认值、模板变量展开；修正 D04 的 AC-07/10/12/20/24/30/42/47/53；删除不存在的 `artifact_draft` 与成果草稿持久化假设；知识库删除为硬删除并异步清理对象。
- **账号与会话**：D06 用户字段改为 `terms_version/privacy_version/ai_notice_version` 与 `agreed_at`，安全字段改为 `failed_attempts/locked_until`；刷新令牌仅 HttpOnly Cookie（`Path=/v1/auth`），访问令牌仅内存；移除独立的“退出所有设备”接口；冷静期允许验证码重登录后仅查看状态、导出或撤销注销；导出包与导入限制统一为解压后 ≤200 MB（含原始文件时同限）；审计留存按 90/180/365（默认 180），审计查询范围开放至 365 天。
- **文件、模型与调度**：D09 补全 `U+FFFD` 非法字节替换、取消预签名直传、补全 `kb_ingest_llm`/`kb_ingest_embedding` 计费来源、引用 D13 统一裁剪顺序、明确硬删除元数据 + 异步清理对象；D10 上传仅 API 代理、移除不存在的 `POST /v1/conversations/{id}/messages`、调度器每 30 秒扫描、删除“状态页”表述、环境变量改名 `BUDGET_HARD_LIMIT_WHEN_BUDGET_SET`；D11 修正 SSRF 表述、`thinking_level`、`supports_streaming`、`model_test`/`kb_ingest_llm` 来源与 `SENSITIVE_CONTENT_BLOCKED`；D12 清理问句式草稿为确定性重排降级规则；D18 流式中断与 D03 状态统一；D22/D24 告警与队列阈值对齐 D20。
- **引用、片段与流式错误**：`Citation` 及 D08/D12 引用字段统一为 `doc_id/doc_name`；D09 明确扫描件空文本错误码 `PARSE_EMPTY_TEXT`、病毒检出 `MALWARE_DETECTED`、上传请求内完成基础校验后置 `ready`；分块插入/编辑改为同步重算嵌入并返回 `200 Chunk`（失败不保存/不修改旧内容），与 D09 事务规则一致；D08 流式异常改为保留已输出并保存 `status=failed`、`finish_reason=error`，可手动重试（新 attempt 单独计量）；修正 `D-N02` → `N02` 与 D05 成果删除确认和错误码文案。
- **追踪矩阵**：`traceability_matrix.md` 已同步第 4 轮发现、处理与 v1.1 变更记录，并新增跨文档字段/枚举与 OpenAPI 校验结果。

第五轮（HTML 原型再核对）发现并修复的问题：

- **页面与交互对齐**：D02 改回原型真实结构——对话首页无“最近对话 8 条 + 查看全部”，会话由全局侧栏按时间分组；项目详情 hero 显示待办总数/未完成/成果数/创建时间，操作仅“编辑项目 / 在此项目中对话”，左栏为项目指令/待办/资料/最近对话（最多 6 条 + 查看全部），右栏为关联知识库/项目记忆/定时任务/成果 + 归档/删除；项目弹窗仅名称/说明/项目指令，图标由服务端取首字、色调按索引轮换；成果为只读预览 + 独立编辑弹窗（保存生成新版本、不自动保存、离开有未保存确认）；智能体新建弹窗为 4 个静态模板（仅预填名称与说明）、移除“AI 代写”与强制选模型，`model_id=null` 跟随默认，详情可改说明；技能仅保留手写正文（移除原型 ZIP 导入、AI 生成技能包与附件）；反馈为真实提交正文 ≤2000 字、页面、可选联系方式；审计筛选时间 7/30/90/180/365 天且仅展示留存期内记录；预算弹窗按预算 0 禁用硬限制、预算 >0 默认开启可二次确认关闭；用量来源列全 9 类；通知筛选为全部/未读/成功/信息/提醒/危险。D16/D17 修正项目两栏顺序与对话页侧栏说明；D18 修正离开未保存提示措辞。
- **归档与删减规则**：G01 补全原型真实拦截范围——原型归档仅禁用“在此项目中对话 / 新建待办 / 新建定时任务”（资料、记忆、关联知识库未拦截，编辑基本信息仍可用），生产按 D03 2.1/AC-18 补齐资料、记忆、关联知识库的 `PROJECT_ARCHIVED` 限制；G01 第 4 节由 9 项补全为 14 项，明确移除对话“重新生成”、智能体“AI 代写”与强制选模型、技能 ZIP/AI 生成/附件，生产创建智能体可不选模型（跟随默认，详情再配置）。
- **数据与接口落地**：D07 新增 `feedback` 表（`content varchar(2000)`、`page varchar(200)`、`contact varchar(120)`，每用户每小时 5 条）、`agents.version` 乐观锁字段与项目 `icon` 服务端生成说明，明确 `Project.kb_ids/counts` 为只读派生字段且项目无 `agent_id/model_id`；D08 与 `openapi.yaml` 新增 `POST /feedback`（201 `{id, created_at}`）；`openapi.yaml` 移除 `Project.agent_id/model_id/icon/tone/status` 可写字段、`Resource.tags`、`Artifact.source_snapshot/summary` 可写字段与 `Agent.icon`，新增 `Artifact.project_id` 可写、`Document.size_bytes`、`Notification.link` 结构化白名单、`AuditLog` 中文类别与可空 `target`、`Provider.vendor_option` 枚举、`thinking_level/temperature` 按模型 `capabilities` 校验；最终校验 88 paths、128 operations、32 schemas、无缺失 `$ref`、无未引用 schema。
- **业务规则与验收**：D03 统一重试错误码为 `PROVIDER_RATE_LIMITED`、对话失败重试使用新 `Idempotency-Key` 新建 attempt 并单独计量、删除知识库引用改指第 3 节级联表、模型删除时清空知识库 `agent_model_id/vlm_model_id` 或阻断嵌入/重排引用、删除定时任务/成果的通知清理改为确定性规则、补充智能体创建与配置规则；D01 修正 TTFT 超时（首字 30s/总时长 300s）与重试计量说明，不支持/超限附件直接拒绝；D04 修正 AC-06 导出范围、AC-21 最终输出命中替换为安全文案且审计仅记类别、AC-30 成果删除仅置空 `task_runs.artifact_id` 与删除指向该成果的通知、AC-41 清空试运行仅清内存/`sessionStorage` 不删用量账本，回归 #1 对齐原型真实归档范围；D05 对齐“发送前隐私保护”覆盖输入/附件/最终输出与归档提示文案；G02 同步第 5 轮记录与 v1.2。

第六轮（2026-12 技术栈锁定与升级）发现并修复的问题：

- **技术栈锁定**：D10 第 2 节由“参考技术栈（可替换）”改为 2026-12-21 锁定的全栈 TypeScript 基线——Node.js 26.15 LTS + TypeScript 7.1.2 + pnpm 12；Web 为 React 19.3.1 + React Router 8.5.5 + Vite 8.4.4（Rolldown/Oxc）+ TanStack Query 5.108.9 + React Hook Form 7.94.0 + Zod 4.6.7 + marked 18.4.2 + DOMPurify 3.5.2；API 为 NestJS 12.7.3（ESM）+ Fastify 5.12.10 + Zod 4.6（Standard Schema）；队列为 BullMQ 6.9.0 + ioredis 6.2.0 + Redis 8.12；数据为 PostgreSQL 19.0 + pgvector 1.0.0 + pg 8.23（手写参数化 SQL/版本化迁移，不引入 ORM）；对象存储 `@aws-sdk/client-s3 3.1194.0`；解析 `pdfjs-dist 6.5.438`、`mammoth 1.13.1`、`ExcelJS 4.4.0`、`cheerio 1.2.0`；可观测 `pino 10.4.0` + OpenTelemetry；测试 Vitest 5.1.2、Playwright 1.66.1、oxlint 1.98.0、Prettier 3.10.3。明确不采用 Fastify 6 alpha、Drizzle 1.0 RC、Node 27 alpha，不引入 Next.js/SSR/RSC、Qdrant、RabbitMQ/Celery、Python/FastAPI 备选栈。
- **前后端工程规范**：D18 锁定 ESM 前端工程、`openapi-typescript 7.13.0` 生成类型、TypeScript 7.1 `strict`/`noUncheckedIndexedAccess` 与 `tsc --noEmit`、Vite 8 仅转译打包、CSS Modules + 令牌、React 19.3 `<ViewTransition>` 可选使用边界（仅 `startTransition`、尊重 `prefers-reduced-motion`）、oxlint/Prettier/Vitest 5.1/Playwright 1.66；D19 锁定 ESM 约定（`"type":"module"`、`.js` 相对导入）、NestJS 12 Standard Schema/Zod 4.6 校验、`pg` 8.23 参数化 SQL、PostgreSQL 19 `uuidv7()`、Fastify 5 SSE 流实现、pino 10 日志、Vitest 5.1 + Testcontainers（PG19/pgvector1.0/Redis8.12）+ Fastify `app.inject()`。
- **数据与 RAG**：D07 数据库基线升级为 PostgreSQL 19 + pgvector 1.0.0，`id` 默认 `uuidv7()`，`kb_chunks.embedding` 为无 typmod `vector`，全文使用内置 `tsvector`+GIN（应用侧 bigram 写入 `search_tsv`），不再依赖 `zhparser`/`pg_bigm`；D09 文本提取章节引用 D10 锁定解析库（pdfjs-dist/mammoth/ExcelJS/cheerio/PPTX OOXML）与隔离 Worker 要求；D12 同步 pgvector 1.0 HNSW、1.0 默认启用迭代索引扫描的 `EXPLAIN ANALYZE` 验证与 `hnsw.iterative_scan` 记录要求，补充距离过滤查询性能回退处置；D20 锁定 BullMQ 6.9 + Redis 8.12（使用 Redis backend，不使用 BullMQ 6 的 PostgreSQL backend）；D22 向量容量与 pino/OTel 口径同步；N03 托管数据库/Redis 采购要求改为 PostgreSQL 19 + pgvector 1.0.0、Redis 8.12。
- **测试、发布与治理**：D23 移除 ESLint/Jest/Python pytest/Supertest/Dredd 等混合栈工具，统一 oxlint/Prettier/TypeScript 7.1/Vitest 5.1/Playwright 1.66/axe-core/Fastify inject/Testcontainers/Spectral；D24 上线检查单增加 Node 26.15、NestJS 12 ESM、Fastify 5.12、PostgreSQL 19 + pgvector 1.0.0、Redis 8.12、BullMQ 6.9 与镜像 digest 核对；N01 的 M0/M1 准出与底座任务同步锁定基线；D21 依赖升级节奏统一为每周评估补丁与安全更新、每季度次版本窗口、高危 CVE 立即修复。
- **复查验证**：`openapi.yaml` 保持 88 paths / 128 operations / 32 schemas、无缺失 `$ref`；`design_tokens.json` 合法；`docs/` 共 32 份；全文扫描旧版本（React 18、TypeScript 5、Node 22、PostgreSQL 16、Redis 7、ESLint、Jest、FastAPI、pytest、Qdrant 等）仅剩变更说明中的“不采用/已移除”语境；Markdown 表格列数校验 0 处不匹配（顺带修复 D06/D08 表格内未转义 `|` 导致的列错位）；N02 法务材料、D14 评测数据、N03 报价与排期仍为外部待确认项，不影响开发启动。

第七轮（2026-12-21 工具/MCP A 方案全部文档同步）发现并修复的问题：

- **统一范围口径**：撤回此前 `P-04`/`ENABLE_TOOL_EXECUTION=false`/隐藏资源库页签/`403 FEATURE_DISABLED` 的错误设定；D01 P-04、D02 路由与资源库、D03、D04（AC-42/43/55–58）、D13、D24、N01–N03、README 统一为工具/MCP 首发完整真实开放。D13 重写为 v1.4（工具类型、MCP/OAuth、调用循环、风险分级、确认、沙箱、SSRF、凭据、配额与审计）；D24 新增 gVisor 节点、工具/MCP 冒烟、灰度指标、断路器降级与故障 Runbook；N01 扩展 M4 准出与工具/MCP/沙箱工作流、依赖与风险；N02 增加工具/MCP 数据映射、第三方清单、隐私政策/协议要点、凭据删除与跨境提示；N03 增加沙箱节点池、工具出站代理、Tavily 基线（用户自付/合规评估）、成本公式与配额控制；G01/G02/D05/D06/D15/D16/D17 同步工具与 MCP 原型差距、现状、文案与组件。
- **接口与数据落地**：`openapi.yaml` 当前校验为 **OpenAPI 3.1.0、94 paths、134 operations、52 schemas、缺失 `$ref` 0**；新增 `/resources/{id}/tools/test`、`/resources/{id}/test`、`/resources/{id}/mcp/refresh-tools`、`/resources/{id}/mcp/oauth/start`、`/oauth/mcp/callback`、`/tool-calls/{call_id}/confirm`，资源四类（skill/prompt/tool/mcp）及凭据/确认/SSE 工具事件贯通 D07/D08/D13/D18/D19/D21/D22/D23/D24。D07 新增 `tools`、`mcp_servers`、`integration_credentials`、`tool_calls` 与相关枚举/审计/迁移说明；D04 验收由 54 条增至 **58 条（AC-55～58）**。
- **工程、安全与验证**：D10/D18/D19/D20/D21/D22/D23 已补 MCP SDK `@modelcontextprotocol/sdk 1.32.3`、OpenAPI 解析 `@apidevtools/swagger-parser 13.1.0`+`yaml 2.9.1`、gVisor/Firecracker、工具出站代理、KMS 凭据加密、SSRF/OAuth/沙箱测试与门禁；D24 上线检查单已核对；全库扫描确认无残留“工具/MCP 首发关闭、隐藏资源库、`ENABLE_TOOL_EXECUTION=false` 保持关闭、模拟授权/预置假 MCP”等口径（`FEATURE_DISABLED` 仅保留为非工具类的通用错误）。

文档中不存在未解释的占位符或与原型事实冲突的“已存在”表述。明确标注为**待外部输入**的事项（D14 评测实测结果、N02 法务结论与备案编号、N03 供应商正式报价、D24 发布人员、N01 排期）属于事实状态说明，不伪装为已完成；其中 D14 评测通过、法务确认、报价回填是上线门禁，而不是开发启动阻塞项。

第八轮（2026-12-21 登录方式变更：邮箱验证码替代手机号登录）发现并同步的问题：

- **产品决定**：用户确认首发登录方式由“手机号 + 短信验证码”改为“邮箱 + 邮箱验证码”，不再依赖短信服务商、短信签名与模板；用户具备阿里云服务器与邮件发送能力；截图已确认使用阿里云邮件推送 DirectMail（华东1 杭州，发信域名 `mail.odopen.top` 验证通过，发信地址 `noreply@mail.odopen.top` 状态正常，SMTP `smtpdm.aliyun.com:465`），待 SMTP 密码与测试收件邮箱。
- **账号、数据与接口**：D06 账号字段与验证码流程、D07 `users`（`phone_e164/phone_hash` → `email/email_hash`）、D08 `api_contract.md` 与 `openapi.yaml`（`/auth/sms/send|verify` → `/auth/email/send|verify`，User `phone_masked` → `email_masked`，OpenAPI v1.2.0）、D04 AC-01～AC-03、D02 登录/账号页面、D19/D21/D22/D23 脱敏与测试口径同步为邮箱验证码；掩码示例统一为 `a***@example.com`。
- **环境与治理**：D10 环境变量 `PHONE_HMAC_KEY/SMS_PROVIDER_CONFIG` → `EMAIL_HMAC_KEY/MAIL_PROVIDER_CONFIG/MAIL_FROM_ADDRESS`；D13/D24/N01/N02/N03/E01/E03/G01 同步为邮件发信与发信域名 SPF/DKIM 合规；PRD 中“任务通知邮件/短信/Webhook”仍列为非目标，D03/D21 的敏感内容过滤仍检测对话中的手机号（用户内容 PII，与登录方式无关）。
- **验证**：`openapi.yaml` 保持 94 paths / 134 operations / 52 schemas、无缺失 `$ref`；全库 grep 检查剩余“手机号/短信”仅保留在敏感过滤、非目标通知与变更说明语境。

## 7. 目录结构与过程证据归档

`docs/` 分层如下：根目录放**现行规范与治理材料**；`prototype/` 放原型基线单文件；`visual_baselines/` 放视觉证据（`pages/` 页面锚层与 `components/` 组件层，历史批次打包在 `archive/`）；`audit_phantom_config/` 放配置真实性审计（8 个模块各 1 份 + 索引，正文的 `path:line` 引用由 `scripts/check_audit_doc_refs.mjs` 校验，改代码导致引用失效时需随批重锚）；`archive/` 放**历史证据**——可追溯当时做了什么、依据什么门禁，但**不能作为实现依据**；与根目录文档冲突时，以根目录现行规范为准。

### 7.1 基线资产 `prototype/prototype_baseline.html`

| 项           | 值                                                                                                                    |
| ------------ | --------------------------------------------------------------------------------------------------------------------- |
| 文件         | `docs/prototype/prototype_baseline.html`                                                                              |
| 规模         | 21,371 行 / 1,602,327 字节，单文件 HTML + CSS + JS，无外部依赖                                                        |
| 完整性       | sha256 前缀 `9a2f4a62482e1e28`；换版本须同时更新本行与 G01                                                            |
| 用途         | G01 与 D02 的原型事实来源；截图对比采集脚本默认读取此路径，可用对应环境变量覆盖                                       |
| 与生产的边界 | 原型里的模型回复、检索、定时任务、工具调用、登录与部分导入导出为演示或硬编码，生产按 D01–D24 替换，禁止带演示逻辑上线 |

### 7.2 过程证据归档 `archive/`

| 归档类别             | 内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | 数量 |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| 里程碑验收与实施报告 | `m2_*_report`、`m3_*_report`、`m4_*_report`、`m5_*_report`、`agents_ui_report`、`artifacts_ui_report`、`resources_ui_report`、`workspace_*_report`、`scheduled_tasks_ui_report`、`settings_audit_ui_report`、`tools_mcp_resources_ui_report`、`agent_trial_notifications_ui_report`、`tool_runner_sandbox_report`、`core_modules_test_report`、`full_test_execution_report`、`feedback_system_alignment_report`、`eval_report_2026_12_22`、`release_go_no_go_report`、`release_handoff_2026_12_25` | 46   |
| 一次性体系复查       | `systemic_defect_review_2026_12_25`、`external_standards_review_2026_12_25`、`color_system_review_round2_2026_12_25`、`layout_scale_review_2026_12_26`                                                                                                                                                                                                                                                                                                                                             | 4    |
| 一次性用例集         | `test_cases_color_system_2026_12_25`、`test_cases_color_surfaces_2026_12_26`、`test_cases_external_standards_2026_12_25`、`test_cases_feedback_ui_2026_12_25`、`test_cases_floating_overlay_2026_12_26`、`test_cases_layout_scale_2026_12_26`、`test_cases_positioning_2026_12_26`、`test_cases_state_expression_2026_12_26`、`test_cases_typography_2026_12_25`、`test_quality_retrospective`                                                                                                     | 10   |
| 一次性评测与门禁数据 | `m3_11_golden_sample_{raw,gate_raw,rescore}.json`、`m5_03_{golden_dataset_readiness,performance_baseline}.json`、`m5_04_{image_scan,release_gate_scan,restore_drill_local}.json`                                                                                                                                                                                                                                                                                                                   | 8    |
| 竞品取色证据         | `competitor_color_evidence_2026_12_29`（豆包 / Kimi / DeepSeek 真实界面取色实测报告，含 8 张截图、`samples.json` 与采集脚本目录）                                                                                                                                                                                                                                                                                                                                                                  | 1    |

归档使用规则：

- 现行接口、字段、页面、验收口径只在根目录文档里定义；归档报告里的路由清单、字段表、页面结构均按当时状态记录，**不再维护**。
- 归档报告引用的历史里程碑截图与横切组已退出基线工作树：现行基线只保留 `docs/visual_baselines/` 下页面锚层（`pages`）与组件层（`components`）；其余 36 个历史批次目录打成 34 个 `<batch>.tar.zst`，包体不入库、存于仓库外归档目录，库内只留 `docs/visual_baselines/archive/index.json`（文件名、字节、sha256、批次、张数）；不参与签名清单、守卫与像素 diff，追溯时按索引核 sha256 后解包到 `tmp/` 比对；归档报告中的证据路径已降为文件名。
- 已被后续改造取代的界面描述（例如早前知识库详情"文件 / 搜索测试 / 设置"三页签、分段预览弹窗）以 D02 `page_inventory.md` 与代码现状为准；归档报告保留原文不改写（历史截图引用按上一条降为文件名）。
- 一次性预览样张（登录注册页静态预览）随生产页面落地已无追溯价值，已从仓库删除；需要时由页面代码重新生成。
