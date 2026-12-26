# 颜色体系测试用例与执行记录（第二轮）

口径：外部通用标准（WCAG 2.1 / 设计系统三层令牌惯例）。用例先于改动设计，执行结果来自实际命令输出，不写"应当通过"。

- 执行环境：本机云主机（Linux，无 PostgreSQL/Redis），前端为 `vite build` 产物 + `vite preview :5199`。
- 单测：`node ./node_modules/vitest/vitest.mjs run apps/web/src/lib`（231 例，本机只跑该定向集，全量交远程 CI）。
- 截图：`node scripts/token_scale_capture.mjs` → `docs/visual_baselines/token_scale/`。

## A. 色阶层

| ID | 优先级 | 用例 | 步骤 | 预期 | 实际 | 结论 |
|---|---|---|---|---|---|---|
| CS-01 | P0 | 每个色族档位齐全 | 读 `palette`，比对各族键集与 50…1000 十二档 | 无缺档、无多余档 | 7 族均 12 档 | 通过 |
| CS-02 | P0 | 色阶亮度严格单向 | 逐族算相对亮度，比较相邻档 | 每族从 50 到 1000 单调递减，且相邻差 > 0.0002 | `blue` 曾 800→900 回升，已重排后通过 | 通过（修复后） |
| CS-03 | P0 | 语义层不得写字面色 | 扫 `color.light/dark` 每个值是否 `@族.档` | 除 `overlay_scrim` 外全部为引用 | 52 键 × 2 主题全部为引用 | 通过 |
| CS-04 | P0 | 引用必须可解析 | 对每个 `@族.档[@alpha]` 查 `palette` | 全部命中；悬空引用让 `generate_tokens.mjs` 构建失败 | 全命中；曾触发 `references unknown step neutral.0` 报错 | 通过 |
| CS-05 | P1 | 两主题键集同构 | 比对 `color.light` 与 `color.dark` 键集 | 完全一致 | 52 = 52，键集相等 | 通过 |
| CS-06 | P1 | 生成物与源一致 | `node scripts/generate_tokens.mjs --check` | 输出 `Design tokens CSS matches docs/design_tokens.json` | 一致 | 通过 |
| CS-07 | P1 | 深色表面分级不被压平 | 读深色 `surface*` 解析值 | surface < sidebar/card < raised < hover < pressed | `#141518 < #1b1c21 < #1e2025 < #24262c < #2b2e35` | 通过 |

## B. 语义与状态档

| ID | 优先级 | 用例 | 步骤 | 预期 | 实际 | 结论 |
|---|---|---|---|---|---|---|
| CS-08 | P0 | 状态角色四态齐全 | 检查 `{success,warning,danger}_{text,solid,soft,border}` 存在 | 12 枚齐全（两主题） | 齐全 | 通过 |
| CS-09 | P0 | 状态文字达 4.5:1 | 页内实测错误提示、状态文字 | ≥ 4.5 | 浅 5.74 / 深 7.23 | 通过 |
| CS-10 | P0 | 状态实色作指示达 3:1 | 状态点/指示条对相邻表面 | ≥ 3.0 | `success_solid` 浅 5.69 / 深 6.24；`warning_solid` 浅 5.02 / 深 8.50 | 通过 |
| CS-11 | P1 | 派生底色只从语义档取源 | 扫 `color-mix(...)` 的输入 | 输入为 `*-solid`，非纯色/字面 | 6 处已改为 `*-solid` | 通过 |
| CS-12 | P1 | 深色危险文字不过暗 | 深色错误提示实测 | ≥ 4.5 | 修复前 3.78（用纯色档），修复后 7.23 | 通过（修复后） |

## C. 字体颜色

| ID | 优先级 | 用例 | 步骤 | 预期 | 实际 | 结论 |
|---|---|---|---|---|---|---|
| CS-13 | P0 | `color:` 只用文字语义令牌 | 扫全部 CSS 的 `color: var(--as-color-*)` | 命中文字语义白名单 | 14 类令牌，2 处越界已修（表面色、实色） | 通过 |
| CS-14 | P0 | 品牌实底上的文字达 4.5:1 | 登录/注册/注销主按钮实测 | ≥ 4.5 | 白字 on `#2156d0` = 6.35 | 通过 |
| CS-15 | P1 | 反相表面文字语义正确 | 检查 toast 等反相区域 | 用 `text-inverse`，不用表面色 | 已改；`--as-color-text-inverse` 浅 `#ffffff` / 深 `#141518` | 通过 |
| CS-16 | P1 | 表格表头/单元格达 4.5:1 | 模型页表格实测（浅/深） | ≥ 4.5 | 6.10 / 7.93 / 7.29 / 11.45 | 通过 |

## D. 收敛与防回归

| ID | 优先级 | 用例 | 步骤 | 预期 | 实际 | 结论 |
|---|---|---|---|---|---|---|
| CS-17 | P0 | 全站无颜色字面值 | 扫 `apps/web/src/**/*.css`（排除生成物） | 0 命中 | 0 命中（含 rgba/#/hsl） | 通过 |
| CS-18 | P0 | 无私有调色板 | 检查三个页面级样式文件的变量值 | 全部为 `var(--as-*)`，无 `:root[data-theme]` 覆盖 | 已满足；探针可报红 | 通过 |
| CS-19 | P1 | 无带字面 fallback 的 `var()` | 扫 `var(--as-[^)]*,#` | 0 命中 | 0 命中 | 通过 |
| CS-20 | P0 | 守卫具备判别力 | 对已知坏样本（缺档/反向/字面/私有调色板）跑守卫 | 4 条探针全部报红 | 全部报红，10 例通过 | 通过 |

## E. 视觉证据

| 视图 | 文件 | 关注点 |
|---|---|---|
| 登录错误态（浅） | `token_scale/login_error_desktop_light.png` | 字段错误文字与输入框描边 |
| 登录错误态（深） | `token_scale/login_error_desktop_dark.png` | 深色危险文字提亮后 |
| 注册（深） | `token_scale/register_desktop_dark.png` | 主按钮 `on-accent` |
| 登录（移动深色） | `token_scale/login_mobile_dark.png` | 移动端深色文字层级 |
| 模型页（浅/深） | `token_scale/models_desktop_light.png`、`models_desktop_dark.png` | 表格文字、状态色、语义令牌 |
| 注销页（浅/深） | `token_scale/pending_deletion_desktop_{light,dark}.png` | 页面级映射后的正文与按钮 |

主题自检：每个视图在截图前断言 `color-scheme` 与目标主题一致，避免"假深色"入库。

## F. 未覆盖 / 需人工

- 色阶合并带来的 ≤1.4 L 微变（6 处）未逐页做像素 diff，只做主题自检与对比度实测并在复查报告披露。
- `m3_09` 组截图依赖真实后端，本机无法重采，已登记作废。
- 人类签署：manifest 内条目目前为 `automated` 机器复核，对外发布前需人工签署。
