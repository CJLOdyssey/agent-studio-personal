# E02 · AgentStudio 执行进度账本

- 当前里程碑：M0 启动与仓库基线
- 当前任务：M0-04 任务看板、AC 映射与 DoR/DoD 核对（`ready`）
- 当前分支：`develop`（跟踪 `origin/develop`）
- 最近更新时间：2026-12-21（M0-03 完成：外部凭据、测试 Key 与契约测试桩清单）
- 调度模式：方案 A「进度拉动 + 定时心跳」；定时任务每 2 小时触发一次（Asia/Shanghai），时间只用于唤醒，不按日期/昼夜分配任务
- 总体验收完成度：0 / 58
- 当前外部阻塞：待 M0 检查（GitHub 仓库写权限/CI、云主机/PostgreSQL/Redis/对象存储/KMS、模型测试 Key≥2、短信/域名/HTTPS、gVisor 节点池、工具/MCP/OAuth 契约测试桩、法务/备案/渗透测试）
- 下一可领取任务：M0-04 任务看板、AC 映射与 DoR/DoD 核对

## 里程碑看板

| 里程碑 | 任务完成 | 门禁状态 | 证据 / 阻塞 |
|---|---:|---|---|
| M0 启动与仓库基线 | 3 / 5 | 进行中 | M0-01 完成（仓库/develop 基线）；M0-02 完成（环境未就绪，见预检报告）；M0-03 完成（外部输入清单见下，模型 Key/短信均 missing）；M0-04～M0-05 待执行 |
| M1 底座与账号 | 0 / 8 | 未开始 | 依赖 M0 门禁 |
| M2 模型服务与真实对话 | 0 / 10 | 未开始 | 依赖 M1 门禁与模型测试 Key |
| M3 知识库与 RAG | 0 / 12 | 未开始 | 依赖 M2 门禁 |
| M4 智能体、工作台、工具/MCP 与沙箱 | 0 / 24 | 未开始 | 依赖 M3 门禁；工具/MCP/OAuth 契约测试桩与 gVisor 节点待确认 |
| M5 全量验收与发布 | 0 / 16 | 未开始 | 依赖 M4 门禁与法务/go-no-go 批准 |

## 运行环境预检报告（M0-02）

> 预检时间：2026-12-21（Asia/Shanghai）；执行环境：当前云主机（Ubuntu 22.04.5 LTS，x86_64，3.9 GiB RAM，根分区可用 9.7 GiB）；未安装/未修改系统依赖。

| 检查项 | D10/任务要求 | 实测结果 | 结论 | 所需人类动作 |
|---|---|---|---|---|
| Node.js | 26.15.x LTS | `v22.24.0` | **不匹配 / missing** | 授权安装 Node.js 26.15.x，或提供符合要求的云环境 |
| TypeScript | 7.1.x | `tsc 6.0.3` | **不匹配 / missing** | 随 pnpm 依赖安装 TypeScript 7.1.x（需先升级 Node/pnpm） |
| pnpm | 12.30.x | `11.7.0`；corepack `0.37.0`；npm `10.9.9` | **不匹配 / missing** | 授权升级 pnpm 12.30.x |
| PostgreSQL + pgvector | PostgreSQL 19 + pgvector 1.0 | 无 `psql`/`postgres`/`pg_isready` 服务；仅有 `pg_config 14.25` 客户端开发配置 | **missing** | 授权安装/启动 PostgreSQL 19 + pgvector 1.0，或提供云数据库连接 |
| Redis + BullMQ | Redis 8.12 | 无 `redis-server`/`redis-cli`，无 Redis 环境变量 | **missing** | 授权安装/启动 Redis 8.12，或提供云 Redis 连接 |
| 对象存储 | S3 兼容（MinIO/OSS/COS） | 无 `minio`/`mc`/`aws`，无 S3/OSS/COS 环境变量 | **missing** | 授权启动本地 MinIO，或提供对象存储 Bucket/Endpoint/凭据（不进仓库） |
| KMS | 生产 KMS / 测试加密能力 | 无 `vault`、无 KMS 环境变量 | **missing** | 授权本地测试 KMS 方案，或提供云 KMS 配置 |
| gVisor / Firecracker | gVisor（runsc）或经 ADR 批准的 Firecracker | 无 `runsc`/`firecracker`，无 Docker/Podman | **missing** | M4 前提供具备 gVisor/Firecracker 的 Linux 节点与 root 权限 |
| 域名 / HTTPS | 测试域名 + TLS 证书 | 无项目域名/证书配置；`nginx`/`caddy` 二进制可用但未配置站点 | **missing** | M1 前提供测试域名与 HTTPS 证书/自动签发权限 |
| 短信 | 短信服务商测试凭据、签名/模板 | 无短信环境变量与配置 | **missing** | M1 前提供短信服务商测试账号、签名与模板 |
| Docker / 容器 | 本地/CI 依赖运行 | `docker`、`podman` 均 missing | **missing** | 授权安装 Docker 或提供可用容器环境（用于本地 PG/Redis/MinIO） |
| Git / 仓库 | develop + 远端可写 | `origin` 为 `https://github.com/CJLOdyssey/agent-studio-personal.git`；工作区干净，已推送 | **ready** | 无 |
| 仓库密钥扫描 | 无明文密钥 | 对 `docs/` 与根 `README.md` 扫描常见私钥/`sk-`/`AKIA` 模式：0 命中；无 `.env` | **ready** | 继续使用未入库环境变量 |

**结论**：运行环境与依赖预检完成，但 D10 要求的运行时/数据库/缓存/对象存储/KMS/沙箱及域名/短信均未就绪；**不得用当前 Node 22/pnpm 11 直接搭建 M1 工程**（版本不符），M1-01 进入 `blocked`，等待人类授权安装本地依赖或提供云环境连接。

## 外部凭据、测试 Key 与契约测试桩清单（M0-03）

> 核验时间：2026-12-21；核验范围：当前环境变量名、仓库文件、本地可执行服务。未读取或打印任何密钥值。

| 项目 | 状态 | 负责人 | 用途（关联任务） | 人类最小动作 / 说明 |
|---|---|---|---|---|
| 模型测试 Key（第 1 家） | **missing** | 项目负责人 | M2-02 真实连接冒烟、M2-05 对话、M3 嵌入/重排 | 提供真实测试 Key、Base URL 与可测试模型 ID（对话/嵌入/重排），放在未入库环境变量或 `.env.test` |
| 模型测试 Key（第 2 家） | **missing** | 项目负责人 | M2-02 ≥2 家适配器真实冒烟 | 同上，至少 2 家不同供应商 |
| 短信服务商测试账号、签名、模板 | **missing** | 项目负责人/运营 | M1-04 登录验证码 | 提供测试账号与签名/模板（密钥不进仓库） |
| 工具 HTTP/OpenAPI 契约测试桩 | **missing / 计划内** | 执行 AI（后端/测试） | M4-13～M4-16 工具执行器与安全测试 | 由执行 AI 在 M4 测试代码中搭建真实本地 HTTP/OpenAPI 测试服务，不需要人类另找服务 |
| MCP Streamable HTTP/SSE 契约测试桩 | **missing / 计划内** | 执行 AI（后端/测试） | M4-15～M4-16 MCP 连接与确认 | 同上，由测试代码提供真实协议对端；不得 mock 生产执行路径 |
| OAuth 2.0 PKCE 契约服务 | **missing / 计划内** | 执行 AI（后端/测试） | M4-17～M4-18 OAuth 授权与凭据 | 本地契约服务由测试代码实现；若验收要求真实第三方 OAuth，需人类提供 Client ID/Secret/回调地址 |
| GitHub 远端与写权限 | **ready** | 项目负责人已授权 / 执行 AI 使用 | M0-01、后续所有任务 | 已创建私有仓库 `CJLOdyssey/agent-studio-personal` 并推送 `develop` |
| 仓库/日志明文密钥检查 | **ready** | 执行 AI | M0-03、M0-05、D21 | `docs/`、根 `README.md` 扫描 `sk-`、`AKIA`、私钥模式 0 命中；仓库无 `.env` 文件；未发现明文凭据 |

**结论**：外部凭据清单完成；模型测试 Key（≥2 家）与短信测试凭据为当前人类阻塞；工具/MCP/OAuth 契约测试桩属于 M4 测试实现范围，不作为人类前置。**不能**将 `missing` 项写成 `ready` 或在无 Key 时伪造真实冒烟。

## 任务状态表（任务定义、依赖与验收标准见 E03 `task_breakdown.md`）

- 状态只允许 `todo / ready / in_progress / blocked / done`；`ready` 由“依赖全部完成且无阻塞”计算得出；同一时间只允许一个 `in_progress`。
- 只有验收证据完整、E03 对应验收标准逐条满足、已提交推送 `develop` 且远程 CI 通过（或明确记录失败项）后才可标 `done`；UI 任务还须有 V-01 截图对照记录。
- 未完成时保留 `in_progress` 并写 checkpoint；外部依赖缺失标 `blocked` 并写需要的人类最小动作。
- 每轮按 E01 优先级领取：续做 `in_progress` → 修复失败测试/CI → 当前里程碑 `ready` 任务 → 里程碑门禁通过后解锁下一里程碑。
- 非平凡技术决策必须写入下方「技术决策记录」，未记录不得进入实现。

| 任务 ID | 状态 | 验证证据（链接/命令/报告/截图） | 阻塞与下一步 |
|---|---|---|---|
| M0-01 | done | 私有仓库 `https://github.com/CJLOdyssey/agent-studio-personal`；`develop` 基线提交 `56375056091af607f56532a5916213195e8475a1`；工作区干净、无密钥；推送成功 | 已完成；下一步 M0-02 环境预检 |
| M0-02 | done | 环境预检报告见下方「运行环境预检报告（M0-02）」；实测 Ubuntu 22.04.5 / 3.9 GiB / 9.7 GiB；Node v22.24.0、npm 10.9.9、pnpm 11.7.0、tsc 6.0.3；PG/Redis/对象存储/KMS/gVisor/Docker 均 missing；域名/HTTPS/短信 missing；未写入任何真实密钥 | 环境未就绪，已登记外部阻塞；需人类授权在当前云主机安装或提供云环境连接 |
| M0-03 | done | 外部凭据与输入核对清单见下方「外部凭据、测试 Key 与契约测试桩清单（M0-03）」；0 家模型测试 Key、无短信、无真实第三方 OAuth；仓库/文档扫描无明文密钥、无 `.env` 入库 | 外部凭据 missing 已登记；契约测试桩归 M4 测试代码由执行 AI 实现 |
| M0-04 | ready | — | 下一步：核对 AC 映射、E02 状态与 M1 进入条件 |
| M0-05 | todo | — | — |
| M1-01 | todo | — | — |
| M1-02 | todo | — | — |
| M1-03 | todo | — | — |
| M1-04 | todo | — | — |
| M1-05 | todo | — | — |
| M1-06 | todo | — | — |
| M1-07 | todo | — | — |
| M1-08 | todo | — | — |
| M2-01 | todo | — | — |
| M2-02 | todo | — | — |
| M2-03 | todo | — | — |
| M2-04 | todo | — | — |
| M2-05 | todo | — | — |
| M2-06 | todo | — | — |
| M2-07 | todo | — | — |
| M2-08 | todo | — | — |
| M2-09 | todo | — | — |
| M2-10 | todo | — | — |
| M3-01 | todo | — | — |
| M3-02 | todo | — | — |
| M3-03 | todo | — | — |
| M3-04 | todo | — | — |
| M3-05 | todo | — | — |
| M3-06 | todo | — | — |
| M3-07 | todo | — | — |
| M3-08 | todo | — | — |
| M3-09 | todo | — | — |
| M3-10 | todo | — | — |
| M3-11 | todo | — | — |
| M3-12 | todo | — | — |
| M4-01 | todo | — | — |
| M4-02 | todo | — | — |
| M4-03 | todo | — | — |
| M4-04 | todo | — | — |
| M4-05 | todo | — | — |
| M4-06 | todo | — | — |
| M4-07 | todo | — | — |
| M4-08 | todo | — | — |
| M4-09 | todo | — | — |
| M4-10 | todo | — | — |
| M4-11 | todo | — | — |
| M4-12 | todo | — | — |
| M4-13 | todo | — | — |
| M4-14 | todo | — | — |
| M4-15 | todo | — | — |
| M4-16 | todo | — | — |
| M4-17 | todo | — | — |
| M4-18 | todo | — | — |
| M4-19 | todo | — | — |
| M4-20 | todo | — | — |
| M4-21 | todo | — | — |
| M4-22 | todo | — | — |
| M4-23 | todo | — | — |
| M4-24 | todo | — | — |
| M5-01 | todo | — | — |
| M5-02 | todo | — | — |
| M5-03 | todo | — | — |
| M5-04 | todo | — | — |
| M5-05 | todo | — | — |
| M5-06 | todo | — | — |
| M5-07 | todo | — | — |
| M5-08 | todo | — | — |
| M5-09 | todo | — | — |
| M5-10 | todo | — | — |
| M5-11 | todo | — | — |
| M5-12 | todo | — | — |
| M5-13 | todo | — | — |
| M5-14 | todo | — | — |
| M5-15 | todo | — | — |
| M5-16 | todo | — | — |

## 技术决策记录

> 最好的方案优先：锁定栈内按实现优先度选择最优方案；非平凡决策必须留痕（问题、≥2 个候选方案、比较维度、选定方案与理由、验证方式、回滚点）；禁止偷懒式最小实现。技术栈锁定与升级按 D10。

| 时间 | 任务 ID | 问题 | 候选方案 | 选定方案与理由 | 验证方式 / 回滚点 |
|---|---|---|---|---|---|
| — | — | 暂无（尚未进入开发） | — | — | — |

## 执行日志

- 2026-12-21 初始化：切换方案 A「进度拉动 + 2 小时定时心跳」；E03 改为 M0–M5 里程碑任务编号，共 75 个任务；尚未开始 AI 执行，无代码/测试证据，AC 通过 0/58。
- 后续每轮日志格式：`时间｜里程碑｜任务 ID｜已完成｜验收证据｜未完成｜阻塞与人类动作｜下一步`；时间仅记录实际执行，不作为排期。

## 外部阻塞清单

| 阻塞项 | 影响任务 | 需要谁提供什么 | 状态 |
|---|---|---|---|
| Git 仓库与写权限 | M0-01 | 已创建私有仓库 `CJLOdyssey/agent-studio-personal` 并推送 `develop` 基线 `5637505` | 已解决 |
| GitHub Actions CI 与 `develop`/`main` 分支保护 | M1-02 起 | 配置 CI 工作流、保护规则与必需检查 | 待配置 |
| 运行环境依赖（Node 26.15/pnpm 12.30/TS 7.1、PostgreSQL 19+pgvector、Redis 8.12、对象存储、KMS、Docker） | M0-02、M1-01 起 | 当前 Ubuntu 22.04.5、3.9 GiB、9.7 GiB；Node 22.24/pnpm 11.7/tsc 6.0.3 与 D10 不符，数据库/缓存/存储/KMS/Docker 均缺失；需人类二选一：授权在当前云主机安装，或提供云环境连接配置（密钥不入仓库） | 待授权 |
| 模型测试 Key（≥2 家） | M0-03、M2-02 起 | 项目负责人提供至少 2 家真实测试 Key、Base URL、可用模型 ID；存放于未入库环境变量或 `.env.test` | **缺失（当前人类阻塞）** |
| 短信签名模板 / 域名 / HTTPS | M0-03、M1-04 起 | 项目负责人/运营提供短信测试账号、签名/模板，测试域名与 HTTPS 证书 | **缺失（M1-04 前需提供）** |
| gVisor/Firecracker 节点池与隔离基线 | M0-02、M4-19 起 | 运维/安全提供可用节点与验证 | 待确认 |
| 工具 HTTP/OpenAPI、MCP Streamable HTTP/SSE、OAuth PKCE 契约测试桩 | M0-03、M4-13～M4-18 起 | 由执行 AI 在 M4 测试代码中实现真实协议对端；若需真实第三方 OAuth，人类提供 Client ID/Secret/回调地址 | 计划内（非人类前置） |
| 法务/备案/隐私政策、渗透测试与性能/评测环境 | M0-03、M5-09 起 | 法务/安全提供书面结论与报告 | 待确认 |
| 发布 go/no-go 与生产操作批准 | M5-13～M5-16 | Release Owner/项目负责人明确批准 | 待确认 |
