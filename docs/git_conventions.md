# Git 分支、提交与协作规范

> 版本：v1.0（2026-12-22）
> 适用范围：本项目全部 Git 操作，包括分支、提交信息、合并请求（PR）、标签与发布记录。
> 配套规范：`code_comment_conventions.md`（代码注释与全项目过程引用红线）。

## 1. 总原则

1. **提交信息描述产品与工程事实，不描述开发管理过程。** 标题与正文说明改了什么、为什么改、影响什么，不写任务编号、里程碑、执行轮次或验收流程。
2. **非必要不得引入开发过程外部描述或引用。** 仓库内任何项目产物（提交、分支、代码、注释、UI 文案、测试、脚本、配置、文档）都不得引入与交付价值无关的开发过程描述；具体红线见第 3 节与 `code_comment_conventions.md`。
3. **可追溯性由账本承担，不由 Git 元数据承担。** 任务进度、验收证据、提交 SHA 与 CI 结果统一记录在 `docs/execution_progress.md`；Git 提交本身保持业务语义清晰，不依赖内部计划文档才能读懂。
4. **小步、可复盘、可回滚。** 一个提交只解决一个内聚变更；避免混合无关重构、格式化和功能修改。

## 2. 分支命名与权限

| 分支 | 用途 | 规则 |
|---|---|---|
| `main` | 生产发布分支 | 只接受经人类批准的发布合并；禁止自动化直接推送、禁止 force push |
| `develop` | 集成分支 | 日常开发提交与自动化执行推送的目标；必须通过远程 CI 必需检查 |
| 特性/修复分支（按需） | 独立开发或评审 | `<type>/<short_description>`，例如 `feat/knowledge-search-config`、`fix/document-retry-state` |

- `<type>` 仅使用：`feat`、`fix`、`docs`、`test`、`refactor`、`perf`、`chore`、`ci`、`build`。
- `<short_description>` 只使用小写英文字母、数字、连字符（推荐），语义化描述变更内容；长度建议 ≤ 40 字符。
- 禁止在分支名中使用中文、空格、括号、emoji 或内部管理编号（如 `M1`、`M3-07`、`AC-31`、`D12`、`V-01` 等）。
- 禁止 force push、`git reset --hard` 覆盖远端共享历史；禁止删除受保护分支；禁止未经授权合并 `main`。
- 不提交密钥、`.env`、测试凭据、大体积构建产物或临时文件；提交前确认 `git status` 干净、无未解释文件。

## 3. 过程引用红线

### 3.1 禁止出现在 Git 元数据中的内容

以下内容属于开发管理过程描述，**非必要不得写入分支名、提交标题、提交正文、提交尾注或 PR 标题/描述**：

- 里程碑、阶段、任务、验收、设计文档、提示词、追踪矩阵等内部编号：如 `M0`–`M5`、`M1-02`、`M3-07`、`AC-31`、`D12`、`D15`、`V-01`、`E01`–`E03`、`G00`–`G02`、`N01`–`N03`、`TD-YYYYMMDD-xx`。
- 自动化执行过程用语：如“本轮”“上一轮”“下一任务”“执行账本”“定时心跳”“当前里程碑”“后续里程碑”“执行 AI”“验收轮次”“门禁通过/失败”。
- 内部进度文档路径或章节编号（如“见 E02”“按 D23”）；需要说明依据时，用自包含语义描述或引用对读者有意义的业务规则/接口契约文件路径（仅限必要场景）。
- 提交 SHA、CI run ID、PR/Issue 编号仅作为“提交正文中的验收元数据”出现时禁止；外部缺陷追踪链接仅在有真实外部 issue 且确有必要时放入尾注 `Refs:`。

### 3.2 必要性例外

仅以下情形视为“必要”，可使用对应标识，且应尽量放在正文/尾注而非标题：

- 外部缺陷或需求系统要求的引用：`Refs: #123`、`Closes: <url>`；不用于内部任务编号。
- 破坏性变更说明：`BREAKING CHANGE: <说明>`。
- 安全/合规要求必须注明的公告编号、CVE 编号、许可证名称或协议条款编号。
- 发布 tag 与发布说明中的版本号（如 `v1.2.0`）；版本号不属于开发过程编号。

无法用业务语言说清变更时，先补充业务语义描述；不得用内部编号代替说明。

## 4. 提交信息格式（Conventional Commits）

```text
<type>(<scope>): <subject>

<body>

<footer>
```

### 4.1 标题行

- `<type>`：必填，取值 `feat`、`fix`、`docs`、`test`、`refactor`、`perf`、`style`、`chore`、`build`、`ci`、`revert`。
  - `feat` 新功能；`fix` 缺陷修复；`docs` 仅文档；`test` 仅测试；`refactor` 不改变行为的重构；`perf` 性能；`style` 仅格式/样式；`chore` 杂项；`build`/`ci` 构建或流水线；`revert` 回滚。
- `<scope>`：可选，使用模块/业务域短名，如 `kb`、`chat`、`models`、`auth`、`api`、`web`、`worker`、`platform`、`contracts`、`docs`、`ci`；不含任务编号，如 `m3-04` 禁止作为 scope。
- `<subject>`：
  - 使用祈使或陈述语气说明“改了什么/达到什么效果”，首字母小写（英文）或直接中文，末尾不加句号；
  - 建议不超过 72 个字符（中文按字符计，建议 ≤ 50 字），确保一行可读；
  - 不写“完成任务”“更新进度”“记录证据”“CI 通过”“本轮”等流程性空话（除非确实是文档流程变更，也应说明具体内容）；
  - 禁止包含第 3 节所列内部编号与过程用语。

**反例 → 正例**

| 反例 | 正例 |
|---|---|
| `feat(kb): M3-02 parse worker, progress, retries and error reports` | `feat(kb): add document parsing worker with progress and retries` |
| `docs(m3-04): record completion evidence and CI` | `docs(progress): record knowledge base UI verification evidence` |
| `test(chat): add M2-09 unit and contract coverage` | `test(chat): add SSE contract and budget unit coverage` |
| `feat(web): M2-07 shell, design tokens, and models workspace` | `feat(web): add app shell, design tokens and models workspace` |

### 4.2 正文与尾注

- 正文解释“为什么”和“影响范围”：行为变化、限制、迁移/回滚注意点、兼容性影响；避免逐行复述 diff。
- 正文按需换行，每行建议 ≤ 100 字符；一个提交说明控制在必要时长，不写流水账。
- 尾注仅使用标准 trailer：`BREAKING CHANGE: ...`、`Refs: ...`（仅外部 issue/URL）、`Co-authored-by: ...`；不写任务编号或 CI 运行号。
- 禁止空标题提交、禁止 `update`/`fix bug`/`wip` 类无信息标题；禁止把多个无关改动塞入同一提交。

## 5. PR、合并与 tag

- PR 标题遵循第 4 节标题格式；PR 描述说明背景、改动、验证方式与风险；不粘贴内部任务编号/进度账本流水。
- PR 合并前必须通过远程 CI 必需检查（格式、Lint、类型检查、构建、测试）；禁止绕过分支保护或强制推送。
- 合并到 `main` 只从受保护分支按发布流程进行，必须获得人类批准；发布 tag 使用语义化版本 `v<major>.<minor>.<patch>`。
- 提交后如发现标题/正文违规，在未推送前用 `git commit --amend` 修正；已推送的共享历史不重写，后续按规范执行。

## 6. 提交前检查清单

1. `git status` 仅包含本次变更相关文件，无密钥、`.env`、临时产物或构建缓存。
2. 本地执行改动相关的定向测试，并通过 `pnpm run format:check`、`pnpm run lint`、`pnpm run typecheck`（按影响范围）；全量测试由远程 CI 执行。
3. 新增/修改的代码、注释、UI 文案、测试与脚本已按 `code_comment_conventions.md` 自查，不引入非必要的开发过程引用；`pnpm run check:conventions` 通过（提交后 CI 同样校验 HEAD 提交信息）。
4. 提交信息符合第 4 节格式；需要时在正文补充影响与回滚说明。

## 7. 执行与校验

- 远程 CI `quality-gate` 运行 `pnpm run check:conventions`：
  - `scripts/check_process_references.mjs` 扫描运行时源码与脚本，禁止新增非必要的内部过程编号/用语；
  - `scripts/check_commit_message.mjs` 校验 HEAD 提交标题格式、长度与禁用过程引用。
- 存量历史提交与既有测试/脚本中的旧编号不重写历史、不做批量制造噪声的改名；此后新增或实质修改的内容均按本规范执行。
- 规范本身可在 `docs/` 内通过文档变更提交修订；修订时同步更新本文件版本、`README.md` 与 `docs/README.md`。