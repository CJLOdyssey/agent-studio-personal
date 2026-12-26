# 外部规范复查报告（企业通用标准口径）

复查对象：AgentStudio 个人版前端（`apps/web`）与接口服务（`apps/api`）。

复查口径：只用**外部通用标准**判定，不引用本项目自定规范的结论，也不以"我们一直这么写"为依据。项目内部文档只在修复后同步，不作为判定输入。

## 1. 采用的判据

| 体系 | 版本/来源 | 本报告用到的条款 |
| --- | --- | --- |
| WCAG | 2.2 AA | 1.3.1 信息与关系、2.1.1 键盘、2.2.2 暂停停止隐藏、2.4.7 焦点可见、1.4.11 非文本对比 |
| WAI-ARIA APG | 1.2 | 数据表格表头关联、可滚动区域命名、dialog 焦点管理 |
| OWASP ASVS | 4.0.3 | 14.4 安全响应头、5.3 输出编码 |
| Core Web Vitals / 前端性能基线 | web.dev | 首屏 JS 预算、单 chunk 体积、CLS |
| 设计系统惯例（Ant Design 5 / Arco Design） | 现行文档 | 动效时长令牌、`prefers-reduced-motion` 降级、图标按钮触控区 |
| Conventional Commits + TypeScript 工程基线 | 现行 | 提交粒度、静态检查、类型收窄 |

判定分三档：**P0 必修**（用户可感知的错误或安全暴露）、**P1 应修**（违反标准但影响面有限）、**不改**（标准不要求，或改动收益小于风险，附理由）。

## 2. 已合规项（抽样复核，不逐条列全）

| 条款 | 实测 |
| --- | --- |
| WCAG 2.4.1 绕过区块 | `app_shell.tsx` 有 `skip-link` → `#main-content`，`main` 带 `tabIndex={-1}` 且路由切换后获得焦点 |
| WCAG 2.4.2 页面标题 | `app_shell.tsx` 按路由写 `document.title`，jsdom 用例断言"模型服务 · AgentStudio" |
| APG dialog | `components/ui/modal.tsx`：`role="dialog"` + `aria-modal` + `aria-labelledby/describedby`、Tab 循环、Esc 关闭、关闭后焦点归还、`body` 滚动锁 |
| WCAG 1.3.1 表单标签 | `htmlFor` 123 处；`aria-describedby` 47 处；`aria-invalid` 44 处 |
| WCAG 4.1.3 状态消息 | `aria-live` 12 处，Toast 分 `status`/`alert` 两通道 |
| XSS | Markdown 走 `DOMPurify` + 标签/属性白名单（`lib/markdown.ts`），唯一 `dangerouslySetInnerHTML` 消费已清洗结果 |
| WCAG 2.4.7 焦点可见（常规控件） | `:focus-visible` 双环 `--as-focus-ring`；新增的滚动容器改用内嵌 outline（见 §3.6） |
| 动效降级 | `tokens.css` 在 `prefers-reduced-motion: reduce` 下把三档时长压到 0.01ms |

## 3. 修复项

### 3.1 数据表格表头缺 `scope`（WCAG 1.3.1，P1）

实测：全仓 27 个 `<th>`，其中 6 个（`knowledge_detail_page.tsx` 文件列表）没有 `scope`，其余 21 个已带 `scope="col"`。

修复：6 个表头补 `scope="col"`。守卫 `lib/table_semantics_guard.test.ts` 断言"源码里出现的每个 `<th>` 必须带 `scope`"，并内置判别自检（`<th>` 被标记、`<th scope="col">` 通过），避免守卫自身失效。

### 3.2 数据表格缺可访问名称（WCAG 1.3.1，P1）

实测：5 张表里 `usage_page` 两张有 `aria-label`，`knowledge_detail`、`models`、`audit` 三张没有。

修复：补 `aria-label`（"知识库文件列表""模型列表""操作记录"）。守卫断言每个 `<table>` 必须有 `aria-label` 或 `aria-labelledby`。

### 3.3 可横向滚动的表格容器键盘不可达（WCAG 2.1.1，P0）

实测：`knowledge.module.css .tableScroll`、`audit_page.module.css .tableScroll`、`models_page.module.css .tableWrap` 都是 `overflow-x: auto`，但容器无 `tabIndex`，键盘用户无法滚动。390 视口实测 `scrollWidth 688 > clientWidth 338`，即移动端确实需要横向滚动。

修复：三个容器补 `role="region"` + `aria-label`（"…，可横向滚动"）+ `tabIndex={0}`。

证据：在 `vite preview` 上真实按 Tab 走焦点序列，知识库页第 6 步、操作记录页第 7 步到达容器，且焦点指示可见（§3.6）。结果写在 `docs/visual_baselines/external_standards/capture_results.json` 的 `keyboardReach`。

### 3.4 接口响应缺企业基线安全头（OWASP ASVS 14.4，P1）

实测：`apps/api/src/main.ts` 的 `onRequest` 只设 `X-Request-Id`；除 `artifacts` 下载单独设 `nosniff` 外，其余响应没有 `X-Content-Type-Options` / `Referrer-Policy` / 帧嵌套策略 / 能力授权策略。

修复：新增 `apps/api/src/infra/security_headers.ts`，统一注入 `X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`X-Frame-Options: DENY`（与 `frame-ancestors 'none'` 并存，兼容旧浏览器）、`Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`、`Permissions-Policy`（禁用 camera/microphone/geolocation/payment/usb）、`Cross-Origin-Resource-Policy: same-origin`。

HSTS 不在应用层下发：它只在 HTTPS 响应生效且难以回退，由终止 TLS 的反向代理负责，理由写在模块注释里。

验证：`apps/api/src/infra/security_headers.test.ts` 用真实 Fastify 实例 `inject` 断言 200 与 500 两条路径都带头，并断言 CSP 不含 `unsafe-inline` / `unsafe-eval` / `frame-ancestors *`。

### 3.5 首屏单包超预算、无路由分割（性能基线，P0）

实测（`HEAD` 版本构建）：`index.js` 1,057.74 KB（gzip 304.40）+ `index.css` 264.35 KB（gzip 37.23），合计 1,289 KB，单文件已越过 500 KB 阈值并触发 Vite 警告。

修复：

- `lib/lazy_route.tsx`：`lazyRoute(loader, name)` 兼容本仓命名导出；`RouteFallback` 为 Suspense 兜底，`role="status"` + `min-height: 60vh`（不给 CLS 留口子）。
- `app.tsx`：除登录页外全部路由改懒加载；登录页保持同步导入（未登录首屏不额外付一次 RTT）。
- `vite.config.ts`：`manualChunks` 拆 `vendor-react` / `vendor-query` / `vendor-markdown` / `vendor`。
- `scripts/check_bundle_budget.mjs` + 根脚本 `bundle:check`：门禁断言首屏 JS ≤ 500 KB、首屏 CSS ≤ 120 KB、单 chunk ≤ 500 KB；已接入 CI `quality-gate`（`Build` 之后）。

结果：首屏 JS 354.9 KB（gzip ≈ 115 KB）+ CSS 43.6 KB（gzip ≈ 9 KB），合计降 69%。在真实构建产物上验证：未登录 `/login` 只拉入口组，业务页 chunk 计数为 0；`/knowledge/:id`、`/models`、`/settings/audit` 各自加载对应页面 chunk。

口径与维护约定见 `docs/performance_budget.md`。

### 3.6 滚动容器焦点环被祖先 `overflow: hidden` 裁剪（WCAG 2.4.7 + 1.4.11，P0）

复现：给容器 `tabIndex={0}` 后按 Tab 聚焦，`getComputedStyle` 有 `box-shadow`，但截图看不到任何焦点指示——`audit_page.module.css` 的卡片祖先带 `overflow: hidden`，把外扩 2px/4px 环裁掉了。读属性会误判为"已合规"，只有比对截图才暴露。

修复：`docs/design_tokens.json` 的 `focus` 段新增 `color`（`#3370ff`）/`color_dark`（`#4a82ff`），生成 `--as-focus-color`；`base.css` 为 `[role='region'][tabindex='0']:focus-visible` 使用 `outline: var(--as-focus-offset) solid var(--as-focus-color)` + `outline-offset: calc(-1 * var(--as-focus-offset))`，把环画在容器内侧。深色用亮蓝，满足 1.4.11 的 3:1。

证据：`docs/visual_baselines/external_standards/{kb_table_*,audit_table_*}_keyboard_focus.png` 与对应非焦点图字节不同，且 `capture_results.json` 记录 `focusIndicator: "solid 2px rgb(51,112,255)"`（浅色）/ `rgb(74,130,255)`（深色）。

### 3.7 动效时长字面值与装饰动画缺降级（设计系统惯例 + WCAG 2.2.2，P1）

实测：`transition` 声明里有 9 处字面时长（`0.15s` / `0.16s` / `0.08s`，分布在 `auth.css` 与 `pending_deletion_page.module.css`）与 1 处 `220ms`（`agent_trial_panel.module.css`）；`agent_trial_panel` 的 `.dots span`（1.1s 呼吸）与 `.cursor`（0.9s 闪烁）在 `prefers-reduced-motion: reduce` 下仍会跑，而对话页同类的 `.typingDots` / `.streamingCursor` 早已停用。

修复：字面时长全部换成 `var(--as-duration-fast|base|slow)`，缓动同步收敛到 `var(--as-ease-standard)`；`agent_trial_panel.module.css` 补 reduce 块停用两个装饰动画并去掉面板位移过渡。

守卫 `lib/motion_guard.test.ts`：断言 `transition` 声明内无字面时长；登记全部 6 个无限循环动画，装饰类必须在 reduce 块内被 `animation: none` 关掉，加载类（两个 spinner）作为例外登记并写明理由。

### 3.8 预算横幅深链可选链断裂导致整页进入错误边界（健壮性，P1）

复现：`features/models/budget_card.tsx` 的 `query.data?.budget.status` 只保护了 `data`，一旦响应缺 `budget` 字段，渲染期抛 `Cannot read properties of undefined`，`ErrorBoundary` 接手整页。

修复：改为 `query.data?.budget?.status`。这是契约之外的容错，理由写在行内注释：宁可少一条提醒，不要整页不可用。

## 4. 判定不改（附理由）

| 项 | 标准怎么说 | 为什么不改 |
| --- | --- | --- |
| `target="_blank"` 只有 `rel="noreferrer"`（5 处） | ASVS 要求防 `window.opener` 劫持 | `noreferrer` 已隐含切断 `opener`，现代浏览器行为一致；改写成 `noopener noreferrer` 只是显式化，不改变运行时行为，值不动 |
| 字号全部用 px（`html { font-size: 100% }`） | WCAG 1.4.4 要求文本可放大到 200% | 浏览器缩放对 px 同样生效，1.4.4 由缩放满足；Ant Design 主字号同样用 px。改 rem 会牵动 7 档令牌、全部样式与对比度守卫，回归面远大于收益 |
| 无 `forced-colors` 适配（0 处） | WCAG 1.4.1 只要求"不单靠颜色传达信息" | 现有状态表达已同时给文字（"成功/失败/已拦截"、`role` 与图标），满足 1.4.1；`forced-colors` 属加分项，列入后续观察 |
| 间距存在非 4/8 倍数硬编码（10px 18 处等） | 无外部标准条款约束间距栅格 | 属设计系统建议，非合规项；Arco/Ant 内部同样混用，收敛成本高、视觉回归风险大 |
| 会话/对话两个词并存（"会话"仅 2 处） | 无 | 这 2 处指**登录会话**（"刷新登录会话""原会话已退出"），与 172 处"对话"（conversation）是不同概念；强行统一会让术语失真 |
| 一个页面渲染多个 `<h1>`（chat / legal / reset） | HTML5 允许，WCAG 只要求标题层级可理解 | 实测均为条件分支互斥渲染，任一时刻页面上只有一个 `h1`，不是缺陷 |

## 5. 受限项（不在本轮可闭环范围）

| 项 | 状态 | 原因/前进条件 |
| --- | --- | --- |
| 人类视觉签署 0 条 | 未闭环 | 54 条基线目前全是 `agent visual review`（automated）；发布前必须由人工逐条签署，这是门禁而非技术债 |
| 前端错误上报（`window.onerror` / `unhandledrejection`） | 未实施 | 需要服务端接收端点、采样与脱敏策略，属新功能；当前仅有 `ErrorBoundary` 渲染兜底 |
| `index.html` 缺 `meta description` / OG 标签 | 未实施 | 对外公开运营的前置项（需最终站点描述与分享图），随对外发布一并处理 |
| 注销页时间显示类型 | 未实施 | `2027/01/24 10:00` 为 `Intl` 之外的固定格式，涉及本地化文案口径，等产品确认展示规范后再改 |

## 6. 证据索引

- 单测/守卫：`apps/web/src/lib/{table_semantics_guard,motion_guard,visual_baseline_guard,token_contrast_guard,design_token_guard,typography_guard,hit_target_guard}.test.ts`；接口侧 `apps/api/src/infra/security_headers.test.ts`
- 构建体积：`scripts/check_bundle_budget.mjs` 输出（CI 门禁步骤 `Frontend bundle budget`）
- 截图与实测：`docs/visual_baselines/external_standards/`（11 张，浅色/深色/移动端 + 键盘焦点态）与 `capture_results.json`
- 证据采集脚本：`scripts/external_standards_capture.mjs`（跑在 `vite preview` 真实产物上，含主题生效自检）
