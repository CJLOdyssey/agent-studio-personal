# 原型基线目录

本目录放原型本体 `prototype_baseline.html`、其指纹/回流清单 `baseline_manifest.json`，以及从 RagBase 定稿模块直接复用的知识库模块原型 `knowledge_base.html` 与模型服务模块原型 `model_service.html`。
原型是视觉与交互的**唯一**判据，不允许在某次改造里私自另起一份「新原型」副本。

## 为什么要有指纹

原型是一份可被直接手改的单文件 HTML。改完之后如果不提醒，很容易出现三方漂移：
原型是新结构、生产还是旧结构、文档写着第三种结构，而没有任何记录能证明原型在某一刻长什么样。
`baseline_manifest.json` 把「这一版原型对应哪些实现、文档与守卫」固定下来。

## 改原型后的固定动作

1. **改原型**：除知识库、模型服务模块外只改 `prototype_baseline.html`，不生成副本；知识库模块的唯一原型是 `knowledge_base.html`，模型服务模块的唯一原型是 `model_service.html`。`prototype_baseline.html?preview=knowledge` 与主导航知识库入口统一跳转到 `knowledge_base.html?pv=knowledge-base#/knowledge-bases`；`prototype_baseline.html?preview=models` 与主导航模型服务入口统一跳转到 `model_service.html?pv=model-service#/ai-services`。
2. **回流实现**：按改动影响的页面/组件改生产代码（结构、字段顺序、控件形态、默认态照搬；颜色字体图标文案仍走自家令牌体系）。
3. **回流文档与守卫**：更新受影响的规范（`page_inventory.md`、`component_spec.md`、`ui_system_spec.md` 等），必要时补或改守卫断言。
4. **截图拍板**：改前/改后截图比对，经产品负责人确认后才继续。
5. **登记指纹**：

```bash
node scripts/check_prototype_baseline.mjs --accept \
  --summary "知识库列表改双列卡片" \
  --pages "knowledge/列表,knowledge/详情" \
  --docs "docs/page_inventory.md,docs/ui_system_spec.md" \
  --guards "lib/knowledge_pages.test.tsx"
```

## 判据（CI 与本地同源）

`pnpm run check:conventions` 会执行 `node scripts/check_prototype_baseline.mjs`，判红条件：

| 条件           | 说明                                                             |
| -------------- | ---------------------------------------------------------------- |
| 指纹不一致     | 清单最后一条 `sha256` ≠ 原型文件当前 `sha256` = 改了原型没登记   |
| 变更缺回流清单 | `kind: change` 的记录必须有非空 `backflow.pages / docs / guards` |
| 指纹重复       | 同一版原型登记两次，等于伪造一次变更                             |
| 空清单         | 必须至少有一条 `kind: anchor` 的锚点记录                         |

`apps/web/src/lib/prototype_baseline_guard.test.ts` 用子进程调用同一脚本并做负向探针
（篡改指纹、清空回流清单、重复登记、空清单各应报红），确认判据不是空跑。

## 单模块预览（原型自带 `?preview=<module>`）

原目录下 `slices/`（9 个 `*_only.html` 薄壳与 `knowledge_base_only.html` 讨论稿）已于 2026-12-29 按用户拍板全部删除，不再有切片目录、导出脚本。2026-12-30 用户拍板知识库模块直接复用 RagBase 定稿模块，仓库内 HTML 为 `prototype_baseline.html` + `knowledge_base.html`（知识库唯一来源）；同日用户拍板模型服务也完全参考 RagBase 模型服务 HTML，新增 `model_service.html`（模型服务唯一来源）。

单模块查看由 `prototype_baseline.html` 的 `PREVIEW_MODULES` 参数表、`readPreviewLock()`、`applyPreviewChrome()` 与 `showView` 入口控制，由 URL 的 `preview` 参数触发；其中 `preview=knowledge` 跳转到直接复用的 `knowledge_base.html?pv=knowledge-base#/knowledge-bases`，`preview=models` 跳转到直接复用的 `model_service.html?pv=model-service#/ai-services`。不带参数时行为与既有原型完全一致。

| `preview` 值    | 模块                  | 锁定视图                 | 入口保留             |
| --------------- | --------------------- | ------------------------ | -------------------- |
| `chat`          | 对话（首页 + 对话页） | `chat`                   | 新建对话、最近对话   |
| `knowledge`     | 知识库                | `knowledge_base.html`（`?pv=knowledge-base#/knowledge-bases`） | 主导航「知识库」     |
| `models`        | 模型服务              | `model_service.html`（`?pv=model-service#/ai-services`） | 主导航「模型服务」   |
| `workspace`     | 我的工作              | `workspace`              | 主导航「我的工作」   |
| `agents`        | 我的智能体            | `agents`、`agent-detail` | 主导航「我的智能体」 |
| `resources`     | 资源库                | `resources`              | 主导航「资源库」     |
| `notifications` | 消息中心              | `notifications`          | 侧栏「消息中心」     |
| `usage`         | 用量统计              | `quota`                  | 用户菜单「用量统计」 |
| `settings`      | 系统设置              | `settings`、`audit`      | 用户菜单「系统设置」 |

- 直接带参数打开：`docs/prototype/prototype_baseline.html?preview=knowledge`（`file://` 亦可，会自动进入 `knowledge_base.html?pv=knowledge-base#/knowledge-bases`）；`preview` 值无法识别时按不带参数处理。
- 预览模式下初始化即裁剪入口：其它模块的导航项与用户菜单项不渲染（从 DOM 移除），非对话模块同时不渲染「新建对话」、搜索框与最近对话区；任何对其它模块视图的 `showView` 调用一律弹回本模块默认视图。
- 新增 / 改名模块时同步原型内的 `PREVIEW_MODULES` 与上方表格；被用户指定直接复用 RagBase 的模块（知识库、模型服务）不再维护第二套实现，以独立复用 HTML 为唯一来源。
