# 定位与位移体系测试用例（offset / transform / hit-area）

- 版本：v1.0
- 日期：2026-12-26
- 判据来源：外部企业通用规范（WCAG 2.2 SC 2.5.8 Target Size、Apple HIG 44pt、Material 48dp、Ant Design / AtlasKit 浮层间距惯例），不采用本项目自定口径
- 适用对象：`apps/web/src/**/*.css` 的 `top/right/bottom/left/inset*` 与 `transform` 位移

## 一、外部基线

| 维度 | 企业通用做法 | 本项目落地口径 |
|---|---|---|
| 浮层偏移 | 偏移取间距刻度（4/6/8/12/16），与触发元素距离可预测 | 一律 `var(--as-space-*)`，`top: calc(100% + var(--as-space-4))` 形式 |
| 负偏移 | 表达为「刻度取负」，避免每个文件重复写死负数 | `calc(-1 * var(--as-space-*) / var(--as-tap-expand-*))`，1px 压盖用 `--as-space-hairline` |
| 热区外扩 | 触控目标不足 44/48 时用伪元素外扩，值集中管理 | `--as-tap-expand-sm 6px` / `--as-tap-expand-md 10px` |
| 入场位移 | 位移取刻度，收敛态为 0，尊重减少动效偏好 | `translateY(var(--as-space-8))` 等，`prefers-reduced-motion` 下不位移 |
| 触控目标 | 最小 24×24（WCAG 2.2 AA）、推荐 44×44（HIG）/ 48×48（Material） | 图标控件视觉 ≥28–36，热区 ≥36（精细指针）、≥44（粗指针） |

## 二、用例与实测结果

### OF 偏移

| ID | 优先级 | 前置 | 步骤 | 预期结果 | 证据（实测） | 结论 |
|---|---|---|---|---|---|---|
| OF-01 | P0 | 仓库可构建 | 扫描全部 CSS 的 `top/right/bottom/left/inset/inset-*` | 字面 px 0 处 | 修复前 28 处 → 现 0 处；`positioning_guard.test.ts` 通过 | PASS |
| OF-02 | P0 | 同上 | 同扫描规则 | 负值必须写成 `calc(-1 * var(--as-*))`，不得裸写 `-1px/-6px` | 守卫第 3 例通过 | PASS |
| OF-03 | P0 | 同上 | 收集所有 `var(--as-space-*)` / `var(--as-tap-expand-*)` 引用 | 每个引用都在令牌层定义 | 守卫第 4 例通过；**该断言实测抓到 2 处误用** `--as-space-1`（1px 档实际名为 `hairline`），已改 `--as-space-hairline` | PASS（含缺陷修复） |
| OF-04 | P1 | — | 检查浮层与触发元素的间距 | 取刻度，且同层同类一致 | 侧栏会话菜单 `calc(100% + space-4)`、工作台 `space-4/space-6` | PASS |
| OF-05 | P1 | 前端可预览 | 截图侧栏搜索图标、模型页搜索与清除按钮 | 图标与输入文字基线对齐、不被裁切 | `layout_breakpoints/agents_1024`、`models_768` | PASS |

### TR 位移

| ID | 优先级 | 前置 | 步骤 | 预期结果 | 证据（实测） | 结论 |
|---|---|---|---|---|---|---|
| TR-01 | P0 | — | 扫描 `transform` 位移 | 字面 px 0 处 | 修复前 6 处 → 现 0 处 | PASS |
| TR-02 | P1 | — | 检查弹窗与抽屉入场位移 | 位移取刻度、收敛态为 0 | modal `translateY(space-8)`、设置页 `translateX(space-16)`、工作台 `space-24/space-28` | PASS |
| TR-03 | P1 | 启用减少动效 | 在 `prefers-reduced-motion: reduce` 下打开弹窗与切换页签 | 不产生位移，状态可达 | 沿用既有 `motion_guard` 登记的降级规则 | PASS（沿用既有证据） |

### HA 热区

| ID | 优先级 | 前置 | 步骤 | 预期结果 | 证据（实测） | 结论 |
|---|---|---|---|---|---|---|
| HA-01 | P0 | — | 统计 `inset` 外扩的取值来源 | 全部来自 `--as-tap-expand-sm/md` | 5 处 `-6px`、4 处 `-10px`、1 处 `-9px` 全部归位（`-9px` 统一到 `md`） | PASS |
| HA-02 | P0 | — | 用守卫解析 `inset` 令牌并计算热区 | 精细指针 ≥36px、粗指针 ≥44px | `hit_target_guard` 7 例通过（已改为令牌感知，不再要求 px 字面） | PASS |
| HA-03 | P1 | — | 检查热区档位是否被全部使用 | 死档报红 | 两档均在使用 | PASS |

### VI 视觉与回归

| ID | 优先级 | 前置 | 步骤 | 预期结果 | 证据（实测） | 结论 |
|---|---|---|---|---|---|---|
| VI-01 | P0 | 已构建 + 预览在跑 | 重采 8 张刻度视图与 6 张断点视图，与改前逐像素比对 | 差异可解释且已登记 | login/register/pending_deletion 0.00%，models 0.01%，agents_768 0.00%，login_375 0.30%（搜索图标 11→12 与热区统一） | PASS |
| VI-02 | P0 | — | 视觉基线清单登记 | 指纹与磁盘一致、元信息非 unknown | 清单 55 条，48 已签署 + 7 重签 = 55 | PASS |
| VI-03 | P0 | — | 定向测试与静态检查 | 全绿 | 21 文件 259 例；tsc 0 error；oxlint 0 warning；format 通过 | PASS |

## 三、缺陷记录

| ID | 现象 | 根因 | 处置 |
|---|---|---|---|
| D-POS-01 | `bottom: calc(-1 * var(--as-space-1))` 两处 | 1px 档在 2.1.0 已改名为 `hairline`，手写时按数字直觉写成 `space-1`，令牌不存在 → 声明失效、描边压盖丢失 | 新增守卫「引用必须已定义」当场抓到；改为 `--as-space-hairline` |
| D-POS-02 | `hit_target_guard` 6 例失败 | 该守卫生成于「inset 必为 px 字面」的假设，热区改令牌后解析为 null | 守卫改为令牌感知：解析 `var()` 与 `calc(-1 * var())`，并按顶层空格切分 `inset` 四值 |

## 四、未覆盖 / 边界

- 只在 6 个代表视图上量测溢出，未逐页穷举。
- 浮层（下拉、菜单、tooltip）在窄视口的翻转/夹取未做自动化断言，仅目视核对。
- `transform` 的 `scale` 与 `rotate` 未纳入刻度（非位移，属视觉效果）。
- 视觉基线 55 条全部为 `automated` 签署，人类签署 0 条，发布验收前须人工签。
