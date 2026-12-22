# AgentStudio 个人版

真实模型 BYOK、真实知识库检索、真实工具执行与 MCP 的个人工作台正式上线工程。

## 文档入口

- 完整开发前文档包：[`docs/README.md`](docs/README.md)（37 个文件）
- AI 自主执行提示词：[`docs/ai_execution_prompt.md`](docs/ai_execution_prompt.md)（E01）
- 执行进度账本：[`docs/execution_progress.md`](docs/execution_progress.md)（E02）
- 任务拆分与验收标准：[`docs/task_breakdown.md`](docs/task_breakdown.md)（E03，M0–M5 共 75 项）
- 验收标准：[`docs/acceptance_criteria.md`](docs/acceptance_criteria.md)（AC-01～58、V-01）
- 项目计划：[`docs/project_plan.md`](docs/project_plan.md)（N01）
- Git 规范：[`docs/git_conventions.md`](docs/git_conventions.md)
- 代码注释与命名规范：[`docs/code_comment_conventions.md`](docs/code_comment_conventions.md)

## 开发约定

- 技术栈与版本以 D10 锁定，不引入替代栈、ORM、Python 或独立向量库。
- 锁定技术栈内选择**最好的方案**：按实现优先度评估，非平凡决策必须留痕，禁止偷懒式最小实现。
- 工具/MCP 首发完整真实开放；禁止 mock、demo、假连接、模拟 OAuth、预置种子。
- 每个任务本地只运行改动相关的定向测试；全量测试推送 `develop` 触发远程 GitHub CI。
- 开发分支为 `develop`；生产发布只从受保护 `main` 进行，须人类批准。
- 遵循 `docs/git_conventions.md` 与 `docs/code_comment_conventions.md`：整个项目非必要不得引入开发过程外部描述或引用（如 `M1`/`M2`、任务编号、`AC-xx`、`Dxx`、`V-01`、轮次/里程碑/账本等）；该要求自 2026-12-22 起写入并执行，CI 校验提交信息与新增过程引用。
- Git 提交使用 Conventional Commits，scope 使用模块/业务域短名；标题与正文不写任务编号或过程流水，任务追溯由进度账本记录提交 SHA。
- 执行代码操作时按需启用三个工程 Skill：前端开发（`doubao-coding-develop-frontend-features`）、后端开发（`doubao-coding-develop-backend-features`）、单元测试与回归验证（`doubao-coding-develop-unit-tests`）；触发条件与专项参考见 `docs/ai_execution_prompt.md`「工程 Skill 按需启用」。