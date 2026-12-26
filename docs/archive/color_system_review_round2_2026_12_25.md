# 颜色体系复查（第二轮，外部通用规范口径）

复查对象：`apps/web` 全站颜色 —— 色阶层、语义层、字体色、状态四态。
判据：WCAG 2.1（1.4.3 文字 4.5:1 / 1.4.11 非文本 3:1 / 1.4.1 不以颜色为唯一载体）+ 主流设计系统三层令牌惯例。
说明：本清单不采用本项目自定规范作为判据；本项目的规范文档只用来记录结论。

## 1. 结论

| 项 | 复查前 | 复查后 | 判定 |
|---|---|---|---|
| 色阶层 | 无原始色阶，语义层直接写 hex，浅/深各 45 个独立值 | 7 族 × 12 档严格单调色阶，语义层 52 键全部 `@族.档` 引用 | 达标 |
| 状态档位 | 只有 text/soft/solid，边框靠 `color-mix` 从纯色派生 | 补齐 text/solid/soft/border 四态，派生改从 `*-solid` 取源 | 达标 |
| 字体色 | 存在状态纯色当文字（6 处）、`#fff` 裸写（4 处）、用表面色当文字（1 处） | 全部走文字语义令牌，`color:` 已由守卫限定白名单 | 达标 |
| 私有调色板 | `auth.css` / `legal_page` / `pending_deletion_page` 各自持有整套 hex | 三处改为纯映射，`:root[data-theme]` 覆盖块删除 | 达标 |
| fallback 漂移 | 6 处 `var(--as-color-x, #hex)`，其中 3 处 fallback 与令牌真值不同色 | 全部删除 fallback | 达标 |
| 字面色残留 | 遮罩、上投阴影、开关圆点阴影为字面 rgba | 收敛到 `overlay_scrim` / 新增 `--as-shadow-sheet` / `--as-shadow-sm` | 达标 |
| 深色危险文字 | 错误提示在深底实测 3.78:1（低于 4.5） | 改走 `danger-text`（`#ff7a7a`），实测 7.23:1 | 达标 |

全站 CSS 现在没有一处颜色字面值（`grep` 在 `apps/web/src` 全量扫描，`tokens.css` 除外，0 命中）。

## 2. 逐项问题与处置

### 2.1 色阶：语义层与原始值之间没有中间层

复查前 `color.light` 与 `color.dark` 各 45 键，值全是 hex/rgba。后果：改品牌色要逐键找；浅色与深色各存一套数字，长期必然漂移（此前已出现"浅色 accent 与深色 accent 不同族"）。

处置：新增 `palette`（blue/green/amber/red/purple/neutral/slate × 12 档），语义层改为引用。生成器 `scripts/generate_tokens.mjs` 增加 `@族.档`（含 `@alpha`）解析，悬空引用在**构建期报错**，而不是静默画错色。

代价与披露：合并近值档位时按"保留浅色值"优先，导致 6 处解析值有 ≤1.4 L 的微变（肉眼不可辨）：深色 `surface_sidebar #18191d→#1b1c21`、深色 `accent_solid #2f55c8→#2156d0`、浅色 `border_subtle #eef0f3→#f2f3f5`、浅色 `border #e5e7eb→#e5e6eb`、`tone_green_soft #e7f8ef→#e8f8ef`、alpha 书写 `0.10→0.1`。
其中深色 `surface_sidebar` 与 `surface_card` 合并为同值，属可接受权衡：深色下侧栏与卡片靠描边与间距区分，且分级仍保持 `surface #141518 < sidebar/card #1b1c21 < raised #1e2025 < hover #24262c < pressed #2b2e35`。

另修复一处真实的色阶缺陷：`blue.800 #2848ae` 到 `blue.900 #1b48b4` 亮度**回升**，而 `accent_hover`/`accent_solid_hover` 正好引用 900 —— hover 比常态更亮，违反"越深越强调"的直觉。已重排 800/900/950/1000 为连续递减。

### 2.2 状态色被当文字色（6 处）

`chat_page.module.css` 的附件错误副标题、错误行、命令错误块、菜单项错误态，与 `sidebar_conversations.module.css` 的错误行、危险菜单项，都用 `--as-color-danger`（`#ff4444`）作 `color:`。白底 3.41:1、`#f7f8fa` 底 3.21:1，低于 WCAG 1.4.3 的 4.5:1。

处置：改 `--as-color-danger-text`（浅 `#c81e1e` 5.74:1 / 深 `#ff7a7a` 7.23:1）。

### 2.3 反白色绕过令牌（4 处）

`agent_trial_panel.module.css`（3 处）与 `resources.module.css`（1 处）写 `color: #fff`。
处置：改 `--as-color-text-on-accent`。同时新增 `--as-color-text-inverse`，把 toast 用 `--as-color-surface` 当文字色的写法改正确 —— 表面色是"背景语义位"，拿来当文字色在换主题时必然错位。

### 2.4 fallback 与真值漂移（6 处）

`audit_page`(215/216/225)、`settings_page`(492/507)、`agents.module.css`(98/99) 形如 `var(--as-color-success, #16a34a)`，而 `success` 真值是 `#34d399`；`warning` fallback `#d97706` 对真值 `#f59e0b`；`warning-soft` fallback `#fff7e6` 对真值 `#fffaeb`。
风险：令牌名笔误时页面照常渲染成"另一个颜色"，测试与肉眼都发现不了。
处置：删除全部 fallback。令牌不存在就该直接失效，被 `design_token_guard` 拦下。

### 2.5 三套私有调色板

`styles/auth.css`（28 个变量）、`pages/legal_page.module.css`（7 个）、`pages/pending_deletion_page.module.css`（25 个）各自定义 hex，并在 `:root[data-theme='dark']` 里再写一份深色映射。这等于在令牌层之外又维护了三套调色板，且 `auth.css` 里还存在"先写字面值、随后被同名变量覆盖"的死声明。

处置：三处改为纯映射（值必须是 `var(--as-*)`），删除深色覆盖块与死声明。守卫新增两条：每条页面级变量必须走 `var(--as-`；不得再有 `:root[data-theme='dark']` 覆盖块。

视觉影响（必须披露）：认证页主色由旧品牌蓝 `#3f5be8`/`#4562f2` 归位到现行品牌色 `#2156d0`；`legal` 链接同理。这与"认证页对齐参考产品的版式与控件几何"不冲突 —— 对齐的是布局与控件形态，颜色沿用本产品令牌（此前已确立的取舍）。

### 2.6 状态边框与指示条

`knowledge.module.css` 的 `border-color: var(--as-color-success)`（`#34d399`，白底 1.92:1）、`chat_page`/`knowledge` 的 warning 边框（`#f59e0b`，2.15:1）都以纯色档承担非文本指示，低于 WCAG 1.4.11 的 3:1。
处置：这类"有意义的指示"统一走 `*-solid`；6 处 `color-mix` 的取源从纯色改为 `*-solid`；新增 `accent_border`/`danger_border`/`warning_border`/`success_border` 四枚，供描边与焦点环显式引用。

### 2.7 焦点环

`--as-focus-ring` 内含字面 `#ffffff`/`#3370ff`（深色 `#141518`/`#4a82ff`），且 `--as-focus-color` 直接写 hex。
处置：环改为 `0 0 0 2px var(--as-color-surface), 0 0 0 4px var(--as-focus-color)`，颜色改为 `@blue.700`/`@blue.500` 引用。深色焦点色对 `#141518` 4.2:1，满足非文本 3:1。

## 3. 实测证据

采集：`node scripts/token_scale_capture.mjs`（跑在 `vite preview` 真实构建产物上，`deviceScaleFactor: 2`，每视图先做主题自检）。
对比度由页面内 `getComputedStyle` 沿祖先链合成背景后计算。

| 视图 | 元素 | 前景 | 背景 | 实测 | 门槛 |
|---|---|---|---|---|---|
| `login_mobile_dark` | 标题 | `#f4f5f8` | `#141518` | 16.75 | 4.5 |
| `login_mobile_dark` | 主按钮文字 | `#ffffff` | `#2156d0` | 6.35 | 4.5 |
| `login_error_desktop_light` | 错误提示 | `#c81e1e` | `#ffffff` | 5.74 | 4.5 |
| `login_error_desktop_dark` | 错误提示 | `#ff7a7a` | `#141518` | 7.23 | 4.5 |
| `register_desktop_dark` | 主按钮文字 | `#ffffff` | `#2156d0` | 6.35 | 4.5 |
| `models_desktop_light` | 表头 | `#545f6e` | `#f7f8fa` | 6.10 | 4.5 |
| `models_desktop_light` | 单元格 | `#48525f` | `#ffffff` | 7.93 | 4.5 |
| `models_desktop_dark` | 表头 | `#a7aeb9` | `#1e2025` | 7.29 | 4.5 |
| `models_desktop_dark` | 单元格 | `#c9cdd4` | `#141518` | 11.45 | 4.5 |
| `pending_deletion_desktop_light` | 正文 | `#48525f` | `#ffffff` | 7.93 | 4.5 |
| `pending_deletion_desktop_dark` | 正文 | `#c9cdd4` | `#141518` | 11.45 | 4.5 |

截图 8 张：`docs/visual_baselines/token_scale/`（登录错误态浅/深、注册深色、移动端深色、模型页浅/深、注销页浅/深）。

## 4. 守卫与回归

`apps/web/src/lib/palette_scale_guard.test.ts`（10 例）：
每族 12 档齐全、亮度严格单向、语义层无字面且引用可解析、两主题键集同构、状态四态齐全、全站无颜色字面、`color:` 仅文字语义令牌；
4 条判别力探针（缺档、方向反转、语义字面+悬空引用、私有调色板+表面色当文字）都会报红。

连带修正两处"测试把旧实现当期望值"的问题：
- `contrast_guard` 原先按 `:root[data-theme='dark']` 块解析页面变量，私有调色板移除后深色解析为空。改为"浅色块 + 令牌层"合并解析，遵循实际渲染链路。
- `design_token_guard` 原先把改造前的 28 个 hex 逐值钉死为期望，等价于要求页面继续保留旧私有调色板。改为断言"每条页面级变量都映射到 `var(--as-`、且没有主题覆盖块"。

## 5. 本轮未做（明确边界）

- 未合并 `main`、未部署、未改生产配置。
- `docs/visual_baselines/m3_09/` 18 张图因采集脚本依赖真实后端（本机无 PostgreSQL/Redis）无法重采，已登记作废，不再作为金标准。
- 色阶合并导致的 ≤1.4 L 微变未做逐页像素级 diff 复核，只做了主题自检 + 对比度实测 + 明文披露。
