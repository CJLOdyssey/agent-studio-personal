# AgentStudio 个人版

真实模型 BYOK、真实知识库检索、真实工具执行与 MCP 的个人工作台正式上线工程。

## 文档入口

- 完整开发前文档包：[`docs/README.md`](docs/README.md)（47 份规范 Markdown + 5 个数据资产）
- AI 自主执行提示词：[`docs/ai_execution_prompt.md`](docs/ai_execution_prompt.md)（E01）
- 执行进度账本：[`docs/execution_progress.md`](docs/execution_progress.md)（E02）
- 任务拆分与验收标准：[`docs/task_breakdown.md`](docs/task_breakdown.md)（E03，M0–M5 共 75 项）
- 验收标准：[`docs/acceptance_criteria.md`](docs/acceptance_criteria.md)（AC-01～58、V-01）
- 项目计划：[`docs/project_plan.md`](docs/project_plan.md)（N01）
- Git 规范：[`docs/git_conventions.md`](docs/git_conventions.md)
- 代码注释与命名规范：[`docs/code_comment_conventions.md`](docs/code_comment_conventions.md)

## 目录结构

| 路径                  | 职责         | 说明                                                                                                                                                         |
| --------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `assets/`            | 静态资源     | 图标源资产：`assets/icons/`（Lucide / Bootstrap Icons / Fluent / 服务商官方品牌）；原型内嵌 data URI 以支持单个 HTML 独立预览，来源见 `assets/icons/sources.md`                                                                  |
| `apps/api/`           | 后端 API     | Fastify 路由、服务、鉴权、数据库迁移与调度入口                                                                                                               |
| `apps/web/`           | 前端         | React 页面与组件、样式、设计令牌产物                                                                                                                         |
| `apps/worker/`        | 后台任务     | 文档解析、嵌入入库、定时任务执行与数据清理                                                                                                                   |
| `apps/tool-runner/`   | 沙箱执行器   | 工具代码在 gVisor 隔离环境内运行                                                                                                                             |
| `packages/contracts/` | 共享契约     | 由 OpenAPI 生成的类型与前后端共用常量                                                                                                                        |
| `packages/platform/`  | 平台基础库   | 配置、日志、出站请求与通用工具函数                                                                                                                           |
| `docs/`               | 规范与证据   | 现行规范与契约在根目录；`docs/prototype/` 原型基线、`docs/visual_baselines/` 视觉证据、`docs/archive/` 过程归档、`docs/audit_phantom_config/` 配置真实性审计 |
| `scripts/`            | 仓库级脚本   | 守卫、校验、截图采集与改动验证                                                                                                                               |
| `tests/`              | 跨包测试资产 | RAG 黄金样本与评测运行器                                                                                                                                     |
| `tmp/`                | 一次性产物   | 截图、调试脚本、临时补丁；被 `.gitignore` 覆盖，不随仓库检出                                                                                                 |
| `.github/`            | 持续集成     | 质量门禁、真实依赖集成、浏览器 E2E 工作流                                                                                                                    |

新增目录须同时登记到本表；新建目录与文件统一 `lower_case_with_underscores`（仅字母、数字、下划线）。

## 开发约定

- 技术栈与版本以 D10 锁定，不引入替代栈、ORM、Python 或独立向量库。
- 锁定技术栈内选择**最好的方案**：按实现优先度评估，非平凡决策必须留痕，禁止偷懒式最小实现。
- 工具/MCP 首发完整真实开放；禁止 mock、demo、假连接、模拟 OAuth、预置种子。
- 每个任务本地只运行改动相关的定向测试；全量测试推送 `develop` 触发远程 GitHub CI。
- 开发分支为 `develop`；生产发布只从受保护 `main` 进行，须人类批准。
- 遵循 `docs/git_conventions.md` 与 `docs/code_comment_conventions.md`：整个项目非必要不得引入开发过程外部描述或引用（如 `M1`/`M2`、任务编号、`AC-xx`、`Dxx`、`V-01`、轮次/里程碑/账本等）；该要求自 2026-12-22 起写入并执行，CI 校验提交信息与新增过程引用。
- Git 提交使用 Conventional Commits，scope 使用模块/业务域短名；标题与正文不写任务编号或过程流水，任务追溯由进度账本记录提交 SHA。
- 执行代码操作时按需启用三个工程 Skill：前端开发（`doubao-coding-develop-frontend-features`）、后端开发（`doubao-coding-develop-backend-features`）、单元测试与回归验证（`doubao-coding-develop-unit-tests`）；触发条件与专项参考见 `docs/ai_execution_prompt.md`「工程 Skill 按需启用」。
