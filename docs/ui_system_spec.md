# T06 · UI 体系规范（六层目标体系与分期）

> 文档版本：v1.0.0　|　日期：2026-12-27　|　状态：现行规范，替代 D15 旧版样式说明
> 机器可读令牌：`design_tokens.json`（当前 3.0.0，DTCG 交换格式）。本文件规定 UI 体系的**分层结构、技术选型、约束与验收**，令牌取值与语义映射见 T01 与令牌文件本身。
> 与既有文档的关系：T01 颜色体系、T02 布局刻度、T03 长列表、T04 国际化、T05 体积预算各管一层细节；本文件管"这六层用什么技术做、按什么顺序换代、怎么判合规"。

## 1. 定位与判据

本项目 UI 体系的目标是**对齐 2025–2026 主流前沿的可用子集**：能用、跨浏览器稳、可自动校验。判据按三条排序：

1. **约束可执行**：每条规则都能被构建期或测试期自动判定，不靠人工记忆。
2. **单一来源**：同一件事只有一个表达位置（一处令牌、一处间距机制、一处层级控制）。
3. **可回退**：换代分期进行，每一期都能单独回退，不以"大重构"为理由一次性推翻界面。

明确不进主线的实验性能力：`@scope`、CSS `if()`、`anchor-position`、`color-contrast()`。它们在部分浏览器尚未稳定，写进规范只会制造"规范要求但跑不起来"的假合规。

## 2. 六层结构

| 层 | 职责 | 现行实现 | 目标实现 |
|---|---|---|---|
| L1 令牌 | 颜色、字号、间距、圆角、阴影、动效、层级的唯一来源 | `design_tokens.json` DTCG 交换格式（`$value`/`$type`/`$description`）+ `scripts/generate_tokens.mjs` 生成三产物（`tokens.css` / `tokens.gen.ts` / `design_tokens_table.md`）；颜色令牌已双声明——先 sRGB、紧跟同色 `oklch()`（P2 已落地） | 同左；sRGB 回退给老浏览器，`oklch()` 给调色与判据 |
| L2 层叠 | 样式优先级的唯一控制手段 | 选择器权重 + 少量补丁规则 | `@layer tokens, base, layout, components, utilities`；全站禁 `!important` |
| L3 响应式 | 组件与页面的自适应 | 768 / 1024 两个媒体查询断点 | 组件级容器查询（`container-type: inline-size`）为主，`clamp()` 流体字号与间距；媒体查询只保留页面级 3 档 |
| L4 状态表达 | 主题、交互态、浮层语义 | 双套主题变量、JS 状态类、自写浮层定位 | `light-dark()` 收掉双套变量、`:has()` 替代部分状态类、原生 `dialog`/`popover` 语义；浮层定位仍用既有 `FloatingPanel` |
| L5 校验 | 规则的可执行化 | 正则/文本扫描守卫（8 套）+ 人工逐张核图 | 构建期 PostCSS AST 插件 + `Playwright toHaveScreenshot` 像素基线（阈值 + diff 产出） |
| L6 对比度 | 可读性与合规 | 双轨已落地（P2）：`scripts/contrast_track_report.mjs` 按 `tokens.css` 实际值逐对算 WCAG 2.2 与 APCA，产出 `docs/contrast_report.md`；`contrast_track_guard` 守红线与登记表，`token_contrast_guard` 独立实现交叉验证 | 同左；冲突登记在 `docs/contrast_registered_exceptions.json`，axe 审计保留 |

### 2.1 三层令牌结构

| 层 | 命名 | 允许引用方 | 例 |
|---|---|---|---|
| primitive | 原始刻度（色阶、字号刻度、间距刻度） | 只允许 semantic 层引用 | `neutral.100`、`space.16` |
| semantic | 用途命名（文字、表面、描边、图标、强调） | 组件与业务样式引用 | `text-secondary`、`surface-card`、`icon-on-accent` |
| component | 组件私有变量（仅在该组件作用域声明） | 只在该组件文件内使用 | `--local-row-height` |

规则：业务样式**只许引用 semantic**；组件私有变量必须以 `--local-` 前缀且在组件文件内声明；primitive 出现在业务样式中视为违规。

DTCG 写法约定（令牌文件内）：原始色叶 `$type: "color"`、值为 hex；语义色叶值写 `{palette.<hue>.<step>}`，半透明由 `$extensions.agentstudio.alpha` 承载；尺寸类叶为 `{ value, unit }`；动效时长为 `{ value, unit: "ms" }`；缓动为 `cubicBezier` 四元数组。守卫不直接读 DTCG 结构，统一经由 `apps/web/src/lib/token_source.ts` 派生扁平视图，避免出现第二份取值。

## 3. 现行硬约束（已生效，守卫在跑）

| 编号 | 约束 | 判据 | 执行方 |
|---|---|---|---|
| U-01 | 颜色只走语义令牌 | `apps/web/src` 除令牌文件外 0 处十六进制色值 | `palette_scale_guard`、`design_token_guard` |
| U-02 | 文字与表面对比度达标 | 正文 4.5:1、大字 3:1、非文本 3:1 | `contrast_guard`、`token_contrast_guard` |
| U-03 | 间距、圆角、字号只走刻度 | 禁止字面 px（0 与 100% 除外） | `spacing_mode_guard` |
| U-04 | 偏移与位移只走刻度 | 负偏移必须 `calc(-1 * var(--as-*))` | `positioning_guard` |
| U-05 | 图标颜色与所在表面成对 | 图标控件只读 `icon-*`；实底规则必须自带 `color` | `icon_color_guard` |
| U-06 | 图标按钮六态齐备 | 静/悬停/按下/展开/选中/禁用 | `interaction_state_guard` |
| U-07 | 触控热区达标 | 指针精细 ≥36、粗指针 ≥44 | `hit_target_guard` |
| U-08 | 浮层统一入口 | `role=menu/listbox` 只经 `FloatingPanel`；层级 `modal < popover < toast` | `floating_overlay_guard`、`floating_layout` |
| U-09 | 静态分区不用灰 | 页面壳 / 侧栏 / 卡片主底只用 `surface`；整屏容器不得用灰面；灰只留文字层级、描边、禁用、悬停反馈、骨架、遮罩 | `neutral_surface_guard` |
| U-10 | 无常驻说明文案 | 输入卡片外不得出现静态说明行；同一阻断原因只说一次 | `copy_noise_guard` |
| U-11 | 容器间距单一来源 | 弹窗内「页签 + 面板」这类相邻两段的缝只由父容器 `gap` 给出，页签不再叠一份 `margin` | `overlay_spacing_guard` |
| U-12 | 结构性死白禁令 | 弹窗、面板、抽屉类根规则不得用 `min-height` 撑高（只允许 `0`/`auto`/`100%`） | `overlay_spacing_guard` |
| U-13 | 弹窗三段契约 | 页签 `margin: 0`、面板可滚且 `min-height: 0`、页脚不滚；面板高度随内容 | `overlay_spacing_guard` |
| U-14 | 层叠只由 `@layer` 决定 | 每个样式文件都被层包裹；层顺序声明唯一且先于样式表；全仓 `!important` 为 0 | `cascade_layer_guard` |
| U-15 | 组件自适应用容器查询 | 试点清单内的页面不得出现窗口宽度查询，清单外的页面不得出现 `@container`；档位只许取 `layout.container` 令牌；容器名必须是 `page` 且确实声明了 `container-type` | `container_query_guard` |
| U-16 | 像素基线可比对 | 屏注册表里每一屏每一档都有 golden 且 sha256 与清单一致；CI 只对「改动命中的屏」跑像素 diff，**两端是基线提交与当前提交在同一台 runner 上各采一版**（不拿 golden 当基准），超 0.1% / 容差 12 即红；本次提交改了 golden 则视为已走签署流程、跳过门禁；golden 字节变化必须先 `--accept` 说明理由 | `visual_pages_guard`、`check:visual-pages`、CI `visual-diff` |

## 4. 待落地约束（本文件新增，随分期实施）

暂无。U-01～U-16 已全部进入 §3 的现行硬约束（U-16 的落地记录见 5.5），后续新增约束仍先登记在本节、落地后移入 §3。

## 5. 分期与验收

| 期 | 内容 | 验收判据 |
|---|---|---|
| P0 | DTCG 结构迁移 + 生成链（CSS / TS / 文档）+ 组件只许引用令牌名 | `tokens:check` 一致；类型检查 0 error；**界面像素 0 变化** |
| P1 | `@layer` 分层 + 禁 `!important` | 层叠顺序断言；全站截图 0 变化 |
| P2 | `oklch` 色彩重算 + APCA 双轨判据 | 已落地（见 5.3）：逐令牌色差报告；AA 138/138 仍全过；最大 ΔE 1.0 ≤ 5 |
| P3 | 容器查询替换组件内媒体查询 | 已落地（见 5.4）：试点两屏按内容区宽度换档，其余页面保持窗口三档；48 张中 42 张逐字节相同、6 张逐条说明 |
| P4 | PostCSS 守卫插件 + 像素基线 | 像素基线已落地（见 5.5）：屏注册表 + 30 张 golden + CI 只对改动屏 diff（两端同机现采）；PostCSS 守卫由 `container_query_guard` / `visual_pages_guard` 的等价断言承接 |

分期纪律：P0、P1 是**形态零变化**的底层换代，可先行；P2、P3 会动视觉，必须逐屏比对后才签署。

### 5.1 P0 落地记录（2026-12-27）

| 判据 | 实测证据 |
|---|---|
| 生成链一致 | `node scripts/generate_tokens.mjs --check` 通过，三产物与令牌文件同源 |
| CSS 零差异 | 迁移前后 `apps/web/src/styles/tokens.css` SHA-256 同为 `a58cd53f…`，逐字节相同 |
| 界面像素零变化 | 知识库列表 / 知识库详情 / 对话空态三屏，1440×900、DPR1、`reducedMotion: reduce`、禁用动画，迁移前后 PNG 逐字节相同 |
| 守卫等价 | `vitest run src/lib` 29 文件 320 例全过；守卫改读 `token_source.ts` 派生视图，断言判据未放宽 |
| 类型与风格 | `tsc --noEmit` 0 error；`oxlint` 0 warning；生成产物通过 `prettier --check` |

新增产物说明：`tokens.gen.ts` 提供 `TOKEN_CSS_VARS` 与 `TokenCssVar` 类型，供 TS 侧引用令牌名而不手抄字面值；`design_tokens_table.md` 由生成器按分组自动出表，是令牌的人类可读索引，禁止手改。

### 5.2 间距缺陷收敛记录（2026-12-27）

知识库搜索配置弹窗曾同时存在两处可见缺陷：页签自带 `margin-bottom: 16` 叠加父容器 `gap: 12`，页签与面板之间实为 28px；`.configPanel { min-height: 280px }` 把面板撑得高于内容，尾部留下 28.5px 死白。三项约束（U-11～U-13）因此**提前于 P1 落地**——用户点名的可见缺陷优先于不可见的层叠换代。

| 项 | 改前 | 改后 |
|---|---|---|
| 页签与面板的缝 | 16（tabs margin）+ 12（form gap）= 28px | 16px，仅由 `.configForm` 的 `gap` 提供 |
| 面板高度 | `min-height: 280px`，尾部死白 28.5px | `min-height: 0`，高度随内容，尾部死白 0 |
| 面板可视高度 vs 内容高度 | 280 / 252 | 252 / 252 |

守卫口径：`overlay_spacing_guard` 两条通用判据（面板类最后一段选择器不得有非零 `min-height`；注册的页签缝必须由父 `gap` 唯一提供），外加知识库弹窗的注册表断言。之所以不做「所有页签禁 `margin`」的通用规则：选中页签用 `-1px` 负外边距压住页签条下边框、页面级页签条自行给出与正文的间距，这两类都是合法的单一来源，通用禁则会误伤。

### 5.3 P2 落地记录（2026-12-27）

| 判据 | 实测证据 |
|---|---|
| 颜色以 oklch 表达并保留 sRGB 回退 | `tokens.css` 每个颜色令牌两条声明（sRGB 在前、同色 `oklch()` 在后），`token_color_space_guard` 校验「成对 + 紧跟 + 通道差 ≤ 1/255 + alpha 一致」 |
| 调色板按感知明度重算 | `scripts/oklch_palette_recompute.mjs`：族内 L 严格单调、相邻档 ΔE 不低于本族中位档距的 60%；假档位 9 → 0，移动 16 档，最大 ΔE 1.00 |
| 色差容忍度 | 语义色传导后 23 条变化，最大 ΔE 1.0（预算 5）；三屏 1440 与一屏 390 截图逐张比对，最大通道差 3/255 |
| AA 仍全过 | `docs/contrast_report.md`：138 对（亮/暗各 69）全部过 WCAG 2.2 AA |
| APCA 判据落地 | 同报告逐对给 Lc；21 对「AA 过、APCA 未达设计线」登记为待评审例外，守卫禁止新增未登记冲突 |
| 求解幂等 | 重算脚本再跑一遍 `changed = 0`（守卫断言），杜绝「每次构建悄悄改一档色」 |

两条口径必须成对记住：**`oklch()` 不是第二个设计值**——它由生成器从同一颗 sRGB 色换算，手改任一条都会被守卫判红；**APCA 不能替代合规判定**——深色 `danger-text on surface` 的 WCAG 是 7.23:1 却只有 APCA −52.2，这类冲突以 WCAG 为准、登记待评审，不在 P2 里擅自改色。

### 5.4 P3 落地记录（2026-12-27）

P3 采用**试点清单**而不是全站换代：只有用户逐屏看过并认可的页面按内容区宽度换档，其余页面保持窗口三档、像素零变化。原因是全站换代的代价集中在 1024–1155 这一段——侧栏 `clamp(280px, 18vw, 320px)` 在 1024 处突然占去 280px，内容区宽度对窗口宽度**非单调**（视口 1023 → 内容 983，视口 1024 → 内容 696），于是 1024 窗口下内容区只有 696px，旧的 `max-width:1023` 规则会把 7 个页面切成窄版（卡片单列、宽表变竖排字段卡）。该断点处「三档截图完全一致」在数学上不可满足，只能逐屏拍板：知识库与用量统计接受换档，工作台、模型服务、智能体、消息中心、资源库、设置类页面保留原样。

| 判据 | 实测证据 |
|---|---|
| 容器按路由开关 | `app_shell.tsx` 的 `PAGE_CONTAINER_ROUTES = ['/knowledge', '/usage']`，只有这两条路由下 `.content` 才带 `data-container="page"` 并声明 `container-type: inline-size` / `container-name: page`——其余页面既不参与容器查询，也不承受「容器成为固定定位包含块」的副作用 |
| 试点两屏用容器查询 | `features/knowledge/knowledge.module.css` 5 条、`features/usage/usage_page.module.css` 2 条，共 **7 条** `@container page (...)`；试点外页面仍按窗口三档（全仓窗口宽度查询 35 条，逐个文件登记在白名单里） |
| 档位只取令牌 | `layout.container` = sm `440` / md `727` / lg `800`（令牌 3.2.0，生成 `--as-container-sm/md/lg`）；`max-width` 用档位值、`min-width` 用档位 +1，互补无缝隙 |
| 8 屏 × 6 档宽度逐张比对 | 48 张中 **42 张逐字节相同**（工作台 / 模型服务 / 智能体 / 消息中心 / 资源库 / 对话 各 6 档全部一致）；变化的 6 张全在试点两屏：`knowledge_1024` 2.44%、`knowledge_1100` 0.14%、`knowledge_768` 3.39%、`knowledge_390` 3.01%、`usage_1024` 18.56%、`usage_1100` 12.46% |
| 无横向溢出 | 48 张全程断言 `scrollWidth == innerWidth` 且无越界元素，全部通过 |
| 采集确定性 | 同一构建连采两次 48/48 逐字节相同；`git stash` 重建 HEAD 复采证明改前样本本身可复现 |
| 守卫两侧都管 | `container_query_guard` 10 例：清单内不得出现窗口查询、清单外不得出现 `@container`（否则双轨会变成随便写）、档位取自令牌、容器名与 `container-type` 成对出现、试点清单与 `PAGE_CONTAINER_ROUTES` 同源计数一致、防空转断言，外加 5 条负向探针各自报红 |
| 基线零重签 | 6 张断点图（`login_375`、`models_768`、`agents_768`、`models_1024`、`agents_1024`、`workspace_1280`）重采后**与 manifest 同哈希**，95 条基线一条未动 |

两条必须成对记住的口径：**容器查询换的不是「断点」，是判断依据**——`@media` 问视口多宽，`@container` 问组件自己拿到多宽，所以侧栏一出现，同一视口下内容区就换档；**容器会建立固定定位的包含块**——试点页面内任何 `position: fixed` 浮层都会被困在内容区，所以知识库批量栏改为 `createPortal` 到 `body`（待办抽屉原本就是 portal），后续页面进入试点时必须先确认自己有没有 fixed 浮层。

顺带修掉两处既有缺陷，都是「窄档规则按手机设计、套在桌面宽度上就露馅」：

1. 知识库工具行——`≤800` 档把搜索框写成 `width: 100%`，同行的排序按钮被挤成 min-content，固定 36px 高度里文字折成两行（768 视口在 P2 就已是这样，P3 把它扩大到 1024–1155）。改为搜索 `flex: 1 1 200px`、排序 `flex: 0 0 auto` 加 `white-space: nowrap`、`.listFilters` 允许换行：够宽时同一行放下，不够时按钮整颗换行而不被压扁。
2. 用量 KPI 行——`≤727` 档把三张指标卡摊成单列，容器 696 时桌面被拉成一列长页。改为 `repeat(auto-fit, minmax(200px, 1fr))`：696 仍是三卡一行，真正的手机宽度（366）才落回单列。

试点之外 9 个页面（工作台、模型服务、智能体、消息中心、资源库、设置、操作记录、法务、待删除）的窗口三档是**定论，不是待办**。依据是几何事实而不是偏好：

| 视口 | 侧栏 | 内容区 | 该屏今天的档位 |
|---|---|---|---|
| 1024 | 显示，占 280px | **696px** | 宽版（`max-width: 1023` 不命中，1024 > 1023） |
| 768 | 收成抽屉 | **728px** | 窄版（768 ≤ 767 不成立时取中档；内容比 1024 还宽） |

内容区宽度在 1024 处**非单调**：视口更宽的 1024 只有 696px，视口更窄的 768 反而有 728px。容器查询问的是内容宽度，因此任何单一阈值都只能让两者同档——要么 1024 被切成窄版（用户在 2026-12-27 明确否决），要么 768 被切成宽版（等于改窄屏设计）。两者都做不到「像素等价」，所以这 9 个文件永久保留窗口三档。

守卫把这条写死了：`container_query_guard` 的 `PAGE_TIER_FILES` 逐条要求理由含「非单调」与具体像素值（`696`/`728`），并禁止「暂不/暂时/待定」这类可撤销措辞——逻辑双轨如果允许含糊，两年后没人知道它还算不算数。

### 5.5 P4 落地记录（2026-12-27）

P4 只做「改动的屏」，不做整站重采：一次改动通常只碰一屏，而整站 30 张要 60 秒以上采集，跑久了就会被绕开。判定链是**变更文件 → 屏归属 → 只采这些屏 → 与 golden 逐像素比**，三个环节都有断言兜住，避免「跳过了但没人知道」。

| 判据 | 实测证据 |
|---|---|
| 屏注册表是唯一口径 | `docs/visual_baselines/pages/screens.json` 登记 10 屏（对话 / 工作台 / 智能体 / 知识库 / 资源库 / 模型服务 / 用量统计 / 消息中心 / 设置 / 操作记录）× 3 档（1440 / 1024 / 390）= 30 张 golden；守卫逐屏核 `route` 真实存在于 `app.tsx`、`features` 下每个模块都有归属屏、共享层前缀真实存在 |
| 采集确定，不连真库 | 页面全部 `/v1/**` 由桩应答；`clock.setFixedTime('2026-12-06T10:00')` 冻住「今天」，否则相对时间标签每天变；`reducedMotion: reduce` + `animations: disabled`；DPR 1 |
| 重复采集不误报 | 同机连采两次 30 张：字节不同的 8 张，逐像素最大差 0.003%、单通道 ≤3/255；全量比对（`--all`）30/30 `same`，`maxΔ ≤ 2` |
| 阈值是量出来的 | 容差 12/255、阈值 0.1%：噪声在 0.003% 量级，而 P3 里最小的真实视觉变化（知识库 1100 档）是 0.14%——落在两者之间 |
| 只采改动屏 | `features/knowledge/**` → 只比知识库 3 张；`styles/`、`components/`、`lib/`、`app.tsx` 等共享层 → 全屏；web 源码里出现未登记目录 → 全屏并在报告里点名；非 web 改动 → 直接跳过（0 张） |
| 负向探针真的会红 | 在知识库 `.page` 注入 18px 上内距后：`knowledge_1440` 2.18%、`knowledge_1024` 3.58%、`knowledge_390` 8.58%，其余 27 张 0.000%，退出码 1，差异图落 `tmp/visual_diff/diff/` 并把差异像素涂红 |
| golden 不能自己变绿 | `scripts/visual_pages_manifest.mjs` 记录每张 sha256；字节变化直接拒写，必须 `--accept "理由"` 才升到 human，否则守卫与 `check:visual-pages` 双红 |
| 门禁抓得住真实变化 | 同机自证：给知识库标题加 `letter-spacing: 0.02em` 后，`knowledge_1440` 0.204%／`knowledge_1024` 0.315%／`knowledge_390` 0.224%，其余 27 张 0.000%，退出码 1；撤销后 30/30 `maxΔ=0` |
| 静态检查不吃环境 | `check:visual-pages` 只校验「清单记了采集浏览器 + 30 条指纹/尺寸/已签署」，浏览器同源断言留在采集端——CI 的 quality-gate 不装浏览器，要求它判断同源就只能是红 |
| CI 有 10 分钟上限 | 新 job `visual-diff`：`timeout-minutes: 10`，先跑变更检测，命中才 `pnpm install`／装 Chromium／构 web／采当前提交／拨回基线提交再构再采／两端比对；无命中时整段跳过 |

两条口径：

**一、golden 只在采集它的那台机器上可比。** 2026-12-27 实测：golden 在云主机上采（中文落到文泉驿正黑），runner 装 `fonts-noto-cjk`，同一份代码整屏差 1%~5%（`maxΔ` 到 224）——比真实视觉回归（0.14%）大一个量级。装 CJK 字体、钉浏览器版本都压不住这类基建差，所以 CI 改成**两端同机现采**：基线提交一版、当前提交一版，在同一台 runner 上比。同机噪声 floor 是 0（30 张 `maxΔ=0`，字节级也一致），阈值 0.1% 全部留给真实变化。

**二、「显式重签」在这里指 golden 的字节变化要走 `--accept`。** 它和 95 条人工签署的分工不变：那份回答「这张图还代表产品吗」，这份回答「这张图还是上一张吗」。CI 里如果本次提交动了 `docs/visual_baselines/pages`，说明有人重采过并登记了理由，门禁直接跳过并打印一行说明——否则任何一次合法的视觉改动都会把 CI 永久染红。

## 6. 主题与对比度口径

- 合规底线是 WCAG 2.2 AA；APCA 只用于取色决策，不替代合规判定。两套结论冲突时以 WCAG 为准，并把差异记入 `docs/contrast_registered_exceptions.json`（P2 起有守卫强制登记）。
- 明暗两主题共用一套语义名，禁止为某一主题单独造名。
- 深色主题的层级靠明度阶梯与 1px 描边表达，不靠提高饱和度。

## 7. 变更纪律

1. 任何 UI 改动先按第 3、4 节逐条自检，缺一条不提交。
2. 令牌变更（新增/改值/删除）必须同时更新 `design_tokens.json` 与生成产物，并在账本记录变更理由。
3. 删除或重命名令牌前必须全库检索引用，禁止留悬空引用。
4. 界面验收以真实构建产物截图为准，不以手抄 DOM 或设计稿替代。
5. 视觉基线变化必须显式重签，禁止"截图变了但没人签字"。

## 8. 与其它文档的边界

| 文档 | 管什么 | 本文件不管什么 |
|---|---|---|
| T01 `color_system_spec.md` | 调色板色阶、语义层与文字层级的具体取值 | 色彩空间与对比度算法换代（在本文件第 2、6 节） |
| T02 `layout_scale_spec.md` | 断点、图标、间距、圆角的档位与用法 | 分层结构与校验方式 |
| D15 `design_tokens.json` | 令牌数据本体 | 令牌结构与生成链的规范（在本文件） |
| D16 `component_spec.md` | 组件行为、状态与可访问性 | 体系级技术选型 |
| D17 `layout_accessibility_spec.md` | 断点行为、键盘与读屏 | 容器查询的迁移节奏 |
