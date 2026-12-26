# M2-10 浏览器回归测试报告（AC-07～AC-17、AC-44～AC-46）

- 执行时间：2026-12-22 09:06:58～09:07:51（Asia/Shanghai，脚本内记录 `2026-12-22T01:06:58Z`～`01:07:51Z`）
- 测试环境：本地云主机测试环境；API `127.0.0.1:18082`、Web preview `127.0.0.1:14173`、PostgreSQL 19（真实库与 RLS）、Redis、Vault Transit、MinIO 均为本地真实服务
- 测试对象：`develop` 分支 M2 前端预算/配额补齐与既有 M2 聊天、模型服务、附件能力
- 执行脚本：`scripts/m2_10_browser_regression.mjs`（Playwright Chromium + Node `fetch` + PostgreSQL/Redis 辅助断言；仅本地/测试环境使用）
- 原始结果：`docs/visual_baselines/m2_10/e2e_results.json`
- 截图证据：`docs/visual_baselines/m2_10/ac*.png`（19 张，1440×900 浅色）
- 关联任务：M2-10（依赖 M2-05～M2-08 均 `done`）；关联文档：D04 V-01、D23、AC-07～AC-17、AC-44～AC-46

## 1. 结论

**本轮浏览器回归 14 / 14 条 AC 通过，无未解决失败项。** 测试期间使用真实 AMD 模型 Key 完成供应商校验、模型发现、真实流式对话、多附件注入、停止生成、预算 80% 提醒与 100% 硬阻断验证；无效 Key 与本地/元数据地址拒绝使用真实后端请求验证。未使用 mock 模型或伪造成功状态。

本轮同时补齐了 AC-45/AC-46 的 3 个前端缺口：

1. 模型服务页顶部预算提示横幅（80% warning / 已超出预算 / 已触发硬限制，附「调整预算」入口）；
2. 对话页 `QUOTA_EXCEEDED` 错误提供「提高预算 / 关闭硬限制 / 换模型」三个入口，并保留用户输入草稿；
3. 关闭预算硬限制增加二次确认弹窗（确认前不发送 PATCH），后端写入 `budget_updated` 审计的 `hard_limit_disabled: true`。

## 2. 本轮定向自动化与静态验证

| 检查                 | 命令/范围                                                                                                                  | 结果                                                                                            |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Web 组件定向测试     | `models_page.test.tsx`、`models_dialogs.test.tsx`、`chat_composer.test.tsx`                                                | 3 文件 17 / 17 通过（含 80% 顶部横幅、关闭硬限制二次确认前不发 PATCH、`QUOTA_EXCEEDED` 三入口） |
| Web lint             | `pnpm --filter @agentstudio/web run lint`                                                                                  | 43 文件，0 warnings / 0 errors                                                                  |
| Web typecheck        | `pnpm --filter @agentstudio/web run typecheck`                                                                             | 通过                                                                                            |
| Web production build | `pnpm --filter @agentstudio/web run build`                                                                                 | 通过（仅 Vite 既有的 >500 kB chunk 提示）                                                       |
| 格式校验             | `pnpm run format:check`                                                                                                    | 通过                                                                                            |
| M2 门禁契约复跑      | `provider_adapter.test.ts`、`provider_adapter_stream.test.ts`、`openapi_contract.test.ts`、`model_reference_guard.test.ts` | 4 文件 32 / 32 通过（含 2 家供应商适配器契约 16 用例）                                          |
| 远程 CI              | 代码与文档提交推送到 `develop` 后运行 GitHub Actions（见 E02）                                                             | 记录于 E02 执行日志                                                                             |

> 遵循本地只跑改动相关定向测试的偏好；本地未执行全量测试，全量由远程 GitHub CI 执行。

## 3. 逐条 AC 证据

| AC                             | 结果            | 浏览器与接口证据                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | 证据文件 / 截图                                                                                                        |
| ------------------------------ | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| AC-07 添加供应商并校验         | 通过            | 自定义供应商 + 真实有效 Key，`POST /v1/providers` 201；`key_status=active`，响应仅 `key_hint`（`••••df88`）且响应体/页面无完整 Key；PG 中 `credential_ciphertext` 非明文且不含完整 Key、存在 `credential_kms_key_id`；审计 `provider_added` 不含 Key；卡片显示脱敏 Key                                                                                                                                                                                                                                                                                                                                  | `ac07_provider_verified.png`                                                                                           |
| AC-08 无效密钥                 | 通过            | DeepSeek 预设 + 无效 Key 校验返回 502 `PROVIDER_AUTH_FAILED`，弹窗提示「供应商鉴权失败，请检查 API Key」，供应商列表未落库；「仅保存不校验」返回 201、`key_status=invalid`；卡片显示「密钥无效 / 尚未通过校验」；点击「测试连接」出现失败提示「API Key 未通过供应商校验」；对其模型调用 `POST /v1/chat/stream` 返回 502 `PROVIDER_AUTH_FAILED`，模型测试返回 `ok=false`、`PROVIDER_AUTH_FAILED`                                                                                                                                                                                                         | `ac08_invalid_key_rejected.png`、`ac08_saved_invalid_provider.png`                                                     |
| AC-09 模型发现与添加           | 通过            | 添加模型向导弹窗选择临时真实供应商 → `GET /v1/providers/{id}/remote-models` 200，返回 16 个模型并展示；「填入表单」带出名称/Key/类型；修改为 `embedding` 后维度填 `0` 被拒并提示「向量维度需为 1～16384 之间的整数」；切回 `chat` 创建临时模型 201；同名跨类型再次提交返回 409 `CONFLICT`，弹窗提示「名称已存在，请更换后重试」                                                                                                                                                                                                                                                                         | `ac09_model_discovery.png`、`ac09_duplicate_409.png`                                                                   |
| AC-10 流式对话                 | 通过            | 真实发送消息，捕获 SSE 事件序列 `meta → delta → usage → done`；`meta` 到达 44.1 ms（目标 ≤100 ms），首个 `delta` 796.9 ms（TTFT 目标 ≤3000 ms）；正文 148 字符逐段渲染；刷新页面后完整保留含 `M210-回归完成-...` 的回复；用量调用次数 12→13，新用量事件 `source=chat`、`input_tokens=48`、`output_tokens=64`、`usage_estimated=false`                                                                                                                                                                                                                                                                   | `ac10_streaming_complete.png`、`ac10_reload_persisted.png`                                                             |
| AC-11 供应商鉴权失败/限流/超时 | 通过（M2 范围） | 浏览器写入 Redis 30 次限流窗口后发送，返回 429 `RATE_LIMITED`、`Retry-After: 59`；页面提示「操作太频繁，请稍后再试。（59 秒后可重试）」，草稿保留，未创建新会话；鉴权失败提示由 AC-08 覆盖；`PROVIDER_AUTH_FAILED` / `PROVIDER_RATE_LIMITED` / `PROVIDER_TIMEOUT` 均不记录成功用量的后端集成证据见 `m2_05_chat.integration.test.ts`（M2-05）与 `m2_08_e2e.mjs` 失败重试证据（M2-08）                                                                                                                                                                                                                    | `ac11_rate_limited.png`                                                                                                |
| AC-12 停止生成                 | 通过（M2 范围） | 等待实时正文段落输出 >20 字（`contentBeforeStop` 以「广州的冬天，第一件事是“不像冬天”…」开头）后点击「停止」；页面显示「已停止生成」，无错误提示；服务端保存 `status=stopped`、`finish_reason=stopped`，已输出内容 38 字符持久化（`## 广州的冬天…`）；单条消息无错误组件。工具确认 `call_id` 立即取消属 M4 工具执行范围，随工具模块验收                                                                                                                                                                                                                                                                 | `ac12_stopped.png`                                                                                                     |
| AC-13 删除保护                 | 通过（M2 范围） | 新建无数据用户 B，仅配置 1 个供应商与 1 个可用对话模型；在供应商页删除被 409 `LAST_CHAT_MODEL_REQUIRED` 阻断，弹窗内提示「至少保留一个可用对话模型」并保持打开；模型列表删除最后一个对话模型同样 409 与提示。供应商清理代码保留 `knowledge_bases` 引用检查（`model_reference_guard.test.ts` 4 用例通过）；真实知识库引用与受影响智能体回退依赖 M3/M4 模块，未在本轮伪造，随 M3/M4 回归                                                                                                                                                                                                                  | `ac13_last_provider_blocked.png`、`ac13_last_model_blocked.png`                                                        |
| AC-14 自定义 Base URL 安全     | 通过            | 浏览器添加自定义供应商 Base URL 填 `http://127.0.0.1:18082/v1`，返回 400 `VALIDATION_ERROR`（`https_required`）且不落库；API 复核 `http://127.0.0.1/v1` 与 `http://169.254.169.254/latest` 均 400 `VALIDATION_ERROR`；HTTPS 证书校验失败不发模型请求由 M2-04 出站 URL 与适配器测试覆盖                                                                                                                                                                                                                                                                                                                  | `ac14_ssrf_rejected.png`                                                                                               |
| AC-15 服务端直连               | 通过            | 全程监控浏览器请求，请求 host 仅 `127.0.0.1:14173`；7 次 `/v1/chat/stream` 均为同源代理请求，未向 `developer.amd.com.cn`、`api-maas.teleai.com.cn`、`api.deepseek.com` 等供应商域名发起请求；扫描 `/v1/providers`、`/v1/models`、`/v1/settings` 响应与页面 DOM 未发现完整 Key（`responseLeak=false`、`providerListContainsApiKey=false`）；代码审计与后端出口证据见 `docs/archive/m2_04_contract_security_report.md` 与 `m2_05_chat.integration.test.ts`                                                                                                                                                        | `docs/visual_baselines/m2_10/e2e_results.json`                                                                         |
| AC-16 无模型阻断               | 通过            | 新用户 B 进入 `/chat` 顶部显示「还没有可用的对话模型…」提示与「去配置模型服务」按钮；发送按钮禁用，输入文字后仍禁用；未创建任何会话（0）、用量 0 次；点击按钮成功跳转 `/models`                                                                                                                                                                                                                                                                                                                                                                                                                         | `ac16_no_model_banner.png`                                                                                             |
| AC-17 文本附件                 | 通过            | 选择 `.pdf` 被拒提示不支持类型，513 KB 文件被拒提示「附件过大：big.txt 超过 512 KB 限制」，第 6 个附件被拒提示「每条消息最多添加 5 个附件」，均不产生附件 chip；随后上传 3 个合法文本/代码附件（`notes.md`、`sample.ts`、`extra.txt`），用户气泡显示 3 个文件名；真实模型回复正确读取各前段内容中的 `M210-NOTES-731`、`M210-SAMPLE-952`、`M210-EXTRA-184`，证明已注入上下文而非仅记录文件名                                                                                                                                                                                                             | `ac17_three_attachments.png`                                                                                           |
| AC-44 全来源用量（M2 范围）    | 通过（M2 范围） | `usage_events` 查询本轮对话记录：`source=chat`、1 行、`input_tokens=48`、`output_tokens=64`、`estimated_rows=0`；用量汇总 `GET /v1/usage/summary?range=month&source=chat` 共 13 次调用；`usage_estimated=true` 标记由 M2-09 `chat_usage.test.ts` 与 `m2_05_chat.integration.test.ts` 缺失 usage 场景覆盖。`agent_trial`、`scheduled_task`、知识库索引/查询嵌入/重排/问题优化等来源依赖 M3/M4 模块落地，本阶段未伪造记录，随对应模块验收                                                                                                                                                                 | `docs/visual_baselines/m2_10/e2e_results.json`                                                                         |
| AC-45 预算 80% 提醒            | 通过            | 读取实时已用 Token `2093`，设置月度预算 `2463`（约 85% 使用率）并关闭硬限制，`PATCH /v1/settings` 200；模型服务页预算卡出现「已达 80% 提醒」且顶部 `role=status` 横幅出现「已达 80% 提醒…调整预算」；随后真实发送对话请求成功，调用未被阻断                                                                                                                                                                                                                                                                                                                                                             | `ac45_budget_warning.png`                                                                                              |
| AC-46 预算 100% 硬阻断         | 通过            | 将预算设为当时已用 `2093` 并开启硬限制，PATCH 200；卡片与顶部 `role=alert` 横幅显示「已触发硬限制」；在 `/chat` 发送返回 429 `QUOTA_EXCEEDED`，提示含「提高预算 / 关闭硬限制 / 换模型」三个入口，草稿保留，未创建新会话；点击「提高预算」跳转 `/models?budget=adjust` 自动打开预算弹窗，预算提高至 `102143` PATCH 200 后返回对话页发送成功；访问 `/models?budget=soft` 弹窗开关默认关闭，点击保存先出现「关闭预算硬限制」确认弹窗，点「确认关闭」后才发送 PATCH 200；PG `audit_logs action=budget_updated` 的 `metadata.hard_limit_disabled` 由 `false` 变为 `true`；组件测试同时断言确认前不调用 PATCH | `ac46_hard_limit_card.png`、`ac46_quota_blocked.png`、`ac46_after_raise_callable.png`、`ac46_disable_hard_confirm.png` |

## 4. 失败项与预期异常请求

- **未解决失败项：0。** 无页面 JS 运行时错误（`page_errors=[]`）。
- 浏览器控制台 7 条 `Failed to load resource` 均来自本清单内的预期错误响应，不是未处理异常。
- 记录到的非 2xx 响应均为测试刻意触发的预期结果：

| 场景                     | 状态码 | 响应码                     | 是否预期 |
| ------------------------ | -----: | -------------------------- | -------- |
| AC-08 无效 Key 校验      |    502 | `PROVIDER_AUTH_FAILED`     | 预期     |
| AC-09 同名模型跨类型重复 |    409 | `CONFLICT`                 | 预期     |
| AC-14 本地 Base URL      |    400 | `VALIDATION_ERROR`         | 预期     |
| AC-13 删除唯一供应商     |    409 | `LAST_CHAT_MODEL_REQUIRED` | 预期     |
| AC-13 删除最后对话模型   |    409 | `LAST_CHAT_MODEL_REQUIRED` | 预期     |
| AC-11 触发限流           |    429 | `RATE_LIMITED`             | 预期     |
| AC-46 预算硬限制         |    429 | `QUOTA_EXCEEDED`           | 预期     |

- 回归脚本首版在 AC-12 中只检查了助手卡片文本长度，发现容易把标题计入内容；已改为等待实时正文 `<p>` 实际输出后再停止，并轮询 API 验证持久化正文长度 38，复跑通过。该问题属于回归脚本判定条件，不涉及产品缺陷。
- 测试结束清理：临时供应商（含无效 Key 与临时模型）全部删除/级联清理；新用户 B 及其审计记录删除；测试会话删除；预算恢复为 `monthly_token_budget=2000000`、`budget_hard_limit=false`（PATCH 200）；Redis 限流键删除；本地测试账号无 `M210*` 残留。

## 5. V-01 视觉对照与差异清单

对照基线：高保真原型 `/home/user/Doubao/chats/38460583545246722/output/personal_prototype.html`（预算告警样式 `.quota-budget-alert`，模型服务页预算卡与弹窗）及 M2-07 已归档基线 `docs/visual_baselines/m2_07/`。

| 范围                                           | 本轮截图                                                        | 与原型/基线对照                                             | 差异与处理                                                                                                                                                            |
| ---------------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 模型服务页 80% / 100% 顶部预算横幅             | `ac45_budget_warning.png`、`ac46_hard_limit_card.png`           | 复用原型告警条的警示色、圆角、字号与「调整预算」次按钮样式  | 原型预算提示主位在用量页，M2 尚无用量页，按 AC-45 在模型服务页补充顶部提示；与预算卡内部提示并存，分别承担页面级提示与卡片明细，属于有意增强，不改变既有页签/卡片布局 |
| 对话页预算硬阻断提示与三入口                   | `ac46_quota_blocked.png`                                        | 提示条沿用对话页 `MODEL_UNAVAILABLE` 警示条样式与主色链接   | 原型无配额三入口同态；新增「提高预算 / 关闭硬限制 / 换模型」行内操作，1440 宽度单行展示，点击区域清晰；与该提示条同宽不挤压输入区                                     |
| 关闭硬限制二次确认弹窗                         | `ac46_disable_hard_confirm.png`                                 | 复用既有 `ConfirmDialog` 尺寸、标题、正文与危险确认按钮样式 | 原型无二次确认状态；文案明确提示继续调用与写入审计，属于 AC-46 强制交互                                                                                               |
| 无模型阻断、供应商删除保护、错误提示等既有状态 | `ac16_no_model_banner.png`、`ac13_last_provider_blocked.png` 等 | 与 M2-07/M2-08 既有浅色基线的排版、字段、按钮样式一致       | 无新增偏差；本轮 M2-10 截图仅覆盖 1440 浅色运行状态，新增状态的深色与 390 宽度视觉矩阵留待 M5-01 全量 V-01 回归补齐（不影响 AC 交互验收）                             |

## 6. 范围注记与遗留

1. **AC-13**：唯一对话模型删除/停用保护已浏览器实测；知识库使用嵌入模型时禁止删除/停用其供应商，以及删除其他供应商后智能体回退默认模型/清空并返回受影响数量，分别依赖 M3 知识库表与 M4 智能体表，留对应模块真实验收（供应商清理逻辑已预留引用检查与受影响数量返回）。
2. **AC-44**：M2 只存在 `chat` 用量来源；试运行、定时任务、知识库索引/查询/重排/优化等来源随 M3/M4 落地后补齐真实触发验收。
3. **AC-11 / AC-12**：`PROVIDER_TIMEOUT` 浏览器可重复触发条件不足，采用 M2-05 集成测试 + M2-08 E2E 失败/重试证据补齐；工具副作用确认取消 `call_id` 随 M4 工具执行验收。
4. 真实测试 Key 冒烟证据：本轮在本地测试环境使用真实 AMD 模型 Key（供应商校验、远端模型列表、真实对话、附件与停止生成）与真实 DeepSeek 无效 Key（仅验证鉴权失败映射）；生产预发环境真实 Key 冒烟仍按计划在预发记录，不将本地测试结果冒充预发验收。
