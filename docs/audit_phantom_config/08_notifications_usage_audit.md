# 08 · 通知 / 用量 / 操作记录 配置真实性核验

**结论**：0 处配置不成立，16 个字段行已确认真实；**2026-12-28 处置**：通知幂等/未读/筛选、用量 summary/events 筛选与游标、操作记录筛选与游标已固化定向集成测试基线，并以差集守卫锁定 `usage_events` 来源枚举：原枚举中的 `model_test` 无任何写入点，已按用户决定从应用层枚举移除（API 校验、导出筛选、前端选项、OpenAPI 与数据字典同步），现 8 个来源均有真实写入点且差集为空；数据库 `usage_source` 类型保留历史值以兼容既有用量记录。三个模块都以"只读视图 + 服务端筛选"为主，几乎不存在可配项，假配置风险天然低。仅有一处"来源档位永远为空"的显示层瑕疵，根因在 01 的 01-1，不在本模块。

**入口**：`/notifications`、`/usage`、`/settings/audit`
**代码**：`apps/web/src/features/notifications/*`、`apps/web/src/features/usage/*`、`apps/web/src/pages/audit_page.tsx`、`apps/api/src/notifications/*`、`apps/api/src/audit/*`、`apps/api/src/settings/{settings.controller,settings.service,settings_validation}.ts`

**复现命令**：

```bash
sed -n 570,600p apps/api/src/settings/settings.service.ts   # 用量：服务端 WHERE 条件
sed -n 38,55p apps/api/src/audit/audit_filter.ts            # 审计：筛选字段集合
grep -n "read_at" apps/api/src/notifications/notifications.service.ts | head
```

---

## 一、通知（3 项真实）

| 项                  | 请求体                                        | 落库                                                                                              | 读取点                                                                                                           | 判定 |
| ------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ---- |
| 列表 / 未读数       | —                                             | `notifications`（`type/title/body/link/read_at/idempotency_key`）                                 | 列表查询（`apps/api/src/notifications/notifications.service.ts:130`）与未读数（`:187`，`WHERE read_at IS NULL`） | 真实 |
| 标记已读 / 全部已读 | 有                                            | 落 `read_at`（单条 `:198-199`）                                                                   | 未读数随之变化                                                                                                   | 真实 |
| 通知产出与幂等      | 由 worker 写（定时任务成功/失败、账号风险等） | `idempotency_key` 唯一，重跑不刷屏（`apps/worker/src/scheduled_tasks_executor.ts:299/1839/1976`） | 通知中心可见，`link` 可跳成果/任务                                                                               | 真实 |

注：本模块**没有**"通知偏好 / 免打扰 / 渠道选择"之类的设置项，因此不存在对应假开关；将来要加，必须先有消费点（如执行器按偏好跳过推送），否则会立刻变成 07-1 那类问题。

## 二、用量（6 项真实 + 1 处显示瑕疵）

| 项                                                     | 请求体                                                                                                                             | 读取点                                                                                                     | 判定                       |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------- |
| 时间范围 `range`（month/7d/30d）                       | 查询参数，枚举 + 默认 month（`apps/api/src/settings/settings_validation.ts:43`）                                                   | SQL 条件（`apps/api/src/settings/settings.service.ts:576-582`）                                            | 真实                       |
| 模型筛选 `model`                                       | 同上（`:44`）                                                                                                                      | `model_id::text = $n OR model_name = $n`（`apps/api/src/settings/settings.service.ts:585-586`）            | 真实                       |
| 来源筛选 `source`                                      | 同上（`:45`，8 个枚举值）                                                                                                          | `source = $n::usage_source`（`apps/api/src/settings/settings.service.ts:588-589`）                         | 真实                       |
| 明细分页 `cursor` / `limit`（1–100，默认 20）          | 同上（`apps/api/src/settings/settings_validation.ts:62-70`）                                                                       | keyset 分页（`apps/api/src/settings/settings.service.ts:686`）                                             | 真实                       |
| 用量导出（CSV）                                        | 有（`apps/api/src/settings/settings_validation.ts:74-80`）                                                                         | 生成真实 CSV，审计留 `usage/export` 记录                                                                   | 真实                       |
| 汇总卡片（调用数/输入输出 token/估算标记/按模型/按日） | 只读                                                                                                                               | 全部服务端聚合，`usage_estimated` 单独计数（`apps/api/src/settings/settings.service.ts:600-655`）          | 真实                       |
| 「来源」下拉里的 `kb_query_optimize`                   | 前端有选项（`apps/web/src/features/usage/usage_page.tsx:48`），后端枚举也注册（`apps/api/src/settings/settings_validation.ts:34`） | 审计时**永远为 0**：知识库问题优化未接线（01 的 01-1）；**2026-12-28 已随 01 批次接线**（见 01 第三章 K5） | 显示瑕疵（根因不在本模块） |

## 三、操作记录 / 审计（7 项真实）

| 项                                         | 请求体                                                    | 读取点                                                                                      | 判定                     |
| ------------------------------------------ | --------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------ |
| 时间范围 `range`                           | 查询参数，枚举（`apps/api/src/audit/audit_filter.ts:40`） | 窗口条件 + `audit_retention_days` 上限（`apps/api/src/audit/audit_query.service.ts:54-59`） | 真实                     |
| 分类 `category`                            | 同上（`:41`）                                             | SQL 精确过滤（`apps/api/src/audit/audit_filter.ts:75-90`）                                  | 真实                     |
| 关键字 `q`（≤100，前后空白裁剪）           | 同上（`:42-48`）                                          | `ILIKE … ESCAPE '\'` 转义后模糊匹配（`apps/api/src/audit/audit_filter.ts:86-90`）           | 真实                     |
| 分页 `cursor`（时间+id 复合游标）/ `limit` | 同上（`:49-53`）                                          | keyset，防重防漏（`apps/api/src/audit/audit_filter.ts:154-191`）                            | 真实                     |
| 导出 CSV                                   | 有（导出 schema 与列表同字段集合）                        | 脱敏后导出，并再记一条审计                                                                  | 真实                     |
| 留存提示（"仅保留最近 N 天"）              | 只读                                                      | 按 `audit_retention_days` 显示，与实际查询上限同源                                          | 真实                     |
| `result`（success/blocked/failed）         | **不是筛选字段**，是返回字段                              | 展示与导出可见（`apps/api/src/audit/audit_query.service.ts:11/22/39`）                      | 真实（口径已纠正，见下） |

**口径纠正（本轮复核发现）**：上一轮文档把 `result` 写成"筛选条件"，实际 `apps/api/src/audit/audit_filter.ts:38-55` 的列表与导出 schema 只有 `range/category/q/cursor/limit` 五个键，`result` 只出现在返回结构里。若产品希望"只看失败操作"，需要新增该筛选键——这属于功能缺口，不是假配置；当前界面既然没有这个筛选控件，就不存在误导。

## 四、本模块的"隐性假配置"防线

这两个视图型模块的常见坑不是字段无效，而是**筛选条件只在前端过滤**（后端返回全量，前端 `filter`）。本轮已核验为服务端过滤（SQL 条件在 `apps/api/src/settings/settings.service.ts:576-591` 与 `apps/api/src/audit/audit_filter.ts:75-90`），可以放心。建议保留这条断言作为守卫：

- 断言筛选真的带上了参数：`GET /v1/audit?category=智能体` 的响应条数应小于无筛选响应条数（同一时间窗、同一用户）。

## 五、守卫建议

1. **来源枚举与写入点对齐**：`USAGE_SOURCES`（`apps/api/src/settings/settings_validation.ts:26-35`）每个枚举值必须至少有一个写入点；`kb_query_optimize` 已按 01 的 01-1 处置完成接线（见 01 第三章 K5），`model_test` 已从应用层枚举移除；加一条测试读枚举与写入点清单做差集。
2. **服务端筛选断言**：审计/用量各一条集成用例，验证"改筛选条件 → 结果集变化"。
3. **通知幂等**：同一 `idempotency_key` 重复投递只落一条（已有唯一索引，补用例固化）。

## 六、闭环自检

- 计数：字段行 16 行（通知 3 + 用量 6 + 审计 7）全部真实；另有 1 处显示瑕疵（`kb_query_optimize` 永远为 0），根因归 01 的 01-1，不在本模块计数。
- 结构：无"不成立"项，因此不存在缺处置/缺验收的问题；纠正面（`result` 不是筛选字段）已单列并给出可选功能缺口说明，避免被误读为假配置。
- 归属：`kb_query_optimize` 随 01 的 01-1 一起处置（01-1 后端接线后，该来源立刻有数据）。
- 交叉引用：01-1 ↔ 01；预算卡片 ↔ 07。
