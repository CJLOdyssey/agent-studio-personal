# 字体与文字色体系 · 测试用例与执行记录

## 1. 文档信息

| 项 | 内容 |
|---|---|
| 被测对象 | AgentStudio 个人版前端 `apps/web`（分支 `develop`，本轮起点提交 `33746f5`，字体与文字色整改改动在工作区） |
| 测试范围 | 字号标尺、文字色令牌、字体族、全局文字×表面对比度、页面渲染后的实际字号分布与横向溢出、截图证据有效性 |
| 规范依据 | `docs/component_spec.md` §2.8 字体与文字色体系、§3.17（本轮新增）；WCAG 2.1 §1.4.3 对比度（最低 4.5:1，大字号 3:1，禁用态豁免）；Ant Design 5 文字层级 `colorText / colorTextSecondary / colorTextTertiary / colorTextQuaternary / colorTextDisabled / colorTextPlaceholder`；Arco Design 字号规范（主字号 14px、最小可识别 12px） |
| 测试环境 | 本机 Linux 云主机；`apps/web` Vite dev server `127.0.0.1:5199`；Playwright chromium headless shell；视口 1440×900 与 390×844；`deviceScaleFactor: 2`；主题通过 `localStorage['agentstudio.theme']` 注入 |
| 执行方式 | 契约层：Vitest（jsdom，定向文件，不在本机跑全量）；渲染层：Playwright 桩驱动审计脚本；证据层：真实截图入 `docs/visual_baselines/` |
| 执行顺序说明 | 用例清单在实施阶段先行拟定（分 A–G 七组），随后逐条落地为自动化断言并执行；下表「实际结果」全部为真实执行输出，失败项已定位、修复并复跑，缺陷记录见第 5 节 |

## 2. 用例索引

| 组 | 覆盖对象 | 条数 | 自动化载体 | 结果 |
|---|---|---|---|---|
| A | 字号标尺（档位集合、基准、最小值、单调、字面 px 禁令、档位引用有效性） | 7 | `apps/web/src/lib/typography_guard.test.ts` | 全通过 |
| B | 字体族（不可解析字体、CJK 回退、`@font-face` 约束） | 4 | 同上 | 全通过 |
| C | 文字色令牌定义与档位关系（一语义一色值、可读档单调、禁用档最弱） | 8 | `apps/web/src/lib/token_contrast_guard.test.ts` | 全通过 |
| D | 对比度矩阵（可读三档 × 7 表面、占位符 × 输入底色、实底反白、状态色、tone 色） | 82 | 同上 + `apps/web/src/lib/contrast_guard.test.ts` | 全通过 |
| E | 守卫非空洞（负向探针、半透明合成） | 4 | `token_contrast_guard.test.ts` | 全通过 |
| F | 页面渲染审计（实际字号分布、横向溢出、页面身份、运行时字体栈） | 14 | `scripts/typography_ui_audit.mjs` | 全通过 |
| G | 截图证据（真实性、唯一性、清单签署、指纹可核） | 7 | 脚本 + `apps/web/src/lib/visual_baseline_guard.test.ts` | 全通过 |

用例总数 126 条：契约层 105 条（Vitest，A–E 组），渲染层 14 条，证据层 7 条。Vitest 定向执行实际跑出 **158 例全通过**（含 `design_token_guard.test.ts` 10 例、`contrast_guard.test.ts` 36 例中与本体系重叠的断言），见第 5 节执行记录。

## 3. 用例明细

### A 组 · 字号标尺（`typography_guard.test.ts`）

| ID | 优先级 | 步骤 | 预期 | 实际 |
|---|---|---|---|---|
| TC-TY-001 | P0 | 读 `docs/design_tokens.json` 的 `typography.font_size` | 档位集合恰为 `sm 12 / base 14 / lg 16 / xl 18 / 2xl 20 / 3xl 24 / 4xl 28`，且无重复值 | 通过（7 档，值唯一） |
| TC-TY-002 | P0 | 断言正文档位与最小值 | `base = 14px`，任何档位 ≥12px | 通过（`base 14`，最小 `sm 12`） |
| TC-TY-003 | P1 | 逐档比较相邻值 | 严格递增，不出现倒挂或并列 | 通过 |
| TC-TY-004 | P0 | 扫全部 `apps/web/src/**/*.css` 与 `tokens.css` | 除令牌层外不得出现字面 `font-size: <数字>px` | 通过（仅 `base.css` 的 `font-size: 100%` 允许保留） |
| TC-TY-005 | P1 | 匹配源码中 `var(--as-font-size-*)` 引用 | 引用的档位必须存在 | 通过（删除 `xs`/`md` 后无悬空引用） |
| TC-TY-006 | P2 | 探针：注入 `font-size: 12.5px` 字面 | 守卫必须报红（非空洞） | 通过 |
| TC-TY-007 | P2 | 探针：注入已删除档位 `xs` | 守卫必须报红 | 通过 |

### B 组 · 字体族（`typography_guard.test.ts`）

| ID | 优先级 | 步骤 | 预期 | 实际 |
|---|---|---|---|---|
| TC-TY-008 | P1 | 校验 `font_family_sans` / `font_family_mono` 每个条目 | 非系统字体（无 `@font-face`）不得出现在栈首或栈内 | 通过（`'Geist'` 已移除；无 `@font-face`） |
| TC-TY-009 | P1 | 校验 CJK 回退 | 必须保留 `PingFang SC` / `Microsoft YaHei` / `Noto Sans SC` 中至少一项 | 通过（三项齐备） |
| TC-TY-010 | P2 | 探针：把 `'Geist'` 写回栈首 | 守卫必须报红 | 通过 |
| TC-TY-011 | P2 | 规则：后续新增自定义字体族 | 必须同时存在 `@font-face` 与字体文件，否则报红 | 通过 |

### C 组 · 文字色令牌定义与关系（`token_contrast_guard.test.ts`，浅/深各一套）

| ID | 优先级 | 步骤 | 预期 | 实际 |
|---|---|---|---|---|
| TC-TY-012 | P0 | 读 `color.{light,dark}.text_*` | 必须包含 `primary / secondary / muted / placeholder / disabled / on-accent` | 通过（两主题键集同构） |
| TC-TY-013 | P0 | 比较所有文字档的色值 | 一语义一色值，不允许两档同值 | 通过（`text_tertiary` 已删；它当年与 `muted` 同为 `#5c6877`，`1.2.0` 后 muted 为 `#545f6e`） |
| TC-TY-014 | P1 | 比较可读三档亮度 | `primary` 强于 `secondary` 强于 `muted` | 通过 |
| TC-TY-015 | P0 | 比较 `disabled` 与所有可读档 | `disabled` 必须弱于每一档可读文字（它是置灰档，不是第四个可读灰） | 通过（浅 2.16 / 深 3.78） |
| TC-TY-016 | P0 | 校验 `::placeholder` 使用面 | 全项目占位符只能引用 `text-placeholder`，不得用 `muted`/`disabled` 顶替 | 通过（6 处收口；`auth.css` 浅色字面已随 `1.2.0` 更新为 `#5a6574`，深色委托令牌） |
| TC-TY-017 | P1 | 校验浅/深键集 | 两个主题键集完全同构，不得出现仅在单一主题存在的键 | 通过 |
| TC-TY-018 | P1 | 校验 `text_tertiary` 已删除 | 令牌源与生成物均不得残留 | 通过 |
| TC-TY-019 | P2 | 校验设计令牌版本与 changelog | 版本升级并记录变更原因 | 通过（`1.2.0`，changelog 记三档整体上移与 placeholder 守卫扩围） |

### D 组 · 对比度矩阵（`token_contrast_guard.test.ts` + `contrast_guard.test.ts`）

| ID | 优先级 | 步骤 | 预期 | 实际 |
|---|---|---|---|---|
| TC-TY-020 | P0 | `text-primary` × `surface / surface-sidebar / surface-raised / surface-elevated / surface-card / surface-hover / surface-pressed`（浅） | ≥4.5:1 | 通过（12.66–15.78） |
| TC-TY-021 | P0 | 同上 `text-secondary` | ≥4.5:1 | 通过（6.36–7.93） |
| TC-TY-022 | P0 | 同上 `text-muted` | ≥4.5:1 | 通过（5.20–6.48，最小余量 15.6%） |
| TC-TY-023 | P0 | 深色重复 TC-TY-020 ~ 022 | ≥4.5:1 | 通过（primary 12.47–16.75、secondary 8.52–11.45、muted 6.08–8.17） |
| TC-TY-024 | P0 | `text-placeholder` × 7 个表面（同 TC-TY-020，含 hover / pressed，不再豁免） | ≥4.5:1 | 通过（浅 4.75–5.92、深 5.16–6.93） |
| TC-TY-025 | P0 | `text-on-accent` × `accent-solid / -hover / -pressed / danger-solid / danger-solid-hover` | ≥4.5:1 | 通过（浅 6.35 / 7.98 / 9.70 / 4.83、深 6.45 / 7.99 / 9.80 / 4.83） |
| TC-TY-026 | P0 | `success-text / danger-text / warning-text` × 5 表面 | ≥4.5:1 | 通过（浅 4.57–7.09、深 5.38–11.98） |
| TC-TY-027 | P0 | 三个状态色 × 各自 soft 底（先合成到页面底色再测） | ≥4.5:1 | 通过（浅 5.18 / 5.28 / 6.79、深 9.22 / 6.22 / 8.61） |
| TC-TY-028 | P1 | `tone-{blue,green,amber,purple}-text` × 对应 soft chip | ≥4.5:1 | 通过（浅 4.56–5.74、深 6.85–8.87） |
| TC-TY-029 | P0 | `text-disabled` 单独处理 | 不得按可读档要求 4.5（WCAG 1.4.3 豁免），但必须 <4.5 且弱于所有可读档 | 通过（浅 2.16、深 3.78） |
| TC-TY-030 | P0 | `warning-text` 浅色回归 | `#92400e` 在 `surface-pressed` 上须 ≥4.5（修复前 `#b45309` 为 4.03 不达标） | 通过（5.69） |

### E 组 · 守卫非空洞（`token_contrast_guard.test.ts`）

| ID | 优先级 | 步骤 | 预期 | 实际 |
|---|---|---|---|---|
| TC-TY-031 | P1 | 传入一对已知不达标的颜色 | `measure()` 必须报失败 | 通过 |
| TC-TY-032 | P1 | 传入 0.14 alpha 的 soft 底 | 必须先合成到页面底色再算，不得直接取 rgba 原始 RGB | 通过（首版直接取 RGB 曾把深色 `danger-text on danger-soft` 读成 1.35 假失败，修复后 6.22） |
| TC-TY-033 | P1 | 校验数学模块唯一性 | `contrast_guard` 与 `token_contrast_guard` 必须复用 `lib/color_contrast.ts`，不得各自内联一份实现 | 通过（内联副本已删除） |
| TC-TY-034 | P2 | 校验 `resolveToken` 能解析 `var()` 链 | 令牌别名解析到最终字面色 | 通过 |

### F 组 · 页面渲染审计（`scripts/typography_ui_audit.mjs`，14 条路由）

| ID | 优先级 | 步骤 | 预期 | 实际 |
|---|---|---|---|---|
| TC-TY-035 | P0 | 打开 `/login`（匿名态桩）| 渲染认证表单（`form.auth-form`），不得被重定向到 `/chat`；文档横向不溢出；实测字号只落在标尺内 | 通过（22 个文本节点；12/14/16/28；`offScale=[]`） |
| TC-TY-036 | P0 | 打开 `/chat`（浅色、桌面） | 渲染主壳（`aside`+`main`），不是认证页；字号合规 | 通过（83 节点；12/14/18/28；`offScale=[]`） |
| TC-TY-037 | P0 | 打开 `/chat`（深色） | 同上，且深色令牌生效 | 通过（83 节点；同分布） |
| TC-TY-038 | P0 | 打开 `/workspace`（浅/深） | 字号合规、无溢出 | 通过（107 节点；12/14/16/18/20/28） |
| TC-TY-039 | P0 | 打开 `/settings` | 同上 | 通过（211 节点；12/14/16/18/20） |
| TC-TY-040 | P1 | 打开 `/usage` | 同上 | 通过（150 节点；12/14/16/18/20/28） |
| TC-TY-041 | P1 | 打开 `/legal/privacy` | 正文与标题层级正确 | 通过（35 节点；12/14/18/24） |
| TC-TY-042 | P1 | 打开 `/account/pending-deletion`（浅/深/移动） | 同上 | 通过（29 节点；12/14/16/24，移动端 20） |
| TC-TY-043 | P0 | 打开含消息的会话（点侧栏进入） | 消息正文 14px、h3 16px、代码块 12px，无溢出 | 通过（93 节点；12/14/16/18/28） |
| TC-TY-044 | P0 | 每页取 `getComputedStyle(document.body).fontFamily` | 必须是系统栈，且不含 `Geist` | 通过（`-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif`） |
| TC-TY-045 | P0 | 每页 `document.documentElement.scrollWidth` vs 视口宽度 | 不得出现横向溢出 | 通过（14 条路由全部 `overflowX=false`） |
| TC-TY-046 | P0 | 每页遍历文本节点的计算字号 | 必须全部落在 7 档之内 | 通过（`offScale=[]`） |
| TC-TY-047 | P0 | 页面身份断言（截图前 + 入库前） | 认证路由必须有 `form.auth-form`；其余路由不得出现 `form.auth-form` | 通过（首轮曾出现 `/chat` 与 `/login` 截图字节相同，已加身份断言，见 5.2） |
| TC-TY-048 | P2 | 每页收集 `pageerror` | 无未捕获运行时错误 | 通过（`pageErrors: []`） |

### G 组 · 截图证据（16 张 + 清单守卫）

| ID | 优先级 | 步骤 | 预期 | 实际 |
|---|---|---|---|---|
| TC-TY-049 | P0 | 对 `docs/visual_baselines/typography/*.png` 做 sha256 去重 | 16 张不得有两张字节相同（同图异名＝证据造假） | 通过（0 组重复） |
| TC-TY-050 | P0 | 打开「字体与文字色体系样张」浅色 | 7 档字号、6 个文字色、实底按钮同屏可见，数值取真实计算样式 | 通过（见 `type_spec_desktop_light.png`） |
| TC-TY-051 | P0 | 同上深色 | 深色令牌全部生效，无浅色残留 | 通过（`type_spec_desktop_dark.png`） |
| TC-TY-052 | P0 | `node scripts/generate_visual_manifest.mjs` | 清单只收现行基线，作废条目单列 | 通过（31 条 entries + 22 条 obsolete） |
| TC-TY-053 | P0 | `visual_baseline_guard.test.ts`：清单条目指纹与磁盘一致 | sha256 相符，图被替换即报红 | 通过 |
| TC-TY-054 | P0 | 同上：范围目录内无未登记截图 | 未登记且未作废的图必须为 0 | 通过 |
| TC-TY-055 | P0 | 同上：认证页基线覆盖桌面/移动 × 浅/深 | 三类组合齐备且指纹可核 | 通过（`typography/login_desktop_light`、`feedback_ui/login_desktop_dark`、`typography/login_mobile_light`） |
| TC-TY-056 | P1 | 同上：签署状态 | `signed` 必须有签署人/日期/类型；`pending` 不得带签名；人类签署缺失时只能标机器复核 | 通过（31 条 `automated`，`signed_by="agent visual review"`；人类签署 0 条，发布前须人工签） |

## 4. 对比度实测矩阵（真值）

浅色主题（`surface` 为基准底）：

| 文字令牌 | 值 | 7 表面区间 | 结论 |
|---|---|---|---|
| `text-primary` | `#1f2329` | 12.66–15.78 | AA |
| `text-secondary` | `#48525f` | 6.36–7.93 | AA |
| `text-muted` | `#545f6e` | 5.20–6.48 | AA |
| `text-placeholder` | `#5a6574` | 4.75–5.92 | AA（7 表面全覆盖，pressed 4.75） |
| `text-disabled` | `#a9b1bd` | 1.74–2.16 | 豁免（禁用态） |
| `text-on-accent` | `#ffffff` | 实底 4.83–9.70 | AA |

深色主题：

| 文字令牌 | 值 | 7 表面区间 | 结论 |
|---|---|---|---|
| `text-primary` | `#f4f5f8` | 12.47–16.75 | AA |
| `text-secondary` | `#c9cdd4` | 8.52–11.45 | AA |
| `text-muted` | `#a7aeb9` | 6.08–8.17 | AA |
| `text-placeholder` | `#98a0ae` | 5.16–6.93 | AA（7 表面全覆盖） |
| `text-disabled` | `#6b7280` | 2.81–3.78 | 豁免（禁用态） |
| `text-on-accent` | `#ffffff` | 实底 4.83–9.80 | AA |

状态色（soft 底已按 alpha 合成到页面底色后测量）：

| 组合 | 浅色 | 深色 |
|---|---|---|
| `success-text` on `success-soft` | 5.18 | 9.22 |
| `danger-text` on `danger-soft` | 5.28 | 6.22 |
| `warning-text` on `warning-soft` | 6.79 | 8.61 |
| `tone-blue-text` on `tone-blue-soft` | 4.56 | 6.85 |
| `tone-green-text` on `tone-green-soft` | 5.17 | 8.87 |
| `tone-amber-text` on `tone-amber-soft` | 4.62 | 8.25 |
| `tone-purple-text` on `tone-purple-soft` | 5.74 | 7.13 |

## 5. 执行记录与缺陷

### 5.1 执行命令与结果

| 命令 | 范围 | 结果 |
|---|---|---|
| `node ./node_modules/vitest/vitest.mjs run apps/web/src/lib/{contrast_guard,token_contrast_guard,typography_guard,design_token_guard,visual_baseline_guard}.test.ts` | 契约层 5 个文件 | 158 例全通过（其中 `token_contrast_guard` 94、`contrast_guard` 36、`typography_guard` 11、`design_token_guard` 10、`visual_baseline_guard` 7） |
| `cd apps/web && npx tsc --noEmit` | 类型 | 0 error |
| `cd apps/web && npx oxlint src --ignore-pattern "src/api/api_types.ts"` | 静态检查 | 123 文件 / 96 规则，0 error 0 warning |
| `pnpm run format:check` | 格式 | 全部符合 Prettier |
| `node scripts/typography_ui_audit.mjs` | 渲染层 14 路由 + 2 样张 | 14 路由 `offScale=[]`、`overflowX=false`、`pageErrors=[]`；`onAccent` 浅 6.35 / 深 6.45 |
| `node scripts/generate_visual_manifest.mjs` + `node scripts/sign_visual_baseline.mjs --as "agent visual review" --kind automated` | 基线清单 | 31 条 entries 全部 `signed/automated`；22 条 obsolete |

未在本机执行全量 Vitest（按既定约定全量交远程 CI，避免本机 OOM）；本轮改动尚未提交，CI 未触发。

### 5.2 本轮发现并修复的缺陷

| ID | 现象 | 根因 | 修复 | 验证 |
|---|---|---|---|---|
| D-01 | `typography/chat_desktop_light.png` 与 `login_desktop_light.png` 字节完全相同；`chat_mobile_light.png` 与 `login_mobile_light.png` 相同 | 截图脚本 goto 后只等 350ms，认证恢复未完成时页面先渲染认证页，把登录页当对话页入库 | 审计脚本加页面身份断言：认证路由要求 `form.auth-form`，其余路由禁止出现该表单，不符即抛错拒收 | 重采后 16 张 0 重复；`/chat` 83 节点、`/login` 22 节点 |
| D-02 | 访问 `/login` 时截图落到 `/chat`（诊断显示 `location.pathname=/chat`） | 桩对认证页也返回了 refresh `access_token`，前端判定已登录并跳转 | 认证路由改走匿名桩（refresh 返回 401），截图固定在未登录态 | `login_desktop_light.png` 为真实登录页（22 节点） |
| D-03 | 深色 `danger-text on danger-soft` 首版读出 1.35:1 假失败 | 把 0.14 alpha 的 soft 底当不透明底色测量 | `measure()` 先 `composite(bg, surface)` 扁平化再算 | 深色 `danger-text on danger-soft` 6.22 |
| D-04 | 浅色 `warning-text #b45309` 在 `surface-pressed` 上 4.03:1 | 警示色未覆盖最深的按压面 | 改为 `#92400e` | 5.69（其余表面 6.39–7.09） |
| D-05 | `text_tertiary` 与 `text_muted` 同值 `#5c6877`，浅色下辅助文字层级塌陷 | 历史遗留的并列档位 | 删除 `text_tertiary`，24 处引用逐处语义重判（21 处→`muted`，2 处「文字色当边框」→`border-strong`，2 处页内变量→`disabled`/`placeholder`） | 用例 TC-TY-013/018 |
| D-06 | 字号基准 13px、存在 11px 与 11.5/12.5px 半像素值、`xs` 与 `md` 重复档 | 缺少标尺约束 | `base 13→14`、删 `xs`/`md`、152 处 `xs→sm`、42 处 `md→base`、98 处字面 px 归并到 7 档 | 用例 TC-TY-001~004 |
| D-07 | `font_family_sans` 首选 `'Geist'` 永不命中 | 仓库无 `@font-face`、无字体文件、CSP 为 `font-src 'self' data:` | 改为系统栈优先，CJK 回退齐备 | 用例 TC-TY-008/044 |
| D-08 | 移动端输入条 `.composerRight` 换行后被 `space-between` 推到下一行左端 | 新增容器层后缺少基准对齐 | `.composerRight { margin-left: auto }` | 移动端截图（`chat_mobile_light.png`） |
| D-09 | `.composerTextarea` 由 17px 映射到 18px 偏大 | 字面值归并时取了大档 | 改回 `lg` 16px（同时满足移动端 ≥16px 防 iOS 聚焦缩放） | 用例 TC-TY-036/043 |

历史证据缺陷已处置：`m3_09` 三张 `prototype_*_dark` 与同名 `light` 图字节相同（深色主题未生效即入库），先登记作废，随后补写采集脚本 `scripts/prototype_citations_capture.mjs` 重采为真深色图（深色 `rgb(20,21,24)`、与浅色字节不同、引用卡 3/3 与无证据 0/0 均自检通过），`m3_09` 已纳入基线范围；`m2_08` 一张重复命名、`full_chain_e2e` 与 `tools_mcp_e2e` 两张跨目录同名重复同样作废，保留叙事清楚的一份。为防止复发，`visual_baseline_guard` 新增「未作废截图不得两张字节相同」断言；`feedback_ui` 与 `typography` 重复留档的浅色登录页也已改为只由 `typography` 组持有。

### 5.3 残余风险与未覆盖

1. ~~浅色 `text-muted` 在 `surface-pressed` 上仅 4.55:1（余量 1%）~~——已在 `1.2.0` 清零：可读三档整体上移一阶后为 5.20:1（余量 15.6%）。仍保留的改判条件：`surface-pressed` 若再调深，必须重跑 `token_contrast_guard`。
2. ~~`text-placeholder` 在 `surface-hover`(4.48) / `surface-pressed`(3.99) 上低于 4.5~~——已清零：placeholder 改用 `#5a6574`/`#98a0ae` 并纳入 7 表面断言，pressed 上 4.75（浅）/ 5.16（深），不再以「输入框不落在 hover/pressed」作豁免。
3. `dark` 主题 soft 底为 rgba，本机矩阵脚本按合成值计算，与浏览器渲染存在 ≤0.02 的舍入差。
4. 页面渲染审计用桩数据（无真实后端与数据库），覆盖的是排版与令牌，不覆盖真实内容长度带来的折行差异。
5. 深色 `text-disabled` 3.78:1 高于常见置灰（浅色 2.16），是深色底上避免「看不见」的取舍；WCAG 1.4.3 允许禁用态豁免，但该值不应被当作可读文字使用。
6. 人类视觉签署仍为 0 条：31 条基线当前只有机器复核（`agent visual review`），按流程发布验收前需由人签署（`node scripts/sign_visual_baseline.mjs --as "姓名"`）。

## 6. 截图证据清单

字体与文字色（`docs/visual_baselines/typography/`，16 张，2× DPR）：

| 文件 | 覆盖 |
|---|---|
| `type_spec_desktop_light.png` / `type_spec_desktop_dark.png` | 7 档字号样张 + 6 个文字色 + 实底按钮 + 同页实测对比度 |
| `login_desktop_light.png` / `login_mobile_light.png` | 认证页桌面/移动浅色（未登录态） |
| `chat_desktop_light.png` / `chat_desktop_dark.png` / `chat_mobile_light.png` / `chat_thread_desktop_light.png` | 对话页空态浅/深、移动端、含消息会话（气泡/标题/代码块） |
| `workspace_desktop_light.png` / `workspace_desktop_dark.png` | 我的工作（列表 + 概览卡） |
| `settings_desktop_light.png` / `usage_desktop_light.png` | 设置页、用量页 |
| `legal_desktop_light.png` / `pending_desktop_light.png` / `pending_desktop_dark.png` / `pending_mobile_light.png` | 协议页、注销冷静期页三态 |

反馈载体（`docs/visual_baselines/feedback_ui/`，15 张，本轮按新字号重采）：Toast 成功/错误/堆叠/Esc/移动端、设置页导出失败与重试、操作记录导出失败、用量页导出失败（深色）、登录页浅/深、协议页深色、账号主题、退出登录 Toast。

## 7. 结论

- 字号标尺、文字色层级、字体族三项与 Ant Design 5 / Arco Design 的常见口径一致：主字号 14px、最小 12px、7 档尺度和 5+1 个文字语义位（含独立的 placeholder 与 disabled）。
- 全局文字 × 表面组合全部达 WCAG 2.1 AA（禁用态按 1.4.3 豁免），最紧组合为 tone-blue 浅色 4.56:1，可读三档最小余量 15.6%，placeholder 最小余量 5.6%。
- 14 条路由的运行时字号全部落在标尺内、无横向溢出、无未捕获错误；16 张截图 0 重复，页面身份断言可防「张冠李戴」复发。
- 未完成：远程 CI 尚未跑（改动未提交）；人类视觉签署待人工执行；真实后端联调不在本用例范围。
