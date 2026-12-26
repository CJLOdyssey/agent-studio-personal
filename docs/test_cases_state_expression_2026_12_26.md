# 状态表达五体系测试用例与实测结果（2026-12-26）

范围：②首屏加载态骨架 ③长列表虚拟化 ④数据展示格式 ⑤前置条件可见性 ⑥国际化基础层 ①品牌标识单一源。
判据：WCAG 2.2 AA / WAI-ARIA APG / Nielsen #1 系统状态可见性 / Ant Design·Arco 加载与禁用惯例 / ECMA-402（`Intl`）/ 企业品牌资产单一源惯例。**不使用本项目自定规范作为判据**。
执行方式：`node scripts/state_expression_capture.mjs`（9 场景）（真实 `vite build` 产物 + Playwright 桩，无真实后端），逐场景「断言 → 通过才写图」。

## 1. 界面用例（浏览器实测）

| ID | 优先级 | 模块 | 前置 | 步骤 | 预期 | 实测结果 | 证据 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| SE-01 | P0 | 登录页 | 未登录桩（`/v1/auth/refresh` 401） | 打开 `/login` | 品牌区为验收位图字标 496×85（34px 档渲染 198×34），浅色版可见、深色版 `display:none` | `lockup=true, light=true, darkHidden=true, intrinsic=true, authSized=true`，`logoRequests=0` | `state_expression/login_brand_light.png` |
| SE-02 | P0 | 登录页 | 同上，主题 dark | 打开 `/login` 并切深色 | 切到深色字标副本（`agentstudio_wordmark_dark.png`），浅色版隐藏，固有尺寸不变 | `lockup/dark/lightHidden/mobileSized/theme` 五项为 true，`logoRequests=0` | `state_expression/login_brand_dark.png`（390×844） |
| SE-03 | P1 | 协议页 | 未登录桩 | 打开 `/legal/privacy` | 同一字标走紧凑档（20px→117×20），与登录页同一源，不再拼文本字标 | `lockup=true, compactMark=true` | `state_expression/legal_brand_light.png` |
| SE-08b | P0 | 会话侧栏（折叠） | 已登录桩，`agentstudio.sidebar_collapsed=1` | 打开 `/chat`（1280 宽） | 64px 导轨内只剩品牌（图形标 24×24，可点）；「展开侧栏」按钮不在导轨内，而出现在主内容区顶部栏左上（`y<56`、在导轨右缘之外），导轨无横向溢出 | `rail=true, oneAsset=true, glyph=true, loaded=true, sized=true, brandClickable=true, expandInTopbar=true, railNoButton=true, noOverlap=true, noOverflow=true` | `state_expression/sidebar_collapsed_glyph.png` |
| SE-04 | P0 | 知识库列表 | 已登录桩，列表接口挂起 | 打开 `/knowledge` | 首屏出现与卡片同尺的骨架块，容器 `role=status aria-busy=true`，可读文案在 `.sr-only` | `status=true, label=true, blocks=true, srOnlyHidden=true` | `state_expression/knowledge_skeleton.png` |
| SE-05 | P1 | 操作记录 | 已登录桩，审计接口挂起 | 打开 `/settings/audit`（深色） | 表格骨架按列宽铺开，非「spinner + 一行正在加载」 | `status=true, label=true, blocks=true` | `state_expression/audit_skeleton.png` |
| SE-06 | P1 | 会话侧栏 | 100 条会话桩 | 打开 `/chat` | 列表打 `data-long-list="row"`，子项 ≥100 且 `content-visibility:auto`、`contain-intrinsic-size` 含 56px | 五项断言全 true | `state_expression/long_list_conversations.png` |
| SE-07 | P0 | 模型服务 | 供应商 `key_status=disabled` | 打开 `/models`，定位「测试」按钮 | 按钮 `disabled`，`aria-describedby` 指向可见原因，原因为「供应商密钥已停用，请先启用」，颜色取令牌 | `visible/text/describedBy/tokenColor` 全 true | `state_expression/models_disabled_reason.png` |
| SE-08 | P0 | 对话页 | 无可用模型 | 打开 `/chat` | 「发送」按钮 `disabled` 且 `aria-describedby` 指向原因，原因含「模型」；空态正中品牌位为图形标 40×40（不是星形装饰） | `disabled=true, linked=true, reason=true, homeBrand=true` | `state_expression/chat_send_blocked_reason.png` |

界面用例实测 9/9 通过（`logoRequests=0`，无 4xx）。

## 2. 结构用例（静态守卫，可在 CI 无限跑）

| ID | 守卫文件 | 断言 | 结果 |
| --- | --- | --- | --- |
| SE-09~14 | `lib/brand_mark_guard.test.ts`（12 例） | 字标两版指纹与 `BRAND_WORDMARK` 声明一致；两版固有尺寸等于 `BRAND_WORDMARK_INTRINSIC`；深色版色值等于深色主题令牌、浅色版品牌色不得被正文色顶替；标签页图标尺寸与 `index.html` 三条引用齐全（含 `prefers-color-scheme` 分流）；`public/brand` 外无品牌位图；资源路径只在 `lib/brand.ts`；图形标两版指纹一致且 64×64、`rail*2 < 64`、渲染方含 `variant === 'glyph'` 与 `data-brand-variant`；渲染方无色值与滤镜；尺寸只走档位；品牌名唯一写法且不再被文本重复拼接；对话空态用 `BrandMark variant="glyph"` 且尺寸取 `BRAND_MARK_SIZES.hero`、不再出现 `name="spark"` | 12/12 通过 |
| SE-15~18 | `lib/skeleton_guard.test.ts`（4 例） | 首屏不得用 JSX 正文文本占位（`<[^>]*>\s*正在加载` 且排除 `label=`）；`SkeletonList` 必须传 label；动画只在 `no-preference` 下启用且不用 `var(--as-duration`；骨架无字面色 | 4/4 通过 |
| SE-19~32 | `lib/format.test.ts`（14 例） | `formatBytes(0)==='0 B'`、1024 进位与去尾零、非法值 `—`；相对时间分档与 >7 天回落、跨年带年份、空值 `—`；金额 <0.01 保 4 位；`formatBytes/relativeTime/formatCost` 只有 `lib/format` 一处；组件不得裸调 `toLocaleString` | 14/14 通过 |
| SE-33~37 | `src/i18n/i18n_guard.test.ts`（5 例） | locale 单点；`t()` 缺 key 回退为 key；`messages()` 保序；非 i18n 文件无 `'zh-CN'`；待办词表只有一处 | 5/5 通过 |

## 3. 覆盖不到的边界（如实披露）

- 全部为桩驱动，不证明真实后端分页、鉴权、RLS 与数据库行为；真实链路只在远程 CI 的 `integration-tests` 与 `browser-e2e` 覆盖。
- 骨架屏只验证「首屏 + 挂起」一种时序，未覆盖「加载 200ms 内完成」时的闪烁抑制（当前无延迟显示逻辑，骨架即刻渲染）。
- 长列表只在桌面 1280×800 验证，未在移动端与低端机做帧率测量（`docs/long_list_spec.md` §5 已记改判阈值）。
- 禁用原因只覆盖模型页与对话页两类前置条件，其余 `disabled`（如表单未填完）未逐一补原因，也未纳入本批。
- i18n 只覆盖 locale 与枚举词表，业务长文案未抽取（`docs/i18n_spec.md` §2 说明理由）。
- 品牌只验证 token/登录/协议/应用壳四处，未覆盖邮件模板、导出文件页眉、favicon 在浏览器标签的实际渲染。

## 4. 本批被证据逼出的缺陷

| ID | 现象 | 根因 | 处置 |
| --- | --- | --- | --- |
| D-SE-01 | `/login` 实测被重定向到 `/chat`，截图为应用壳而非登录页 | 桩对公共页也返回了 `refresh` 200，路由守卫判定已登录 | 桩增加 `anonymous` 模式（`refresh` 401），公共页场景显式开启 |
| D-SE-02 | 操作记录场景截图空白 | 采集用了 `/audit`，真实路由是 `/settings/audit` | 改路由 |
| D-SE-03 | 骨架块计数恒为 0，`blocks` 断言假失败 | 探针找 `span[aria-hidden]`，而骨架块未打标 | 给 `Skeleton` 各块加 `data-skeleton`，探针改为计数该属性 |
| D-SE-04 | 组件里用了 `--as-space-10`、`--as-font-size-xs` 两个不存在的令牌 | 令牌档位记错（实际 space 无 10、字号最小为 sm 12） | 改为 `--as-space-8` / `--as-font-size-sm`；被 `design_token_guard`/`typography_guard`/`spacing_mode_guard`/`positioning_guard` 四个守卫同时抓到 |
| D-SE-05 | 对话页两处 `ChatComposer` 只有一处传 `sendBlockedReason`，首页入口无原因 | 改动漏了第二处调用点 | 两处都传，截图证据 `linked=true` 复核 |
| D-SE-06 | `chat_send_blocked_reason.png` 与 `long_list_conversations.png` 字节相同 | 两场景共用 100 条会话桩，画面完全一致，等于伪造第二份证据 | 对话页场景改为 3 条会话，`visual_baseline_guard` 的「同图异名」断言随即转绿 |
| D-SE-07 | 桌面侧栏折叠后 64px 导轨内完全没有品牌（`display: none`） | 整条 140px 字标放不进 64px，早期按「放不下就隐藏」处理 | 从同一字标裁出 64×64 图形标，折叠态渲染 `variant="glyph"`（24px），新增第 11 例守卫与 `sidebar_collapsed_glyph` 场景 |
| D-SE-08 | 图形标首采实测盒为 `0x24`，肉眼几乎不可见 | `.asset { width: auto; max-width: 100% }` 在 shrink-to-fit 容器里把宽度算成 0 | `.asset` 只保留 `display: block; flex: none`，宽度由属性与固有比例决定，复采 `24x24` |
| D-SE-09 | 折叠场景断言在加入空态图形标后转红（`oneAsset=false`） | 探针在全页计品牌资产，空态那枚也被计入 | 探针收敛到导轨 `[aria-label="侧栏"]` 作用域内计数，同时给对话场景加 `homeBrand` 断言 |
| D-SE-10 | 折叠导轨里品牌链接实测 `24x24` 的图挂在 **0 宽** 的 `<a>` 上，且面板按钮压在图形标右侧 12px | 64px 内一行放不下 24+12+36（加内边距需 72），`.brand` 无 `flex: none` 被压成 0 宽；先前只断言「只 1 张可见资产 + 无横向溢出」，量与 0 宽都测不出来 | 头部改竖排（`flex-direction: column`、`gap: space-4`），`.brand { flex: none }`；探针增加 `brandWidth`、`toggleInRail`、盒子相交三项断言 |
| D-SE-11 | 主内容区顶部栏的移动端抽屉按钮与桌面折叠按钮都没有 `::after` 热区，粗指针下仅 36×36 | 两个按钮不在 `hit_target_guard` 的登记表里，守卫按登记表跑，等于没被覆盖 | 两个按钮补 `::after`（浅 `tap-expand-sm` 48px、粗指针 `tap-expand-md` 56px）并登记进守卫，触控热区口径对全部图标按钮生效 |
