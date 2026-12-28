# 颜色体系规范

适用范围：`apps/web` 全部界面（含 `styles/auth.css`、`pages/*.module.css` 等页面级样式）。
判据来源：外部通用体系 —— WCAG 2.1（1.4.1 颜色不作为唯一信息载体、1.4.3 文字对比、1.4.11 非文本对比）
与主流设计系统分层惯例（Radix `scale → alias`、Material `palette → role`、Ant Design `colorPalette → colorText/colorBg/colorBorder`）。
本文只描述**为什么这么定**，具体数值以 `docs/design_tokens.json` 与生成物 `apps/web/src/styles/tokens.css` 为唯一事实来源。

## 1. 三层结构

```
docs/design_tokens.json            ← 唯一事实来源
  palette  原始色阶  7 族 × 12 档（50/100/200/300/400/500/600/700/800/900/950/1000）
  color    语义别名  52 键 × 2 主题（light/dark），值必须是 @族.档 或 @族.档@alpha
  ↓ scripts/generate_tokens.mjs
apps/web/src/styles/tokens.css     ← 生成物，禁止手改
  --as-palette-{hue}-{step}        原始色阶（组件不直接用）
  --as-color-{semantic}            语义令牌（组件只允许用这一层）
```

改品牌色 = 改 `palette` 一个档位；改语义 = 改 `color` 一行；两者都不需要碰组件样式。
语义层写字面色会被 `palette_scale_guard` 拦下，因此品牌换色不会漏掉某页。

## 2. 色阶规则

| 规则 | 依据 | 守卫断言 |
|---|---|---|
| 每族 12 档齐全 | 缺档会让"再深一点"无法表达，只能靠手调 hex | 缺档即失败 |
| 亮度严格单向（50 → 1000 递减） | 档位无序时，hover/pressed 会与 base 撞色或反向 | 反向、或与相邻档不可辨（ΔL < 0.0002）即失败 |
| 语义层只写 `@族.档` | 字面色让浅色/深色各存一套数字，长期必然漂移 | 出现字面即失败（`overlay_scrim` 为中性遮罩参数，按设计保留字面） |
| 两主题键集同构 | 一边多键 = 该状态在另一主题没有对应值 | 键集不等即失败 |
| 生成物与源一致 | 手改 `tokens.css` 会让源与产物分叉 | `node scripts/generate_tokens.mjs --check` |

族的用途：`blue` 品牌与交互、`green/amber/red` 状态、`purple` 辅助语义、`neutral` 表面与反相、`slate` 文字与边框。
`neutral.500/600` 是无语义引用的过渡档，只用于保证灰阶连续。

## 3. 字体颜色体系

组件里 `color:` 只允许引用下列**文字语义**令牌（其它一律视为用错语义位）：

| 令牌 | 用途 | 浅色 | 深色 |
|---|---|---|---|
| `--as-color-text-primary` | 标题、正文主信息 | `#1f2329` | `#f4f5f8` |
| `--as-color-text-secondary` | 说明、次要信息 | `#545f6e` | `#c9cdd4` |
| `--as-color-text-muted` | 辅助、计数、占位说明 | `#6b7280` | `#a7aeb9` |
| `--as-color-text-placeholder` | 输入框占位 | `#7c8494` | `#98a0ae` |
| `--as-color-text-disabled` | 禁用文字 | `#c9cdd4` | `#6b7280` |
| `--as-color-text-on-accent` | 品牌实底上的文字 | `#ffffff` | `#ffffff` |
| `--as-color-text-inverse` | 反相表面上的文字 | `#ffffff` | `#141518` |
| `--as-color-accent` / `-hover` | 链接、可点强调文字（非实底） | `#2156d0` | `#7da4ff` |
| `--as-color-{success\|warning\|danger}-text` | 状态文字 | 见下 | 见下 |

反例（本项目已修复的历史问题）：把 `--as-color-danger`（实色 `#ff4444`）直接当文字色，白底只有 3.41:1；
把 `--as-color-surface` 当深底上的文字色；把 `#fff` 直接写在 `color:` 上。

## 4. 状态四态（success / warning / danger）

| 档 | 用在哪 | 浅色 | 深色 | 门槛 |
|---|---|---|---|---|
| `*-text` | 文字、错误提示、链接式警示 | success `#067647` / warning `#b45309` / danger `#c81e1e` | `#34d399` / `#fbbf24` / `#ff7a7a` | 文字 ≥ 4.5:1 |
| `*-solid` | 实心按钮底、状态点、指示条 | `#067647` / `#b45309` / `#d92d20` | `#16ac71` / `#f59e0b` / `#d92d20` | 对相邻底 ≥ 3:1 |
| `*-soft` | 浅色提示底 | 低透明度色阶档 | 同 | 仅作底，不承载信息 |
| `*-border` | 描边、焦点环 | 同族色阶 + alpha | 同 | 边界 ≥ 3:1 |

`accent_border` 同理，覆盖品牌色的描边与焦点环。
派生底色只允许 `color-mix(in srgb, var(--as-color-*-solid) N%, transparent)` 这类"从语义档派生"的写法，
不允许再拿字面 hex 做 mix 的输入。

## 5. 禁止项（机器拦截）

1. 文件内自定义一套颜色变量当私有调色板（历史问题：`--auth-*`、`--legal-*`、`--pending-*` 曾各自持有 hex）。
   页面级变量现在只能是 `var(--as-*)` 的映射，且不得再写 `:root[data-theme='dark']` 覆盖块。
2. `var(--as-color-x, #hex)` 这种带字面色 fallback：令牌名笔误时会静默变成另一个颜色，页面照常渲染、无人发现。
3. `color:` 使用表面色、边框色或状态实色。
4. 生成物 `tokens.css` 手改。

## 6. 验证方式

| 层 | 手段 | 位置 |
|---|---|---|
| 色阶与语义层 | 单测断言（12 档、单调、无字面、同构、四态齐全、无私有调色板） | `apps/web/src/lib/palette_scale_guard.test.ts` |
| 文字对比 | 按令牌解析并合成半透明底后算比值 | `apps/web/src/lib/token_contrast_guard.test.ts`、`contrast_guard.test.ts` |
| 真实渲染 | 构建产物截图 + 页内 `getComputedStyle` 实测比值 | `scripts/token_scale_capture.mjs` → `/tmp/agentstudio_visual/token_scale/`（历史基线见 `docs/visual_baselines/archive/token_scale.tar.zst`） |

对比度必须在**渲染后**测量：令牌值、半透明叠加、祖先背景三者只有渲染后才成立，从样式表原始 RGB 推算会得到偏乐观的数。
