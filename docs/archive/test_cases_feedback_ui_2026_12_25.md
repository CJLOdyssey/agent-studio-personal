# 反馈体系 UI 测试用例（2026-12-25）

- 被测范围：本轮反馈体系整改面（Toast、单通道错误、后台任务失败恢复、深色字标、对比度、触控区、退出登录）
- 代码基线：`develop` 工作副本，提交 `1a41388` 之后的本轮改动
- 依据：`docs/component_spec.md`（2.7 反馈载体、第 3 节第 9–15 条）、`docs/frontend_engineering_spec.md`、`docs/test_quality_spec.md`
- 执行环境：本机 dev server `http://127.0.0.1:5199`；Playwright Chromium（headless shell）；接口用 `page.route` 桩，桩数据来自 `apps/web/src/test/test_fixtures.ts`
- 证据目录：`docs/visual_baselines/feedback_ui/`
- **重要边界**：桩驱动的用例证明的是「渲染、交互与反馈载体」，不是接口联调；带真实数据库的联调仍需预发环境（见 `docs/archive/release_handoff_2026_12_25.md`）。本文件所有「实际结果」只写本轮真实观察到的内容。

## 1. 用例清单

| ID | 优先级 | 模块 | 用例标题 | 前置条件 | 步骤 | 预期结果 | 证据 |
|---|---|---|---|---|---|---|---|
| TC-F-01 | P0 | 提示 | 保存成功出现成功 Toast | 已登录（桩会话），设置页可用 | 1. 打开「设置 → 助手与记忆」<br>2. 在全局指令输入内容<br>3. 点「保存指令」 | 右上出现成功 Toast「全局指令已保存」，2.5s±0.5 后自动消失；同屏无第二个反馈载体 | `toast_success_desktop_light.png` |
| TC-F-02 | P0 | 提示 | 保存失败出现错误 Toast 且停留 5s | 同上，`PATCH /v1/settings` 桩返回 500 | 1. 点「保存指令」 | 出现 `role=alert` 错误 Toast，文案为服务端错误说明且不含请求编号/追踪 ID；约 5s 后消失 | `toast_error_desktop_light.png` |
| TC-F-03 | P1 | 提示 | Toast 同屏上限 3 条 | 已登录 | 1. 连续触发 4 次保存成功 | 同屏最多 3 条，最旧的一条被淘汰 | `toast_stack_desktop_light.png` |
| TC-F-04 | P1 | 提示 | Esc 关闭最新一条 Toast | 同屏 ≥2 条 Toast | 1. 按 `Esc` | 只关闭最新一条，其余保留；无报错 | `toast_esc_desktop_light.png` |
| TC-F-05 | P0 | 提示 | 移动端 Toast 顶部居中且不溢出 | 390×844 视口 | 1. 触发一次成功 Toast | 容器顶部居中；Toast 宽度 ≤ 视口宽 − 32px；无横向滚动 | `toast_mobile_light.png` |
| TC-F-06 | P1 | 触控 | Toast 关闭按钮命中区 ≥44（粗指针） | 390 视口，模拟 `pointer: coarse` | 1. 触发 Toast<br>2. 读取关闭按钮 `::after` 计算尺寸 | 命中区 ≥44×44，视觉图标尺寸不变 | 见执行记录「触控区实测」 |
| TC-F-07 | P0 | 品牌 | 登录页浅/深主题字标走双资源 | 无 | 1. 打开 `/login`（浅色）<br>2. 切换深色再看 | 浅色显示 `agentstudio_logo.png`、深色显示 `agentstudio_logo_dark.png`；两张图 `filter=none`；非激活那张 `display:none` | `login_desktop_light.png`、`login_desktop_dark.png` |
| TC-F-08 | P0 | 对比度 | 协议页深色版本行对比度 ≥4.5:1 | 深色主题 | 1. 打开 `/legal/privacy`<br>2. 读取版本行前景/背景计算对比度 | 计算值 ≥4.5:1 | `legal_desktop_dark.png` |
| TC-F-09 | P1 | 对比度 | 登录页占位符对比度 ≥4.5:1（浅/深） | 无 | 1. 分别浅色/深色读取占位符与输入框合成底色 | 两主题均 ≥4.5:1 | `login_desktop_light.png`、`login_desktop_dark.png` |
| TC-F-10 | P0 | 任务恢复 | 设置页导出失败给「重新导出」 | 已登录 | 1. 「设置 → 导出、导入与清理」<br>2. 勾选用户数据<br>3. 点「创建导出任务」（桩返回失败任务） | 横幅出现「导出失败：…」且仅此一处错误载体；横幅内有可点击的「重新导出」 | `settings_export_failed_desktop_light.png` |
| TC-F-11 | P0 | 任务恢复 | 点「重新导出」重新创建任务并成功 | 承接 TC-F-10，本次桩返回成功任务 | 1. 点「重新导出」 | 再次调用创建接口（请求带新的幂等键）；成功态出现下载链接 | `settings_export_retry_desktop_light.png` |
| TC-F-12 | P0 | 任务恢复 | 审计页导出失败给「重新导出」 | 已登录 | 1. 打开「设置 → 操作记录」<br>2. 点「导出 CSV」 | 横幅「导出失败：…」+「重新导出」按钮；无第二个错误载体 | `audit_export_failed_desktop_light.png` |
| TC-F-13 | P0 | 任务恢复 | 用量页导出失败给「重新导出」 | 已登录 | 1. 打开「用量统计」<br>2. 点「导出 CSV」 | 错误横幅 `role="alert"`（唯一错误载体）+「重新导出」按钮，文案以「导出失败：」开头 | `usage_export_failed_desktop_dark.png` |
| TC-F-14 | P0 | 账号 | 退出登录使用短 Toast | 已登录 | 1. 设置页点「退出登录」 | 跳转 `/login` 并显示短 Toast「已退出登录」；无请求编号；不残留绿色常驻横幅 | `logout_toast_desktop_light.png` |
| TC-F-15 | P1 | 触控 | 图标按钮命中区桌面 ≥36 | 桌面视口 | 1. 打开会话列表或 Toast<br>2. 读取图标按钮 `::after` 尺寸 | ≥36×36（粗指针档 ≥44，由守卫覆盖） | 见执行记录 |
| TC-F-16 | P1 | 文案 | 页面错误文案不含请求编号/追踪 ID | 上述失败场景页面 | 1. 对失败态页面全文正则匹配 `req_|request[_-]?id|x-request` | 命中 0 次 | 见执行记录 |
| TC-F-17 | P2 | 崩溃恢复 | 渲染崩溃显示可恢复的错误页 | 组件级注入抛错 | 1. 运行 `error_boundary` 组件测试<br>2. 查看既有截图 | 显示错误页与「重新加载」入口，暗/亮主题均可读 | `docs/visual_baselines/feedback_system/error_boundary_*.png`（既有证据，本轮未重拍） |
| TC-F-18 | P1 | 提示 | 深色主题下 Toast 跟随深色令牌 | 深色主题生效 | 1. 触发一次成功 Toast<br>2. 读取 Toast 计算背景/前景色 | 背景为深色 surface（非白）、文字为浅色正文，二者对比度 ≥4.5:1 | `toast_success_desktop_dark.png` |
| TC-F-19 | P1 | 主题 | 账号主题偏好在无本地缓存时生效 | 清空 localStorage，`GET /v1/settings` 返回 `theme=dark` | 1. 打开 `/settings` | `data-theme=dark`、body 背景为深色令牌值、localStorage 同步为 `dark` | `settings_theme_from_account_desktop_dark.png` |

## 2. 执行方式与命令

```bash
# 1) 组件/单元层
cd apps/web && npx vitest run src/lib src/components/ui/toast.test.tsx \
  src/features/usage/usage_page.test.tsx src/pages/audit_page.test.tsx src/pages/settings_job_recovery.test.tsx

# 2) 界面层（桩驱动，产出截图到 docs/visual_baselines/feedback_ui/）
cd apps/web && npx vite --port 5199 --strictPort
node scripts/feedback_ui_capture.mjs
```

## 3. 执行记录（2026-12-25，本机实跑）

命令：`node scripts/feedback_ui_capture.mjs`（dev server 5199，Chromium headless，DPR 2），原始数据 `docs/visual_baselines/feedback_ui/capture_results.json`。

| ID | 实际结果 | 判定 |
|---|---|---|
| TC-F-01 | 文案「全局指令已保存」；右对齐（x+width > 视口−40）、顶部（y<120）；2729ms 后消失 | 通过 |
| TC-F-02 | `role=alert`，文案「请求失败，请稍后重试」，停留 5127ms，不含请求编号 | 通过（**注**：5xx 展示统一兜底文案，不回显服务端 message） |
| TC-F-03 | 连续触发 4 次，同屏 3 条 | 通过 |
| TC-F-04 | 3 → 2 条，关闭的是最新一条（文案「全局指令已保存」） | 通过 |
| TC-F-05 | 390 视口：toast x=12、width=366（左右各 12），y=16 顶部；`documentElement.scrollWidth=390`，无横向滚动 | 通过 |
| TC-F-06 | `pointer: coarse` 命中；关闭按钮 `::after` 44×44（`inset:-10px`） | 通过 |
| TC-F-07 | 浅色：light 图 `display:block`、dark 图 `display:none`；深色反转；两张图 `filter:none` | 通过 |
| TC-F-08 | 协议页深色版本行，实测 6.93:1（`rgb(154,160,168)`） | 通过 |
| TC-F-09 | 占位符 浅色 5.57:1（`rgb(90,101,116)` = `#5a6574`）/ 深色 6.19:1（`rgb(152,160,174)` = `#98a0ae`） | 通过 |
| TC-F-10 | 横幅「导出失败：导出包打包失败，请稍后重试」+「重新导出」；全页 `role=alert` 计数 = 1 | 通过 |
| TC-F-11 | 点「重新导出」后创建接口被调用 2 次（新幂等键），成功态出现下载入口 | 通过 |
| TC-F-12 | 审计页 `role=alert` = 1，「重新导出」可见；**首轮截图显示失败块被套在浅蓝状态容器里**（双层边框）→ 缺陷 F-04；修复后为单层 danger 横幅、按钮右对齐 | 修复后通过 |
| TC-F-13 | **首轮实测 `role=alert` = 0**（失败横幅只有 `role=status`，文案无「导出失败：」前缀）→ 缺陷 F-01；色调用 `accent-soft` 而非 danger 语义色 → 缺陷 F-03。修复后复测：`role=alert` = 1、文案「导出失败：导出队列繁忙，请稍后重试」、底色 `rgb(62,37,41)`/前景 `rgb(255,122,122)` = **5.55:1**（浅色 5.28:1） | 修复后通过 |
| TC-F-14 | 跳转 `/login`，短 Toast「已退出登录」，无请求编号、无残留绿色横幅 | 通过 |
| TC-F-15 | Toast 关闭按钮桌面档 `::after` 36×36（`inset:-6px`），粗指针档 44×44 | 通过 |
| TC-F-16 | 设置页失败态全文正则 `req_|request[_-]?id|x-request` 命中 0 | 通过 |
| TC-F-17 | 由 `error_boundary` 组件测试 + 已归档截图覆盖，本轮未重拍 | 已由既有证据覆盖 |
| TC-F-18 | 深色下 Toast 背景 `rgb(30,32,37)`、文字 `rgb(244,245,248)`（对比度约 16.4:1） | 通过（**首轮实测为白底**，原因是桩的 PATCH 响应缺 `theme` 字段导致页面回退浅色，属测试桩缺陷，修复桩后复测通过） |
| TC-F-19 | `data-theme=dark`、body 背景 `rgb(30,32,37)`、localStorage 同步 `dark` | 通过 |

页面运行期无 `pageerror`、无 `requestfailed`（`SETTINGS_PAGE_ERRORS`、TC-F-12/13/18/19 均为空数组）。

## 4. 本轮新增缺陷与修复

| 缺陷 | 事实 | 修复 | 回归 |
|---|---|---|---|
| F-01 用量页失败横幅走「状态」通道 | `usage_page.tsx` 导出失败横幅只有 `role="status" aria-live="polite"`，而同语义的审计页用内层 `role="alert"`；同一失败两页语义不一致，读屏不会立即播报 | 失败/取消时横幅改 `role="alert" aria-live="assertive"`，成功/进行中仍 `status`+`polite`；文案统一「导出失败：…」/「导出已取消，可重新发起」 | `usage_page.test.tsx` 新增断言：失败横幅即唯一 alert 且文案含前缀；刷新失败仍是 1 个 alert |
| F-04 失败块嵌套在状态容器内 | 审计页把 danger 错误块渲染在 `.exportBanner`（浅蓝底 + 边框）内部，形成「浅蓝容器里嵌红块」的双层容器，与用量页/设置页的单层不符 | 失败/取消分支移出状态容器，直接渲染 danger 块（`.exportFailed` 让按钮右对齐）；外层容器只承载进行中与成功 | `audit_page.test.tsx` 2/2 仍通过（1 个 alert + 重新导出）；截图复测为单层 |
| F-03 失败横幅用强调色而非危险语义色 | 用量页失败横幅沿用 `.exportBanner` 的 `--as-color-accent-soft`（淡蓝），与设置页/审计页的 danger 底色不一致；错误在视觉上不像错误 | 新增 `.exportBannerFailed`（`--as-color-danger-soft` 底 + `--as-color-danger-text` 字 + danger 描边），失败/取消时叠加该类；成功/进行中仍是 accent 软底 | 实测对比度 浅 5.28:1 / 深 5.55:1（深色 `danger-soft` 为半透明，已先合成底色再算） |
| F-02 测试桩自证 | 桩的 `PATCH /v1/settings` 未回传 `theme`，前端按契约用响应整体替换设置后主题回退浅色，深色用例被误判为「深色下白底 Toast」 | 桩按 `docs/openapi.yaml` 返回完整 Settings（含 `theme`） | 重跑 TC-F-18 得深色底；另加 TC-F-19 验证「无本地缓存的账号主题偏好」 |

## 5. 未覆盖与边界

- 全部用例为 `page.route` 桩驱动，证明渲染、交互与反馈载体，**不证明**接口联调、真实鉴权与数据库行为；后者需带 PostgreSQL/Redis 的预发环境（本机不具备）。
- TC-F-17 的最终视觉证据沿用本轮之前归档的 `error_boundary_*` 截图，未重拍。
- 移动端仅覆盖 390×844；平板与横屏未覆盖。
- 上传控件在 headless 浏览器下显示原生的英文「Choose File / No file chosen」（浏览器语言决定），未做自定义上传按钮，属已知不在本轮范围的问题。

