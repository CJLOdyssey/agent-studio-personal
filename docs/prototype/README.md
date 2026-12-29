# 原型基线目录

本目录只放两样东西：原型本体 `prototype_baseline.html`，和它的指纹/回流清单 `baseline_manifest.json`。
原型是视觉与交互的**唯一**判据，不允许在某次改造里私自另起一份「新原型」副本。

## 为什么要有指纹

原型是一份可被直接手改的单文件 HTML。改完之后如果不提醒，很容易出现三方漂移：
原型是新结构、生产还是旧结构、文档写着第三种结构，而没有任何记录能证明原型在某一刻长什么样。
`baseline_manifest.json` 把「这一版原型对应哪些实现、文档与守卫」固定下来。

## 改原型后的固定动作

1. **改原型**：只改 `prototype_baseline.html`，不生成副本。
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

## 模块切片 `slices/`

`slices/` 放**导出物**：把原型里某一模块单独摘出来形成的可独立打开的文件，用于讨论、评审与对照，**不是判据**。

- 判据永远只有 `prototype_baseline.html` 一份；切片与原型不一致时以原型为准。
- 切片可以比原型新（先在对切片里讨论，再回流原型），但回流完成后同名切片要重新导出，避免长期漂移。
- **切片配色不采纳**：切片自带的 `--color-accent:#1c4fc2` 与其多套 `:root` 只作结构参照，原型颜色一律用自家令牌（`--color-accent:#2156d0`，暗色 `#7da4ff`）。2026-12-29 拍板。

### 现有切片

| 模块                  | 文件                       | 来源                                                 |
| --------------------- | -------------------------- | ---------------------------------------------------- |
| 对话（首页 + 对话页） | `chat_only.html`           | 由原型派生，保留新建对话、最近对话与全部交互         |
| 我的工作              | `workspace_only.html`      | 由原型派生，只留「我的工作」入口                     |
| 我的智能体            | `agents_only.html`         | 由原型派生，含智能体详情视图                         |
| 资源库                | `resources_only.html`      | 由原型派生，只留「资源库」入口                       |
| 消息中心              | `notifications_only.html`  | 由原型派生，只留「消息中心」入口                     |
| 用量统计              | `usage_only.html`          | 由原型派生，只留用户菜单「用量统计」                 |
| 系统设置              | `settings_only.html`       | 由原型派生，含操作记录视图，只留用户菜单「系统设置」 |
| 知识库                | `knowledge_base_only.html` | 2026-12-29 知识库讨论版切片                          |

以上 7 份由 `node scripts/export_prototype_module_slices.mjs` 从 `prototype_baseline.html` 派生：锁定目标视图（其它模块视图一律弹回）、主导航与用户菜单只留目标模块入口，非对话切片同时隐藏「新建对话」与最近对话区；不改任何视图代码。原型基线改动后重跑该脚本刷新切片。

**入库口径**：`knowledge_base_only.html` 是不可重生的讨论稿，入库保留；其余 7 份派生切片由脚本本地生成、不入库（`.gitignore` 已排除），需要时跑 `node scripts/export_prototype_module_slices.mjs` 就地生成，避免把约 10MB 可再生导出物堆进仓库。
