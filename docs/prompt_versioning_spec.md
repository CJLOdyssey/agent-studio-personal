# 提示词模板版本化引用（现行）

> 适用：`resources` 表 `type='prompt'` 的模板资源、`agents.prompt_id` 绑定关系，以及对话 / 重试 / 试运行三处运行时解析。与 `prompt_agent_tool_spec.md`、`business_rules.md` 冲突时，本文件优先，且须同步改那两份的口径。

## 0. 结论

1. 模板正文**不可变**：每次编辑生成新版本，历史只增不删；`resources.version` 从"乐观锁计数"升格为版本号。
2. 绑定**记录版本**：`agents` 增加 `prompt_version`，存绑定那一刻的模板版本，不把正文抄进 `system_prompt`。
3. 升级**显式发生**：模板改版不自动影响已绑定智能体；提供「模板现有 vN，升级？」提示与 `prompt-upgrade` 动作。
4. 回退链固定为：记录版本 → 当前版本（历史缺失时） → `system_prompt`（模板停用 / 删除 / 渲染为空时） → 默认助手提示词。
5. 不做环境 label（`production`/`staging`）与 A/B 分流：个人版无多环境部署，只保留"版本 + 显式升级"这一层语义。

## 1. 现状切口（实测，非推断）

| 事实                                                                                   | 位置                                                                                         |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `resources.version` 已存在，编辑时 `version = version + 1`，但无历史表，旧正文不入库   | `apps/api/src/resources/resources_service.ts:2181`、`apps/api/migrations/0013_agents.sql:13` |
| `agents.prompt_id` 有 FK 到 `resources(id, user_id)`，`ON DELETE SET NULL (prompt_id)` | `apps/api/migrations/0013_agents.sql:52-53`                                                  |
| 运行时只按 `prompt_id + status='enabled'` 取当前 `content`，无版本参数                 | `apps/api/src/chat/chat.service.ts:1074-1087`                                                |
| `PATCH /resources/:id` 的 UPDATE 无 version 条件，并发编辑无保护                       | `apps/api/src/resources/resources_service.ts:2181-2184`                                      |
| 前端 `prompt_id` 只出现在类型与测试，智能体详情页无绑定入口                            | `apps/web/src/api/api_types.ts`、`agents_pages.test.tsx`                                     |

## 2. 行业坐标（2026-12 检索，标注来源与等级）

| #   | 事实                                                                                                                       | 来源                | 日期       | 等级 |
| --- | -------------------------------------------------------------------------------------------------------------------------- | ------------------- | ---------- | ---- |
| 1   | prompt 是命名制品，每次保存生成 commit（hash），旧 commit 永不覆盖；tag 是可移动指针，代码引用 `name:tag` 或 `name:commit` | LangSmith 官方文档  | 现行       | A    |
| 2   | versions 不可变（1,2,3…）+ labels 指针（`production`/`latest`），生产代码引用 label，回滚即把 label 指回旧版               | Langfuse 官方文档   | 2026-09-03 | A    |
| 3   | `prompt: {id, version, variables}`，id 指向最新发布版，可显式锁定 version                                                  | OpenAI 官方文档     | 现行       | A    |
| 4   | 应用内 prompt 编辑带版本历史、一键回滚与环境隔离                                                                           | Dify                | 2025-11-12 | B    |
| 5   | 托管 prompt 对象正在被收回：`v1/prompts` 计划 2026-11-30 关闭，官方建议把提示词移回代码库管理                              | OpenAI 弃用记录转述 | 2026-11-18 | B    |

第 5 行是本方案不做完整 registry 的依据：连平台方都在削托管层，个人版只取"不可变版本 + 锁定 + 显式升级"，不铺 label / 环境 / A/B。

## 3. 数据模型

迁移 `apps/api/migrations/0023_resource_versions.sql`：

```sql
CREATE TABLE resource_versions (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  resource_id uuid NOT NULL,
  version     integer NOT NULL CHECK (version >= 1),
  name        varchar(30) NOT NULL,
  description varchar(200) NULL,
  content     text NOT NULL CHECK (char_length(content) <= 8000),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT resource_versions_unique UNIQUE (resource_id, version)
);
CREATE INDEX resource_versions_resource_idx ON resource_versions (resource_id, version DESC);

ALTER TABLE resource_versions ENABLE ROW LEVEL SECURITY;
CREATE POLICY resource_versions_owner ON resource_versions FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE agents ADD COLUMN prompt_version integer NULL CHECK (prompt_version >= 1);
```

- `resource_id` 故意不加 FK：资源被删除后历史仍留痕，用于审计"当时那句提示词是什么"。
- `resource_versions` 只 append，禁止 `UPDATE` / `DELETE`，由 §11 守卫强制。
- `agents.prompt_version`：`prompt_id IS NULL` 时忽略该列。

## 4. 写入侧

| 时机                   | 行为                                                                                                                                                                  |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 建模板                 | 主表 `version=1`，同事务 append v1                                                                                                                                    |
| 改内容 / 改名 / 改描述 | 可选 `expected_version`，事务内 `UPDATE ... WHERE id=$1 AND user_id=$2 AND version=$expected`；0 行返回 409 `RESOURCE_VERSION_CONFLICT`；成功 `version + 1` 并 append |
| 改 `status`            | 不产生版本（开关不是内容变更），运行时读主表                                                                                                                          |
| 删模板                 | 不删历史；主表删除后 `agents.prompt_id` 由既有 FK 置空                                                                                                                |

写入收口到单函数 `appendResourceVersion(client, userId, row)`，全仓只此一处写 `resource_versions`。

## 5. 读取侧：运行时解析状态机

`loadAgentPromptTemplate(userId, promptId, promptVersion)` 按序判定：

1. `prompt_id` 为空 → `system_prompt`
2. 主表行不存在 → `system_prompt`
3. `status='disabled'` → `system_prompt`
4. `(resource_id, prompt_version)` 命中历史 → 用该行 `content` 渲染 `{{description}}`
5. 未命中（迁移前或缺版）→ 用主表当前 `content`，打点 `prompt_version_missing_total`
6. 渲染为空串 → `system_prompt`
7. `system_prompt` 也为空 → `DEFAULT_ASSISTANT_PROMPT`

对话、重试、试运行三处调用点（`chat.service.ts:1864` 附近）必须共用同一解析函数，签名改动同步三处。

## 6. 契约

`packages/contracts/src/resources.ts` 增加：

```ts
export type PromptVersionRef = { prompt_id: string; prompt_version: number }
export type ResourceVersionSummary = {
  version: number
  created_at: string
  is_current: boolean
  name: string
  preview: string
}
```

校验：`prompt_version >= 1`；PATCH agent 同时给 `prompt_id` 与 `prompt_version` 时，须校验 `(prompt_id, prompt_version)` 存在且属于同一用户，否则 422。

## 7. API

| 方法  | 路径                               | 类型 | 说明                                                                   |
| ----- | ---------------------------------- | ---- | ---------------------------------------------------------------------- |
| GET   | `/resources/:id/versions`          | 新增 | 版本摘要列表，`is_current` 标最新                                      |
| GET   | `/resources/:id/versions/:version` | 新增 | 单版正文，只读                                                         |
| PATCH | `/resources/:id`                   | 变更 | 请求体加可选 `expected_version`                                        |
| GET   | `/agents/:id`                      | 变更 | 响应加 `prompt_version`、`prompt_latest_version`                       |
| PATCH | `/agents/:id`                      | 变更 | 支持写 `prompt_id` + `prompt_version`；换模板未给 version 则取当时最新 |
| POST  | `/agents/:id/prompt-upgrade`       | 新增 | 提到最新版本，返回 from/to，写审计                                     |

## 8. 前端

- 智能体详情：新增「提示词模板」选择器（只列 `enabled`），选中即 PATCH `prompt_id` + 当时最新 `prompt_version`；已绑定时展示「已绑定 v3 · 模板现有 v5」与「升级到 v5」，不自动跟随。
- 资源库编辑器：底部加「版本历史」抽屉（列表 + 只读正文预览，首版不做 diff）；保存带 `expected_version`，冲突提示「模板已被修改，请刷新后重试」。
- 界面变化按 `docs/visual_testing_strategy.md` 出改前 / 改后截图并等用户拍板。

## 9. 审计与观测

| 类型 | 内容                                                                                                     |
| ---- | -------------------------------------------------------------------------------------------------------- |
| 审计 | `agent.prompt_bind`（含 version）、`agent.prompt_upgrade`（from/to）、`prompt.version_create`（version） |
| 指标 | `prompt_version_missing_total`、`prompt_upgrade_total`、`prompt_binding_stale_total`                     |

## 10. 迁移与回填

```sql
INSERT INTO resource_versions (user_id, resource_id, version, name, description, content)
SELECT user_id, id, version, name, description, content
  FROM resources WHERE type = 'prompt'
ON CONFLICT (resource_id, version) DO NOTHING;

UPDATE agents a SET prompt_version = r.version
  FROM resources r
 WHERE a.prompt_id = r.id AND a.user_id = r.user_id AND a.prompt_version IS NULL;
```

存量绑定回填为迁移时刻版本，语义等价"用户在那时绑的"，不改写历史行为；迁移幂等。

## 11. 测试矩阵

| 层     | 用例                                                                                                                                                             |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 单元   | 状态机 7 分支逐一；`{{description}}` 渲染与空值；契约校验（version 越界、跨用户 version）                                                                        |
| 集成   | 建模板出 v1；连改两次出 v2/v3；`expected_version` 不符 409；绑定后改模板对话仍用旧版；升级后用新版；停用回退；删除回退；历史缺失回退并打点；RLS 跨用户读版本被拒 |
| 守卫   | 全仓 SQL 扫描：`INSERT INTO resource_versions` 仅允许出现在 `appendResourceVersion`；禁止 `UPDATE` / `DELETE resource_versions`                                  |
| 浏览器 | 绑定 → 改模板 → 出现「模板现有 vN」→ 升级 → 真实发消息验证用新版正文                                                                                             |
| 视觉   | 智能体详情选择器、资源库版本抽屉改前 / 改后各一组                                                                                                                |

## 12. 文档同步

| 文档                              | 改动                                                       |
| --------------------------------- | ---------------------------------------------------------- |
| `prompt_agent_tool_spec.md:30`    | 「仅作为素材、选中覆盖 `system_prompt`」改为版本化引用口径 |
| `business_rules.md:113`           | 覆盖确认规则改为「绑定即固定版本 + 升级需显式确认」        |
| `api_contract.md`、`openapi.yaml` | 新增三个端点与字段                                         |
| `backend_engineering_spec.md`     | 补 append-only 表与并发 409 口径                           |
| `README.md`                       | 登记本文件                                                 |

## 13. 落地批次

| 批次 | 内容                                                                        | 验证                   |
| ---- | --------------------------------------------------------------------------- | ---------------------- |
| 首批 | 迁移 0023 + 回填 + 写入侧 append + 并发 409 + 只写一处守卫 + 集成测试       | 定向集成 + 守卫        |
| 次批 | 运行时按版本解析（三调用点）+ 契约字段 + 版本列表 / 详情 + `prompt-upgrade` | 定向单测 + 集成        |
| 末批 | 选择器 + 过期提示 + 升级按钮 + 版本抽屉 + e2e + 视觉拍板 + 文档同步         | build + 截图拍板 + e2e |

## 14. 取舍与风险

| 项                         | 决定 | 理由                                                                                    |
| -------------------------- | ---- | --------------------------------------------------------------------------------------- |
| 不做 label / 环境 / A/B    | 去掉 | 个人版无多环境；见 §2 第 5 行                                                           |
| 不做版本 diff              | 后置 | 首版只需"看得到历史 + 能升级"                                                           |
| 历史表不设 TTL 与容量上限  | 保留 | 单条 ≤8000 字符，个人版量级可承受                                                       |
| 资源删除后历史保留         | 保留 | 审计需要                                                                                |
| `prompt_version` 允许 NULL | 允许 | 兼容未绑定与迁移前数据，解析按 §5 回退                                                  |
| 与既有实时引用实现的关系   | 替换 | 现状是"实时跟随最新"，本方案改为"锁定版本 + 显式升级"，`chat.service.ts` 三处调用同步改 |

## 15. 验收口径

- 首批 / 次批：定向集成、单测、守卫全绿即算完成。
- 末批：必须先出改前 / 改后截图，用户拍板通过才提交推送；未拍板不算验收。
