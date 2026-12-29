# 07 · 设置与数据权利模块配置真实性核验

**结论**：1 处不成立（07-1 P0，「长期记忆」开关 + 记忆条目全程不被读取），13 个字段行已确认真实。除记忆外，这个页面的每个开关都能在某个后端查询或 worker 任务里找到读取点。**2026-12-28 处置**：07-1 已修复——对话与重试装配在 `memory_enabled` 开启时读取最近 20 条 `assistant_memories` 组成独立的 `### 长期记忆` system 段，使用每请求随机 `untrusted_<nonce>` 边界并转义伪造闭合标签，与项目块分段且 nonce 不复用，正文预算 1000 字符；关闭开关时不读取记忆。守卫见 `apps/api/src/chat/long_term_memory.test.ts`、`apps/api/src/chat/project_context.test.ts`；此前「不成立」的逐条证据仅作当时快照保留。

**入口**：`/settings`（外观与偏好 / 助手与记忆 / 隐私与数据 / 导出导入与清理 / 账号与帮助）、`/settings/audit`、`/settings/pending-deletion`
**代码**：`apps/web/src/pages/settings_page.tsx`、`apps/api/src/{settings,memories,data_rights,audit,usage}/*`、`apps/worker/src/{conversation_cleanup,data_archive_ops,data_jobs,account_deletion}.ts`

**复现命令**：

```bash
grep -rn "assistant_memories" apps packages --include=*.ts | grep -v '\.test\.'
grep -rn "memory_enabled" apps/api/src/chat apps/worker/src | grep -v '\.test\.'
grep -n "长期记忆" -A 3 apps/web/src/pages/settings_page.tsx
```

---

## 一、逐字段核验

| 字段                                                           | 界面                                                                         | ① 请求体     | ② schema / 落库                                                                     | ③ 业务读取                                                                                                                                                                                                                          | 判定            |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------ | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| `theme`（light/dark/system）                                   | 外观与偏好                                                                   | 有           | `apps/api/src/settings/settings_validation.ts:10`，落 `user_settings`               | 前端启动按 `/v1/settings` 应用：`apps/web/src/components/layout/app_shell.tsx:102` → `apps/web/src/lib/theme.ts:30`；截图采集同用该字段判深色                                                                                       | 真实            |
| `global_instructions`（≤2000）                                 | 助手与记忆                                                                   | 有           | `apps/api/src/settings/settings_validation.ts:12`                                   | 作为首条 system 并截断 2000（`apps/api/src/chat/chat.service.ts:920-922`）                                                                                                                                                          | 真实            |
| `memory_enabled`                                               | 助手与记忆「长期记忆」开关（`apps/web/src/pages/settings_page.tsx:688-700`） | 有           | `apps/api/src/settings/settings_validation.ts:13`，落库                             | **零读取**：对话/检索/worker 均不读该列（见 07-1）                                                                                                                                                                                  | **不成立 07-1** |
| 记忆条目（增删，≤20 条）                                       | 助手与记忆                                                                   | 有           | `assistant_memories`（`apps/api/src/memories/memories.service.ts:101`）             | **零读取**：`memories.service` 只做 CRUD；导出（`apps/worker/src/data_archive_ops.ts:178`）与注销清理（`apps/worker/src/account_deletion.ts:31`）会读；对话装配从不读                                                               | **不成立 07-1** |
| `sensitive_filter_enabled`                                     | 隐私与数据                                                                   | 有           | 同上                                                                                | 每次对话读一次（`apps/api/src/chat/chat.service.ts:666-670`），命中写审计但原文不入库                                                                                                                                               | 真实            |
| `auto_cleanup_enabled`                                         | 隐私与数据                                                                   | 有           | 同上                                                                                | 作为清理资格条件（`apps/worker/src/conversation_cleanup.ts:52`）                                                                                                                                                                    | 真实            |
| `auto_cleanup_days`（90/180/365）                              | 隐私与数据                                                                   | 有           | 同上（`z.union` 三档）                                                              | 作为保留窗口（`apps/worker/src/conversation_cleanup.ts:56` 取 `s.auto_cleanup_days` 参与 SQL）                                                                                                                                      | 真实            |
| `monthly_token_budget`                                         | 隐私与数据                                                                   | 有           | 同上                                                                                | 预算预制在 `apps/api/src/usage/budget.ts:103-112`（对话专用）；嵌入 `apps/api/src/kb/kb_embedding.ts:234-238`、重排 `apps/api/src/kb/kb_rerank.ts:150-154` 各读同列；定时任务 `apps/worker/src/scheduled_tasks_executor.ts:483-495` | 真实            |
| `budget_hard_limit`                                            | 隐私与数据                                                                   | 有           | 同上                                                                                | 同上四处，决定超额是"硬拒"还是"仅记录"                                                                                                                                                                                              | 真实            |
| `audit_retention_days`                                         | 隐私与数据                                                                   | 有           | 同上                                                                                | 限制可查询范围（`apps/api/src/audit/audit_query.service.ts:54-59`）；导出筛选（`apps/worker/src/data_jobs.ts:626-630`）；数据权利读取（`apps/api/src/data_rights/data_rights.service.ts:345-349`）                                  | 真实            |
| 导出 `types` / `include_original_files` / `knowledge_base_ids` | 导出卡片                                                                     | 有           | `apps/api/src/data_rights/data_rights.service.ts:26-29` 收，落 `async_jobs.payload` | 打包时读（`apps/worker/src/data_archive_ops.ts:125-132`），原文件在 `:622` 与 `:731` 实际入包                                                                                                                                       | 真实            |
| 导入（`.zip`）                                                 | 导入卡片                                                                     | 有 `file_id` | 同上                                                                                | `data_archive_ops` 解析并写回；超 20 条记忆等上限明确失败                                                                                                                                                                           | 真实            |
| 清空业务数据（`confirmation='清空'` + 6 位码）                 | 清空卡片                                                                     | 有           | 同上                                                                                | 真实删除业务表并写审计                                                                                                                                                                                                              | 真实            |
| 恢复默认设置                                                   | 确认弹窗                                                                     | 有           | `apps/api/src/settings/settings.service.ts:480-523` 逐项回默认并记 `changedFields`  | 落库生效，审计可见改了哪几项                                                                                                                                                                                                        | 真实            |
| 注销账号（15 天冷静期）                                        | 账号与帮助                                                                   | 有           | `pending_deletion` 流程（`apps/api/src/account/account_controller.ts:83`）          | 冷静期内可撤销；到期 worker 执行删除/匿名化                                                                                                                                                                                         | 真实            |

---

## 二、不成立项 07-1：「长期记忆」承诺与实现背离（P0 · 类型②③）

- **现象**：开关默认开启（`DEFAULT_MEMORY_ENABLED`），帮助文案写「新对话自动带入长期记忆；最多保存 20 条，可随时关闭或删除」（`apps/web/src/pages/settings_page.tsx:685`）。实际：加 10 条记忆后开新对话，system 里只有全局指令与（若有）项目记忆；关掉开关也不改变任何行为。
- **证据链**：
  - 写入：`apps/api/src/settings/settings.service.ts:284` 存 `memory_enabled`；`apps/api/src/memories/memories.service.ts:101` 写 `assistant_memories`；
  - 读取：`grep -rn assistant_memories apps packages` 只有 CRUD（`apps/api/src/memories/memories.service.ts:64/92/101/136`）、清空（`apps/api/src/settings/settings.service.ts:500`）、导出（`apps/worker/src/data_archive_ops.ts:178/816`）、导入（`:834`）、注销清理（`apps/worker/src/account_deletion.ts:31`）——**没有一处对话装配**；
  - 容易混淆的是项目级记忆：`project_memories` 确实被注入（`packages/contracts/src/prompt_context.ts:57-60`，源数据在 `apps/api/src/projects/projects_service.ts:1158-1163`），与用户级 `assistant_memories` 是两张表。
- **三问判定**：请求体有 ✓ / schema 收 ✓ / 落库 ✓ / 业务读取 ✗ → ②（开关）③（记忆条目界面可写、对话不读）。
- **影响面**：全项目最伤信任的一处——用户花时间维护"助手应该记住我的偏好"，一次对话都没被读过；又因为项目记忆长得一样，失败会被错归因。
- **处置（后端接线，批次 1；前端不动）**：对话装配时若 `memory_enabled`，取最近 20 条拼成 `### 长期记忆` 段，**必须复用项目记忆的防护**——`untrusted_<random nonce>` 边界 + `escapeUntrustedBoundary`（`packages/contracts/src/prompt_context.ts:33-35/57-60`），字符预算 1000 与项目指令同量级；与项目块分段不串位（**2026-12-28 已按此接线**：`buildLongTermMemoryBlock` `packages/contracts/src/prompt_context.ts:88-103`）。先做"读"，让现有条目立刻生效；"对话结束后自动提取"作为后续独立任务。设置页的开关、文案与记忆面板保持原样。
- **验收**：添加一条独特偏好（如"回答先给一句话结论"），新对话首轮 system 中出现该条且被 `untrusted_*` 包裹；关闭开关后同一输入不再出现；超过 20 条时按时间倒序截断。
- **守卫**：`SETTING_CONSUMERS`（见第四章）——`memory_enabled` 在接线前只能出现在 `PENDING` 白名单（显式标"未接线"），不算通过。

---

## 三、已确认真实的关键点（回归基线）

1. 设置更新走 `If-Match` 版本号（`apps/api/src/settings/settings.service.ts:195-219`），并发修改返回冲突而不是静默覆盖。
2. 每次变更写审计并带 `changedFields`（`apps/api/src/settings/settings.service.ts:299-307`），操作记录里能看到"改了哪几项"。
3. 预算预留与释放成对出现；读取集中在 `apps/api/src/usage/budget.ts:103-112`，失败不永久占用额度。
4. 清空要求文字 + 6 位码双确认，清空后仍保留审计。
5. 导出下载链接 10 分钟有效、文件保留 24 小时，过期有明确恢复动作。
6. 任务完成态判 `job.status`（queued/running/succeeded/failed），不依赖 HTTP 200。

## 四、守卫建议

1. **`SETTING_CONSUMERS` 矩阵**：`settingsPatchSchema`（`apps/api/src/settings/settings_validation.ts:8-22`）每个键登记消费点；未接线的键只能进 `PENDING` 名单。07-1 处置后从 `PENDING` 移出。
2. **记忆注入边界**：接线后补三条用例——开关开/关、超 20 条截断、记忆块与项目块不串位（含 nonce 不复用）。
3. **预算一致性**：断言"对话、嵌入、重排、定时四处读同一列同一语义"，防止某处改成软提示而另处仍硬拒。

## 五、闭环自检

- 计数：字段行 15 行 ＝ 真实 13 + 不成立 2 行（同属 07-1 一处）。
- 结构：07-1 含 现象 / 证据链 / 三问 / 影响 / 处置（后端接线，前端不动）/ 验收 / 守卫，且处置方案明确了防护机制来源（复用 05/06 已证实的 untrusted 边界）。
- 归属：07-1 → 批次 1（后端接线）。
- 交叉引用：预算读取点 ↔ 05 基线 2；项目记忆注入 ↔ 06 一节；untrusted 边界 ↔ 05 基线 7。
