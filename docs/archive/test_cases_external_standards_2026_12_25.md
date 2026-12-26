# 外部规范复查用例集（WCAG / ARIA APG / ASVS / Web Vitals）

执行环境：本机云主机 `vite preview`（真实构建产物）+ 真实 Chromium（DPR 2）；接口侧用真实 Fastify 实例 `inject`。
判据来源：WCAG 2.2 AA、WAI-ARIA APG 1.2、OWASP ASVS 4.0.3、Core Web Vitals 基线、Ant Design 5 / Arco Design 现行文档。
截图目录：`docs/visual_baselines/external_standards/`；原始实测：同目录 `capture_results.json`。

优先级：**P0** 用户可感知错误或安全暴露，**P1** 违反标准但影响面有限。

## A. 数据表格语义（WCAG 1.3.1 / APG 表格模式）

| ID | P | 前置 | 步骤 | 预期 | 实测 |
| --- | --- | --- | --- | --- | --- |
| TC-ES-001 | P0 | 打开知识库详情页（有文件） | 检查每列首行的 `<th>` 属性 | 全部带 `scope="col"` | 6/6 带（修复前 0/6） |
| TC-ES-002 | P0 | 同上 | 检查 `<table>` 的可访问名称 | 有 `aria-label` 或 `aria-labelledby` | `知识库文件列表` |
| TC-ES-003 | P0 | 打开 `/models` | 同上两项 | 表头带 scope、表格有名 | 6/6 带，`模型列表` |
| TC-ES-004 | P0 | 打开 `/settings/audit` | 同上两项 | 表头带 scope、表格有名 | 4/4 带，`操作记录` |
| TC-ES-005 | P1 | 打开 `/usage`（两张表） | 同上两项 | 既有 `aria-label` 保留 | 通过（修复前即合规） |
| TC-ES-006 | P1 | 静态检查 | 源码里出现的每个 `<th>` 是否都带 scope | 无裸 `<th>` | `table_semantics_guard` 断言通过 |
| TC-ES-007 | P1 | 守卫自检 | 构造 `<th>` 与 `<th scope="col">` 两个样本喂给判别函数 | 前者被标记、后者通过 | 通过（证明模式未失效） |
| TC-ES-008 | P1 | 守卫回归 | 把某 `<th scope="col">` 改回裸 `<th>` 后跑守卫 | 必须有用例变红 | 变红（已复现后还原） |

## B. 可滚动容器键盘可达与焦点可见（WCAG 2.1.1 / 2.4.7 / 1.4.11）

| ID | P | 前置 | 步骤 | 预期 | 实测 |
| --- | --- | --- | --- | --- | --- |
| TC-ES-009 | P0 | 打开知识库详情页 | 从页面顶部连续按 Tab | 能停在表格容器上 | 第 6 步到达 |
| TC-ES-010 | P0 | 容器已聚焦 | 截图并读 `outline` | 截图中能看到完整焦点环 | `solid 2px rgb(51,112,255)`，浅色截图可见蓝框 |
| TC-ES-011 | P0 | 切深色主题重跑 009/010 | 同上 | 深色下焦点环同样可见且对比足够 | `rgb(74,130,255)`，深色截图可见 |
| TC-ES-012 | P0 | 打开 `/settings/audit` | 连续按 Tab | 能停在操作记录表容器上 | 第 7 步到达，浅/深均可见环 |
| TC-ES-013 | P1 | 容器已聚焦 | 按 Shift+Tab / Tab 离开 | 焦点正常进出，不陷入陷阱 | 通过 |
| TC-ES-014 | P1 | 390×844 视口打开知识库详情页 | 读容器 `scrollWidth`/`clientWidth` | 溢出为真且可键盘滚动 | `688 > 338`，`overflows=true` |
| TC-ES-015 | P1 | 1440 视口同页 | 同上 | 记录是否溢出（决定是否需要停靠） | `760 = 760` 不溢出，仍保留可聚焦（见复查报告 §5 权衡） |
| TC-ES-016 | P1 | 读屏/自动化 | 检查容器 `role` 与 `aria-label` | `region` + 说明可横向滚动的名称 | `region` + `知识库文件列表，可横向滚动` |

## C. 接口安全响应头（OWASP ASVS 14.4）

| ID | P | 前置 | 步骤 | 预期 | 实测 |
| --- | --- | --- | --- | --- | --- |
| TC-ES-017 | P0 | 真实 Fastify 实例 | 请求任一 200 接口 | 6 类头齐全 | `nosniff`/`no-referrer`/`DENY`/CSP/`Permissions-Policy`/`CORP` 齐全 |
| TC-ES-018 | P0 | 同上 | 触发 500 错误路径 | 错误响应同样带头 | 通过（无遗漏分支） |
| TC-ES-019 | P0 | 同上 | 读 CSP 值 | 无 `unsafe-inline`/`unsafe-eval`/`frame-ancestors *` | 通过（三道否定断言） |
| TC-ES-020 | P1 | 读代码 | 检查 HSTS 归属 | 应用层不下发，理由书面说明 | 模块注释写明由 TLS 终止层承担 |
| TC-ES-021 | P1 | 检查既有分支 | artifacts 下载的 `nosniff` 是否被覆盖 | 保留 | 通过 |
| TC-ES-022 | P1 | 静态检查 | 是否存在绕过全局钩子的路由 | 无 | 钩子在 `onRequest` 统一注入 |

## D. 首屏体积与分包（Core Web Vitals 基线）

| ID | P | 前置 | 步骤 | 预期 | 实测 |
| --- | --- | --- | --- | --- | --- |
| TC-ES-023 | P0 | 取拆分前构建产物 | 读 `index.html` 引用的 JS/CSS 总大小 | 记录基线 | JS 1,057.74 KB（gzip 304.40）+ CSS 264.35 KB（gzip 37.23） |
| TC-ES-024 | P0 | 当前构建产物 | 同上 | 首屏 JS ≤500 KB、CSS ≤120 KB | 354.9 KB / 43.6 KB，PASSED |
| TC-ES-025 | P0 | 同上 | 检查任一 JS chunk | 单块 ≤500 KB | 最大 `vendor-react` 243.1 KB |
| TC-ES-026 | P0 | 未登录访问 `/login` | 记录网络请求的 chunk | 不加载任何业务页 chunk | `businessChunksLeaked: []` |
| TC-ES-027 | P1 | 访问 `/knowledge/:id`、`/models`、`/settings/audit` | 记录 chunk | 各自按需加载对应页 chunk | 分别命中 `knowledge_detail_page` / `models_page` / `audit_page` |
| TC-ES-028 | P1 | 冷启动切路由 | 观察切换瞬间 | 有兜底提示且不跳动 | `role="status"` 提示 + 预留 60vh |
| TC-ES-029 | P1 | CI | 检查 `quality-gate` 是否执行体积门禁 | 有独立步骤且输出明细 | CI run `51803885255` 输出 `bundle budget: PASSED` |

## E. 动效令牌与减少动效（设计系统惯例 + WCAG 2.2.2）

| ID | P | 前置 | 步骤 | 预期 | 实测 |
| --- | --- | --- | --- | --- | --- |
| TC-ES-030 | P1 | 源码 | 扫 `transition` 声明中的字面时长 | 0 处 | 修复前 10 处，现 0 处 |
| TC-ES-031 | P1 | 源码 | 检查时长是否引用三档令牌 | 全部引用 | `--as-duration-fast/base/slow` |
| TC-ES-032 | P1 | 系统开启减少动效 | 打开智能体试运行面板 | 呼吸点与闪烁光标停止 | `animation: none`，面板去过渡 |
| TC-ES-033 | P1 | 同上 | 打开对话页观察加载指示 | 加载类动画保留（必要信息） | 保留，守卫中登记为例外并写明理由 |
| TC-ES-034 | P1 | 守卫自检 | 制造一处 `transition: 0.15s` | 必须报红 | 报红（已复现后还原） |
| TC-ES-035 | P1 | 守卫覆盖 | 统计全仓无限循环动画 | 每个都在登记表中 | 6 个全部登记 |

## F. 健壮性与误判纠正

| ID | P | 前置 | 步骤 | 预期 | 实测 |
| --- | --- | --- | --- | --- | --- |
| TC-ES-036 | P1 | 模型服务页 | 让接口返回缺 `budget` 字段 | 页面仍可用，不整页报错 | 修复前白屏进错误边界，修复后正常 |
| TC-ES-037 | P1 | 源码 | 检查所有 `target="_blank"` | 都带 `rel`（含隐含 noopener） | 5/5 带 `noreferrer`，此前"4 处缺 rel"的误判已推翻 |
| TC-ES-038 | P1 | 采集脚本 | 构造"主题未生效"的桩 | 采集必须失败而不是产出假深色图 | `assertTheme` 拦下（曾真实发生并修正） |

## 执行结果汇总

| 组 | 用例 | 结果 |
| --- | --- | --- |
| A 表格语义 | 001–008 | 8/8 通过；守卫 8 例 |
| B 键盘与焦点 | 009–016 | 8/8 通过（015 为已记录的权衡项） |
| C 安全头 | 017–022 | 6/6 通过；接口侧 3 例 |
| D 体积与分包 | 023–029 | 7/7 通过（含 CI 实跑） |
| E 动效 | 030–035 | 6/6 通过；守卫 8 例 |
| F 健壮性 | 036–038 | 3/3 通过（其中 2 条是误判纠正） |

界面证据共 11 张，位于 `docs/visual_baselines/external_standards/`，浅色/深色/移动端各带一张键盘焦点态。

## 未覆盖边界

- 采集全部在 `vite preview` + 桩接口上完成，不证明真实后端数据形态；真实数据形态由接口集成测试与浏览器 E2E 另行覆盖。
- 仅测 1440×900 与 390×844 两个视口（本轮目标是表格语义与滚动可达，跨尺寸矩阵在既有五视口审计中）。
- 读屏软件实机未测，`role`/`label`/`scope` 通过 DOM 断言与 axe 规则验证。
- 人类视觉签署不在本用例集范围，发布前须人工逐条签署。
