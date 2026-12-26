# 长列表渲染策略（CSS 级虚拟化）

## 1. 适用范围与判据

本项目所有列表接口的统一分页上限是 `limit.max(100)`（`chat_validation` / `notifications` / `projects` / `settings` / `artifacts` 一致），聊天消息一次取 100 条且不提供「加载更早」。因此单个请求不会返回上万行，但**累积型列表**（支持「加载更多」，DOM 会持续增长）在长会话使用后行数无上限：

| 列表 | 累积方式 | 是否打标 |
| --- | --- | --- |
| 操作记录表格 | 分页游标累积 | 是（`table`） |
| 消息中心 | 分页游标累积 | 是（`row`） |
| 侧栏最近/全部会话 | 分页累积 | 是（`row`） |
| 知识库文档表 | 分页累积 | 是（`table`） |
| 知识库分块列表 | 分页累积 | 是（`row`） |
| 成果网格 | 分页累积 | 是（`grid`） |
| 知识库卡片网格 | 分页累积 | 是（`grid`） |
| 对话消息流 | 一次 100 条，无更早 | **否**（见 §3） |

## 2. 实现方式

`apps/web/src/styles/base.css` 统一声明，不在组件里各写一份：

```css
[data-long-list] > * {
  content-visibility: auto;
  contain-intrinsic-size: auto 64px;
}
[data-long-list='row'] > * { contain-intrinsic-size: auto 56px; }
[data-long-list='table'] > * { contain-intrinsic-size: auto 44px; }
[data-long-list='grid'] > * { contain-intrinsic-size: auto 96px; }
```

- `content-visibility: auto` 让浏览器跳过视口外子项的布局与绘制，滚动时按需重算；`contain-intrinsic-size` 提供占位高度，避免滚动条长度跳变（`auto <h>` 表示「记住上次实测高度，未测时用 h」）。
- 打标位置：`<tbody data-long-list="table">`（操作记录、知识库文档）、`<ul data-long-list="row">`（消息中心、侧栏两处、分块列表）、`<div data-long-list="grid">`（成果网格、知识库网格）。

## 3. 刻意不打标的场景

对话消息列表**不加** `data-long-list`。该列表依赖 `scrollHeight` 做「贴底自动滚动」与「历史向上加载保持锚点」，`content-visibility: auto` 会让未渲染子项的高度在测量时不可见，导致每次流式输出都重新贴底、顶部长内容滚动时跳动。该列表本身受 100 条上限约束，收益不足以抵掉这两个回归。

## 4. 为什么不用 JS 窗口化

窗口化（react-virtuoso / react-window 类）需要：固定或可测的行高、对滚动容器的完全接管、选中与复制文本的坐标映射、以及 `scrollToIndex` 与未读分隔线的协调。本项目四个列表分别是「表格 + 横向滚动」、「含多行文本的通知」、「含 hover 操作菜单的卡片网格」、「含分组标题的会话列表」，行高全部可变。引入后需要重写滚动锚定、选中态与键盘导航，风险显著高于收益；CSS 级方案零行为改变、可逐列表开关、可随时移除。

## 5. 改判阈值

出现以下任一情况时改为 JS 窗口化，并同步更新本节与用例集：

1. 单个列表实测同屏外子项超过 **2000** 个（此时纯 CSS 仍会保留节点，内存与可访问性树成本上升）；
2. 需要「跳转到第 N 条 / 总条数 %」这类依赖全量测量的功能；
3. 行高需要动画展开（`content-visibility` 与高度过渡互相拉扯）；
4. 移动端实测滚动掉帧（连续 3 帧 > 16.7ms）且定位到子项布局。

## 6. 验收方式

`scripts/state_expression_capture.mjs` 的 `long_list_conversations` 场景注入 100 条会话，在真实构建产物上读取计算样式并断言：

- 列表存在且 `data-long-list="row"`；
- 子项数 ≥ 100；
- 子项 `contentVisibility === 'auto'`；
- `containIntrinsicSize` 含 `56px`。

任一不满足即该场景失败，不写截图。
