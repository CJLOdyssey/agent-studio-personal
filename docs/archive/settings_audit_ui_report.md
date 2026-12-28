# M4-10 设置、完整导入导出、恢复默认/清空与操作记录 UI 验收报告

> 注（2026-12-29）：文中历史里程碑截图与采集结果已退出视觉基线库（现行基线只保留页面锚层、组件层与 scope 内横切组），正文证据路径已降为文件名，需要时从 git 历史取回。

> 验收日期：2026-12-23（Asia/Shanghai）
> 范围：M4-10 设置页、导出/导入任务、恢复默认、清空业务数据、动态审计留存期与操作记录列表/CSV 导出；覆盖 D06/D07/D08/D21、AC-06、AC-47～AC-49。

## 1. 结论

M4-10 的实现、真实依赖集成测试、真实浏览器 E2E 与 V-01 视觉基线均已完成，可标记 `done`。

- 后端定向集成：`apps/api/src/data_rights/m4_10_data_rights.integration.test.ts` **3/3 通过**；旧 `data_rights_integration.test.ts` **2/2 通过**；`backup_archive.test.ts` **7/7 通过**。
- 真实浏览器 E2E：`scripts/data_rights_e2e.mjs` **17/17 checks 通过**，0 未预期 console/page/HTTP 错误，**14 张**生产截图当时归档（已退出基线库，需要时从 git 历史取回）。
- 关键流程全部走真实链路：真实 PostgreSQL（RLS 与维护角色分离）、Redis 验证码/频控、MinIO 对象存储、邮箱验证码捕获通道、真实 ZIP 导出下载、真实 ZIP 上传导入、真实清空任务与对象清理入队、真实审计列表与 CSV 导出。
- 未使用 mock/demo/假连接/预置种子/假成功状态；生产页面不读取 localStorage 演示数据。

## 2. 实现摘要

### 2.1 后端与契约

| 能力 | 实现 |
|---|---|
| 导出 | `POST /v1/exports` 支持 `types=['user_data','knowledge_base']`、`include_original_files` 可与 `user_data` 组合、`knowledge_base_ids` 归一化去重；纯知识库任务生成 `kb_export`，其余生成 `user_export`；24 小时配额同时统计两类导出；ZIP 含设置、账号、记忆、项目/资料/关联、待办/子任务、定时任务/运行历史、成果/版本、智能体、资源、知识库/文件夹/文档/分块文本、对话/消息引用/脱敏工具调用摘要；排除供应商密钥、凭据密文、MCP 凭据、验证码、审计原始明细与用量账本 |
| 导入 | `POST /v1/files` 新增 `purpose=backup` 真实上传（ZIP 校验、200 MB 流式上限、24 小时过期）；`POST /v1/imports` 校验 schema_version=1、大小/文件数/压缩比/路径/符号链接/加密/危险字段；全部对象生成新 ID；同名项目/知识库等追加 `（导入）`；重复 bundle 仍新增并告警；失败整批回滚；不导入密钥/凭据；定时任务暂停、工具/MCP 置 disabled 并说明需重新配置；知识库 embedding 模型按同名可用模型映射，无可用模型则跳过并写 warning、不伪造向量 |
| 恢复默认 | 复用既有 `POST /v1/settings/reset`：重置主题/全局指令/记忆/自动清理偏好并清空长期记忆；保留默认模型、预算、硬限制与 `audit_retention_days`；不删除业务数据 |
| 清空业务数据 | `DELETE /v1/data/business` 校验确认词“清空”+ 当前账号邮箱验证码（`AuthService.verifyEmailCodeForUser` 事务内消费）+ 活跃任务互斥 409；入队 `data_clear`；Worker 使用维护连接在事务内删除业务表、分批记录文件对象清理任务、保留账号/设置/供应商/模型/会话/审计/清理任务，写 `data_cleared` 审计并返回删除计数 |
| 审计留存 | `audit_retention_days` 动态控制 `GET /v1/audit-logs`、`POST /v1/audit-logs/export` 与 Worker `cleanupExpiredAuditLogs` 每日清理；范围超出留存期返回 `400 VALIDATION_ERROR`；CSV 与列表范围一致 |
| 前端设置页 | 左侧设置导航 + 外观与偏好 / 助手与记忆 / 隐私与数据 / 导出、导入与清理卡片；真实保存与乐观锁错误提示；导出任务创建+轮询+下载；导入 ZIP 上传+轮询+结果计数/warnings/duplicate 提示；恢复默认确认弹窗；清空业务数据 Modal（邮箱验证码 + 输入“清空”+ 保留/删除范围说明）；明确说明为保留默认模型而保留供应商与模型配置 |
| 前端操作记录页 | `/settings/audit` 真实无限查询列表（时间范围/类别/关键词/加载更多/重置）、留存期提示与范围限制、动作中文映射与结果 chip、CSV 导出任务轮询与下载、空态/加载/错误重试、桌面与移动端响应式 |

### 2.2 本轮修复的真实缺陷

1. Worker 导出任务仅分发 `user_export`，`kb_export` 落入 `EXPORT_TYPE_UNAVAILABLE`；已统一分发并回归知识库独立导出。
2. `data_clear` 以应用角色删除 `files/assistant_memories/async_jobs` 时权限不足（`permission denied for table files`）；已改为数据 Worker 注入维护连接执行清空事务，保持运行时最小权限与维护角色分离。
3. 归档 manifest 缺少 `knowledge_bases`/`original_files` 计数、知识库文件被重复写入 ZIP；已修复并补充断言。
4. 设置页导出入口不满足真实上传 `purpose` 限制；已补齐 `POST /v1/files` 的真实 `backup` 上传通路并验证 UI 上传导入。

## 3. 自动化证据

### 3.1 命令与结果

```bash
export PATH=/opt/nodejs/24/bin:$PATH
pnpm --filter @agentstudio/worker run build
pnpm --filter @agentstudio/api run build
pnpm --filter @agentstudio/web run build
RUN_INTEGRATION=1 node --env-file=.env.test ./node_modules/vitest/vitest.mjs run apps/api/src/data_rights/m4_10_data_rights.integration.test.ts
RUN_INTEGRATION=1 node --env-file=.env.test ./node_modules/vitest/vitest.mjs run apps/api/src/data_rights/data_rights_integration.test.ts
node --env-file=.env.test ./node_modules/vitest/vitest.mjs run apps/worker/src/backup_archive.test.ts
node scripts/data_rights_e2e.mjs
```

| 测试 | 结果 |
|---|---|
| `m4_10_data_rights.integration.test.ts` | 3 passed（完整导出/导入/二次导入/仅知识库导出；审计留存与清理；清空确认/权限/保留范围/对象清理入队） |
| `data_rights_integration.test.ts` | 2 passed |
| `backup_archive.test.ts` | 7 passed |
| `scripts/data_rights_e2e.mjs` | 17 checks 全部通过（见当时归档的 `e2e_results.json`，已退出基线库） |

E2E 验证项：设置四个分区可见、全局指令保存并回读、长期记忆新增、真实导出 ZIP 下载、真实 ZIP 上传导入且同名项目追加 `（导入）`、恢复默认保留审计留存期 365、邮箱验证码发送与清空业务数据、审计列表加载、账号类别筛选、CSV 导出可下载且包含 `data_cleared`、无未预期 console/page/HTTP 错误、截图数量 ≥ 14。

### 3.2 边界与反例证据

- 导出：非法空类型/不支持的 `types`/缺少 `include_original_files` 组合非法请求返回 400；导出 ZIP 条目与 manifest 不含密钥字段与审计原始明细；只读/越权由既有 RLS 与 JD 测试覆盖。
- 导入：同名项目/知识库生成 `（导入）`，同名记忆跳过并计数 `skipped_duplicates`；重复导入同 bundle 置 `duplicate_bundle=true` 且全部对象仍新增、第三次同名项目生成 `（导入 2）`；工具置 disabled、定时任务 paused 且 `next_run_at=null`、助手消息流式状态归一为 stopped、对话状态归一为 idle、引用降级为空文档/分块关联。
- 清空：错误确认词/缺失验证码/错误验证码均 400 且不创建任务；重复提交冲突 409；清空后业务表计数为 0，`users/user_settings/providers/models/auth_sessions/audit_logs` 保留；文件对象清理任务 pending，维护 Worker 执行后对象不存在且任务 succeeded。
- 审计：留存期 365 时 300 天/100 天记录可查；降为 90 后越界 range 列表与导出均 400；清理仅删 90 天前记录并保留近 90 天记录。

## 4. V-01 视觉对照与差异清单

对照基准：高保真原型 `docs/prototype/prototype_baseline.html`（设置约 5216～5440 行、操作记录约 4787～4865 行）；生产截图全部来自真实浏览器 1440×900 亮/暗与 390×844 亮色。

| 截图 | 覆盖点 |
|---|---|
| `production_settings_1440_light.png` | 设置首屏、侧栏分组、外观卡片、助手与记忆上半区 |
| `production_settings_privacy_1440_light.png` | 隐私保护、自动清理、操作记录留存期与入口 |
| `production_settings_data_1440_light.png` | 导出、导入、恢复默认、危险区域与范围说明 |
| `production_settings_export_done_1440_light.png` | 真实导出任务完成与 ZIP 下载链接 |
| `production_settings_import_done_1440_light.png` | 真实 ZIP 导入完成与结果计数提示 |
| `production_settings_clear_modal_1440_light.png` | 清空 Modal：邮箱、验证码、输入“清空”、保留/删除范围 |
| `production_settings_cleared_1440_light.png` | 清空完成后的设置页状态 |
| `production_settings_1440_dark.png` / `production_settings_data_390_light.png` | 暗色与移动端布局 |
| `production_audit_1440_light.png` | 操作记录首屏：筛选区、表格四列、结果 chip、加载更多 |
| `production_audit_filtered_1440_light.png` | 近 90 天 + 账号类别筛选结果 |
| `production_audit_csv_exported_1440_light.png` | CSV 导出完成提示与下载按钮 |
| `production_audit_1440_dark.png` / `production_audit_390_light.png` | 操作记录暗色与移动端布局 |

| 编号 | 对照项 | 原型 | 生产 | 处置 |
|---|---|---|---|---|
| V-SET-01 | 数据来源 | localStorage 演示设置/演示导出 JSON | 真实账号 API、真实 ZIP 导出/导入任务、真实邮箱验证码 | 接受为生产化差异；不注入演示数据 |
| V-SET-02 | 清空范围 | 仅演示清空本地状态 | 后台事务清空业务表 + 对象清理任务；保留账号、设置、审计，并为默认模型保留供应商/模型配置并在 UI 明示 | 接受并在 D06/DB/UI 文档统一口径 |
| V-SET-03 | 恢复默认 | 原型演示立即重置 | 真实确认弹窗，保留默认模型/预算/硬限制/审计留存期，清空长期记忆 | 接受；与接口契约一致 |
| V-SET-04 | 导入能力 | 原型无完整 ZIP 导入或仅展示入口 | 真实 `purpose=backup` 上传 + schema 校验 + 新 ID + 同名后缀 + warning/notes | 增强项，不回归原型布局 |
| V-AUD-01 | 列表数据与分页 | 静态演示列表 | 真实游标分页、筛选、留存期限制与动作中文映射 | 接受为生产化差异 |
| V-AUD-02 | CSV 导出 | 原型无真实导出 | 真实异步任务生成 CSV，筛选范围与列表一致 | 增强项 |
| V-AUD-03 | 移动端 | 原型未完整覆盖窄屏表格 | 390px 单列筛选与横向可滚动表格，无页面横向溢出 | 接受；沿用设计令牌与间距体系 |

## 5. 未决与残余风险

1. **清空保留模型服务配置**：为维持 `user_settings.default_model_id` 与设置有效且避免清空后设置悬挂，本实现保留 `providers/models`；与 D06 字面“删除供应商密钥/模型配置”的边界存在解释差异，已在 UI 与文档明确，若产品要求彻底删除需另行设计默认模型清空与凭据清理口径。
2. **知识库导入依赖同名可用 embedding 模型**：无匹配模型时不伪造向量，跳过该知识库并写 `knowledge_base_skipped_embedding_model_unavailable`，需用户在目标账号配置同名模型后重试导入。
3. **工具/MCP 连接状态**：现有资源 schema 无独立 OAuth 连接状态字段，导入时置 `disabled` 并在 notes 中说明需重新配置，未模拟 OAuth。
4. **审计留存清理**：每日清理由维护 Worker 执行，E2E/集成测试已直接验证清理函数与范围限制；生产调度依赖维护 Worker 正常运行。
5. 既有外部阻塞不变：测试域名/HTTPS、M4-19 起沙箱节点池、M5 生产 KMS/托管对象存储/法务/备案/渗透/供应商合同/go-no-go 等；`FIX-M4-08-01` 仍待 M4-13～M4-18 复验。