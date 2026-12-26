# 国际化（i18n）基础层与边界

## 1. 现状与目标

本产品当前只有简体中文一个语言包，无第二语言需求。本轮不做「全站文案抽取」，只建立**基础层**：把散落的 locale 常量与重复枚举词表收敛到一处，让后续增加语言时改动面可预期。

已收敛的内容（`apps/web/src/i18n/index.ts`）：

| 能力 | 说明 |
| --- | --- |
| `DEFAULT_LOCALE` | 唯一 locale 常量，`'zh-CN'` |
| `formatLocale()` | 供 `Intl.*` 与 `localeCompare` 使用的 locale 取值，页面不写字面值 |
| `t(key)` | 字典查询；缺 key 时**回退为 key 本身**，便于测试与线上发现遗漏，不静默返回空串 |
| `messages(keys)` | 批量取词，保持传入顺序 |
| 字典 | `todo.status.*`（7）、`todo.priority.*`（3）、`todo.repeat.*`（4）、`run.status.*`（5）、`common.*`（4） |

调用点：`lib/format.ts`（全部 `Intl` 调用）、`features/workspace/workspace_utils.ts`（待办状态/优先级）、`features/workspace/project_detail_page.tsx`（`PROJECT_TODO_STATUS` 改为复用 `TODO_STATUS_LABEL`）、`features/workspace/scheduled_tab.tsx`（运行状态）、`features/knowledge/knowledge_detail_page.tsx` 与 `features/usage/usage_page.tsx`（`localeCompare`）。

## 2. 明确不做的事

**业务长文案未抽取成字典。** 全站 JSX 内联中文文案在千条量级，抽取需要（a）为每条文案设计 key 名，（b）处理 JSX 内混排的 `<strong>`/`<code>` 与变量插值，（c）同步全部相关测试的 `getByText` 断言。在没有第二语言需求的前提下，这三步的回归风险大于收益，且会制造一批「key 名与中文一一对应」的伪抽象。

判定依据：企业常规做法是「有第二语言需求或多团队协作翻译时引入完整 i18n 框架」，否则只做 locale 与时区/数字格式收敛。本项目的数字、金额、时间格式已在 `lib/format.ts` 统一，这部分正是最容易被硬编码污染的区域。

## 3. 增加第二语言时的迁移顺序

1. 在 `src/i18n/index.ts` 增加 `Locale = 'zh-CN' | 'en-US'` 与 `messages: Record<Locale, Record<string, string>>`，`formatLocale()` 改为读当前 locale 状态。
2. 按页面迁移（一次一页，页面级测试同步改断言）：外壳与导航 → 认证/协议 → 设置 → 对话 → 知识库 → 模型 → 工作台/成果 → 操作记录/用量。
3. 每迁移一页，把该页的 `getByText('中文')` 改为 `getByRole(...)` 或 `t('key')` 取值，避免断言绑死译文。
4. 服务端错误码文案：后端返回 `code`（如 `MODEL_NOT_CONFIGURED`），前端按 code 查字典，**不要**翻译 `message` 字符串。
5. 日期/金额/字节的本地化只经 `lib/format.ts`，不在页面里新写 `Intl` 实例。

## 4. 约束（由守卫强制）

`apps/web/src/i18n/i18n_guard.test.ts`（5 例）：

- `DEFAULT_LOCALE` 只在 `src/i18n/index.ts` 出现；
- `t()` 对缺失 key 返回 key 本身；
- `messages()` 保持传入顺序；
- 除 `src/i18n/index.ts` 外，`apps/web/src` 不得出现字面 `'zh-CN'`；
- 待办状态词表只有一处定义（`TODO_STATUS_LABEL`），`PROJECT_TODO_STATUS` 必须是它的别名而非第二份。

`lib/format.test.ts` 另有一条结构守卫：组件内不得裸调 `toLocaleString`。

## 5. 已知边界

- `run.status.running` 的字典值定为「运行中」，与既有界面一致；历史上后端枚举曾用 `running`/`in_progress` 两种写法，字典按现有 UI 口径取值，新增枚举时必须同时补字典并在 `i18n_guard` 里登记。
- `RTL`（阿拉伯语/希伯来语）未做任何准备：CSS 中 `left/right` 定位与 `direction` 未逻辑化。如未来需要 RTL，须先完成定位体系逻辑属性化（`inset-inline-start` 等），这是一次独立改造，不属于文案抽取范围。
- 复数形式（`one/other`）未建模；当前语言无需复数的量词规则，增加英语时需在 `t()` 内引入 `Intl.PluralRules`。
