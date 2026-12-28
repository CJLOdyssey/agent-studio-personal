# M4-09 成果、版本、恢复与删除级联 · UI 与验收报告

> 注（2026-12-28）：文中 `prototype_*.png` 原型截图已移出视觉基线库，需现场生成到 `tmp/prototype_screens/`（口径见 `docs/visual_testing_strategy.md` 第 6 节）。

> 注（2026-12-29）：文中历史里程碑截图与采集结果已退出视觉基线库（现行基线只保留页面锚层、组件层与 scope 内横切组），正文证据路径已降为文件名，需要时从 git 历史取回。

- 执行日期：2026-12-23（Asia/Shanghai）
- 任务：M4-09 成果、版本、恢复与删除级联（依赖 M4-07 done）
- 覆盖验收：AC-29 成果版本、AC-30 成果删除
- 视觉门禁：V-01，对照高保真原型 `docs/prototype/prototype_baseline.html` 成果片段

## 1. 实现范围

### 后端与契约

- 新增 `apps/api/src/artifacts/artifacts_validation.ts`、`artifacts_service.ts`、`artifacts_controller.ts`，接入 `AppModule` 与 `main.ts`。
- 名称规范化：NFC + trim；空白 → `未命名成果.md`；`.markdown`（大小写不敏感）→ `.md`；已有 `.md` 大小写统一；无后缀追加 `.md`；超过 60 字符截断主文件名并保留 `.md`；控制字符拒绝。
- 正文上限 200,000 码点，拒绝控制字符；`summary` 始终由服务端从正文前 200 个纯文本字符生成，忽略客户端传入值。
- 创建：校验项目与来源（对话/待办/定时任务/智能体）归属，不存在或非本人返回 400；记录智能体快照；创建 `revision=1` 及 `artifact_versions` 创建行；写 `artifact.create` 审计。
- 列表：`project_id`、`q`（名称/正文 ILIKE，转义 `%_\`）、游标分页固定 `updated_at DESC, id DESC`，默认 50、最大 100；列表不返回正文，带项目名、来源实时标题、智能体快照、`version_count`。
- 编辑：支持 `If-Match`（`"n"`/`W/"n"`）与 body `version`，一致性/冲突校验，冲突返回 `409 CONFLICT` 及当前版本；仅改名/项目不递增 `revision` 但 `version` 递增；正文变化才生成 `edit` 版本并裁剪至 20 个版本；空更新 400；写 `artifact.update` 审计。
- 历史与恢复：版本倒序，默认不查询正文，返回 `content_chars` 与 `summary`，`include_content=true` 才带正文；恢复当前版本无操作；恢复旧版本前若当前正文与最新版本不同先补存 `edit`，再写入新 `restore` 版本并裁剪 20 个版本；目标不存在 404；仅在产生新版本时写 `artifact.restore` 审计。
- 删除：事务内 `FOR UPDATE`；显式置空 `task_runs.artifact_id`、删除 `link->>'artifact_id'` 指向该成果的通知、级联删除版本；保留来源对话/消息/待办/定时任务；写 `artifact.delete` 审计并记录解除运行数与删除通知数；返回 204。
- 下载：真实鉴权；`text/markdown; charset=utf-8`、`Content-Disposition` ASCII fallback + `filename*`、`nosniff`、`no-store`；正文头部注入 HTML 注释形式的 AI 生成内容隐式标识（内容 ID 含成果 ID 与 revision、导出时间）；写 `artifact.download` 审计。
- `docs/openapi.yaml` 更新并执行 `node scripts/generate_api_types.mjs` 重新生成 `apps/web/src/api/api_types.ts`。
- 契约与规则同步：`docs/api_contract.md`、`docs/data_dictionary.md`、`docs/business_rules.md`。

### 前端

- 新增 `apps/web/src/features/workspace/artifacts_tab.tsx`，并在 `workspace_page.tsx`、`workspace.module.css` 接入工作台「成果」页签。
- 成果列表：服务端搜索（220ms 防抖）、项目筛选、真实计数页签（`100+`）、加载/错误重试/真实空态、卡片展示项目/来源/更新时间、摘要、`v{revision} · {version_count} 个版本`；支持 `?artifact=<id>` 聚焦打开预览。
- 新建/编辑弹窗：名称上限 60 字符、项目下拉、Markdown 文本域与 200,000 字符计数、字段错误；编辑携带 `If-Match`；乐观锁冲突展示“成果已在其他页面或窗口更新”并保留「加载最新内容」恢复入口，不丢失当前编辑内容。
- 预览弹窗：详情、项目/版本/更新时间胶囊、来源真实回链（定时任务/对话/待办）、AI 隐式标识提示、Markdown 等宽预览、删除/编辑/版本历史/下载。
- 版本历史：倒序列表、来源标签（创建/编辑/恢复/导入）、当前版本标识、字符数/摘要、恢复确认；恢复后刷新并回到预览。
- 下载：真实鉴权请求取 Blob，使用服务端 `Content-Disposition` 文件名保存 `.md`。
- 删除：确认弹窗说明级联范围；成功后刷新成果、项目、通知与定时任务运行缓存，并清理已删除详情的缓存，避免删除后详情查询产生 404。
- 响应式与主题：1440 双列 / 390 单列、亮暗主题令牌；移动端预览转底部抽屉。

## 2. 自动化验证

| 验证项 | 命令 | 结果 |
|---|---|---|
| 名称/摘要校验单测 | `node --env-file=.env.test ./node_modules/vitest/vitest.mjs run apps/api/src/artifacts/artifacts_validation.test.ts` | 3/3 通过 |
| 真实依赖 API 集成 | `RUN_INTEGRATION=1 node --env-file=.env.test ./node_modules/vitest/vitest.mjs run apps/api/src/artifacts/m4_09_artifacts.integration.test.ts` | 5/5 通过（真实 PostgreSQL/Redis/MinIO/Vault） |
| API 静态检查 | `pnpm --filter @agentstudio/api run typecheck`、`pnpm --filter @agentstudio/api run build` | 通过 |
| Web 静态检查与构建 | `pnpm --filter @agentstudio/web run typecheck`、`pnpm --filter @agentstudio/web run build` | 通过（仅既有 chunk size warning） |
| 浏览器 E2E | `node scripts/artifacts_e2e.mjs` | **30/30 checks 通过**，0 页面错误、0 未预期 HTTP 失败 |

API 集成测试覆盖：未认证 401；名称规范化/校验/摘要；项目计数；乐观锁 409；版本列表内容开关；恢复生成新版本；20 版本裁剪；列表筛选、正文搜索、字面 `%` 与游标分页；越权 404；下载响应头与隐式元数据；删除级联与审计计数。

真实浏览器 E2E（`e2e_results.json`，stamp `mxzcgflq`，30 checks）覆盖：

- 真实邮箱登录、空态验证；
- UI 新建名称 `.markdown` 规范为 `.md`、项目归属与 AI 隐式标识提示；
- 编辑生成 v2；历史列表展示 v2 当前版本与 v1 可恢复；
- 恢复 v1 生成 v3，数据库版本来源为 `create,edit,restore`；
- 下载文件名规范为 `.md`，正文包含 `AI 生成内容隐式标识`、`服务提供者：AgentStudio Personal`、`内容 ID：<id>:3`；
- 另一客户端并发 PATCH 更新 v4 后，旧编辑弹窗保存触发真实 409，展示冲突提示与「加载最新内容」，加载后预览 v4；
- 最终编辑 v5；创建第二成果与删除演练成果（绑定来源待办与通知）；
- 搜索、项目筛选；删除确认后卡片消失；后端断言成果 404、版本 0、通知 0、来源待办保留（200）；
- 刷新后 v5 内容持久化；
- 视觉证据截图生成与 0 未预期错误。

标记为 expected 的唯一 HTTP 失败为冲突演练的 `PATCH /v1/artifacts/{id}` → 409（`allowed_http_failures` 1 条、`expected_http_failures` 1 条）；其余页面错误、控制台错误与 HTTP 失败均为 0。

## 3. V-01 视觉对照与差异清单

截图目录（历史归档，已退出基线库）：生产 12 张 + 原型 4 张 + 下载样本 1 份 + `e2e_results.json`。

| 编号 | 生产截图 | 原型截图 | 结论与差异 |
|---|---|---|---|
| V-ART-01 | `production_artifacts_list_1440_light.png`（及 `production_artifacts_list_1440_dark.png`） | `prototype_artifacts_list_1440_light.png`（及 `_dark`） | `difference_logged`：卡片结构、图标、项目/来源/更新时间、摘要与版本信息与原型一致；生产使用真实 PostgreSQL 数据与服务端搜索/项目筛选，原型为本地演示种子数据；生产展示真实版本总数并附当前版本标识。 |
| V-ART-02 | `production_artifacts_preview_1440_light.png`（及暗色、390 亮/暗） | `prototype_artifacts_preview_1440_light.png` | `difference_logged`：保留大弹窗、元数据胶囊、等宽 Markdown 预览与操作；新增 AI 生成内容隐式标识提示；将原型「更多」中的历史版本提升为主按钮，来源对象回跳真实对话/待办/定时任务。 |
| V-ART-03 | `production_artifacts_history_1440_light.png` | `prototype_artifacts_list_1440_light.png` | `difference_logged`：历史弹窗沿用列表卡、版本胶囊、时间与恢复操作；生产显示真实 `content_chars`、摘要、来源（创建/编辑/恢复）与当前版本状态；恢复语义由后端先补存当前内容再生成新 revision。 |
| V-ART-04 | `production_artifacts_editor_1440_light.png`、`production_artifacts_conflict_1440_light.png` | `prototype_artifacts_list_1440_light.png` | `difference_logged`：编辑器保留名称、项目与 Markdown 文本域，增加字符计数、名称规范提示与 `If-Match` 冲突恢复入口；原型本地直接保存，生产展示真实乐观锁冲突与恢复路径。 |
| V-ART-05 | `production_artifacts_list_390_light.png`（及 `_dark`）、`production_artifacts_preview_390_light.png`（及 `_dark`） | `prototype_artifacts_list_390_light.png` | `difference_logged`：390 移动端生产列表单列、弹窗转底部抽屉；暗色使用应用主题令牌；原型 390 用于核对卡片层叠与留白。 |
| V-ART-06 | `production_artifacts_empty_1440_light.png` | `prototype_artifacts_list_1440_light.png` | `difference_logged`：生产空态仅展示真实空数据与「新建成果」「去对话生成」入口，不预置演示成果；原型初始工作区含演示数据，无对应初始空态。 |

## 4. 边界与后续

- 本任务证据覆盖 AC-29、AC-30；总体验收计数与 AC 汇总在 M4 门禁/M4-12 全量浏览器验收统一登记，当前总体仍为 0/58。
- Markdown 预览保持等宽纯文本展示，不执行内嵌 HTML；未引入 Markdown 渲染器，避免新增 XSS 面。
- 成果导入/导出 ZIP、恢复默认、清空业务数据与审计 CSV 归 M4-10；调度/成果/导入导出专项集成测试归 M4-11；完整浏览器 AC 集合归 M4-12。
- `FIX-M4-08-01`（试运行绑定工具/MCP 的真实调用与确认）仍待 M4-13～M4-18 接入工具执行器后复验。
- 既有外部阻塞不变：测试域名/HTTPS、M4-19 起 gVisor/Firecracker 节点池、M5 生产 KMS/托管对象存储/法务备案/隐私政策/渗透测试/供应商合同/go-no-go、真实第三方 OAuth（如需）、D14 全量黄金集双人复核与 20% 人工盲评、M3-04 UI 缺口确认。
- 下一可领取任务：M4-10 设置、完整导入导出、恢复默认/清空与审计 CSV（依赖 M1-08、M4-07～M4-09 均 done）。