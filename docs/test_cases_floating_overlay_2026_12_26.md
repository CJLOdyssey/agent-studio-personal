# 浮层行为测试用例（2026-12-26）

对象：`agent-studio-personal` 前端全部浮层（会话更多菜单、侧栏用户菜单、待办「移动到…」、成果「更多」）。
判据来源：**外部企业常规**，不是本项目自定规范。

| 外部依据 | 对应结论 |
|---|---|
| Ant Design `autoAdjustOverflow` / Arco `autoFitPosition` / Floating UI `flip`+`shift`+`size` | 浮层默认「空间不足翻转、超出视口夹取、过高内部滚动」，且默认挂载到 body |
| WCAG 2.2 SC 1.4.10 Reflow | 内容不得在 320px 宽视口内被裁切而无法滚动到达 |
| WCAG 2.2 SC 2.5.8 Target Size (Minimum) | 被视口裁掉一半的菜单项实际点击区不足 24×24，等价于目标过小 |
| WAI-ARIA APG Menu Button 模式 | `aria-haspopup="menu"` + `aria-expanded`，`Esc` 关闭并把焦点还给触发器 |

## 一、静态用例（`vitest run apps/web/src/lib`）

| ID | 用例 | 断言 | 结果 |
|---|---|---|---|
| FO-01 | 首选侧空间足够 | 保持 `bottom`，`top = anchor.bottom + gap`，不翻转不夹取 | 通过 |
| FO-02 | 首选侧不足、对侧更宽裕 | 翻到 `top`，`flipped=true`，`top = anchor.top - gap - height` | 通过 |
| FO-03 | `align=end` 对齐触发器右缘 | `left = anchor.right - width` | 通过 |
| FO-04 | 触发器贴近右边界 | 面板左移到 `viewport.width - width - edge`，不越界 | 通过 |
| FO-05 | 触发器贴近左边界 | 面板右移到 `edge` | 通过 |
| FO-06 | 下方不足、上方更宽裕且仍不足 | 翻到 `top` + `maxHeight` + `overflowY:auto` | 通过 |
| FO-07 | 两侧同样紧张 | 保持首选侧，只夹取高度，底部仍在视口内 | 通过 |
| FO-08 | 面板高于视口 | 高度被夹到视口内，`top ≥ edge` 且 `top + maxHeight ≤ viewport - edge` | 通过 |
| FO-09 | `matchAnchorWidth` | 宽度等于触发器宽度 | 通过 |
| FO-10 | 菜单容器必须走 `FloatingPanel` | 除 `floating_panel.tsx` 外无 `role="menu"` / `role="listbox"` 字面量 | 通过（0 处） |
| FO-11 | 声明菜单的触发器必须用 `FloatingPanel` | `aria-haspopup="menu"` 所在文件必须引入组件 | 通过（4/4） |
| FO-12 | 浮层容器不得绝对定位 | `z-index: var(--as-z-popover)` 的规则内无 `position:absolute` 与字面 `top/right/bottom/left` | 通过（0 处） |
| FO-13 | 层级顺序 | `modal < popover < toast`（900 < 950 < 1000） | 通过 |
| FO-14 | portal 与坐标系 | 组件使用 `createPortal(..., document.body)`，hook 输出 `position: fixed` | 通过 |

测试文件：`apps/web/src/lib/floating_layout.test.ts`（9 例，纯几何）、`apps/web/src/lib/floating_overlay_guard.test.ts`（5 例，结构守卫）。

## 二、浏览器用例（`node scripts/floating_overlay_capture.mjs`）

采集：`docs/visual_baselines/floating_overlay/`，6 张 PNG + `capture_results.json` + `meta.json`，`deviceScaleFactor=2`。
每例断言四件事：面板存在、`position === 'fixed'`、`parentElement === body`、rect 四边都在视口内（±1px）。

| ID | 场景 | 视口 | 实测 rect（top/left/right/bottom） | 点击是否落到菜单项 | 截图 |
|---|---|---|---|---|---|
| FO-V1 | 会话列表第 30 项「更多」菜单 | 1280×800 浅色 | 658 / 131 / 259 / 726 | 是（打开重命名弹窗并回填原标题） | `sidebar_last_item_menu.png` |
| FO-V2 | 同上，短视口 | 1280×560 浅色 | 418 / 131 / 259 / 486 | 未测（仅几何） | `sidebar_last_item_menu_flip.png` |
| FO-V3 | 侧栏用户菜单 | 1280×800 浅色 | 531 / 16 / 263 / 712 | 是（跳转 `/settings`） | `sidebar_user_menu.png` |
| FO-V4 | 用户菜单，短视口 + 深色 | 1280×560 深色 | 291 / 16 / 263 / 472 | 未测（仅几何） | `sidebar_user_menu_flip.png` |
| FO-V5 | 看板首张卡片「移动到…」 | 1280×800 浅色 | 469 / 330 / 442 / 542 | 是（PATCH 请求 `status=doing` 实际发出） | `workspace_move_menu.png` |
| FO-V6 | 成果预览弹窗内「更多」 | 1280×800 浅色 | 444 / 742 / 898 / 489 | 是（打开「历史版本」对话框） | `workspace_artifact_more_menu.png` |

FO-V6 的意义：面板挂在 body 且层级 950，模态层 900 —— 菜单画在对话框之上；若仍用旧的 500 层，菜单会被遮罩和对话框盖住。

## 三、过程中发现并修掉的缺陷（可复现）

| ID | 现象 | 根因 | 证据 |
|---|---|---|---|
| D-FL-01 | 三处浮层全部渲染成 `position:absolute`，相对触发器定位，祖先 `overflow:hidden` 会裁切，无法感知真实视口 | 无浮层定位逻辑，纯 CSS 定位 | 改前 `.menu { position:absolute; top:calc(100%+4px) }`、`.userPop { position:absolute; bottom:calc(100%+8px) }`、`.movePopover`、`.artifactMorePopover` 四处 |
| D-FL-02 | 面板首次挂载时作为 body 普通子元素被撑到 body 宽度，测量出 `width≈1280`，`left` 被夹到 8px，菜单跑到屏幕左边 | 先渲染后测量，没有隐藏首帧 | 修复前 `inline: top: 469.328px; left: 8px`（触发器 `left=330`）；截图 `sidebar_last_item_menu.png`（旧）菜单贴在侧栏左缘 |
| D-FL-03 | `placement` 传对象字面量，`useLayoutEffect` 依赖对象引用，每次 commit 重测并 setState，触发 React 更新深度上限，整页落入错误边界 | effect 依赖了对象而不是基本值 | 修复前 4 个场景截图全部为「页面暂时无法显示」兜底页 |
| D-FL-04 | 对话框以 transform 入场时首帧 rect 与终态差 200px，菜单因此错位；之后不再重测 | 只监听 resize/scroll | 修复前 FO-V6 `right=898` 与按钮右缘相差 200px |
| D-FL-05 | 浮层层级 500 低于模态 900，模态内菜单会被盖住 | 缺少 popover 层令牌 | 令牌新增 `z_index.popover = 950` 后 FO-V6 显示在对话框之上 |

## 四、未覆盖 / 已知边界

1. 移动端抽屉内的浮层未单独取景（抽屉宽度 <768 时菜单会自动夹取，逻辑同 FO-V5，未实拍）。
2. 键盘路径仅覆盖 `Esc` 关闭与焦点回触发器（由 `FloatingPanel` 内置）；`↑/↓` 在菜单项间移动尚未实现 —— 当前菜单项均为原生 `button`，Tab 可达，但不符合 APG 的 roving tabindex 可选增强。属公开偏离，改判条件：出现键盘用户实际导航诉求即补。
3. 触摸长按不触发菜单（桌面 hover 入口为主），移动端入口走页面内按钮。
