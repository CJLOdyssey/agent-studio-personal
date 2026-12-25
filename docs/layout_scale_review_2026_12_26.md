# 布局刻度体系复查与修复报告（断点 / 图标 / 间距 / 圆角）

- 日期：2026-12-26
- 范围：`apps/web` 全部 CSS 与图标调用点、`docs/design_tokens.json`、令牌生成器
- 判据：外部企业通用规范（Material Design 3、Tailwind CSS、Atlassian Design System、Bootstrap 5、WCAG 2.2、Apple HIG），非本项目自定规范
- 分支：`develop`（未合入 `main`）

## 一、复查实测缺口（修复前）

| # | 体系 | 实测事实 | 企业常规 | 判定 |
|---|---|---|---|---|
| 1 | 断点 | `@media` 宽度出现 15 种不同值（380/420/479/480/620/640/720/760/767/768/900/980/1023/1024/1080/1279/1280） | 全站固定 4–6 档，成对写在 `min-width` 与 `max-width`（−1） | 不合规 |
| 2 | 断点 | `layout.breakpoints` 声明了 `2xl:1440`，零消费者 | 档位必须有使用者，否则是死配置 | 不合规 |
| 3 | 图标 | `<Icon size>` 出现 10 种值（12/13/14/15/16/17/18/19/22/24/26/32 混合） | 3–6 档，类型受约束 | 不合规 |
| 4 | 图标 | 描边 `1.8` 硬编码在组件内联属性 | 单一常量、单点声明 | 部分合规 |
| 5 | 间距 | 字面 px 出现在 `padding/margin/gap` 共 320 处 | 只取 4pt 刻度令牌 | 不合规 |
| 6 | 间距 | `spacing` 令牌以序号命名（`px/1..11`），语义不可读、缺 4pt 缺口 | 值与语义命名，覆盖实际用量 | 不合规 |
| 7 | 圆角 | 字面 `border-radius` 43 处，取值 2/3/4/5/6/7/8/9/10/12/14/16/20/999 混杂 | 4–7 档固定阶梯 | 不合规 |
| 8 | 圆角 | `usage_page.module.css` 柱状图把 `var(--as-space-2)` 当圆角用 | 圆角只用 radius 令牌 | 缺陷 |
| 9 | 间距 | 认证页 `padding-right: 52px / 132px` 魔法数预留图标位 | 用流式布局表达，不预留固定宽度 | 缺陷（脆弱） |
| 10 | 视觉基线 | `layout_breakpoints` 截图目录未纳入清单范围，游离截图可冒充证据 | 所有基线截图必须登记指纹与采集元信息 | 缺陷 |

## 二、处置（逐项）

| # | 处置 | 结果 |
|---|---|---|
| 1 | 42 处媒体查询按最近档位收敛：380/420/479/480→479；620/640/720/760/767→767；900/980/1023/1024→1023；1080→1279；`min-width:720`→768 | 实测仅剩 6 种值：`max 479(7)/767(21)/1023(10)/1279(2)`、`min 768(1)/1280(1)`，共 42 处 |
| 2 | 删除 `2xl:1440` | 档位 4 个，全部有消费者 |
| 3 | 新建 `apps/web/src/lib/icon_size.ts`（`ICON_SIZE` 六档 + `IconSize` 类型 + `ICON_STROKE`），198 处调用全部改为 `size={ICON_SIZE.*}` | `size={数字}` 字面 0 处；使用分布 md 111 / sm 49 / xl 22 / lg 7 / xs 6 / xxl 1 |
| 4 | 描边改为组件单点引用 `ICON_STROKE`，令牌 `icon.stroke_width` 落地为 `--as-icon-stroke` | 组件内仅一处声明 |
| 5 | 迁移到 `var(--as-space-*)`，并新增 3 个守卫断言零残留 | 字面 px 0 处（含两处 `clamp()` 已令牌化为 `--as-fluid-*`） |
| 6 | `spacing` 改为值命名 16 档：1/2/4/6/8/12/16/20/24/28/32/36/40/48/56/64；生成器输出 `--as-space-1 … --as-space-64` | 升级 2.0.0 → 2.1.0，`--check` 一致 |
| 7 | 43 处字面圆角收敛到 7 档：2/3/4/5→4；6/7/8/9→8；10→10；12/14→12；16→16；20→20；999→`full` | 字面 0 处；`50%` / `0` / `inherit` 保留 |
| 8 | 柱状图圆角改 `var(--as-radius-xs) var(--as-radius-xs) 0 0` | 已改，语义正确 |
| 9 | 认证页改流式 affix：`.auth-input-wrap` 只留 `padding-right: var(--as-space-4)`，`input` 改 `flex:1 1 auto; min-width:0`，眼按钮/验证码按钮改 `flex:none`（保持 40×40 触控目标） | 删除 52/132 两个魔法数；文字可用宽度等价（按钮右缘仅差 1px） |
| 10 | `layout_breakpoint_capture.mjs` 写 `meta.json`（视口/主题），清单生成器支持目录级元信息，`SCOPE` 增加 `layout_breakpoints` | 清单 55 条全部签署、元信息非 unknown、指纹与磁盘一致 |

### 两个新守卫

- `layout_breakpoint_guard.test.ts`：档位来源令牌、`max` 不得等于档位、每档至少用一次、唯一值数 ≤ 档数×2、档数 4–6。
- `icon_size_guard.test.ts`：代码档位与令牌逐值一致、禁字面数字、描边单点、每档在用。
- `spacing_mode_guard.test.ts`：外部刻度硬编码比对（16 档）、`padding/margin/gap` 字面 px 零容忍、流体边界必须令牌化、`border-radius` 只允许档位/0/50%/inherit、令牌引用必须已定义、每档在用。

## 三、验证证据（本机实测）

| 项 | 命令 | 结果 |
|---|---|---|
| 类型 | `cd apps/web && npx tsc --noEmit` | 0 error |
| 静态 | `npx oxlint src --ignore-pattern "src/api/api_types.ts"` | 131 文件 0 warning 0 error |
| 格式 | `pnpm run format:check` | 通过 |
| 令牌一致 | `node scripts/generate_tokens.mjs --check` | 与 `docs/design_tokens.json` 一致 |
| 定向测试 | `node ./node_modules/vitest/vitest.mjs run apps/web/src/lib` | 20 文件 252 例全绿 |
| 构建 | `vite build` | 成功 |
| 首屏预算 | `pnpm run bundle:check` | js 355.0 KB / 500 KB，css 47.1 KB / 120 KB，PASSED |
| 过程引用 | `node scripts/check_process_references.mjs` | 287 文件通过 |

### 断点矩阵（每视图页内量测横向溢出）

| 视图 | 视口 | `scrollWidth` | 横向溢出 |
|---|---|---|---|
| login_375 | 375×812 | 375 | 无 |
| models_768 | 768×1024 | 768 | 无 |
| agents_768 | 768×1024 | 768 | 无 |
| models_1024 | 1024×768 | 1024 | 无 |
| agents_1024 | 1024×768 | 1024 | 无 |
| workspace_1280 | 1280×800 | 1280 | 无 |

证据目录：`docs/visual_baselines/layout_breakpoints/`（6 张 PNG + `capture_results.json` + `meta.json`）。

### 关键页面逐像素比对（改前 vs 改后）

| 截图 | 差异像素占比 | 判断 |
|---|---|---|
| models_desktop_light | 0.12% | 令牌化无视觉漂移 |
| models_desktop_dark | 0.12% | 同上 |
| register_desktop_dark | 0.80% | 表单间距取整 |
| login_error_desktop_light | 1.08% | 同上 |
| login_error_desktop_dark | 1.08% | 同上 |
| pending_deletion_desktop_light | 3.93% | 留白取整 |
| pending_deletion_desktop_dark | 3.97% | 同上 |
| login_mobile_dark | 12.47% | 见下方披露 |

## 四、残留、取舍与披露（不做隐藏）

1. **`login_mobile_dark` 12.47%**：原 `@media (max-width:380px)` 的窄屏压缩规则收敛到 479 后，390 视口也进入该分支，整体更紧凑、主按钮更高（触控目标增大）。结构完整、无溢出、并排图已核对；判定为**可接受的收紧**，但**尚未经用户确认观感**，列为待决项。
2. **描边 1.8 偏离 Lucide 默认 2**：属有理由的偏离（小档清晰度），已写入规范第一节；若后续引入 24px 以上大图标为常态，需复核是否回到 2。
3. **最低断点 480 低于 Bootstrap 576 / Tailwind 640**：基于国内机型分布的选择，已在规范登记与外部规范的偏离；改判条件为「主流机型在 480–767 出现挤压」。
4. **圆角 10 / 20 不在 M3 档位表**：属既有视觉语言的保留，已登记。深色 `surface_sidebar` 与 `surface_card` 同值问题属颜色体系，本轮未动。
5. **未纳入本批的相邻刻度**：`inset/top/right/bottom/left` 字面定位 166 处属「定位体系」，下一批处理；`z-index` 已全覆盖（7 个 `--as-z-*`，字面 0 处）。
6. **视觉基线人类签署 0 条**：55 条均为 `automated` 签署，发布验收前必须人工签署。
7. **未合入 `main`**：本轮仅在 `develop`，未建 PR、未部署、未改生产配置。

## 五、下一批候选体系（按风险排序）

1. 定位体系（`inset/top/left` 字面值 166 处）——与本次刻度同源，风险中。
2. 加载态（无 skeleton 组件，首屏/长列表仅文字占位）——影响感知性能，风险中。
3. 长列表虚拟化（0 命中，>200 条渲染卡顿未验证）——风险中，需真实数据量。
4. 数据展示格式（数字/时间/文件大小本地化与对齐）——风险低但与「类型 badge 空值」同类。
5. 权限可见性（按钮级权限与禁用原因）——风险高，需后端契约协同。
6. 国际化（无 i18n 目录，文案散落在 JSX/CSS）——风险低，成本高。
