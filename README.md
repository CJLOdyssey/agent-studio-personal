# AgentStudio 个人版

真实模型 BYOK、真实知识库检索、真实工具执行与 MCP 的个人工作台正式上线工程。

## 文档入口

- 完整开发前文档包：[`docs/README.md`](docs/README.md)（35 个文件）
- AI 自主执行提示词：[`docs/ai_execution_prompt.md`](docs/ai_execution_prompt.md)（E01）
- 执行进度账本：[`docs/execution_progress.md`](docs/execution_progress.md)（E02）
- 任务拆分与验收标准：[`docs/task_breakdown.md`](docs/task_breakdown.md)（E03，M0–M5 共 75 项）
- 验收标准：[`docs/acceptance_criteria.md`](docs/acceptance_criteria.md)（AC-01～58、V-01）
- 项目计划：[`docs/project_plan.md`](docs/project_plan.md)（N01）

## 开发约定

- 技术栈与版本以 D10 锁定，不引入替代栈、ORM、Python 或独立向量库。
- 锁定技术栈内选择**最好的方案**：按实现优先度评估，非平凡决策必须留痕，禁止偷懒式最小实现。
- 工具/MCP 首发完整真实开放；禁止 mock、demo、假连接、模拟 OAuth、预置种子。
- 每个任务本地只运行改动相关的定向测试；全量测试推送 `develop` 触发远程 GitHub CI。
- 开发分支为 `develop`；生产发布只从受保护 `main` 进行，须人类批准。