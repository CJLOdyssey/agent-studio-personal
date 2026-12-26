# 发布门禁 go/no-go 报告

- 报告日期：2026-12-25（Asia/Shanghai）
- 发布候选：`develop` 分支 `168de8f`（代码提交 `83d640e`，文档同步提交 `168de8f`）
- 远程 CI：<https://github.com/CJLOdyssey/agent-studio-personal/actions/runs/51700183119>（`quality-gate`、`integration-tests`、`browser-e2e` 三 job 全部 success）
- 报告性质：测试侧发布门禁建议，**不替代 Release Owner 的 go/no-go 决策**
- **当前结论：`NO-GO`（冻结发布候选，不得公开发布 / 不得部署生产 / 不得合并 `main`）**

## 1. 结论摘要

代码与自动化质量门禁已通过，发布阻断集中在**外部环境、人工评审、合规与生产运维准备**。在外部阻断项关闭并获得 Release Owner 书面批准前，只能继续预发准备与证据收集，不能对外上线。

| 维度 | 状态 | 依据 |
|---|---|---|
| 自动化 CI（lint / 类型 / 单元 / 契约 / 集成 / 浏览器审计） | 通过 | run `51700183119` 三 job success；代码 run `51698940357` 日志：`536 passed / 194 skipped (730)`、集成 37 个执行项 / 195 条执行记录、视觉审计 29 场景 × 145 次视口检查 `passed=true` |
| 缺陷清零 | 通过 | P0 = 0、P1 = 0；P2-22-01/02/03 已书面接受并附上线前动作 |
| 依赖 / 凭据 / 生产构建 / 镜像扫描 | 通过（有构建方式限制） | OSV 561 包 0 漏洞；secret 287 文件 0 命中；生产构建 249 文件 0 禁止词 / 0 敏感日志；4 个候选镜像 Trivy 0 Critical/High/Unknown、0 secrets；`docker buildx build` 原生构建与 Registry 同 digest 待补 |
| AC 验收 | **部分通过** | 56/58 闭环；AC-53 已由 M5-02 关闭；**AC-52 预发 PITR 恢复实测、AC-54 发布门禁保持 blocked** |
| D14 黄金集评测 | **blocked** | 当前仅 3 KB / 6 篇 / 18 分段 / 9 题、人工复核 0 题、15 项缺口；`ready_for_full_d14_evaluation=false` |
| D22 性能基线 | 自动化项通过，容量签署未完成 | 本机 2C4G 13/13 延迟预算通过；D22 参考 4C8G 独立部署与 KB 入库队列复测待做 |
| 发布准备（staging / 回滚 / 告警 / 法务 / 合规 / 渗透） | **blocked** | 无预发环境、测试域名 / HTTPS、生产 KMS / 托管对象存储、法务签字、渗透报告与发布批准 |
| **发布门禁总判定** | **NO-GO** | 存在未关闭的发布阻断项，见 `docs/release_external_blockers_register.md` |

## 2. 工程门禁证据

| 门禁项 | 状态 | 证据 | 备注 |
|---|---|---|---|
| 质量门禁 | 通过 | CI run `51700183119`；`quality-gate` 约 1m17s；6 个包/应用 lint 0 warning / 0 error；`536 passed / 194 skipped (730)` | 194 条跳过为真实依赖集成用例，移交独立 job |
| 真实依赖集成 | 通过 | `integration-tests` 约 3m37s；37 个集成文件执行项全部通过，195 条执行记录（PostgreSQL 19 / pgvector / Redis / MinIO / Vault） | 2 个沙箱集成文件需真实 gVisor 节点，保持 blocked |
| 浏览器 / 视觉 / 无障碍 | 通过（有残项） | `browser-e2e` 约 6m19s；29 场景 × 5 视口，overflow 0、axe serious/critical 0、keyboard 5/5、console/page/HTTP 0 | axe moderate 24 登记治理，不阻断 |
| 原型回归 9 条 | 通过 | `docs/archive/m5_01_full_ac_regression_report.md` 9/9 | 7/9 已补齐成果“更多”菜单等差异 |
| 真实依赖安全扫描 | 通过 | `docs/archive/m5_04_release_gate_scan.json`：OSV 561 包 0；secret 287 文件 0；生产构建 249 文件 0 禁止词 / 0 敏感日志；`automated_checks_passed=true` | 该字段只代表依赖/镜像/secret/构建四项自动化门禁 |
| 镜像扫描 | 通过（构建方式待补） | `docs/archive/m5_04_image_scan.json`：api / worker / tool-runner / web 四镜像 Trivy 0 Critical/High/Medium/Low/Unknown、0 secrets | 本机 cgroup 只读，采用 Buildah + chroot 等价构建；原生 `docker buildx build` 与 Registry digest 待补 |
| 本地恢复演练 | 通过（仅本地证据） | `docs/archive/m5_04_restore_drill_local.json`：RTO 1.294s、RPO 0.096s、对象校验一致 | 明确不等于 AC-52 预发证据 |
| 全量 AC 回归 | 部分通过 | `docs/archive/m5_01_full_ac_regression_report.md`、`docs/archive/m5_02_visual_a11y_audit_report.md` | 56/58 闭环；AC-52、AC-54 blocked |

## 3. D24 上线检查单逐域状态

| 领域 | 状态 | 已满足 | 未满足 / 待关闭 |
|---|---|---|---|
| 功能与质量 | **blocked** | P0/P1=0；原型回归 9/9；视觉 / 响应式 / axe / 键盘通过；生产构建无 demo/mock/种子/敏感日志；AC-55～58 工具/MCP/沙箱专项验收完成；真实 ECS gVisor 隔离验收完成 | D14 人工黄金集、D22 参考环境容量复测、预发真实供应商 smoke、AC-52 预发恢复演练 |
| 合规与法务 | **blocked** | 隐私政策 / 用户协议 / AI 说明文档框架与法律合规包已有 | 法务定稿与版本上线、生成式 AI / 算法备案适用性结论、ICP / 公安备案（如适用）、数据出境 / PIA（如启用境外服务）、第三方供应商合同、AI 标识抽查、注销 / 导出实测签认 |
| 基础设施与安全 | **blocked** | 镜像与依赖无高危；CSP 生效；密钥不入仓库/镜像；ECS gVisor 隔离与 mTLS 通过 | 测试域名 / HTTPS、生产 KMS 与托管对象存储、正式渗透测试、ECS root 密码轮换与 SSH / 安全组收紧、同地域私网直连、staging 同 digest 部署、备份策略与恢复演练 |
| 运维准备 | **blocked** | 回滚与故障 Runbook 已编写；断路器有实现与测试 | staging 回滚演练、监控告警与仪表盘、on-call 与发布窗口、上一稳定版本镜像 / tag、DNS TTL 与证书检查、用户公告与客服渠道 |
| 发布决策 | **blocked** | 测试侧门禁建议已输出 | Release Owner 组织的 go/no-go 评审与签字、上线批准；未批准前不得部署生产 |

## 4. 阻断项与解除条件（Go 的充分必要条件）

以下任一项未关闭，结论保持 `NO-GO`。明细见 `docs/release_external_blockers_register.md`。

1. **AC-52 预发恢复演练**：在预发同架构 PostgreSQL 19 + WAL/PITR 与版本化对象存储完成实测，记录备份 ID、恢复日志、RTO/RPO 与抽样一致性，并达到 D01 目标。
2. **AC-54 发布门禁**：D24 检查单全部打勾；回滚路径在 staging 实际演练通过；预发核心链路 smoke 通过。
3. **D14 全量黄金集**：满足 3 类 KB、40–60 篇文档、300–500 分段、≥80 题与 7 类题型最低分布，完成每题人工标注与双人复核、每轮 20% 人工盲评，最终评测达标。
4. **D22 容量签署**：在 4C8G 参考环境与独立依赖部署复跑性能基线，纳入 KB 入库队列与嵌入服务，记录队列积压与延迟，并签署容量结论。
5. **原生镜像构建与 Registry**：在具备可写 cgroup 的环境执行 `docker buildx build`，4 个镜像以不可变 digest 推送 Registry，并在 staging 以同 digest 部署验证。
6. **staging 与可观测性**：完成同 digest 部署、迁移演练、回滚演练、监控告警与日志脱敏抽查、断路器与队列积压 Runbook 演练；确认 `TOOL_EXECUTION_ENABLED` 等配置。
7. **测试域名与 HTTPS**：提供测试 / 发布域名和有效证书，完成 HTTPS 与验证。
8. **生产密钥与存储**：生产 KMS / Vault 集群与托管对象存储就绪，凭据通过 KMS / 环境注入，不在仓库、镜像、日志中。
9. **法务与合规签字**：隐私政策、用户协议、AI 说明定稿上线并写入版本；备案 / 算法备案 / 数据出境 / 供应商合同 / 渗透测试等取得书面结论；未完成合规评估的境外服务保持关闭。
10. **ECS 运维加固**：完成 root 密码轮换、禁用密码登录、SSH 安全组收紧、生产同地域私网直连；复核 P2-22-01 容量 / PIDs 边界。
11. **Release Owner 批准**：在发布评审会上确认已知风险、发布窗口、灰度与回滚阈值、值班安排，形成可追溯的 go/no-go 记录。

## 5. 允许继续做的事（无需生产发布批准）

- 推进 `docs/release_external_blockers_register.md` 中每项外部前置条件（预发环境、D14 标注、法务材料、buildx、ECS 加固）。
- 在 staging 或本地隔离环境准备发布演练脚本与证据包，不接触生产。
- 修复 24 个 axe `moderate`、整理 7 个历史 E2E 与 2 个 gVisor 沙箱集成文件的 CI 纳入方案。
- 准备发布说明、用户公告、监控仪表盘与回滚操作卡。

## 6. 当前禁止动作

- 将 `develop` 合并到 `main` 或对 `main` 执行未经授权的合并。
- 部署生产、切换生产域名 / 配置、修改生产数据、对外公开注册或上线。
- 将未执行的 AC-52 / D14 / 渗透 / staging 演练标记为通过。
- 使用静态 mock 结果替代预发 / 生产证据。

## 7. 灰度与回滚观察口径（发布获批后适用）

- 灰度节奏：5% → 观察 15 分钟 → 25% → 观察 30 分钟 → 100%；发布后至少观察 2 小时，24 小时内保持回滚待命。
- 立即回滚信号：数据泄露 / 越权 / 密钥泄露迹象；P0 缺陷；5xx 5 分钟 >2%；SSE 建立失败 5 分钟 >5%；TTFT P95 较基线上升 >50% 持续 10 分钟；登录验证码成功率 10 分钟 <95%；关键队列持续积压超阈值；工具未确认副作用调用 >0；任一 P1 告警。
- 应用回滚：切回上一稳定版本镜像，目标 ≤10 分钟；数据回滚仅在三方确认后按 PITR 流程执行，禁止无备份验证的破坏性 DDL 回退。

## 8. 签字与决策记录

| 角色 | 结论 | 姓名 / 日期 |
|---|---|---|
| 测试负责人 | 建议 `NO-GO`，待外部阻断项关闭后复评 | 待签 |
| 技术负责人 | 待确认 | 待签 |
| 产品负责人 | 待确认 | 待签 |
| 运维 / SRE | 待确认 | 待签 |
| 安全负责人 | 待确认 | 待签 |
| 法务 / 合规 | 待确认 | 待签 |
| Release Owner / 项目负责人 | 待审批 | 待签 |

> 复评时只需更新本报告第 1–4 节的状态与证据链接；所有未关闭项继续保留 `blocked`，不得口头改判。