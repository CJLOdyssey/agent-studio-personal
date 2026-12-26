# 颜色表面体系用例（2026-12-26）

判据来自外部通用体系，不取自本项目样式表：Ant Design / Arco `colorBgContainer` 与 `colorFill*` 分工、Material 3 surface 与 state layer 分工、WCAG 2.2 AA 1.4.3 对比度按真实表面计算。

## 1. 结构断言（`apps/web/src/lib/neutral_surface_guard.test.ts`）

| 编号 | 级别 | 断言 | 期望 |
|---|---|---|---|
| NS-01 | P0 | 扫描全部 `*.css`（排除 `tokens.css`），对每个「选择器不含状态伪类」的规则检查 `background` | 不出现 `--as-color-surface-hover` / `--as-color-surface-pressed` |
| NS-02 | P0 | `styles/tokens.css` 仍导出 `surface-hover` / `surface-pressed` / `surface-raised` | 三档同时存在（状态反馈与静态分区不能互相顶替） |
| NS-03 | P0 | `.sendBtn:disabled`（`features/chat/chat_page.module.css`） | `background: surface-card` + `border: 1px solid border`，不是灰底灰字 |
| NS-04 | P1 | `.attachTrigger` | 白底 + 1px 描边 + 灰字，不是实心灰圆 |
| NS-04b | P1 | `.pickerTrigger`（模型选择） | `background: transparent` + `border: 0`；只有 `:hover`/`[aria-expanded=true]` 才给 `surface-hover` |
| NS-10 | P0 | 图标色语义层 | `icon-default/muted/on-accent/disabled` 浅深各一档；`icon-on-accent` 两主题均为 `#ffffff` |
| NS-11 | P0 | 实底规则（accent/danger/success/warning solid、surface-inverse） | 必须自带 `color`（纯形状选择器白名单除外），否则深色图标压在深底上不可见 |
| NS-12 | P0 | 白图标位置 | `icon-on-accent` 只允许出现在实底规则内，白底不许出现 |
| NS-13 | P1 | 图标按钮注册表 | `.attachTrigger/.collapseBtn/.menuBtn/.close/.moreBtn/.attRemove/.kbBack/.searchIcon` 必须读 `icon-*` |
| NS-14 | P1 | 字面色 | CSS `color:` 不许出现 `#fff`/`#ffffff`/`white` |
| NS-09 | P0 | `surface-sidebar` 与 `surface` 在浅/深两主题取值 | 完全相等（侧栏不再单独占一块灰底），且 `.sidebar` 有 `border-right: 1px solid border*` |

## 2. 界面证据

| 编号 | 视图 | 断言 | 证据 |
|---|---|---|---|
| NS-05 | `/chat` 空态 1280 浅色 | `+` 为白底描边圆按钮、模型/助手胶囊白底描边、发送按钮禁用但仍白底描边 | `visual_baselines/composer_attachments/composer_default_light.png` |
| NS-06 | `/chat` 折叠侧栏 1280 | 导轨只剩图形标；展开按钮在顶栏左上 | `visual_baselines/state_expression/sidebar_collapsed_glyph.png` |
| NS-07 | 表格页（知识库/模型/操作记录）浅深两色 | 表头为近白 `surface-raised`，与行白底只差一级明度；文字对比度按真实表面达标 | `visual_baselines/external_standards/*_table_*.png` |
| NS-08 | 字号标尺 8 视图 | 主/次/辅助三档文字在近白表面上的对比度仍 ≥4.5 | `visual_baselines/token_scale/*`（h1 15.78 / p 7.93 / button 6.35） |

## 3. 缺陷复盘

| 编号 | 现象 | 根因 | 修法 |
|---|---|---|---|
| D-NS-01 | 界面「整体发灰」 | 69 处把 `surface-hover`(#f2f3f5) / `surface-pressed`(#e5e6eb) 当静态实体填充 | 批量抬到 `surface-raised`(#f7f8fa)，跳过含状态伪类的规则 |
| D-NS-02 | 空态发送按钮是灰块，读起来像"不可用的灰" | 禁用态直接套 `surface-pressed` | 改白底 + 描边 + `text-muted` |
| D-NS-03 | `+` 与两个胶囊像被"按下"的按钮 | 基态用了按下灰 | 改白底 + 描边 |
| D-NS-04 | 规则修正后 `visual_baseline_guard` 报「两张不同名截图字节相同」 | `token_scale/login_mobile_dark` 与 `state_expression/login_brand_dark` 都用 390×844 深色登录页 | 字号标尺档改 360×800（最小常见 Android），两份证据不再重合 |
| D-NS-05 | 待办「已完成」行/卡是整块灰 | 完成态用灰表达语义 | 改「极浅 raised 混色 + 划线 + 弱化字色」 |
| D-NS-07 | 资源库选择项的勾选框选中后看不见勾（深色勾压在蓝底上） | `.checkboxChecked` 只设了 `background: accent-solid`，勾是 `currentColor` 继承下来的深色 | 补 `color: var(--as-color-icon-on-accent)`；同类 `.kbCheckboxChecked` 一并显式声明，并新增守卫禁止「实底不配 on 色」 |
| D-NS-06 | 左侧侧边栏整块 `#f7f8fa` 灰底，与白色主内容割裂 | `surface_sidebar` 单独指向 `neutral.100` | 浅色改 `neutral.50`(#ffffff)、深色改 `neutral.1000`(#141518)，层级交给 `border-right`；侧栏搜索框描边由 `border-subtle` 提到 `border` |

## 4. 未覆盖边界

- 暗色主题只在表格、字号、对话三类视图取景，其他页面未逐页截图。
- 灰阶仅收敛「静态填充」，未审查品牌方色板与状态色族的明度阶梯是否需要继续压缩。
- 人类视觉签署仍为 0，发布验收前需人工逐条确认。
