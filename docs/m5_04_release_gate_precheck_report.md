# M5-04 备份恢复演练、依赖/镜像扫描与发布门禁预检报告

- 完成日期：2026-12-24（Asia/Shanghai）
- 任务：M5-04 备份恢复演练、依赖/镜像扫描与发布门禁预检
- 对应依据：D24、D21、D01、AC-52、AC-54
- **任务结论：`blocked`（不标记 `done`）**。依赖/secret/生产构建扫描已通过，本地 PITR + 对象恢复演练通过；但预发环境恢复演练（AC-52）与候选容器镜像扫描尚无真实执行证据，按规则保持阻塞，不以本地演练或源码扫描替代。

## 1. 验收证据总览

| 验收项 | 状态 | 本轮证据 | 未完成/阻塞原因 |
| --- | --- | --- | --- |
| ① 预发数据库 PITR + 对象存储恢复演练，抽样一致且 RTO/RPO 对比 D01 | **blocked** | `docs/m5_04_restore_drill_local.json`：隔离本地 PostgreSQL 19 集群 + 临时 MinIO 真实执行 base backup、WAL 归档、命名恢复点、版本化对象备份/恢复；RTO 1.294s、RPO 0.096s，3 行恢复、恢复点后的写入/更新/对象版本均被排除，对象校验和与数据库引用一致 | 运行在本地隔离实例，`staging_evidence=false`、`acceptance_gate_satisfied=false`；没有人类提供的预发 PostgreSQL/对象存储/备份与恢复目标环境，不能作为 AC-52 预发证据 |
| ② 依赖/secret 扫描无未接受的 Critical/High | **部分通过** | 依赖：`docs/m5_04_release_gate_scan.json` 的 OSV 扫描 561 个锁文件包，Critical/High/Moderate/Low/Unknown 均为 0；secret：285 个运行时文件 0 命中，tracked 敏感文件 0 | 镜像扫描未执行：工作区无生产容器镜像/Dockerfile，环境无 Docker/Trivy/Grype；不能宣称镜像 0 高危，镜像门禁保持 blocked |
| ③ 生产构建扫描无 mock/demo/示例敏感词/模拟完成授权文案与种子、无敏感日志 | **通过** | 真实执行 `pnpm run build` 成功，扫描 4 个应用 dist 共 249 文件 / 4,150,475 字节：banned 0、secret 0、敏感 `console.log` 0；6 处 `console.log` 仅为 CLI/启动状态输出，不含密钥、正文、工具参数或结果；D04 测试规范禁止项 `demo`/`mock`/`演示`/`本地模拟`/`模拟完成授权`/`示例敏感词`/`demo:true`/`sk-demo`/`mcp.example.com`/种子标记全部 0 | 无 |
| ④ 门禁预检表与遗留风险 | **已输出（预检）** | 本报告第 4、5 节；D24 检查单未完成的真实环境、法务、发布批准项均明确标 blocked，不替人类勾选 | 外部发布门禁未完成 |

## 2. 依赖漏洞修复与扫描

### 2.1 初始发现与修复

首次 OSV 扫描命中 6 个包、13 条公告（4 条 High、9 条 Moderate）：

| 包 | 初始版本 | 命中摘要 | 修复方式 | 修复后 |
| --- | --- | --- | --- | --- |
| `domutils` | 3.2.2 | 2 High + 5 Moderate（深层节点 CPU/栈消耗） | 移除 worker 的 `cheerio` 依赖；HTML 解析改用 `parse5@8.1.1`，PPTX XML 改为 JSZip 上自带有界文本提取 | 已从锁文件移除 |
| `parse5` | 7.3.0 | 1 High（低代理项配对拒绝服务） | worker 直接使用 `parse5@8.1.1`；Web 既有 jsdom 同样为 8.1.1 | 8.1.1 |
| `unzipper` | 0.10.14 | 1 High（Zip Slip 任意文件写） | `pnpm-workspace.yaml` override 到 `0.12.5`，ExcelJS 读取路径复测通过 | 0.12.5 |
| `css-what` | 6.2.2 | 3 Moderate | 随 `cheerio` 移除 | 已移除 |
| `uuid` | 8.3.2 | 1 Moderate | override 到 `11.1.1`，保留 ExcelJS 所需 CJS `v4` 导出 | 11.1.1 |
| `yaml` | 2.8.1 | 1 Moderate | 根 devDependency 与 API 对齐到 `2.9.1` | 2.9.1 |

说明：`cheerio@1.2.0` 为当前最新版，但仍约束 `domutils ^3.2.2` 与 `parse5 ^7.3.0`，强制覆盖到修复主版本会破坏运行时（本地尝试后 HTML/PPTX 定向单测失败），因此从 worker 移除 cheerio，改为 `parse5` + JSZip XML 有界提取，既去掉漏洞链也减少依赖体积。

### 2.2 最终扫描结果

- 依赖：`pnpm-lock.yaml` 561 个唯一包版本经 OSV.dev 批量查询，0 条公告命中；无 Critical/High/Moderate/Low/Unknown。
- 定向回归：`apps/worker/src/kb_parser.test.ts` 11/11 通过（PDF/DOCX/PPTX/HTML/XLSX/CSV/Markdown/TXT，新增 PPTX XML 实体解码断言）；`pnpm --filter @agentstudio/worker run typecheck`、`lint`（0 errors，3 条既有 warning）、`pnpm --filter @agentstudio/web run typecheck`、`pnpm run format:check` 通过；`pnpm install --frozen-lockfile` 本地复核通过。
- 依赖扫描口径：锁文件全部包（含 devDependencies）；无网络时脚本会显式 `skipped` 而不是伪通过。生产镜像扫描未执行，见第 3 节。

## 3. 凭据与生产构建扫描

### 3.1 凭据扫描

- 扫描 285 个运行时源文件/脚本与配置文件（apps/packages/scripts 排除测试、fixtures、dist、node_modules、E2E/视觉采集脚本；含根配置与 CI workflow），私人密钥块、AWS Key、GitHub token、`sk-` 长密钥、Slack token、Google API Key、长 Bearer token、Vault token、带密码数据库 URL 均 0 命中；tracked `.env`/`.pem`/`.key`/私钥文件 0。
- 透明豁免：`.env.example` 中 `change_me@` 占位数据库 URL、CI workflow 中仅本地 `127.0.0.1` 的测试数据库 URL，以及 E2E/视觉采集脚本中的本地测试占位 Key 不纳入运行时泄露结论；豁免规则只匹配明确本地占位值，写入脚本源码可审计。

### 3.2 生产构建扫描

- 修复 2 处 UI 文案含「演示」的负向句子：设置页改为「所有设置均保存到当前账号，刷新后仍然生效。」，占位页改为「此入口暂无可用内容。」。
- `pnpm run build` 成功（20.142s）；扫描 `apps/web/dist`、`apps/api/dist`、`apps/worker/dist`、`apps/tool-runner/dist` 共 249 文件 / 4,150,475 字节：
  - 禁止词 0：`demo`、`mock`、`演示`、`本地模拟`、`模拟完成授权`、`示例敏感词`、`demo:true`、`sk-demo`、`mcp.example.com`、演示/预设种子、`seedData`/`seedUsers`/`seedDatabase`；
  - 凭据模式 0；
  - `console.log` 共 6 处，全部为 CLI smoke 或进程启动状态（`service/listening/ok/queue/jobId`），敏感模式（密钥/正文/工具参数/token/密码/请求响应体）0 命中。

## 4. 本地备份恢复演练结果

> 结论边界：该演练使用隔离临时端口（PostgreSQL 55439→55440、MinIO 19000）和临时目录，不触碰本地业务数据库；脚本为 `scripts/backup_restore_drill.mjs`，原始输出 `docs/m5_04_restore_drill_local.json`。它证明恢复脚本/流程可执行，**不是预发或生产恢复演练证据**。

| 项目 | 实测 | 对比目标（D01） |
| --- | --- | --- |
| 数据库机制 | PostgreSQL 19 集群；`pg_basebackup`（900ms）+ 持续 WAL 归档 + `pg_create_restore_point('restore_target')` + 新实例 PITR promote | 预发需使用托管/正式备份与 WAL/PITR 机制 |
| 恢复点与 WAL | LSN `0/030002D0`，归档 WAL `000000010000000000000003`，恢复命中目标 | — |
| 数据一致性 | 恢复行 ID `[1,2,3]`；恢复点后的 ID=4 行被排除，ID=2 的恢复点后更新被回滚为 `baseline-row-2` | 抽样一致 |
| 实测 RPO | **0.096s**（96.264ms，按恢复点后提交被排除计算） | ≤15 分钟（900s）✅ |
| 实测 RTO | **1.294s** 数据库就绪；含对象校验总验证 1.337s | ≤4 小时（14,400s）✅ |
| 对象存储恢复 | MinIO 版本化源/备份/恢复桶；v1 快照备份到备份桶，恢复点后 v2 写入源桶；删除源对象当前版本后读取返回 404；从备份桶恢复到恢复桶，SHA-256 `e2111028…eaf7065d181` 与备份及数据库引用一致；对象恢复 35ms；未恢复恢复点后 v2 | 抽样与数据库一致 |
| 限制 | 本地单机、无跨可用区/异地副本/独立备份账号、无生产持续归档 lag 观测；不构成生产 RTO/RPO 签署 | 需在预发/生产同类架构复测并留证 |

## 5. 发布门禁预检表与遗留风险

| 区域 | 预检项 | 状态 | 证据/说明 |
| --- | --- | --- | --- |
| 功能与质量 | D04 P0 AC、原型回归 9 条、逐页视觉/响应式/axe/键盘 | 通过 | M5-01/M5-02 报告与视觉基线；P0/P1=0 |
| 功能与质量 | D14 全量黄金集与 20% 人工盲评 | blocked | `docs/m5_03_golden_dataset_readiness.json` 15 项缺口；需人工标注/双人复核 |
| 功能与质量 | D22 性能基线 | 自动化项通过，含边界整改 | `docs/m5_03_performance_baseline_report.md`：13/13 延迟预算通过；2C4G VM，未纳入 KB 队列端到端，需 4C8G 参考环境复测 |
| 功能与质量 | 生产构建无假连接/mock/demo/种子/敏感日志 | 通过 | 本轮 OSV + secret + build 扫描 JSON；249 个 dist 文件 0 命中 |
| 功能与质量 | 预发真实供应商 smoke、staging 冒烟、回滚/备份恢复演练 | blocked | 无预发环境；本地演练不等价，待 M5-07/M5-11 |
| 安全 | 依赖 Critical/High | 通过 | OSV 561 包 0 漏洞；已修复 4 High + 9 Moderate 初始发现 |
| 安全 | 镜像漏洞 Critical/High | blocked | 无候选生产镜像与镜像扫描器；需构建不可变镜像后 Trivy/Grype 扫描并留 digest/报告 |
| 安全 | secret 扫描 | 通过 | 285 运行时文件 0 命中，无 tracked 敏感文件；E2E 本地占位明确豁免 |
| 安全 | 正式渗透测试、生产密钥 KMS、域名/HTTPS/WAF/安全组与 ECS 凭据轮换 | blocked | D21/M4-22 既有外部阻塞；ECS 暴露 root 密码需轮换并禁密码登录、收紧 SSH/安全组，上线前改私网直连 |
| 合规与法务 | 隐私政策、用户协议、AI 标识、备案/算法备案、数据出境、供应商合同、Tavily/第三方 OAuth 合规 | blocked | 归 M5-09 与人类/法务；未签字前不得公开上线 |
| 运维 | staging 同 digest 部署、迁移/回滚、监控告警与 Runbook 演练、on-call | blocked | 无 staging/生产编排与监控环境，归 M5-07/M5-08/M5-10 |
| 发布决策 | 上线检查单打勾与 go/no-go | blocked | 本报告仅供预检，不替代 Release Owner 的 go/no-go；存在 blocked 项时不得上线 |

## 6. 阻塞与最小人类动作

1. **预发恢复演练（AC-52）**：提供与生产同架构的预发 PostgreSQL 19 + WAL/PITR（或托管实例恢复目标）和对象存储版本化备份/恢复桶/权限；指定可清空的恢复验证实例。拿到环境后可执行并记录真实 RTO/RPO、抽样一致性、备份 ID 与恢复日志。
2. **镜像扫描**：提供容器构建/Registry 访问与镜像扫描器（Trivy/Grype 等），或批准在环境安装容器构建/扫描工具；需产出候选镜像 digest 与 Critical/High 清零报告，不能以源码/依赖扫描替代。
3. **既有外部门禁**：D14 黄金集人工标注双人复核与盲评；测试域名/HTTPS、生产 KMS/托管对象存储、法务/备案/隐私协议/数据出境/供应商合同/渗透测试/go-no-go、真实 Tavily 公网 Key、真实第三方 OAuth（如需）；ECS 凭据轮换与 SSH/安全组收紧。
4. **当前任务状态**：`M5-04` 保持 `blocked`；M5-05～M5-16 依赖 M5-04 或后续 staging/发布条件，当前可领取任务 **0**。

## 7. 复现命令

```bash
# 依赖/secret/生产构建扫描（生成 docs/m5_04_release_gate_scan.json；构建约 20s）
node scripts/release_artifact_scan.mjs

# 本地 PITR + 对象恢复演练（生成 docs/m5_04_restore_drill_local.json）
node scripts/backup_restore_drill.mjs

# 解析器定向单测（依赖修复回归）
node ./node_modules/vitest/vitest.mjs run apps/worker/src/kb_parser.test.ts
```

## 8. 证据文件

- `docs/m5_04_release_gate_scan.json`：OSV 依赖扫描、运行时 secret 扫描、生产构建扫描与镜像扫描 blocked 的原始结构化输出。
- `docs/m5_04_restore_drill_local.json`：本地 PITR + 对象恢复演练原始实测，含 `staging_evidence=false` 与 `acceptance_gate_satisfied=false`。
- `scripts/release_artifact_scan.mjs`、`scripts/backup_restore_drill.mjs`：可复现扫描与演练脚本。
- `docs/execution_progress.md`：任务状态、提交 SHA、CI 与下一任务。
