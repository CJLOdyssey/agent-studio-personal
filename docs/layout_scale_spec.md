# 布局刻度体系规范（断点 / 图标 / 间距 / 圆角）

- 版本：v1.0
- 日期：2026-12-26
- 令牌文件：`docs/design_tokens.json`（2.1.0）
- 生成物：`apps/web/src/styles/tokens.css`（`node scripts/generate_tokens.mjs`，`--check` 校验一致）
- 判据：外部企业通用规范（Material Design 3、Tailwind CSS、Atlassian Design System、Bootstrap 5、WCAG 2.2、Apple HIG），不采用本项目自定口径

## 一、四套刻度的最终口径

| 体系 | 令牌位置 | 档位 | 外部依据 | 与外部规范的偏离 |
|---|---|---|---|---|
| 断点 | `layout.breakpoints` | sm 480 / md 768 / lg 1024 / xl 1280 | Bootstrap 5：576/768/992/1200/1400；Tailwind：640/768/1024/1280/1536；M3 窗口尺寸类：compact <600、medium 600–839、expanded 840–1199、large 1200–1599 | 最低档取 480 而非 576/640（国内手机竖屏 360–430 占主流，480 作为“大手机/小横屏”分界更贴合真实机型）；无 ≥1440 档（产品最大目标视口 1440，新增档无消费者，已删除原 2xl:1440） |
| 图标 | `icon.size` + `icon.stroke_width` | xs 12 / sm 14 / md 16 / lg 20 / xl 24；描边 1.8 | Material icons 常用 20/24dp；Lucide 默认 24、常用 16/20/24、默认 `stroke-width` 2 | 保留 12/14 两个小档（表格行内、徽标）；32 档曾为空状态图标保留，空态品牌位改由字标图形标承担后已无消费者，随「每档在用」守卫一并删除；描边取 1.8 而非 2 —— 12–14px 小图标在 1.8 下笔画不发糊，24px 以上不过粗，全站单值以保证同组图标视觉重量一致 |
| 间距 | `spacing` | hairline 1 / 2 / 4 / 6 / 8 / 12 / 16 / 20 / 24 / 28 / 32 / 36 / 40 / 48 / 56 / 64 | 4pt 基准网格（M3、Atlassian `space.100=4 / 200=8 / 300=12 / 400=16 / 500=24 / 600=32 / 800=48`）；Tailwind 0.25rem 步进 | 增加 1px 发丝线档（分隔线/描边）；增加 6px（Tailwind `1.5` 半格，用于紧凑标签内边距）；28/36/56 为 4pt 整数倍的长页留白档 |
| 圆角 | `radius` | xs 4 / sm 8 / md 10 / lg 12 / xl 16 / 2xl 20 / full 9999 | M3 shape scale：0 / 4 / 8 / 12 / 16 / 28 / full | 用 10 替代 M3 的 none 与 small 之间的过渡（输入框既有观感），用 20 替代 28（卡片与对话框尺寸下的视觉等价且更克制）；full 用 9999 实现胶囊 |

### 流体边界（不属于间距档，但同属刻度治理）

视口函数（`clamp()`）不是间距步进，不允许内联写在组件里，统一登记在 `layout.fluid`：

| 令牌 | 值 | 用途 |
|---|---|---|
| `--as-fluid-auth-hero-top` | `clamp(68px, 22vh, 210px)` | 认证页桌面端品牌区上留白 |
| `--as-fluid-auth-form-top` | `clamp(44px, 8vh, 96px)` | 认证页宽表单上留白 |

安全区兜底 `max(var(--as-space-8), env(safe-area-inset-bottom))` 属环境适配，允许保留在组件内。

### 热区外扩（定位体系的一部分）

按钮视觉尺寸不足触控目标时，用伪元素外扩，值集中管理而不是每个关闭按钮各写一个负数：

| 令牌 | 值 | 用途 |
|---|---|---|
| `--as-tap-expand-sm` | 6px | 28–32px 视觉尺寸的图标按钮补到 ≥36px（精细指针） |
| `--as-tap-expand-md` | 10px | 粗指针场景补到 ≥44px |

书写方式固定为 `inset: calc(-1 * var(--as-tap-expand-sm));`。

## 二、断点书写规则

1. **只用令牌档位**：`@media` 里的宽度值必须来自 `layout.breakpoints`，或「档位 − 1」（如 `max-width: 767px`）。
2. **`min-width` 与 `max-width` 不得同值**：`max-width: 768px` 与 `min-width: 768px` 会在 768px 处同时命中，必须写成 767 / 768。
3. **移动优先**：基础样式按最小屏写，向上用 `min-width` 增强；确需覆盖时用 `max-width` 档位 − 1。
4. **零散值一律归位**：380/420/479 → 479；620/640/720/760/767 → 767；900/980/1023 → 1023；1080 → 1279。
5. **新增档位须先进令牌**，再改 CSS，否则守卫报红。

## 三、图标书写规则

1. 组件 API 只接受档位：`<Icon size={ICON_SIZE.md} />`，类型为 `IconSize` 联合类型，写任意数字编译即报错。
2. 描边只允许在 `components/ui/icon.tsx` 声明一次（`ICON_STROKE`）。
3. 同组图标（工具条、列表行、按钮内）必须同档；不同档必须由语义决定（行内小图标 vs 主操作图标）。
4. `ICON_SIZE` 与令牌逐值比对，任一侧改动即报红。

## 四、定位与位移书写规则

1. `top/right/bottom/left/inset/inset-*` 不得书写字面像素，只取 `var(--as-space-*)`、`var(--as-tap-expand-*)`、`0`、`auto`、百分比或包含令牌的 `calc()`。
2. 负偏移写成 `calc(-1 * var(--as-*))`；1px 压盖用 `--as-space-hairline`，不写 `--as-space-1`（1px 档的令牌名是 `hairline`，写错会让整条声明失效）。
3. `transform` 的位移取间距刻度：`translateY(var(--as-space-8))`、`translateX(var(--as-space-16))`；`scale` / `rotate` 不属刻度范围。
4. 浮层与触发元素的间距取 4/6/8/12/16 档，同一层级的浮层必须同值。

## 四之二、浮层层级与定位

1. 浮层统一经 `apps/web/src/components/ui/floating_panel.tsx` 渲染：`createPortal` 到 `document.body`，坐标取视口坐标，样式为 `position: fixed`。
2. 定位数学在 `apps/web/src/lib/floating_layout.ts`（纯函数）：首选侧 → 空间不足时翻到更宽裕的一侧 → 双轴夹取到视口 `edge`（8px）内 → 过高则 `maxHeight` + `overflowY: auto`。与 Ant Design `autoAdjustOverflow`、Arco `autoFitPosition`、Floating UI `flip`/`shift`/`size` 同序。
3. 层级取 `layout.z_index.popover`（950）：高于 `modal`（900）、低于 `toast`（1000），模态内浮层不会被盖住。
4. 首帧隐藏测量：面板在首次测量完成前以 `visibility: hidden` 渲染，避免作为普通块级子元素被撑到容器宽而测错宽度。
5. 定位跟随：打开后以 rAF 连续测量直到连续 3 帧几何一致（最多 90 帧），并为触发器与面板挂 `ResizeObserver`，覆盖对话框 transform 入场与异步内容撑高。
6. 间距：浮层与触发器的 gap 取 4/6/8 档，同一层级同值；面板内外边距只允许 `var(--as-space-*)`。

## 五、间距与圆角书写规则

1. 组件 CSS 的 `padding` / `margin` / `gap` 只允许 `var(--as-space-*)`；字面 px 一律报红（当前存量 0）。
2. `border-radius` 只允许 `var(--as-radius-*)`、`0`、`50%`、`inherit`；字面 px 报红（当前存量 0）。
3. 禁止把 spacing 令牌当圆角用（`border-radius: var(--as-space-*)`），历史两处已改为 `0` 或 `var(--as-radius-*)`。
4. 令牌引用必须已定义；每个间距档必须至少被使用一次（防止死档）。

## 六、守卫

| 守卫 | 文件 | 覆盖 |
|---|---|---|
| 断点 | `apps/web/src/lib/layout_breakpoint_guard.test.ts` | 档位来源、−1 规则、每档在用、唯一值数上限、档数区间 |
| 图标 | `apps/web/src/lib/icon_size_guard.test.ts` | 档位一致、禁字面数字、描边单点声明、每档在用 |
| 间距与圆角 | `apps/web/src/lib/spacing_mode_guard.test.ts` | 外部刻度硬编码比对、字面 px 零容忍、流体边界必须令牌化、radius 档位与用途 |
| 定位与位移 | `apps/web/src/lib/positioning_guard.test.ts` | 偏移/位移禁字面 px、负偏移须走刻度、引用必须已定义、热区档位 1–3 且全部在用 |
| 热区尺寸 | `apps/web/src/lib/hit_target_guard.test.ts` | 令牌感知地解析 `inset`，精细 ≥36px、粗指针 ≥44px |
| 浮层结构 | `apps/web/src/lib/floating_overlay_guard.test.ts` | `role=menu/listbox` 只经 `FloatingPanel`、`aria-haspopup="menu"` 所在文件必须用组件、popover 层禁绝对定位、`modal < popover < toast` |
| 浮层几何 | `apps/web/src/lib/floating_layout.test.ts` | 翻转、双轴夹取、高度上限、锚宽对齐 9 例 |

## 七、验收口径

- 静态：`tsc --noEmit` 0 error；`oxlint` 0 warning；`prettier --check` 通过；`generate_tokens.mjs --check` 一致。
- 行为：`vitest run apps/web/src/lib` 全绿（23 文件 273 例）。
- 视觉：4 档断点各取代表页面，页内量测 `documentElement.scrollWidth ≤ innerWidth` 且无元素右缘越界；认证页桌面/移动、浅色/深色与既有基线逐像素比对并登记差异。

## 八、改判条件

- 出现主流机型（≥5% 流量）在 480–767 区间出现布局挤压 → 重新评估最低两档间距（480/768 是否需要拆分）。
- 图标小档在真实高分屏出现笔画不可辨 → 复核 1.8 描边或取消 12 档。
- 引入 ≥1440 超宽布局需求 → 恢复 xl 以上档位并同步守卫上限。
- 出现菜单需要在同一浮层内二级展开（子菜单）→ 重新评估「单层」约定与 roving tabindex 实现。
- 浮层改为受控于第三方库（如 Floating UI）→ 保留本节几何口径，替换实现但守卫断言不变。
