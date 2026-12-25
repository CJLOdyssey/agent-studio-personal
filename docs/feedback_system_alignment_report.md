# 反馈体系对齐企业交互规范 · 实施与验收报告

> 基线：`develop@498e0d7`（`docs(release): add release gate and quality retrospective reports`）。
> 本轮改动全部位于本机工作区，未 commit / 未 push / 未部署，线上仍为旧版本。
> 事实来源：仓库源码 + 定向测试运行结果 + 本报告第 5 节截图 + 第 6 节外部规范页面。

## 1. 审计结论（改造前事实基线）

反馈体系主干方向与规范一致，但未做到全项目企业级一致，确认 8 条偏差：

| # | 偏差 | 事实位置 |
|---|---|---|
| 1 | 面向普通用户的主错误文案展示截断请求编号 | `features/chat/message_item.tsx`、`features/agents/agent_trial_panel.tsx` |
| 2 | 同一失败同时用 Toast 与常驻错误重复播报 | `features/workspace/scheduled_tab.tsx`、`todo_modal.tsx`、`artifacts_tab.tsx`、`features/models/provider_key_modal.tsx` |
| 3 | 部分表单 `aria-invalid` 控件缺 `aria-describedby`，提交失败不聚焦首个错误 | 知识库、模型、预算、工作台多处弹窗 |
| 4 | Toast 实现与 `docs/component_spec.md` 第 19 行不一致（统一 4500ms、最多 4 条、位置右下） | `components/ui/toast.tsx`、`toast.module.css` |
| 5 | 实时生成失败块无重试入口（历史消息块自身带重试） | `features/chat/message_item.tsx` |
| 6 | 退出登录成功无成功反馈 | `lib/logout.ts` |
| 7 | 无全局错误边界，渲染异常即白屏 | `app.tsx` |
| 8 | 上述口径无测试覆盖 | 测试目录 |

## 2. 改造内容（按偏差逐条落地）

1. **Toast 对齐规范**：导出 `TOAST_DURATION_MS`（success/info 2500ms、error 5000ms）与 `TOAST_LIMIT=3`；超出丢弃最旧一条；新增 `Esc` 关闭最新一条；容器 `role="status" aria-live="polite"`，错误项 `role="alert"`；位置改右上，移动端顶部居中（`env(safe-area-inset-top)` 适配），不再压住底部输入区。
2. **请求编号退出主文案**：实时对话失败块与智能体试用错误只保留「发生了什么 + 下一步怎么做」，请求编号仅进日志/工单（`docs/content_and_terminology.md` 第 123 行同口径）。
3. **失败可恢复**：`use_chat_stream.ts` 新增 `retryLastRun()`（等一帧让失败轮 `finalize` 收尾后重放上次请求体）；消息块失败态渲染「重试」按钮，`ChatComposer` 错误条在可重试错误上提供内联「重试」。
4. **单通道反馈**：`scheduled_tab` / `todo_modal` / `artifacts_tab` 表单提交失败改为「有字段错误→仅内联；否则→表单顶部常驻错误块」，两者互斥且均不再弹 Toast；`provider_key_modal` 连接测试结果只留在结果区；工作台快速添加改内联错误 + `aria-invalid` + `aria-describedby` + 聚焦输入框。
5. **字段错误关联与失败聚焦**：新增 `lib/form_feedback.ts`（`revealFormFeedback` / `revealFormFeedbackOnNextFrame`），失败后聚焦首个 `[aria-invalid="true"]`，无字段错误则聚焦表单错误块；`create_kb_modal`、`folder_dialog`、`budget_card`、`model_form_modal`、`provider_wizard`、三个工作台表单全部补齐 `aria-describedby` 与错误/提示 `id`。
6. **退出登录**：成功后 `toast('已退出登录','success')`，符合「一次性操作结果走 Toast」。
7. **全局错误边界**：新增 `components/error_boundary.tsx`，`BrowserRouter > ErrorBoundary > AuthProvider > ToastProvider`；只展示通用文案 + 「刷新页面」/「返回对话页」+ 联系管理员指引，不暴露 stack 或内部标识。
8. **规范同步**：`docs/component_spec.md` 新增 2.7「反馈载体选择（单一通道）」表格与 4 条落地口径，第 3 节补第 9 条「同一次失败只出现一个载体」，第 4 节验收清单补一项。

## 3. 验证结果

| 检查 | 命令 | 结果 |
|---|---|---|
| 类型 | `cd apps/web && npx tsc --noEmit` | 通过（exit 0） |
| Lint | `cd apps/web && npx oxlint src --ignore-pattern "src/api/api_types.ts"` | 0 warning 0 error（112 文件 / 96 规则） |
| 定向测试 | `node ./node_modules/vitest/vitest.mjs run <6 个文件>` | 25 例全通过 |

定向测试明细：

- `components/ui/toast.test.tsx`（6 例）：时长常量、`TOAST_LIMIT` 截断与丢弃顺序、Esc 关闭最新一条、角色语义、手动关闭。
- `lib/form_feedback.test.ts`（3 例）：优先聚焦首个错误字段、无字段错误时聚焦错误块、下一帧版本在渲染后生效。
- `features/chat/message_item.test.tsx`（4 例）：失败块文案不含请求编号、可重试时展示「重试」、点击回调、停止态文案。
- `features/workspace/todo_modal.test.tsx`（2 例）：客户端校验失败只走内联且聚焦、服务端字段错误只走内联。
- `features/workspace/workspace_page.test.tsx`（5 例，含新增 1 例）：快速添加空标题走内联且不弹 Toast。
- `components/layout/app_shell.test.tsx`（5 例，含新增断言）：退出登录后出现「已退出登录」。

未跑全量：按约定全量测试交远程 CI，本地只跑改动相关定向用例。

## 4. 视觉证据

`docs/visual_baselines/feedback_system/`（2x DPR）：

| 文件 | 视口 | 内容 |
|---|---|---|
| `toast_desktop_light_1440.png` | 1440×900 亮色 | 右上角 3 条堆叠（视口盒 `x=1056,y=24,w=360,h=166`，子项 3） |
| `toast_mobile_light_390.png` | 390×844 亮色 | 顶部居中满宽（`x=12,y=16,w=366`），子项 3 |
| `toast_desktop_dark_1440.png` | 1440×900 暗色 | 暗色令牌下对比度正常 |
| `error_boundary_desktop_light_1440.png` | 1440×900 亮色 | 错误边界卡片与两个恢复按钮 |
| `error_boundary_mobile_light_390.png` | 390×844 亮色 | 移动端无溢出，按钮单行可点 |

采集方式：临时 Vite 预览页直接挂载仓库内**真实组件**（`ToastProvider` / `ErrorBoundary`），`playwright` chromium 截图；预览目录在采集后已删除，不进入仓库。

## 5. 外部规范依据（均于本轮核验页面）

- Ant Design Message：轻量、自动消失、默认 3s —— `https://ant.design/components/message-cn/?theme=happy-work`
- Ant Design Form：字段级校验提示、帮助文案、提交失败滚动到错误 —— `https://ant-design.antgroup.com/components/form-cn?locale=zh-CN`
- Material 错误模式：就地提示 + 说明修复方式 + 提交后汇总并滚动 —— `https://m1.material.io/patterns/errors.html`
- Material 3 Snackbar：Web 端自动消失对低视力用户不足，建议同一时间一条 —— `https://m3.material.io/components/snackbar/guidelines`
- WAI-ARIA `alert`（assertive）/ `status`（polite）—— `https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Reference/Roles/alert_role`
- WCAG 状态消息需可程序化识别 —— `https://w3c.github.io/wcag/understanding/status-messages`

说明：Material 3 建议「同一时间一个 Snackbar」，本项目按 `docs/component_spec.md` 采用「最多 3 条」并在成功/信息上限定 2.5s；差异属规范自选项，已在组件规范中固化，不视为偏差。

## 6. 未完成与残留风险

1. **未提交/未推送**：本轮无新的 commit/push/部署授权；远程 `develop` 仍是 `498e0d7`。
2. **截图范围**：证据覆盖 Toast 与错误边界两类可见改动；三个工作台表单与对话失败块的内联错误态是在应用内渲染（依赖 API 与数据库），本机当前无 Postgres/Redis/Vault/MinIO 与容器运行时，未做整页实拍，仅由测试断言覆盖。
3. **已知可改进项**：部分表单把错误文本放在 `<label>` 内，导致无障碍名称变成「字段名 + 错误文案」，读屏播报略啰嗦（`aria-describedby` 已保证错误会被朗读）。彻底修需把错误文本移出 label，属结构级改动，本轮未做。
4. 相邻规范复核结果：`docs/frontend_engineering_spec.md` 第 49 行「流中断标已中断、提供重试按钮」与本次实时失败重试一致；`docs/content_and_terminology.md` 第 123 行「凭据不得进 Toast/文案」与 2.7 不冲突。两者无需改动。
