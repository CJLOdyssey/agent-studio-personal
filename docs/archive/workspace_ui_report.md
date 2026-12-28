# 工作台待办 UI 与真实链路验证报告

> 注（2026-12-28）：文中 `prototype_*.png` 原型截图已移出视觉基线库，需现场生成到 `tmp/prototype_screens/`（口径见 `docs/visual_baselines/m2_07/visual_comparison_report.md` 第 2 节）；生产截图仍在库。

- 日期：2026-12-23
- 范围：M4-04「待办、重复规则、看板/日历/列表与计数」前端工作台、真实 API/数据库集成与浏览器视觉对照（AC-23、AC-24、V-01）
- 验证环境：本地真实 PostgreSQL 19（pgvector）、Redis、MinIO、Vault dev、API `apps/api/dist/main.js`（端口 18082）与 Web 生产构建 `vite preview`（端口 14173）；浏览器为 Playwright Chromium；账户经真实邮箱验证码流程注册登录，无 mock、无预置种子、无演示数据。

## 1. 结论

| 验证项                 | 结果                   | 证据                                                                                                                                                                                                      |
| ---------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 重复规则与请求校验单测 | 通过 6/6               | `apps/api/src/todos/todos_validation.test.ts`：每周 `2026-12-31→2027-01-07`、每月 `2026-01-31→2026-02-28` 与闰年 `2028-01-31→2028-02-29`、跨年、非法日期与 `reminder` 未知字段拒绝                        |
| 待办真实依赖集成测试   | 通过 3/3               | `apps/api/src/todos/m4_04_todos.integration.test.ts`：真实登录、PostgreSQL RLS、幂等键重放、重复完成唯一生成、取消完成不撤下一次、删除保留历史、跨用户 404、归档项目写入 409、项目计数与审计              |
| 迁移集成测试           | 通过 2/2               | `apps/api/src/infra/migrate.integration.test.ts`：15 个迁移全量应用与回滚/再应用检查                                                                                                                      |
| Web 定向测试           | 通过 14/14             | `workspace_utils.test.ts` 6/6、`workspace_page.test.tsx` 4/4、`app_shell.test.tsx` 4/4                                                                                                                    |
| 浏览器 E2E             | 通过 39 项检查、0 错误 | `scripts/workspace_todos_e2e.mjs`；`capture_results.json` 中 `checks` 39 项全部通过，`no_console_errors/no_page_errors/no_http_failures` 均通过，14 张生产截图与 5 张关键原型截图均通过页面无横向溢出检查 |
| 构建与静态检查         | 通过                   | API/Web `typecheck` 与 `build` 通过；ESLint 0 error（仅既有 4 条 warning）；Prettier `format:check` 通过；过程引用检查通过                                                                                |

AC-23、AC-24 的代码与证据已闭环；总体验收不因本任务提前关闭（当前仍为 0/58，需按里程碑门禁逐项关闭）。定时任务与成果相关页面、归档项目任务暂停等条款依赖后续数据模型与页面，未在本次报告中冒充通过。

## 2. AC-23 重复待办与唯一生成

| 验收点               | 实现与验证                                                                                                                                                                                                 |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 每周重复跨年         | 单测断言 `2026-12-31` 每周重复下一次为 `2027-01-07`（同时覆盖 `2027-12-28→2028-01-04`）；真实 API 集成与 E2E 走同一 `complete` 端点                                                                        |
| 每月 1 月 31 日边界  | 单测断言 `2026-01-31→2026-02-28`、`2027-01-31→2027-02-28`、`2028-01-31→2028-02-29`、`2027-03-31→2027-04-30`、`2027-01-30→2027-02-28`（无该日取目标月最后一天）                                             |
| 完成生成唯一新待办   | 集成测试对同一待办以同一 `Idempotency-Key` 重放完成请求：仅生成 1 条下一实例，响应一致，数据库 `(repeat_of, due_date)` 部分唯一索引兜底；再次完成已 `done` 的待办不重复生成                                |
| 无截止日期不生成     | 集成测试断言无 `due_date` 的重复待办完成后 `next_todo=null`、`next_todo_created=false` 且不新增行                                                                                                          |
| 取消完成不撤回下一次 | 集成测试对已完成实例执行重开：`completed_at=null`、`status=todo`，已生成的下一次实例保留；再次完成时因唯一约束不重复生成                                                                                   |
| 删除与重复链         | 集成测试删除重复父待办后，已生成实例的 `repeat_of` 置空保留，历史不丢失                                                                                                                                    |
| 浏览器路径           | E2E 在看板对「每月对账」通过移动菜单完成，断言父任务进入已完成、生成下一次待办（`2027-01-23`）、`repeat_of` 指向父任务、API 查询仅 1 条下一次且未完成计数保持 4                                            |
| 无提醒字段           | 后端 `todoCreateSchema`/`todoUpdateSchema` 拒绝未知字段 `reminder`（单测）；新建/编辑弹窗 DOM 断言不存在匹配“提醒”的标签或输入控件（E2E `create_modal_no_reminder_field`、`edit_modal_no_reminder_field`） |

重复规则实现口径：以 `due_date` 的 Asia/Shanghai 自然日计算；`daily` 加 1 天、`weekly` 加 7 天、`monthly` 取下一自然月同一天，目标月无该日取月末；新实例复制标题、备注、项目、优先级、重复规则与子任务标题（子任务重置为未完成），`linked_conversation_id=null`。

## 3. AC-24 看板、日历、列表与计数一致

| 验收点               | 实现与验证                                                                                                                                                                                                      |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 拖拽与移动菜单改状态 | 桌面端 E2E 使用真实拖拽将「整理会议纪要」从待处理拖到进行中；移动端 390 宽度使用「移动到…」菜单将「补交周报」移入进行中；目标为已完成时调用完成端点，从已完成移回非已完成走 PATCH 并清空 `completed_at`         |
| 侧栏、页签、摘要同步 | E2E 初始断言侧栏角标、页签角标与摘要卡同为未完成 3；快速添加后三方同为 4；完成重复待办生成下一次后未完成总数保持 4、已完成增加 1                                                                                |
| 项目未完成计数       | 项目页签卡片显示真实计数「未完成待办 3 项 / 待办共 4 项」；E2E 变更待办状态与归属后断言与 API `project.counts` 一致：`{todo:1, doing:2, done:1, total_todos:4}`；前端查询同时失效 `['todos']` 与 `['projects']` |
| 三视图数据一致       | 列表、看板、日历共用同一套未完成待办查询与范围/搜索/项目筛选；E2E 分别进入看板、日历验证今日任务存在，并通过日历「在 YYYY-MM-DD 新建待办任务」预设日期创建任务，返回列表可见                                    |
| 视图覆盖范围         | 列表支持全部、今天、未来 7 天、已完成与搜索/项目筛选；看板分待处理/进行中/已完成三列；日历为月历网格并展示当日任务与“还有 N 项”                                                                                 |
| 项目筛选与未归属     | E2E 选择项目筛选后只显示所属任务，切「未归属」显示无项目任务，搜索框可定位标题；项目卡片「查看待办」跳转并应用筛选                                                                                              |
| 详情与子任务         | 抽屉内子任务勾选采用乐观更新与失败回滚，E2E 将 1/2 勾到 2/2 并经 API 断言持久化；抽屉展示所属项目、优先级、截止日期、重复标签、备注与子任务                                                                     |
| 新建/编辑/删除       | 新建与编辑弹窗走真实 POST/PATCH，版本号乐观锁由接口层携带；字段错误就地展示（标题为空/超长、日期非法等）；归档项目在新建/编辑中不可新选，仅保留当前归属；删除经确认弹窗后执行并 API 验证不存在                  |
| 看板底部新建按钮     | 看板页脚采用 `justify-content: flex-end` 右对齐「新建待办」按钮；桌面与移动端截图均检查对齐与无溢出                                                                                                             |
| 移动端适配           | 390 宽度下侧栏折叠为图标栏并可展开；看板三列在卡片容器内横向滚动、页面无横向溢出；抽屉为底部弹层，支持 Esc 关闭与焦点陷阱                                                                                       |

## 4. 浏览器 E2E 覆盖清单（39 项检查）

脚本 `scripts/workspace_todos_e2e.mjs` 在真实 API/Web 上完成：

1. 初始状态：摘要卡未完成 3（进行中 1、待处理 2）、今日关注含 1 项逾期、页签与侧栏角标一致、页面无溢出的 14 张生产截图检查。
2. 快速添加：预填今天并选择项目创建任务 → 未完成 4、摘要与侧栏同步。
3. 看板拖拽：待处理 → 进行中 → 看板列与 API 状态更新。
4. 重复完成：每月重复任务经「移动到…」→ 已完成，生成 1 条下一次（2027-01-23），未完成总数保持 4，`repeat_of` 正确。
5. 抽屉子任务：1/2 → 2/2 乐观更新并经 API 断言持久化。
6. 日历：今日任务可见，点击日期新建预填 `due_date`，新建弹窗无提醒字段，项目选项仅 active 项目。
7. 编辑：修改优先级、备注并新增子任务，API 断言全量持久化。
8. 删除：确认后删除，API 返回 404/不存在。
9. 项目页签：真实未完成 3 / 共 4 与 API `counts` 一致；归档项目可见且不可新选；项目卡片筛选待办生效。
10. 移动端 390：通过「移动到…」把「补交周报」移到进行中；打开底部抽屉、日历与列表均无横向溢出。
11. 末尾 API 断言：子任务、重复实例、编辑、删除、项目计数全部一致；`console_errors=[]`、`page_errors=[]`、`http_failures=[]`。

## 5. 截图与原型视觉对照（V-01）

截图位于 `docs/visual_baselines/workspace/`，共 20 张 PNG，另含 `capture_results.json`。

| 视图             | 生产截图                                        | 原型截图                                      |
| ---------------- | ----------------------------------------------- | --------------------------------------------- |
| 列表桌面浅色     | `production_workspace_list_1440_light.png`      | `prototype_workspace_list_1440_light.png`     |
| 列表桌面深色     | `production_workspace_list_1440_dark.png`       | —                                             |
| 列表移动浅色     | `production_workspace_list_390_light.png`       | `prototype_workspace_list_390_light.png`      |
| 列表移动深色     | `production_workspace_list_390_dark.png`        | —                                             |
| 看板桌面         | `production_workspace_board_1440_light.png`     | `prototype_workspace_board_1440_light.png`    |
| 看板移动         | `production_workspace_board_390_light.png`      | —                                             |
| 日历桌面         | `production_workspace_calendar_1440_light.png`  | `prototype_workspace_calendar_1440_light.png` |
| 日历移动         | `production_workspace_calendar_390_light.png`   | —                                             |
| 新建弹窗桌面     | `production_workspace_create_1440_light.png`    | `prototype_workspace_create_1440_light.png`   |
| 新建弹窗移动     | `production_workspace_create_390_light.png`     | —                                             |
| 详情抽屉桌面     | `production_workspace_drawer_1440_light.png`    | `prototype_workspace_drawer_1440_light.png`   |
| 详情抽屉移动     | `production_workspace_drawer_390_light.png`     | —                                             |
| 项目页签桌面     | `production_workspace_projects_1440_light.png`  | —                                             |
| 移动端操作后列表 | `production_workspace_list_after_390_light.png` | —                                             |

对照结论：生产页面复用既有主壳与设计令牌，整体层级、留白、卡片边框、浅深色对比、摘要卡双列布局与原型一致；看板三列、日历月格、新建弹窗与详情抽屉的结构和主操作位置对齐原型。已登记以下有意差异，均来自真实能力边界或既有组件约束，不影响 AC-23/AC-24：

| 编号    | 差异                                                                                             | 原因与后续归属                                                                                                            |
| ------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| V-WS-01 | 页面副标题未包含原型中的“或对话中继续处理”；列表行没有“对话处理”按钮与对话草稿联动               | 待办与对话联动不属于 M4-04 路由范围，避免提供无真实后端的入口；由 M4-08 对话/消息中心或后续联动任务承接，账本登记为待接入 |
| V-WS-02 | 「定时任务」「成果」页签展示“待接入”空态，无原型中的演示计数、列表与新建按钮                     | 对应数据表与 API 归 M4-07/M4-09，不渲染演示数据或假按钮；页面诚实提示待接入                                               |
| V-WS-03 | 「项目」页签当前为只读真实数据（卡片、未完成计数、筛选跳转），无新建/编辑/归档/恢复/项目详情操作 | 本任务只承接项目计数与待办筛选联动；项目管理界面由后续项目页面任务补齐，E2E 中已通过真实 API 创建/归档项目验证数据一致性  |
| V-WS-04 | 看板每张卡片均显示「移动到…」菜单（原型仅在移动端出现）                                          | 桌面端拖拽与键盘/触控菜单并存，保证无拖拽条件下也可改状态；菜单按钮视觉弱化为图标按钮，不破坏卡片层级                     |
| V-WS-05 | 卡片/日历图标使用系统统一线性图标集，与原型手绘风格图标略有差异                                  | 复用全局 `Icon` 组件与尺寸规范，避免引入重复图标资产                                                                      |
| V-WS-06 | 移动端日历保持 7 列并在月历容器内横向滚动，同时提供滑动提示；移动端看板三列同样容器内横向滚动    | 避免 390 宽度压缩日期与任务文字导致不可读，页面整体保持无横向溢出（E2E 溢出断言通过）                                     |
| V-WS-07 | 移动端详情使用底部抽屉；桌面端提示文案与按钮密度按设计令牌统一                                   | 与既有移动端交互规范一致，支持焦点陷阱、Esc 与点击遮罩关闭                                                                |
| V-WS-08 | 通知 Toast 为全局既有样式，演示截图时已等待消失                                                  | 避免遮挡视觉对比；功能本身走真实成功/失败结果触发                                                                         |

## 6. 复现命令

```bash
export PATH=/opt/nodejs/24/bin:$PATH

# 后端定向
node ./node_modules/vitest/vitest.mjs run apps/api/src/todos/todos_validation.test.ts
RUN_INTEGRATION=1 node --env-file=.env.test ./node_modules/vitest/vitest.mjs run \
  apps/api/src/todos/m4_04_todos.integration.test.ts \
  apps/api/src/infra/migrate.integration.test.ts

# 前端定向
node ./node_modules/vitest/vitest.mjs run \
  apps/web/src/features/workspace/workspace_utils.test.ts \
  apps/web/src/features/workspace/workspace_page.test.tsx \
  apps/web/src/components/layout/app_shell.test.tsx

# 真实 API/Web 预览后执行 E2E 与截图
node scripts/workspace_todos_e2e.mjs
```

E2E 前置：本地 PostgreSQL/Redis/MinIO/Vault dev 在线且 Vault transit key 已初始化；API 以 `PORT=18082 node --env-file=.env.test apps/api/dist/main.js` 启动，Web 以 `VITE_API_PROXY_TARGET=http://127.0.0.1:18082 ./node_modules/.bin/vite preview --host 127.0.0.1 --port 14173` 启动。

## 7. 边界与未完成项

- 定时任务、成果数据模型与页面未建立：`scheduled_tasks`/`artifacts` 相关条款（AC-18/19/27 中涉及任务与成果的部分）未在本任务验证，保持未关闭。
- 项目归档写保护已由后端 M4-03 与待办集成测试验证；归档项目页面的新建/编辑/定时任务禁用完整 UI 回归交 M4-06/M4-12。
- 对话处理/关联对话跳转入口、项目 CRUD 界面与文件夹等原型差异已登记，不伪造完成。
- 本地 Redis 为系统包 6.0.16（满足测试所需基本队列行为并仅有最低版本告警），远程 CI 使用 8.12.2 执行同一集成测试；若 CI 暴露版本差异将在后续提交中修复并回填。
- 本轮未发现需要人类立即处理的新阻塞；既有外部阻塞（测试域名/HTTPS、M4 沙箱节点池、M5 生产 KMS/对象存储/法务备案/渗透测试/供应商合同）不变。
