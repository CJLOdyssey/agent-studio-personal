# M3-04 知识库页面与上传→重建→删除 E2E 验收报告

> 执行日期：2026-12-22（Asia/Shanghai）
> 任务：E03 M3-04 知识库页面与上传→重建→删除 E2E（依赖 M3-01～M3-03）
> 规范依据：D02、D05、D18、V-01；AC-31、AC-32、AC-33、AC-36、AC-38（界面）
> 视觉证据：`docs/visual_baselines/m3_04/`（45 张 PNG：生产 29 张 + 原型 16 张）与 `docs/visual_baselines/m3_04/e2e_results.json`

## 1. 结论

**M3-04 按 E03 验收标准完成。** 基于 `2bd7492` 新增知识库列表页/详情页、创建知识库弹窗、上传文档弹窗、分段预览弹窗与搜索测试面板，并将知识库模块与模型服务页打通：

- 名称空/重名被拒；无可用嵌入模型时提示并跳转模型服务，返回后恢复名称/描述草稿；文本理解/图片理解模型按真实能力过滤（未声明 `supports_vision` 的模型不可选图片理解）。
- 上传文档经真实 `POST /v1/files` → `POST /v1/knowledge-bases/:id/documents`（202）→ 文档状态/进度轮询展示，不展示演示进度或固定数字；失败原因、错误码与重试入口可见。
- 更换嵌入模型需二次确认，重建期间显示真实 `reindexing` 状态并禁用搜索测试；重建失败在详情页顶部展示错误原因与错误码，可重试并恢复。
- 真实浏览器 E2E 24/24 CHECK 通过，覆盖创建、视觉过滤、非法文件客户端拒绝、上传→解析→分块→嵌入→搜索测试、换模型重建、重建失败与重试、删除文档/知识库、无模型跳转草稿恢复；使用本地真实 PG19+pgvector/Redis/MinIO/Vault/API/KB Worker/Web preview 与真实第三方嵌入 API，无 mock、无固定进度。
- V-01 生产/原型截图已归档，差异清单见第 5 节；差异已登记，其中「文件夹/批量/模板与备份导入」为未补齐功能缺口（详见第 7 节），不宣称 AC-31 完整关闭，总体验收仍为 0/58。

## 2. 实现摘要

| 模块 | 文件 | 关键实现 |
|---|---|---|
| API 类型与客户端 | `apps/web/src/api/endpoints.ts` | 导出 `KnowledgeBase`、`KnowledgeBaseCreateBody`、`KbDocument`、`KbChunk`、`KbSearchTestResult`、`KbJob`、`KbReindexBody`、`KbReindexResponse` 等类型；新增 `filesApi.uploadKbDocument(file)`（`POST /v1/files`，FormData `purpose=kb_document` + `file`）、`kbApi`（列表/创建/详情/删除/重建/搜索测试/文档列表/创建文档/文档详情/重试/删除/分块列表）与 `jobsApi.get(id)`；修复生成类型将 `reindex` 响应固定标成 `KnowledgeBase` 的缺陷，改为 `KbReindexResponse = KnowledgeBase \| KbJob`，运行时以 `'type' in response` 区分 202 Job 与 200 KB |
| 工具与校验 | `apps/web/src/features/knowledge/knowledge_utils.ts` | 草稿 sessionStorage 读写；允许扩展名 `.txt .md .markdown .docx .csv .xlsx .pdf .html .htm .pptx`、单文件 500 MB 上限、`validateKbFile`（类型/空文件/超限）；`isUsableModel`（enabled 且供应商 `key_status==='active'`）、`supportsVision`；文档状态标签、`docProgress`、错误码/字段错误映射、模型名与字节格式化 |
| 列表与创建 | `knowledge_list_page.tsx`、`create_kb_modal.tsx`、`knowledge.module.css` | 列表加载/空态/错误重载/搜索/排序、卡片状态/模型/文档与分段计数、删除确认；创建弹窗名称必填 ≤30、描述 ≤200、嵌入模型必选、文本理解可选（enabled chat）、图片理解仅 `supports_vision===true` chat；无可用嵌入模型提示与两个跳转按钮；409/字段错误内联；草稿恢复与 `?create=1` 清理；三列/单列响应式网格与可换行页脚 |
| 上传与分段 | `upload_documents_modal.tsx`、`chunk_preview_modal.tsx`、`search_test_panel.tsx` | 拖拽/点击选择；非法类型/空文件/超限客户端即时拒绝并显示「已拒绝 N 个文件（未上传）」，不调用 `/v1/files`；真实上传队列（等待→上传→创建→处理→已索引/失败）、真实进度/状态/失败原因/分段数轮询（900ms，最长 10 分钟）；失败重试复用 `documentId`/`fileId`；分段方式 auto/custom（200–4000，overlap 0–500 且 ≤size/2）/qa；分段预览按真实接口读取；搜索测试使用真实 `POST /search-test` 并展示 RRF 分数/来源/原文，重建期间禁用 |
| 详情与设置 | `knowledge_detail_page.tsx` | 文件/搜索测试/设置三 tab；真实轮询文档进度与重建任务；重建 banner/失败原因/错误码/重试重建/刷新任务状态；换嵌入模型二次确认并说明影响；删除文档/知识库确认与跳转；详情右侧信息卡；无嵌入模型时引导跳转 `/models?type=embedding&from=kb-settings` |
| 模型页联动 | `apps/web/src/app.tsx`、`apps/web/src/features/models/{models_page.tsx,models_page.module.css,model_form_modal.tsx}` | 移除 `KnowledgePlaceholder` 接入 `/knowledge` 与 `/knowledge/:id`；模型页读取 `from=kb-create\|kb-settings` 显示「从知识库跳转而来」提示与返回链接；`from=kb-create` 时添加模型默认嵌入类型 |
| 测试 | `apps/web/src/features/knowledge/knowledge_pages.test.tsx`、`knowledge_utils.test.ts` | 6 个页面组件测试 + 3 个工具测试：名称空/重名拒绝、无模型引导、视觉模型过滤、草稿/校验、合法/非法扩展名、空文件与超限 |
| E2E 与视觉脚本 | `scripts/m3_04_browser_e2e.mjs`、`scripts/m3_04_visual_capture.mjs` | 真实浏览器 E2E（默认输出 `/tmp/agentstudio_visual/m304_e2e`，本轮归档至 `docs/visual_baselines/m3_04/`）；打开高保真原型生成 16 张原型截图与 `shots.json` |

### 2.1 关键实现决策留痕

| 决策 | 备选 | 选择与理由 |
|---|---|---|
| 新建知识库/上传/重建/删除的 API 调用方式 | ① 前端本地拼接成功状态；② 全部走真实后端接口并轮询真实状态 | 选 ②：AC-32/33/36/38 要求真实状态流转、进度、失败原因与重试，禁止 mock/假成功；未提供无后端接口的死按钮，文件夹/导入等未实现入口不渲染 |
| 知识库详情信息架构 | ① 完全复刻原型两 tab + 右侧内嵌模型下拉；② 按 page_inventory/component_spec 设三 tab（文件/搜索测试/设置）+ 右侧信息卡 | 选 ②：设置承载「更换嵌入模型（需二次确认与重建状态）」和危险删除区，避免把关键状态塞进右侧信息卡；差异 V-M3-04-04/05 已登记。三 tab 保留原型文件/搜索测试布局与主壳视觉规范 |
| 更换嵌入模型响应类型 | ① 统一按 `KnowledgeBase` 处理；② `KnowledgeBase \| KbJob` 判别联合 | 选 ②：后端无文档返回 200 KB，有文档返回 202 Job（见 OpenAPI/实现）；`'type' in response` 区分并分别更新 UI，避免类型漂移 |
| 知识库列表网格与卡片页脚 | ① 固定两列 + 单行截断；② `auto-fill minmax(300px,1fr)` + 可换行页脚 | 选 ②：1440 宽度下与原型三列一致，390 宽度下卡片元信息不截断；真实展示文档/分段/更新时间/索引模型，差异 V-M3-04-02 已登记 |
| E2E 真实验证路径 | ① 用无 Key 的无效供应商触发重建失败；② 通过真实设置接口临时开启预算硬限制触发 Worker 永久 `EMBEDDING_FAILED` | 选 ②：无效 Key 触发的是可重试 `EMBEDDING_MODEL_UNAVAILABLE`（退避 5s/30s，45s 内不会终态失败）；预算硬限制使 Worker 真实进入永久失败并写 `error_code/error_message`，随后恢复预算并点击「重试重建」验证恢复，全链路不伪造失败/成功 |

## 3. 验收证据

> 本地验证环境：真实 PostgreSQL 19 + pgvector、Redis 8.12、MinIO、Vault 2.2.2 dev（transit key `agent-studio-local`）、API `127.0.0.1:18082`、KB Worker（每 5s sweep，含 `kb_ingest` + `kb_reindex`）、Web preview `127.0.0.1:14173`。E2E 用户为每轮新建的 fresh 用户，使用 `.env.test` 中真实第三方供应商配置（`Qwen3-Embedding-8B`，dim 4096）并走真实外网嵌入；结束后通过数据库管理员连接级联清理。本地 Node v24.24.0（CI 锁 Node 26.15.1），本地未运行全量测试，全量交远程 CI。

| 证据项 | 命令/文件 | 结果 |
|---|---|---|
| 知识库定向单测 | `node ./node_modules/vitest/vitest.mjs run apps/web/src/features/knowledge/knowledge_pages.test.tsx apps/web/src/features/knowledge/knowledge_utils.test.ts` | 2 文件 9/9 通过（名称空/重名、无嵌入模型引导、视觉能力过滤、草稿与文件校验） |
| 模型页回归单测 | 同上命令追加 `apps/web/src/features/models/{models_page.test.tsx,models_dialogs.test.tsx}` | 4 文件 **24/24 通过**（knowledge 9、models_page 9、models_dialogs 6），确认模型页 `from=kb-create` 改动未破坏既有行为 |
| 全仓静态检查 | `pnpm run format:check`、`pnpm run lint`、`pnpm run typecheck`、`pnpm run api:types:check`、`pnpm run tokens:check` | 全部退出码 0：format 全匹配；lint 5 包 0 warnings/0 errors；typecheck 5/5；API 类型与 OpenAPI 一致；设计令牌一致 |
| 全仓构建 | `pnpm run build` | contracts/platform/api/worker/web 全部构建通过；Web `vite build` 192 modules，CSS 108.26 kB、JS 589.75 kB（仅既有的 >500 kB chunk 提示） |
| 真实浏览器 E2E | `node scripts/m3_04_browser_e2e.mjs`（2026-12-22T04:31:33Z～04:32:29Z） | **24/24 CHECK 通过**，`ok=true`、`failures=[]`、`page_errors=[]`；仅有的 console error 为预期 409 重名响应；`expected_http_failures` 恰为 1 条 `POST /v1/knowledge-bases` 409 `CONFLICT`；两个 fresh 用户 cleanup 均 `deletedUserIds` 成功；原始结果归档 `docs/visual_baselines/m3_04/e2e_results.json`（用户 ID 已脱敏） |
| 原型截图采集 | `node scripts/m3_04_visual_capture.mjs` | `DONE 16`：列表/创建弹窗/详情文件/详情搜索 × 1440×900 与 390×844 × 亮暗共 16 张原型截图 |

### 3.1 E2E CHECK 明细（最终 run）

| CHECK | 结果与关键证据 |
|---|---|
| `ac31_vision_filter` | VLM 选项被禁用，下拉仅显示「暂无支持图片理解的模型」；`vlmDisabled=true` |
| `ac31_create_kb_http` | `POST /v1/knowledge-bases` 201 创建成功，返回 KB id |
| `ac31_duplicate_conflict_ui` | 重名提交 409；弹窗内联「知识库名称已存在」并保留输入 |
| `ac32_invalid_file_rejected_client` | 选择非法 `.exe` 被客户端即时拒绝，`fileUploadRequests=0`，未调用 `/v1/files` |
| `ac32_upload_file_http` | 合法 `.md` 上传 `POST /v1/files` 201 |
| `ac32_create_document_queued` | `POST /v1/knowledge-bases/:id/documents` 202，返回文档 `status=pending, progress=0` |
| `ac32_document_indexed_real` | 数据库/API 轮询到真实状态序列 `pending(0) → processing(40) → indexed(100)`；最终 `chunk_count=1, char_count=118`；前端上传队列显示「已索引」 |
| `ac32_document_row_indexed` | 详情文件行显示文件名、大小/自动分段、状态「已索引」、分段 1、字符 118、查看分段/删除 |
| `ac33_chunks_real_content` | 真实分块接口返回 1 条，`token_count=81`，`metadata.heading=退款与发票政策`，正文含唯一口令；分段预览弹窗按真实内容渲染 |
| `ac33_search_test_real` | `POST /search-test` 200，命中 1 条，耗时 980ms，top score≈0.48625，返回正文来自上传文档（含 `M304-UNIQUE-mxy7ieqa`） |
| `ac36_reindex_b_accepted` | 更换嵌入模型 B 先出现二次确认；确认后 `POST /reindex` 202，返回 `type=kb_reindex` 的 Job id |
| `ac36_reindexing_search_disabled` | 重建期间详情显示 `reindexing`，搜索测试按钮/提交被禁用（`searchDisabledDuringReindex=true`） |
| `ac36_reindex_b_success` | 轮询 Job `succeeded`，KB `ready` 且 `embedding_model_id` 为模型 B，`chunk_count=1` |
| `ac36_reindex_c_accepted` | 再次更换模型 C 返回 202 `queued` Job |
| `ac36_reindex_failure_visible` | 真实设置 `PATCH /v1/settings {monthly_token_budget:1,budget_hard_limit:true,confirm:true}` 触发 Worker 永久失败 `EMBEDDING_FAILED`；UI 顶部显示「重建索引失败」、原因「本月 Token 预算已用完…（错误码：EMBEDDING_FAILED）」、原文档与分段保留说明及「重试重建」「刷新任务状态」按钮 |
| `ac36_restore_budget_setting` | 恢复 `monthly_token_budget:2000000, budget_hard_limit:false`，PATCH 200 |
| `ac36_retry_reindex_accepted` / `ac36_retry_recovery_success` | 点击「重试重建」202；轮询 Job `succeeded`、KB `ready` 且 `embedding_model_id` 切换为模型 C；失败 banner 随状态消失 |
| `ac38_delete_document_http` / `ac38_document_deleted` | 删除文档 204；文档列表 0 条（空态） |
| `ac38_delete_kb_http` / `ac38_kb_deleted` | 确认删除知识库 204；跳回列表后 `GET /knowledge-bases/:id` 404 |
| `ac31_return_to_knowledge_path` | 点击模型页「返回知识库继续创建」后到达 `/knowledge` 路径 |
| `ac31_no_embedding_jump_and_draft_restore` | 无模型用户 B 弹窗显示「还没有可用的嵌入模型」→填写名称/描述→点击「去添加嵌入模型」跳转 `/models?type=embedding&from=kb-create` 并显示「从知识库跳转而来」→返回 `/knowledge?create=1` 弹窗自动恢复相同名称与描述 |

### 3.2 E2E 环境与清理

- Fresh 用户 A：3 个经真实供应商校验 `key_status=active` 的供应商与嵌入模型 A/B/C（`Qwen3-Embedding-8B`，dim 4096）、1 个对话模型；用于创建、上传解析、搜索测试、换模型重建、失败/重试、删除。
- Fresh 用户 B：无模型；用于无嵌入模型提示、跳转模型服务与草稿恢复。
- 真实嵌入 API 外网调用成功（模型 A/B/C 均经实际嵌入接口处理同一文档，未使用固定向量/mock 服务）。
- 预期 409：`POST /v1/knowledge-bases` 重名；控制台唯一 error 对应此预期请求；`page_errors=[]`。
- 清理：通过 `MIGRATION_DATABASE_URL`/管理员连接删除两个 fresh 用户并级联清理数据，`cleanup.deletedUserIds` 两个 ID 均在列；未残留测试账号。

## 4. 缺陷修复记录

1. **知识库列表 1440 仅两列、390 卡片页脚截断**：`.grid` 由固定 `repeat(2, ...)` 改为 `repeat(auto-fill, minmax(300px, 1fr))`；`.cardFooter` 允许换行并移除 `.cardMeta/.cardModel` 的 ellipsis/nowrap，重拍 1440/390 亮暗截图确认。
2. **`kbApi.reindex` 生成类型与实际响应不符**：`api_types.ts` 将 reindex 成功响应只声明为 `KnowledgeBase`，实际有文档时返回 202 `Job`；新增 `KbReindexResponse = KnowledgeBase | KbJob` 并在 `kbApi.reindex` 显式声明，页面以 `'type' in response` 判断。
3. **E2E 选择器严格模式冲突**：空态页存在两个同名「新建知识库」/「上传文档」按钮 → 使用 `.first()`；分段弹窗同时含「关闭弹窗」与「关闭」→ 使用 `name:'关闭', exact:true`；知识库卡片是 `role=link` 而非 button。
4. **真实设置/校验参数**：`PATCH /v1/settings` 修改预算需 `confirm:true`；`POST /v1/providers` 在 `verify:false` 时 `key_status=invalid`，真实可用模型必须 `verify:true` 并真实校验通过；E2E 供应商使用 `verify:true`。
5. **重建失败用例路径调整**：最初以无效 Key 触发重建失败，实际命中可重试 `EMBEDDING_MODEL_UNAVAILABLE`（退避 5s/30s，45s 内不终态）；改为真实预算硬限制触发永久 `EMBEDDING_FAILED`，再恢复预算与重试验证恢复，避免伪造/等待不稳定的终态。
6. **草稿恢复 URL 断言偶发超时（脚本问题，非产品缺陷）**：`KnowledgeListPage` 读取 `?create=1` 打开弹窗后会立即清理 query 参数，`page.waitForURL(/knowledge\?create=1/)` 可能错过瞬态 URL；改为等待恢复后的弹窗并校验 pathname 为 `/knowledge`，复跑 24/24 通过。
7. **V-01 设置截图残留 toast**：重建成功 toast 在矩阵截图时仍显示在右下角；E2E 脚本在矩阵前等待由 2600ms 提高到 5200ms，最终截图干净无 toast（已目视复核 `production_detail_settings_1440_light.png`）。

## 5. V-01 视觉对照与差异清单

对照基线：高保真原型 `/home/user/Doubao/chats/38460583545246722/output/personal_prototype.html`；原型截图由 `scripts/m3_04_visual_capture.mjs` 通过 `showView('kb')`、`openKbModal()`、`openKbDetail('产品知识库')`、`showKbDetailTab('test')`、`setTheme` 采集。生产/原型均覆盖列表、创建弹窗、详情（文件/搜索测试）在 1440×900 与 390×844 的亮暗矩阵；生产额外保存上传、分段、重建中/失败、无模型提示、草稿恢复等真实状态（原型无对应真实状态）。

### 5.1 同状态并排截图矩阵

| 业务状态 | 1440×900 浅色/深色 | 390×844 浅色/深色 |
|---|---|---|
| 知识库列表 | `production_list_1440_{light,dark}.png` ↔ `prototype_list_1440_{light,dark}.png` | `production_list_390_{light,dark}.png` ↔ `prototype_list_390_{light,dark}.png` |
| 新建知识库弹窗 | `production_create_modal_1440_{light,dark}.png` ↔ `prototype_create_modal_1440_{light,dark}.png` | `production_create_modal_390_{light,dark}.png` ↔ `prototype_create_modal_390_{light,dark}.png` |
| 详情-文件 | `production_detail_files_1440_{light,dark}.png` ↔ `prototype_detail_files_1440_{light,dark}.png` | `production_detail_files_390_{light,dark}.png` ↔ `prototype_detail_files_390_{light,dark}.png` |
| 详情-搜索测试 | `production_detail_search_1440_{light,dark}.png` ↔ `prototype_detail_search_1440_{light,dark}.png` | `production_detail_search_390_{light,dark}.png` ↔ `prototype_detail_search_390_{light,dark}.png` |
| 详情-设置（生产真实状态） | `production_detail_settings_1440_{light,dark}.png` | `production_detail_settings_390_{light,dark}.png` |

### 5.2 真实业务状态截图（生产特有，无演示对照）

- 上传/拒绝：`production_upload_rejected_1440_light.png`、`production_upload_indexed_modal_1440_light.png`。
- 分段预览：`production_chunk_preview_1440_light.png`、`production_chunk_preview_390_light.png`。
- 更换嵌入模型二次确认：`production_change_embedding_confirm_1440_light.png`。
- 重建中搜索禁用：`production_reindexing_search_1440_light.png`；重建失败：`production_reindex_failed_1440_light.png`。
- 无嵌入模型提示与草稿恢复：`production_no_embedding_notice_1440_light.png`、`production_draft_restored_1440_light.png`。

### 5.3 已登记差异清单

| 编号 | 差异描述 | 原因 | 影响页面/状态 | 状态 |
|---|---|---|---|---|
| V-M3-04-01 | 生产列表页为 H1「知识库」+ 副标题 + 右上「新建知识库」主按钮；原型为「我的知识库」内联标题与紧凑工具栏 | 遵循 M2-07/M2-08 主壳的页面标题/顶栏规范（D15/D16） | 知识库列表 1440/390 | 已登记（按主壳规范） |
| V-M3-04-02 | 生产卡片使用 44px 蓝底 initials 图标，页脚显示文档/分段/更新时间与索引模型（允许换行）；原型为多彩图标、更少元信息 | 使用统一设计令牌，并展示真实文档数/分段数/更新时间/索引模型；390 已验证不截断（见缺陷 1） | 知识库列表卡片 | 已登记（真实信息展示增强） |
| V-M3-04-03 | 生产列表无文件夹筛选/新建文件夹/批量管理/模板 CSV 导入/备份导入入口；原型 HTML 含对应控件/菜单 | 后端 `/kb-folders` 尚无路由实现，M3-04 验收标准不含该项；按「不提供无后端死按钮」原则不渲染。**这是功能缺口而非已批准删减**，AC-31「创建时可选文件夹」与 page_inventory 列表功能尚未关闭 | 知识库列表、创建弹窗 | 待确认/遗留缺口（见第 7 节） |
| V-M3-04-04 | 生产详情页为「知识库名 + 状态/描述 + 统计芯片 + 三 tab（文件/搜索测试/设置）+ 右侧信息卡」；原型为两 tab（文件/搜索测试）且右侧信息卡内嵌模型下拉 | 按 page_inventory/component_spec 将设置独立成 tab，承载更换嵌入模型二次确认、重建状态与删除危险区；右侧保留模型与文档/分段信息 | 知识库详情 1440/390 亮暗 | 已登记（信息架构增强） |
| V-M3-04-05 | 生产「设置」tab 展示基本信息表单卡、更换嵌入模型与删除知识库危险区；原型无独立设置 tab | 同 V-M3-04-04；危险操作需二次确认与影响说明（AC-36/38） | 详情-设置 | 已登记（新增生产状态） |
| V-M3-04-06 | 移动端生产 Topbar 显示主壳面包屑「知识库 / 知识库详情」，主体 H1 显示实际知识库名；原型 Topbar 直接显示知识库名 | 沿用应用主壳统一路由标题；主体已清晰展示知识库名 | 详情 390 亮暗 | 已登记（主壳统一） |
| V-M3-04-07 | 创建弹窗生产含描述字段（≤200）与能力说明，无原型中的角色说明段；保留文本理解/图片理解模型选择 | AC-31/OpenAPI 创建体含描述；补充描述字段用于真实数据与草稿恢复，角色说明不影响能力选择 | 创建弹窗 1440/390 亮暗 | 已登记（契约字段补充） |
| V-M3-04-08 | 生产上传弹窗为真实逐文件队列（等待/上传/创建/处理/已索引/失败）、真实进度、非法文件即时拒绝与失败重试，支持 auto/custom/qa 分段；原型无同等真实状态 | AC-32/33 要求真实状态、进度、失败原因与重试，不允许固定进度演示；新增真实状态截图见 5.2 | 详情文件-上传弹窗 | 已登记（真实状态替代演示） |
| V-M3-04-09 | 生产搜索测试展示真实接口命中/分数/原文与重建期间禁用态；原型为静态演示结果 | AC-33/36 要求真实检索与 `reindexing` 阻断；原型搜索 tab 仅用于布局/样式对照 | 详情-搜索测试 1440/390 亮暗 | 已登记（真实数据替代演示） |
| V-M3-04-10 | 生产详情新增重建中/重建失败 banner（含错误码、重试重建、刷新任务状态）、空态/无模型提示、草稿恢复提示 | AC-36/32 要求重建状态、失败原因、重试可见；原型未覆盖这些真实失败/恢复状态 | 详情顶部/空态/创建弹窗 | 已登记（新增真实状态） |

> 说明：除 V-M3-04-03 为未补齐的功能缺口外，其余差异均为按 D15/D16/D18 生产规范与真实数据要求的适配；上述差异均已在基线清单登记，留待 M5-02 全站视觉复核确认。未发现未登记的视觉偏差。

## 6. 逐条验收标准核对

| E03 M3-04 验收标准 | 结果 | 证据 |
|---|---|---|
| ① 名称空/重名被拒；无嵌入模型弹窗可跳转添加并恢复已填名称；文本/图片理解模型选择符合能力 | 通过 | 组件测试 `knowledge_pages.test.tsx`（空名/重名/无模型提示/视觉过滤）；E2E `ac31_vision_filter`、`ac31_duplicate_conflict_ui`、`ac31_create_kb_http`、`ac31_no_embedding_jump_and_draft_restore`、`ac31_return_to_knowledge_path` |
| ② 上传列表显示真实状态/进度/失败原因/重试按钮 | 通过（文档失败重试 UI 代码、重建失败重试 E2E 实测） | `ac32_invalid_file_rejected_client`、`ac32_upload_file_http`、`ac32_create_document_queued`、`ac32_document_indexed_real`、`ac32_document_row_indexed`；失败原因/重试按钮由 `ac36_reindex_failure_visible`/`ac36_retry_recovery_success` 与详情/上传队列代码覆盖 |
| ③ 更换嵌入模型二次确认、重建状态与失败提示可见 | 通过 | `ac36_reindex_b_accepted`（confirm）、`ac36_reindexing_search_disabled`、`ac36_reindex_b_success`、`ac36_reindex_c_accepted`、`ac36_reindex_failure_visible`、`ac36_retry_reindex_accepted`、`ac36_retry_recovery_success`；截图 `production_change_embedding_confirm_1440_light.png`、`production_reindexing_search_1440_light.png`、`production_reindex_failed_1440_light.png` |
| ④ Playwright 定向 E2E 覆盖上传→解析→重建→删除与非法文件拒绝；无演示解析/固定进度 | 通过 | `scripts/m3_04_browser_e2e.mjs` 24/24 CHECK；真实状态序列 `pending(0)→processing(40)→indexed(100)`；真实嵌入供应商与真实预算硬限制失败/恢复；非法 `.exe` 请求数 0 |
| V-01 截图对照与差异清单 | 通过（差异已登记，缺口另列） | 45 张 PNG + `e2e_results.json` 归档至 `docs/visual_baselines/m3_04/`；第 5 节矩阵与 V-M3-04-01～10；无未登记视觉偏差 |

## 7. 未完成、范围边界与风险

1. **文件夹与列表扩展功能缺口（需后续补齐，不得视为 AC-31 已完整通过）**：`docs/openapi.yaml` 与生成类型已包含 `/kb-folders` 操作，迁移 `0009_knowledge_base_files.sql` 已有 `kb_folders` 表且创建知识库服务支持 `folder_id`，但 API controller 尚未实现任何 `/kb-folders` 路由；前端未实现创建弹窗文件夹选择、列表文件夹导航、新建文件夹、移动/批量管理。`docs/page_inventory.md` 所列模板 CSV 导入、备份导入、文档重命名/启停、分块编辑、搜索配置与测试历史等列表/详情功能亦未在本任务实现（搜索配置/历史分别归 M3-07/M3-08 及后续）。建议在 M3-10/M3-12 全链路验收前补齐文件夹与批量功能，或由用户确认是否裁剪范围并同步修订 AC-31/page_inventory。
2. **错误说明下载 UI 尚未补齐**：M3-02 已提供 `GET /v1/documents/{id}/error-report`（Markdown 附件），但前端文档失败行未加「下载错误说明」按钮（`apiRequest` 固定 JSON 解析，需要额外二进制/文本下载封装）。本轮 E2E 覆盖的是「重建任务失败」的重试，不是「文档解析失败后的重试/下载」浏览器路径；文档失败状态展示与重试按钮已在代码中实现但未由 E2E 以真实解析失败文档覆盖。建议在 M3-05 集成测试与后续 UI 修复中补齐。
3. **文档失败重试的真实浏览器覆盖**：本 E2E 上传合法 Markdown 走真实成功路径；未构造损坏 PDF/扫描 PDF 的浏览器失败与重试（M3-02/M3-05 以集成测试覆盖解析失败；上传弹窗失败重试逻辑有代码但无真实浏览器证据）。不将此项伪装为已实测。
4. **M3-04 范围外仍未实现**：`GET /v1/knowledge-bases/{id}/test-history` 未实现；知识库 PATCH、空白文档导入/CSV 模板/备份导入、文档 PATCH 等契约已有但后端未实现；M3-07 检索模式配置与停用文档过滤、M3-08 重排降级、M3-09 引用溯源、M3-10 生命周期、M3-11/12 全链路验收均待做。
5. **AC 关闭口径**：本轮不关闭任何完整 AC（AC-31 含文件夹选择子句、AC-33 含错误说明下载等；总体验收保持 0/58），待 M3-12 及后续任务按逐 AC 证据统一判定。
6. **本地环境限制**：本地 Node v24.24.0 运行构建/测试/脚本（CI 锁 Node 26.15.1）；本地 E2E 使用 Vault dev 与 fresh 用户及真实第三方嵌入 API；Vault dev 重启会丢失内存密钥，属测试环境特性，不影响本轮结果。生产路径不依赖测试脚本或任何 mock/fixture 服务。

## 8. 下一任务

M3-04 完成后 M3 进度 4/12，下一步可领取任务：

- **M3-07 混合检索、RRF 与搜索配置**（仅依赖 M3-03，已 `done`；解锁 M3-08/09/10，优先推荐）；
- M3-05 解析、分块、嵌入集成测试（依赖 M3-01～M3-04，均 `done`）；
- M3-06 知识库流程与越权测试（依赖 M3-01～M3-04，均 `done`）。

仍存在的外部阻塞不变：测试域名/HTTPS（P1）、gVisor/Firecracker 节点（M4 前）、生产 KMS/托管对象存储与法务/备案/渗透/供应商合同/go-no-go（M5）、真实第三方 OAuth 如需。本轮 E2E 无新增外部阻塞。