# D15 · 设计 Token 与样式规范

> 机器可读令牌：`design_tokens.json`（v1.0.0）。本文件规定如何生成与使用令牌；目标是把原型中“令牌 + 大量硬编码”的样式收敛为**单一来源**，保证亮暗主题与可访问性一致。

## 1. 令牌来源与结构

- 颜色基础值（`surface*`、`text*`、`border*`、`accent*`、`success/danger/warning`）直接来自原型 `:root` 与 `body.dark`；新增的是可访问性文本色（`*_text`）、柔和背景（`*_soft`）、按压态与反色表面。
- 原型已有且沿用：`--da-sidebar-width: clamp(17.5rem, 18vw, 20rem)`（即 280–320px）、`--da-input-radius: 16px`、字体栈、亮暗基础色。
- 生产收敛：圆角 8 档、间距 12 档、字号 9 档、断点 5 档、阴影 4 档；组件中**禁止**出现裸十六进制颜色、裸 `border-radius: Npx`（0 与 50% 除外）与自定义媒体查询值。

## 2. CSS 变量生成与命名

- 构建脚本从 `design_tokens.json` 生成 `tokens.css`：
  - 语义色输出为 `--as-color-<name>`（如 `--as-color-surface`、`--as-color-text-primary`、`--as-color-accent`），亮色在 `:root`，暗色在 `[data-theme="dark"]`；`system` 模式由脚本在 `<html>` 设置 `data-theme` 解析为实际值并监听 `prefers-color-scheme`。
  - 其余输出 `--as-font-*`、`--as-space-*`、`--as-radius-*`、`--as-shadow-*`、`--as-duration-*`、`--as-z-*`、`--as-breakpoint-*`。
- `design_tokens.json` 为唯一来源；禁止在业务 CSS 中重新定义同名变量或写覆盖值。主题切换只切 `data-theme`，不重建 DOM。

## 3. 语义用色规则

| 语义 | 亮色用法 | 暗色用法 | 禁止 |
|---|---|---|---|
| 页面/卡片 | 页面背景 `surface-sidebar`，主内容 `surface`，卡片 `surface-card` + `border-subtle` | 自动切暗色值 | 卡片用纯白固定值 |
| 主操作 | 背景 `accent`、悬停 `accent-hover`、按压 `accent-pressed`、文字 `text-on-accent` | 自动切暗色值 | 渐变主按钮、多种蓝色混用 |
| 次要操作 | 背景透明或 `surface` + `border`，悬停 `surface-hover`，文字 `text-primary` | 自动 | 次要按钮用主色实底 |
| 危险操作 | 文字/描边 `danger-text`，实底危险按钮 `danger` + 白字（仅破坏性确认）；柔和提示底 `danger-soft` | 自动 | 用 `danger` 作正文文字（对比度不足） |
| 成功/警告状态 | 文本用 `success-text`/`warning-text`，徽标底用 `*_soft` | 自动 | 仅用颜色表达状态（必须配图标或文字） |
| 工具风险与确认 | 只读工具用中性/`success` 徽标；有副作用工具与确认卡片用 `warning-text`/`warning-soft` 边框与徽标，主按钮“允许一次”用 `primary`，拒绝用 `secondary`；超时/失败/阻断用 `danger-text`/`danger-soft` | 自动 | 不新增独立色值；不得用颜色替代“只读/有副作用”文字；确认卡片不得用“始终允许”样式 |
| 禁用态 | 文字 `text-tertiary`，背景 `surface-hover`，`cursor: not-allowed`，保持可读（不透明度 ≥0.6） | 自动 | 仅 `opacity: 0.3` 导致不可读 |

- 对比度：正文文字与背景 ≥ 4.5:1；大号标题/图标 ≥ 3:1；主按钮白字对 `accent` ≥ 4.5:1（`#3370ff` vs 白为 4.46，组件若用于小号文字须改用 `accent-pressed` 或加粗；上线前用自动对比度测试核验）。
- 透明叠加使用 `color-mix(in srgb, var(--as-color-accent) 10%, transparent)` 或已定义 `accent_soft`，不写死 rgba。

## 4. 排版规范

- 字体：Geist 优先（若未随产品分发，回退系统字体栈；不依赖运行时外链字体以免受网络与隐私影响）。
- 字号对应：页面标题 24px/600（移动端 20px）；区块标题 16–18px/600；正文 14px/1.6（对话正文可用 14px，行高 1.7）；辅助文字 12–13px；元信息最小 11px（仅非关键辅助信息，且必须满足对比度）。
- 对话回答 Markdown 样式：标题 h1–h3 依次 20/18/16px；行内代码 `--as-font-mono` 12.5px + `surface-hover` 圆角 4px；代码块带语言标签、可横向滚动、复制按钮；表格外包裹横向滚动容器；引用块左侧 3px `accent` 边线。
- 数字/模型名/ID/密钥片段用等宽字体（`--as-font-mono`）；Token/费用数字启用 `font-variant-numeric: tabular-nums`。

## 5. 布局与尺寸

- 侧栏宽度用令牌 `--as-sidebar-width`；移动端（<1024px）侧栏转为抽屉（宽度 `min(88vw, 320px)`），遮罩 `rgba(0,0,0,0.4)`，`Esc` 关闭。
- 顶栏 56px；表单控件高度默认 36px（小号 28px，大号 40px）；触控目标最小 36×36px，移动端主要操作 ≥44×44px。
- 内容最大宽度 1280px 居中；弹窗宽度档位：`sm 400px / md 520px / lg 680px / xl 860px`，最大高度 `min(86vh, 100% - 32px)`，正文区滚动、底部操作固定；移动端 <480px 为贴底全宽抽屉式弹窗，圆角仅顶部 16px。
- 所有间距取 `spacing` 令牌；同一区块内统一 8/12/16/24 四档为主。

## 6. 阴影、层级与动效

- 阴影按令牌；亮暗主题用对应 `shadow_lg`/`dark_lg`，不在组件里写新阴影。
- `z-index` 只用令牌：下拉菜单 500、侧栏抽屉 300、弹窗遮罩 800、弹窗 900、Toast 1000；禁止 `z-index: 99999`。
- 动效时长 120/180/260ms，标准缓动；弹窗淡入 + 轻微上移 8px，抽屉滑入，Toast 进场淡入；尊重 `prefers-reduced-motion`（令牌规定）。
- 加载：按钮提交后禁用并显示内联 spinner（不改变按钮宽度导致布局抖动）；列表/表格使用骨架屏；长任务显示真实阶段或不确定进度条（禁止假百分比）。

## 7. 亮暗主题实现与验收

- 三种偏好：`light`（默认）、`dark`、`system`。`system` 时监听媒体查询变化实时切换；将用户偏好存 `user_settings.theme`。
- 首屏防闪烁：服务端注入/内联脚本在渲染前根据设置设置 `data-theme`（只读取用户偏好，不读正文）；`<meta name="color-scheme" content="light dark">`。
- 验收：在亮/暗两种主题下检查对比度、图标可见性、边框、hover/pressed/disabled/error 状态；截图回归纳入 D23。

## 8. 禁止项清单

- 业务组件直接写颜色值、阴影值、字体家族、断点值；
- 多个近似蓝色/灰色并存；同一语义在不同页面使用不同状态色；
- 用纯颜色表达成功/失败/状态；
- 覆盖 `design_tokens.json` 的局部副本或复制令牌文件到多个包；
- 保留原型中与令牌冲突的硬编码样式（迁移组件时逐项替换）。