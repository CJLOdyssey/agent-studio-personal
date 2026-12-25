# 布局刻度体系测试用例（断点 / 图标 / 间距 / 圆角）

- 版本：v1.1（v1.0 定义用例；v1.1 回填实测证据、修正口径为最终落地值）
- 日期：2026-12-26
- 判据来源：外部企业通用规范（Bootstrap 5 / Tailwind CSS / Material Design 3 / Atlassian / WCAG 2.2 / Apple HIG），不采用本项目自定口径
- 适用对象：`apps/web` 全部 CSS 与图标调用点、`docs/design_tokens.json`

## 一、外部规范基线与最终口径

| 维度 | 企业通用做法 | 本项目落地口径（实测） |
|---|---|---|
| 断点 | 4–6 档固定值，全站复用同一集合；`max-width` 写作「档位 −1」避免与 `min-width` 重叠 | `layout.breakpoints` = 480 / 768 / 1024 / 1280（4 档）；CSS 实际只出现 479 / 767 / 1023 / 1279（max）与 768 / 1280（min），共 6 种值 42 处 |
| 间距 | 4pt 栅格 + 1px 发丝线；只取令牌 | `spacing` = 1 / 2 / 4 / 6 / 8 / 12 / 16 / 20 / 24 / 28 / 32 / 36 / 40 / 48 / 56 / 64（16 档，值命名） |
| 图标尺寸 | 3–6 档，描边全站一致 | `icon.size` = xs 12 / sm 14 / md 16 / lg 20 / xl 24 / xxl 32；`icon.stroke_width` = 1.8 |
| 圆角 | 4–7 档固定阶梯，不出现自由值 | `radius` = 4 / 8 / 10 / 12 / 16 / 20 / 9999 |
| 流体边界 | 视口函数可独立于间距刻度，但须集中声明 | `layout.fluid` = auth_hero_top / auth_form_top，输出 `--as-fluid-*` |

## 二、用例与实测结果

### BP 断点体系

| ID | 优先级 | 前置 | 步骤 | 预期结果 | 证据（实测） | 结论 |
|---|---|---|---|---|---|---|
| BP-01 | P0 | 仓库可构建 | 扫描 `apps/web/src/**/*.css` 全部 `@media` 宽度 | 出现值 ⊆ {档位, 档位−1}；其他像素值判失败 | `layout_breakpoint_guard.test.ts` 通过 | PASS |
| BP-02 | P0 | 同上 | 读 `layout.breakpoints` 与 CSS 实际值比对 | 只允许令牌档位及 −1；新增档位须先进令牌 | 同上；实测 6 种值均来自 4 档 | PASS |
| BP-03 | P1 | 同上 | 检查所有 `max-width` | 不得等于档位本身（避免 1px 重叠） | 同上；实测无 `max-width:480/768/1024/1280` | PASS |
| BP-04 | P0 | 前端可预览 | 在 375 / 768 / 1024 / 1280 视口打开代表页面 | 无横向滚动、无内容裁切、无单列多列错位 | 6 视图页内量测：`scrollWidth` 均等于视口宽，`overflow=false` | PASS |
| BP-05 | P1 | 同上 | 检查零散值是否归位 | 380/420/620/640/720/760/900/980/1080 等全部归位 | `.css` 实测仅 479(7)/767(21)/1023(10)/1279(2)/768(1)/1280(1) | PASS |
| BP-06 | P1 | — | 检查每档是否至少被一个规则使用 | 死档报红 | `layout_breakpoint_guard.test.ts` 通过（4 档均有使用者） | PASS |

### IC 图标体系

| ID | 优先级 | 前置 | 步骤 | 预期结果 | 证据（实测） | 结论 |
|---|---|---|---|---|---|---|
| IC-01 | P0 | — | 扫描 `size={数字}` 字面 | 字面数字 0 处 | `grep -E "size=\{[0-9]+\}"` 命中 0 | PASS |
| IC-02 | P0 | — | 读 `Icon` 默认值 | 属档位（md=16） | `components/ui/icon.tsx` 默认 `ICON_SIZE.md` | PASS |
| IC-03 | P0 | — | 读描边声明点 | 仅组件内一处 `ICON_STROKE`，与令牌一致 | `icon_size_guard.test.ts` 通过 | PASS |
| IC-04 | P1 | 前端可预览 | 截图侧栏、列表、对话框、认证页 | 同层级图标视觉大小一致、与文字基线居中 | `layout_breakpoints/` + `token_scale/` 截图 | PASS（人工观感见待决项） |
| IC-05 | P1 | — | 检查 `Icon.size` 类型 | 档位联合类型，任意数字编译报错 | `tsc --noEmit` 0 error | PASS |
| IC-06 | P1 | — | 统计档位使用分布 | 每档至少一处使用 | md 111 / sm 49 / xl 22 / lg 7 / xs 6 / xxl 1 | PASS |

### SP 间距体系

| ID | 优先级 | 前置 | 步骤 | 预期结果 | 证据（实测） | 结论 |
|---|---|---|---|---|---|---|
| SP-01 | P0 | — | 比对 `spacing` 与外部 4pt 刻度 | 逐值相等、无重复、≤20 档 | `spacing_mode_guard.test.ts`（硬编码 16 档比对）通过 | PASS |
| SP-02 | P0 | — | 扫描 CSS 的 `padding/margin/gap` 字面 px | 0 处 | 实测 0 处（含流体边界） | PASS |
| SP-03 | P0 | — | 扫描 `clamp()/min()/max()` 内联于间距属性 | 0 处（须走 `--as-fluid-*`） | 仅 1 处 `max(var(--as-space-8), env(safe-area-inset-bottom))`，属安全区适配，规则内允许 | PASS |
| SP-04 | P0 | — | 检查所有 `var(--as-space-*)` 是否已定义 | 未定义即失败 | 守卫通过；`generate_tokens.mjs --check` 一致 | PASS |
| SP-05 | P1 | — | 检查每个间距档是否被使用 | 死档失败 | 守卫通过 | PASS |
| SP-06 | P1 | 前端可预览 | 截图卡片内边距、表格行高、按钮内距 | 同层级内距一致、行高不跳变 | `token_scale/models_*` 截图，像素差 0.12% | PASS |

### RD 圆角体系

| ID | 优先级 | 前置 | 步骤 | 预期结果 | 证据（实测） | 结论 |
|---|---|---|---|---|---|---|
| RD-01 | P0 | — | 扫描 `border-radius` 字面 px | 0 处 | 实测 0 处 | PASS |
| RD-02 | P0 | — | 检查圆角取值集合 | ⊆ 7 档 + `0`/`50%`/`inherit` | 守卫通过 | PASS |
| RD-03 | P1 | — | 检查是否把 spacing 令牌当圆角 | 0 处 | 柱状图两处已改 `0`；`knowledge.module.css` 遗留 fallback 已删 | PASS |
| RD-04 | P1 | 前端可预览 | 截图输入框、卡片、对话框、胶囊按钮 | 控件比卡片平、卡片比对话框平 | `token_scale/` 8 张截图 | PASS |

### VI 视觉与回归

| ID | 优先级 | 前置 | 步骤 | 预期结果 | 证据（实测） | 结论 |
|---|---|---|---|---|---|---|
| VI-01 | P0 | 已构建 + 预览在跑 | 重采 8 张 `token_scale` 并与改前基线逐像素比对 | 差异可解释且已登记 | models 0.12%、register 0.80%、login 1.08%、pending_deletion 3.93–3.97%、login_mobile_dark 12.47% | PASS（含披露） |
| VI-02 | P0 | — | 采 6 视图断点矩阵并量测横向溢出 | 全部 `overflow=false` | `layout_breakpoints/capture_results.json` | PASS |
| VI-03 | P0 | — | 视觉基线清单登记与签署 | 每张图有指纹、视口、主题、签署 | 清单 55 条，全部 `automated` 签署，元信息非 unknown | PASS |
| VI-04 | P1 | — | 首屏体积门禁 | js ≤500 KB、css ≤120 KB | js 355.0 KB、css 47.1 KB | PASS |
| VI-05 | P0 | — | 定向测试与静态检查 | 全绿 | 20 文件 252 例；tsc 0 error；oxlint 0 warning；format 通过 | PASS |

## 三、未通过 / 待决项（不掩盖）

| 项 | 事实 | 处置 |
|---|---|---|
| VI-01 login_mobile_dark | 差异 12.47%，源于 380 断点收敛到 479 后 390 视口进入窄屏压缩分支 | 结构完整、无溢出、触控目标更大；**观感需用户确认** |
| 人类签署 | 55 条基线均为机器签署 | 发布验收前必须人工签署 |
| 相邻体系 | `inset/top/right/bottom/left` 字面 166 处 | 下一批「定位体系」处理 |

## 四、未覆盖项（本批不做，登记备查）

- 超高分段断点（≥1440）与超宽屏布局。
- 国际化与 RTL 镜像下的刻度表现。
- 浏览器缩放 200% 与 WCAG 1.4.10 Reflow 的逐页验证（仅验证了 375px 窄视口无横向滚动）。
