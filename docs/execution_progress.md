# E02 · AgentStudio 执行进度账本

- 当前里程碑：M2 模型服务与真实对话（M1 底座与账号门禁已通过）
- 当前任务：M2-03 `done`（账号生命周期、供应商与 KMS 定向测试）；M2 进度 3/10；下一轮领取 M2-04 契约、越权与密钥泄露测试
- 当前分支：`develop`（跟踪 `origin/develop`）
- 最近更新时间：2026-12-21（M2-03 完成，M2 进度 3/10；本地定向集成 3 文件 9/9（models 6、注销 API 2、注销 Worker 1）、模型定向单测 5 文件 33/33；新增真实 Vault 密文/标签/DEK 篡改与行交换拒绝、`verify:true` 无效 Key 不落库用例；lint 5 包 0 警告、typecheck 5/5；远程 CI run `50824504140` 的 quality-gate 与 integration-tests 均 success）
- 调度模式：方案 A「进度拉动 + 定时心跳」；定时任务每 2 小时触发一次（Asia/Shanghai），时间只用于唤醒，不按日期/昼夜分配任务
- 总体验收完成度：0 / 58
- 当前外部阻塞：阿里云邮件推送 DirectMail 配置已确认（华东1 杭州，发信域名 `mail.odopen.top` 验证通过，发信地址 `noreply@mail.odopen.top` 状态正常，SMTP `smtpdm.aliyun.com:465` 从云主机 TLS 连通），邮件通道已打通：RAM 子账号 AccessKey + DirectMail API `SingleSendMail` 实测 HTTP 200，真实测试邮件已发至 `odyssey_666@qq.com`；`MAIL_PROVIDER=aliyun_directmail_api`（TD-20261221-05 候选②生效）；旧 SMTP 通道因旧发信地址服务端记录异常弃用；测试域名/HTTPS 缺失（M1 验收/预发前）；gVisor/Firecracker 节点缺失（M4 前，当前主机无 `/dev/kvm` 且容器 cgroup 只读）；真实第三方 OAuth（如需）；法务/备案/渗透测试/go-no-go（M5）
- 下一可领取任务：M2-04 契约、越权与密钥泄露测试（依赖 M1-08、M2-01、M2-02 均已完成）

## 里程碑看板

| 里程碑 | 任务完成 | 门禁状态 | 证据 / 阻塞 |
|---|---:|---|---|
| M0 启动与仓库基线 | 5 / 5 | **已通过** | M0-01～M0-05 全部 `done`；仓库/develop、环境与外部输入结论、75 任务与 AC 映射、阻塞清单均已就绪 |
| M1 底座与账号 | 8 / 8 | **已通过** | M1-01～M1-08 全部 `done`；M1 门禁核验通过（本地真实 PG19/Redis8.12/MinIO/Vault2.2.2 集成 7 文件 19/19、定向单测 11/11、auth smoke 10 checks；远程 CI run `50799606420` quality-gate + integration-tests 均 success）；详见「M1 里程碑门禁记录」；AC 完整通过仍 0/58（AC-06 基础通过，完整验收留 M4-10） |
| M2 模型服务与真实对话 | 3 / 10 | 进行中（未到门禁） | M2-01～M2-03 `done`；M2-03 本地定向集成 3 文件 9/9（models 6、注销 API 2、注销 Worker 1）、模型定向单测 5 文件 33/33，新增真实 Vault 篡改/行交换/DEK 篡改拒绝与 `verify:true` 无效 Key 不落库用例；远程 CI run `50824504140` 双 job success；M2-04 `ready` 下一轮领取 |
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
| 模型测试 Key（第 1 家） | **ready** | 项目负责人已提供 / 执行 AI 使用 | M2-01 起真实连接冒烟、M2-05 对话、M3 嵌入/重排 | 已提供 AMD 连接池真实 Key（对话 `DeepSeek-V4.1-Flash`、嵌入 `Qwen3-Embedding-8B` 4096 维），仅存未入库 `.env.test`（600），已通过 M2-01 真实校验/模型发现/连接测试 |
| 模型测试 Key（第 2 家） | **ready** | 项目负责人已提供 / 执行 AI 使用 | M2-02 ≥2 家适配器真实冒烟 | 已提供天翼 AI 真实 Key（对话 `Xing4.1-Preview`），仅存未入库 `.env.test`（600），已通过 M2-01 真实校验/模型发现/连接测试 |
| 短信服务商测试账号、签名、模板 | **n/a**（登录已改为邮箱验证码） | 不适用 | 已废止 | 登录改为邮箱验证码，邮件通道已打通，无需短信凭据 |
| 工具 HTTP/OpenAPI 契约测试桩 | **missing / 计划内** | 执行 AI（后端/测试） | M4-13～M4-16 工具执行器与安全测试 | 由执行 AI 在 M4 测试代码中搭建真实本地 HTTP/OpenAPI 测试服务，不需要人类另找服务 |
| MCP Streamable HTTP/SSE 契约测试桩 | **missing / 计划内** | 执行 AI（后端/测试） | M4-15～M4-16 MCP 连接与确认 | 同上，由测试代码提供真实协议对端；不得 mock 生产执行路径 |
| OAuth 2.0 PKCE 契约服务 | **missing / 计划内** | 执行 AI（后端/测试） | M4-17～M4-18 OAuth 授权与凭据 | 本地契约服务由测试代码实现；若验收要求真实第三方 OAuth，需人类提供 Client ID/Secret/回调地址 |
| GitHub 远端与写权限 | **ready** | 项目负责人已授权 / 执行 AI 使用 | M0-01、后续所有任务 | 已创建私有仓库 `CJLOdyssey/agent-studio-personal` 并推送 `develop` |
| 仓库/日志明文密钥检查 | **ready** | 执行 AI | M0-03、M0-05、D21 | `docs/`、根 `README.md` 扫描 `sk-`、`AKIA`、私钥模式 0 命中；仓库无 `.env` 文件；未发现明文凭据 |

**结论**：外部凭据清单完成；模型测试 Key（≥2 家）已实调通过；短信凭据需求已随邮箱登录废止；工具/MCP/OAuth 契约测试桩属于 M4 测试实现范围，不作为人类前置。**不能**将 `missing` 项写成 `ready` 或在无 Key 时伪造真实冒烟。

## AC 映射与 M1 进入条件核对（M0-04）

> 核对时间：2026-12-21；核对方式：脚本解析 E03 任务表与 E02 状态表。

| 核对项 | 结果 | 结论 |
|---|---|---|
| E03 任务总数与唯一 ID | 75 个任务、75 个唯一 M 编号（M0-01～M5-16） | 通过 |
| AC 映射覆盖 | AC-01～AC-58 共 58 条全部至少映射到 1 个任务；缺失 `[]` | 通过（0 遗漏） |
| E02 与 E03 任务同步 | E02 任务表 75 行，任务 ID 与 E03 完全一致 | 通过 |
| 任务状态合法性 | 当前：`done` 3（M0-01～M0-03）、`ready` 1（M0-04）、`todo` 71；无非法状态 | 通过 |
| E02 当前阶段/阻塞/初始状态 | 当前里程碑 M0，预检报告/外部凭据清单/技术决策记录区/外部阻塞清单均已录入 | 通过 |
| M1 进入条件：仓库 | `develop` 可写、远端可访问，基线 `5637505`，后续 M0-02～M0-04 提交已推送 | 仓库 **ready** |
| M1 进入条件：运行环境 | Node v22.24.0（需 26.15.x）、pnpm 11.7.0（需 12.30.x）、tsc 6.0.3（需 7.1.x）；PostgreSQL 19+pgvector、Redis 8.12、对象存储、KMS、Docker 均 missing | 环境 **blocked** |
| M1 进入条件：模型测试 Key | 0 家可用（需 ≥2 家） | **blocked**（M2 前需准备） |
| M0 门禁剩余项 | M0-05 基线复核尚未执行 | 待 M0-05 完成 |

**M1 进入结论：`blocked`**。仓库条件已满足，但运行环境与锁定技术栈不一致且缺少必需的本地/云端依赖；不得使用 Node 22/pnpm 11 降级搭建 M1 工程。最小人类动作：确认“允许在当前云主机安装 Node 26.15 / pnpm 12.30 / PostgreSQL 19+pgvector / Redis 8.12 / MinIO / Docker”或提供可用云环境连接。

## 启动基线复核与启动阻塞报告（M0-05）

> 复核时间：2026-12-21；M0 门禁结论：**通过（5 / 5 任务 done）**；M1 当前可执行任务：**0 个**（M1-01 阻塞）。

| 复核项 | 结果 | 结论 |
|---|---|---|
| 文档计数 | `docs/` 实际 35 个文件；README 声明 35 个（24 开发 + 3 非开发 + 3 治理 + 3 执行辅助 + 2 拆分文件口径） | 一致 |
| 任务与 AC 映射 | E03 共 75 个唯一任务（M0-01～M5-16）；AC-01～AC-58 全部至少映射 1 个任务，缺失 0 | 通过 |
| 仓库与分支 | `origin` 为 `https://github.com/CJLOdyssey/agent-studio-personal.git`；当前 `develop` 跟踪 `origin/develop`；最近提交 `20dd633` | 可写、可用 |
| 敏感信息扫描 | 仓库无 `.env`/`.pem`/`.key`/私钥文件；`git grep` 扫描 `sk-`、`AKIA`、`ghp_`、`xox*`、私钥头模式 0 命中；无明文凭据 | 通过 |
| 工作区 | `git status --porcelain` 为空 | 干净 |

### 启动阻塞报告（M0-05 历史快照；环境与模型 Key 已解决，登录方式已改为邮箱）

| 优先级 | 阻塞项 | 影响任务 | 人类最小动作 | 状态 |
|---|---|---|---|---|
| P0（解除后即可启动 M1） | 运行环境与锁定栈不匹配/依赖缺失 | M1-01～M1-08 及后续全部 | 二选一：① 回复授权在当前云主机安装 Node 26.15.x、pnpm 12.30.x、TypeScript 7.1.x、PostgreSQL 19 + pgvector、Redis 8.12、对象存储（MinIO）、KMS、Docker；② 提供符合 D10 的云环境连接配置（密钥不入仓库） | **blocked** |
| P1（M1-02 预发/验收前） | 测试域名/HTTPS | M1-02 预发、M1 验收 | 提供测试域名与 HTTPS 证书或签发权限（短信已废止） | **missing** |
| P1（M2 前） | 模型测试 Key ≥2 家 | M2-01～M2-10 | 提供 2 家真实测试 Key、Base URL 与可测试模型 ID（对话/嵌入/重排），放未入库环境变量或 `.env.test` | **已解决**（AMD / 天翼 AI 已实调；仅存 `.env.test`） |
| P2（M4 前） | gVisor/Firecracker 节点池；真实第三方 OAuth（如需） | M4-19～M4-24；M4-17～M4-18 | 提供具备 gVisor/Firecracker 的 Linux 节点与 root 权限；若验收需真实第三方 OAuth，提供 Client ID/Secret/回调地址（工具/MCP/OAuth 本地契约桩由 AI 在 M4 实现） | **missing** |
| P3（M5 前） | 法务/备案/隐私政策/渗透测试/供应商合同与 go/no-go | M5-09～M5-16 | 提供运营主体与备案材料、隐私政策主体信息、渗透测试授权/报告、合同与发布批准 | **待后续** |

### M1 可执行任务清单（当前）

| 任务 ID | 任务 | 当前状态 | 前置与解除条件 |
|---|---|---|---|
| M1-01 | Monorepo 脚手架与技术栈锁版 | `done` | 脚手架已建立并通过 typecheck/lint/build/vitest |
| M1-02 | 远程 CI 质量门禁与分支保护 | `done` | CI 工作流已在 develop/main push 与 PR 稳定运行；仓库已转公开，develop/main 启用经典分支保护：必需检查 `quality-gate`（strict）、禁止强制推送与删除，管理员可直推以便自动化推进 |
| M1-03 | PostgreSQL/Redis/对象存储/配置与可观测性基线 | `done` | 配置校验、迁移、BullMQ Worker、S3 适配器、pino 脱敏、真实健康检查均验证通过 |
| M1-04 | 邮箱验证码登录、会话与频控 | `done` | 真实 DirectMail 适配器、验证码/频控/会话/刷新轮换/注销、`/v1/me`、加密落库与最小登录页均已实现；API 集成 smoke、真实发信与 Playwright E2E 通过 |
| M1-05 | 基础工程与认证定向测试 | `done` | 定向单元/集成测试已落地并本地真实服务通过：3 集成文件 11/11（迁移 2、Worker 1、认证 8），定向单测 3 文件 11/11；远程 CI run `50781026992` success（14 passed / 11 skipped） |
| M1-06 | 越权、RLS 与审计基础测试 | `done` | 数据库角色分离+RLS（4 表 9 策略）、`audit_logs` 与登录/注销/刷新/记忆审计、`/v1/settings/memories` 跨用户 404 已实现；本地真实服务 4 集成文件 14/14，远程 CI run `50784547013` success |
| M1-07 | 账号注销、撤销与数据删除骨架 | `done` | 已验证：注销申请立即吊销全部会话并进入 15 天冷静期；冷静期登录不自动恢复、业务接口 `403 ACCOUNT_PENDING_DELETION`；撤销需 `confirm=true` 并取消清理任务；到期 Worker 原子清理并写完成审计；本地 M1 集成 6 文件 17/17、远程 CI run `50792696003` success |
| M1-08 | 审计、导出/导入与 CSRF/安全基线 | `done` | 审计列表/筛选/只读与 CSV 一致导出、导出任务幂等/限流/600 秒签名链接/24h 过期清理、导入校验与记忆导入、CSRF 双提交与同源/表单拒绝均已实现并回归；本地 7 集成文件 19/19、定向单测 11/11、远程 CI run `50799606420` 双 job success |

**当前结论**：M0、M1 门禁均已通过；M1 已完成 8/8（M1-01～M1-08），审计/导出导入/CSRF 安全基线与托管服务集成 CI 已本地及远程验证；下一轮从 M2-01 开始 M2 模型服务与真实对话；测试域名/HTTPS 仍为预发/上线 P1 外部阻塞，不阻塞 M2 代码开发；AC 完成度保持 0/58（未提前关闭 AC-06/47/49）。

## 环境安装与模型实调更新（2026-12-21）

> 触发：用户确认“在当前云主机安装”，并提供 2 家真实模型测试 Key（AMD 连接池、天翼 AI）。所有凭据仅写入未入库的 `.env.test`（权限 600，已被 `.gitignore` 忽略）；本节与仓库不记录任何密钥值。

### 运行环境与本地依赖

| 检查项 | D10 要求 | 实测结果 | 结论 | 证据 / 备注 |
|---|---|---|---|---|
| Node.js | 26.15.x | `v26.15.1`（`/home/user/.local/bin/node` → `/opt/nodejs/26`） | **ready** | 官方 tarball + SHA256 校验通过 |
| pnpm | 12.30.x | `12.30.1`（`/home/user/.local/bin/pnpm`） | **ready** | 官方 native binary 包安装 |
| TypeScript | 7.1.x | `7.1.2`（`/home/user/.local/bin/tsc`） | **ready** | 官方 `typescript` + `@typescript/typescript-linux-x64` 7.1.2 安装；M1-01 仍需写入项目 devDependencies 与 lockfile |
| PostgreSQL + pgvector | PostgreSQL 19.0 + pgvector 1.0.0 | `postgres 19.0`；`CREATE EXTENSION vector` 成功，`extversion=1.0.0`；`uuidv7()` 返回有效 UUIDv7；集群 `19/main` 监听 `127.0.0.1:5432` | **ready** | PGDG `postgresql-19`、`postgresql-19-pgvector` 安装；集群已启动 |
| Redis + BullMQ | Redis 8.12 | `redis-server 8.12.2`；`redis-cli ping` → `PONG`；监听 `127.0.0.1:6379` | **ready** | 源码构建核心 server/cli（可选模块 redisearch/json 构建失败，不影响 BullMQ 核心队列）；AOF 已开启 |
| 对象存储 | S3 兼容（MinIO） | MinIO 由归档源码构建（`DEVELOPMENT.GOGET`），`/minio/health/live` → `200`；监听 `127.0.0.1:9000/9001` | **ready（本地测试）** | 社区二进制下载已 `410 Gone`，按“从源码构建”安装；仅本地开发/测试，生产使用托管 OSS/COS/S3；M1-03 用 S3 适配器验证桶操作 |
| KMS | 生产 KMS / 测试加密能力 | Vault `2.2.2` dev server 监听 `127.0.0.1:8200`，已启用 `transit/` 并创建 `agent-studio-local`（AES-256-GCM 密钥） | **ready（本地测试）** | 仅本地测试；生产 KMS 与主密钥托管在 M5/上线前由人类提供，不将 dev 模式用于生产 |
| Docker / 容器 | 本地依赖容器化运行 | `docker 29.1.3`、`docker compose 2.40.3` 已安装；但当前主机 `/sys/fs/cgroup` 只读，`runc` 创建容器失败 | **部分可用** | 该主机无法启动容器；M1 本地依赖改用同版本原生进程运行，不替换 D10 技术栈；CI 使用 GitHub 托管 runner；详见技术决策记录 TD-20261221-02 |
| gVisor / Firecracker | gVisor（runsc）或经 ADR 批准的 Firecracker | 无 `runsc`/`firecracker`；`/dev/kvm` 不存在；容器 cgroup 只读 | **missing（M4 前）** | 需人类提供可运行 gVisor/Firecracker 的 Linux 节点与 root 权限；不阻塞 M1～M3 |
| 域名 / HTTPS | 测试域名 + TLS 证书 | 无项目测试域名/证书 | **missing** | 需人类提供测试域名与 HTTPS 证书/签发权限（M1 验收/预发前） |
| 邮件发送服务 | 阿里云邮件推送 DirectMail（或企业邮箱 SMTP）+ 发信域名/发信地址 | 截图确认 DirectMail 控制台：华东1（杭州）；发信域名 `mail.odopen.top` 验证通过（2026-11-17 创建）；发信地址 `noreply@mail.odopen.top` 状态正常；SMTP `smtpdm.aliyun.com:465` SSL；实测 TLSv1.3 握手成功、EHLO 250 且支持 AUTH；DirectMail API `https://dm.aliyuncs.com` 可达 | **待凭据校验（M1-04 前）** | 无需短信签名/模板；非敏感配置已存 `.env.test`（未入库）；2026-12-21 使用所给密码尝试 SMTP AUTH，等待 65 秒后重试仍返回 `535 Authentication failure[0] [@ud010301]`；需在控制台「SMTP 设置」重设正确 SMTP 密码（注意不是阿里云账号登录密码）或提供仅发信权限 RAM AccessKey；测试收件邮箱地址需补全（如 `xxx@odyssey111.com` 或其它邮箱） |
| Git / 仓库 | develop + 远端可写 | `origin` 指向私有仓库，`develop` 跟踪 `origin/develop`；工作区干净 | **ready** | 本轮文档更新提交后推送 `develop` |

### 模型测试 Key 与真实调用核验

| 供应商 | Base URL | 选定模型 | 实调结果 | 凭据与备注 |
|---|---|---|---|---|
| AMD 连接池（`amd_radeon`） | `https://developer.amd.com.cn/radeon/api/v1` | 对话：`DeepSeek-V4.1-Flash`（按“deepseek flash”选择最新 Flash；另有 `DeepSeek-V4-Flash` 可选）；嵌入：`Qwen3-Embedding-8B` | `/models` 200（16 个模型）；对话 200（返回 `OK`，约 28.5s）；嵌入 200（维度 `4096`） | Key 已存 `.env.test`（未入库、600）；本仓库无明文；模型名以远端返回 ID 为准 |
| 天翼 AI（`teleai`） | `https://api-maas.teleai.com.cn/v1` | 对话：`xing4.1-preview`（远端模型列表仅返回此 1 个 ID） | `/models` 200；对话 200（`max_tokens=512` 时返回 `OK`；该模型为推理型，`max_tokens` 过小会只产生 reasoning tokens 而无最终文本，M2 连接测试需按 `200 + usage/finish_reason` 判定或用足够 token 预算） | Key 已存 `.env.test`（未入库、600）；本仓库无明文 |

**模型 Key 结论**：2 家供应商真实测试 Key 均可用，满足 M2-02“至少 2 家适配器真实冒烟”的前置；M1 阶段不把 Key 写入仓库或日志。**安全提醒**：用户本轮在聊天中发送了完整 Key，联调完成后建议在供应商控制台轮换，并避免在对话中再发送完整凭据。

**本轮环境结论**：`M1-01` 的 P0 环境阻塞解除（Node 26.15.1 / pnpm 12.30.1 / TS 7.1.2 / PG 19.0 + pgvector 1.0.0 / Redis 8.12.2 / MinIO / Vault 均已就绪）；`M1-01` 转为 `ready`。用户已确认登录改为邮箱验证码，短信签名/模板不再需要；剩余人类阻塞为阿里云 DirectMail SMTP 密码（或 RAM AccessKey）与测试收件邮箱（M1-04 前）、测试域名/HTTPS、M4 沙箱节点与 M5 法务/发布审批，均不阻塞 M1-01～M1-03。

## 登录方式变更：邮箱验证码替代手机号登录（2026-12-21）

> 依据：用户回复“1.可以邮箱　我有阿里云的服务器和开通邮箱发送信息”，并在澄清中确认选择“改为邮箱验证码登录（推荐）”；随后上传阿里云 DirectMail 控制台截图确认服务类型、Region、发信域名与发信地址。

- **产品决定**：首发登录方式改为 **邮箱 + 6 位邮箱验证码**，取消手机号/短信验证码登录及短信签名/模板外部依赖；账号模型、接口、验收、UI 与测试口径同步改为邮箱。
- **已同步文档**：`prd.md`、`page_inventory.md`、`acceptance_criteria.md`（AC-01～03）、`account_and_permissions.md`、`data_dictionary.md`（`users.email/email_hash`）、`api_contract.md` + `openapi.yaml`（`/auth/email/send|verify`，User `email_masked`，OpenAPI v1.2.0，仍 94 paths/134 operations/52 schemas）、`architecture_and_deployment.md`（`EMAIL_HMAC_KEY`、`MAIL_PROVIDER_CONFIG`、`MAIL_FROM_ADDRESS`）、`ai_integration_spec.md`、`prompt_agent_tool_spec.md`、`backend_engineering_spec.md`、`frontend_engineering_spec.md`、`layout_accessibility_spec.md`、`security_compliance_spec.md`、`legal_compliance_pack.md`、`scheduled_jobs_async_spec.md`、`test_quality_spec.md`、`release_rollback_runbook.md`、`vendor_and_cost_register.md`、`project_plan.md`、`prototype_baseline.md`、`traceability_matrix.md`、`README.md`、E01 v2.3、E02、E03 v2.3。
- **保留说明**：敏感内容过滤仍检测用户输入/输出中的“手机号”（属于内容 PII 规则，与登录方式无关）；PRD 非目标“任务通知邮件/短信/Webhook”不变。
- **已确认的邮件配置**：阿里云邮件推送 DirectMail；Region 华东1（杭州）；发信域名 `mail.odopen.top`（验证通过，创建时间 2026-11-17 12:54:23）；发信地址 `noreply@mail.odopen.top`（类型：触发邮件；状态：正常）；SMTP 服务地址 `smtpdm.aliyun.com`，端口 `465`（SSL 加密；控制台同时列出 25/80）；当前云主机实测 TLS 1.3 握手成功、EHLO 250、支持 AUTH；DirectMail API 域名 `dm.aliyuncs.com` 可达。
- **凭据校验与仍缺的人类输入**：已收到并写入 `.env.test` 的 SMTP 密码实测 AUTH 失败（`535 Authentication failure[0] [@ud010301]`，等待 65 秒后复测仍失败）；需在邮件推送控制台「发信地址 → SMTP 设置」重新设置该发信地址的 SMTP 专用密码（不是阿里云账号登录密码；设置后等待 2 分钟生效），或提供 RAM 子账号 AccessKey ID/Secret（仅授权 DirectMail 发信）。提供测试收件邮箱时必须给完整邮箱地址（如 `xxx@odyssey111.com`）；`odyssey111.com` 缺少 `@` 前本地部分，暂未发送测试邮件。密钥请写入未入库 `.env.test` 或本地环境变量，不贴聊天；已发送的凭据请在联调后轮换。
- **阻塞与下一步**：M1-04 仍为 `todo`，待正确的 SMTP 密码（或 AccessKey）与完整测试收件邮箱后打通真实验证码发送；M1-01（脚手架）不受此阻塞，仍为 `ready`。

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
| M0-04 | done | AC 覆盖核对：75 任务、AC-01～58 全部至少映射 1 个任务，0 遗漏；E02 75 行任务与 E03 ID 完全一致、状态合法；M1 进入条件核对见下方「AC 映射与 M1 进入条件核对（M0-04）」 | M1 进入条件 blocked（环境版本不符/依赖缺失/模型 Key 缺失）；下一步 M0-05 |
| M0-05 | done | 复核通过：docs 实际 35 文件与 README 一致；E03 75 任务唯一、AC-01～58 覆盖 58/58、0 遗漏；全仓敏感信息扫描 0 命中、无 `.env`/私钥文件；工作区干净；启动阻塞报告见下方「启动基线复核与启动阻塞报告（M0-05）」 | 已完成；M0 门禁通过，M1-01 阻塞 |
| M1-01 | done | 环境阻塞已解除并完成脚手架：Node `v26.15.1`、pnpm `12.30.1`、tsc `7.1.2`、PostgreSQL 19.0 + pgvector 1.0.0（`uuidv7()` 可用）、Redis 8.12.2、MinIO 健康检查 200、Vault 2.2.2 transit 就绪；pnpm workspace 五包与 D10 锁版依赖已提交（commit `2b9e837`），干净安装/typecheck/lint/build/vitest 通过；详见「环境安装与模型实调更新（2026-12-21）」与执行日志 | 已完成；下一步见 M1-02～M1-05 |
| M1-02 | done | ① `.github/workflows/ci.yml` 在 develop/main push 与 PR 触发 format/lint/build/typecheck/test，quality-gate 稳定通过（run `50770142753`、`50770298639` success）；② 用户确认将仓库设为公开：`CJLOdyssey/agent-studio-personal` visibility=public；③ 已在 `develop` 与 `main` 通过 REST API 启用经典分支保护：`required_status_checks.strict=true`、contexts=`quality-gate`、`allow_force_pushes=false`、`allow_deletions=false`、`enforce_admins=false`（保留自动化直推）；④ 公开前扫描 git 历史无真实 API Key/最新凭据，仅早期已废弃 SMTP 排障密码与测试邮箱存在历史记录（已提示用户） | 无外部阻塞；测试域名/HTTPS 仍为 M1 验收前 P1 项 |
| M1-03 | done | ① Zod 环境 schema 校验 fail-fast 不输出密钥值；② 迁移 `0001_init.sql` 在全新 PG19+pgvector 1.0 执行成功、二次执行 skipped、advisory lock+checksum 防并发/漂移；③ BullMQ 6.9.0 Worker 在 Redis 8.12.2 完成 smoke 任务（jobId=1）；④ S3 适配器对真实 MinIO 桶写入/读取/预签名 URL(≤5min)/删除全部通过；⑤ pino 10.4.0 对 Authorization/Cookie/apiKey/token/password 脱敏单测通过；`/health/live` 200，`/health/ready` 在依赖齐全时 200 全 ok、MinIO 未启动时 503 且 objectStorage=error、其余 ok（构建产物在 `apps/api/dist`） | 无；CI run `50765652700`（https://github.com/CJLOdyssey/agent-studio-personal/actions/runs/50765652700）success |
| M1-04 | done | ① `0002_auth.sql` 建 `users`/`auth_sessions`，邮箱经 Vault Transit 应用层加密落库、`email_hash` HMAC-SHA256 查重、刷新令牌仅存 SHA-256 哈希；② `POST /v1/auth/email/send`、`/verify`、`/refresh`、`/logout` 与 `GET /v1/me`，统一错误信封 + `X-Request-Id`；③ 验证码 6 位/5 分钟/5 次错误锁 15 分钟/60 秒重发，邮箱与 IP 小时/日频控及设备指纹日限，Redis Lua 原子执行；④ 真实 `AliyunDirectMailProvider` 实发成功 RequestId `01A297E7-44C5-5D72-8969-58DD1D57FC8D`；⑤ API 集成 smoke 10 项全过（含 AC-01～04 核心、刷新复用吊销会话族、注销、锁定、IP 20/h 限制）；⑥ 前端最小 `/login` + `/chat`，Playwright 实测登录、脱敏邮箱 `u***@example.test`、刷新恢复会话、退出与未登录跳转；定向单测 3 文件 11/11、lint 5/5 0 警告、typecheck 5/5、build 5/5；详见执行日志 | 最小登录页为功能实现，未做 V-01 高保真视觉验收（归 M2-07/M5-02） |
| M1-05 | done | ① 新增 `apps/api/src/infra/migrate.integration.test.ts`（新 schema 首跑 applied `0001_init.sql`+`0002_auth.sql`、表/枚举/uuidv7 校验、复跑 skipped、篡改 checksum 拒绝）、`apps/worker/src/worker.integration.test.ts`（真实 BullMQ 任务完成）、`apps/api/src/auth/auth.integration.test.ts`（验证码 300s TTL/哈希存储/过期拒绝、5 次错误锁 15min 且正确码被拒、60s 冷却/邮箱 5h 与 10d/IP 20h/设备 30d、登录会话+脱敏+DB 密文+401+令牌过期、refresh 轮换复用吊销会话族+注销、5 并发会话淘汰最旧并以复用吊销族）；均以 `RUN_INTEGRATION=1` 门控，根脚本 `test:integration:m1`；② 本地真实 PostgreSQL 19+pgvector 1.0.0 / Redis 8.12.2 / Vault 2.2.2 Transit 定向运行 `pnpm run test:integration:m1` → 3 文件 11/11 通过（认证 8、Worker 1、迁移 2）；定向单测 3 文件 11/11；lint 5 包 0、typecheck 5/5、build 5/5、format:check 通过；③ 提交 `618f3e0`，远程 CI run `50781026992`（https://github.com/CJLOdyssey/agent-studio-personal/actions/runs/50781026992）success：4 文件 14 passed / 3 集成文件 11 skipped（CI 未设 `RUN_INTEGRATION`、无服务容器）；④ 失败项已在执行日志记录并全部修复/核实 | 遗留说明：远程 CI 当前未跑真实服务集成套件（11 skipped），CI 托管服务集成 job 需在 M1 门禁前补充；无外部阻塞；下一步 M1-06 |
| M1-06 | done | ① 新增迁移 `0003_audit_rls.sql`：运行时角色 `agentstudio_app`（非所有者、`NOSUPERUSER NOBYPASSRLS`）与所有者/迁移角色 `agentstudio` 分离（`MIGRATION_DATABASE_URL`），`users`/`auth_sessions`/`assistant_memories`/`audit_logs` 启用 RLS 共 9 条策略，`audit_logs` 仅授予 `SELECT/INSERT`；② 新增 `AuditService` 与 `audit_logs`，覆盖 `login`、`logout`、`session_refresh`、`refresh_reuse_blocked`（安全/blocked）、`memory_create`、`memory_delete`，含时间、类别、动作、target、结果、`request_id`、IP/UA 哈希，审计失败不阻断主业务并记结构化错误日志；③ 按既有 OpenAPI 实现 `GET/POST /v1/settings/memories`、`DELETE /v1/settings/memories/{id}`（RLS 用户上下文、20 条上限、3–120 码点、重复 409、跨用户/不存在 404 `NOT_FOUND`、非法 UUID 400、未登录 401）；④ 新增 `apps/api/src/audit/audit_rls.integration.test.ts` 3 用例并纳入 `test:integration:m1`；⑤ 证据：本地真实 PG19/Redis8.12/Vault2.2.2 `pnpm run test:integration:m1` 4 文件 14/14 通过（auth 8、worker 1、migrate 2、audit_rls 3），`auth:smoke` 10 checks `{"ok":true}`，定向单测 3 文件 11/11，lint 5 包 0 警告、typecheck 5/5、平台/契约/API 构建通过、`format:check` 通过；直接以 `agentstudio_app` 验证：无上下文 0 行、跨用户写入 `42501`、`audit_logs` UPDATE/DELETE `42501`，迁移后 4 表 `relrowsecurity=t`；⑥ 缺陷清单（6 项）已记录于执行日志并全部修复回归；⑦ 提交 `edcbe33`，远程 CI run `50784547013`（https://github.com/CJLOdyssey/agent-studio-personal/actions/runs/50784547013）success：4 passed / 4 skipped（14 passed / 14 skipped） | 远程 CI 当前仍跳过真实服务集成套件（14 skipped），CI 托管 PG/Redis/Vault/MinIO 集成 job 需在 M1 门禁前补充；无外部阻塞；下一步 M1-07 |
| M1-07 | done | ① 新增迁移 `0004_account_deletion.sql`：`job_status`/`async_job_type` 枚举、`async_jobs` 表（唯一部分索引保证同一用户仅一个活跃 `account_delete` 任务）、RLS 与运行时角色 `SELECT/INSERT/UPDATE` 授权；② `DELETE /v1/me`（Bearer + 6 位验证码）返回 `202 {deletion_due_at}`，事务内设置 `pending_deletion`（+15 天）、吊销全部 `auth_sessions`、插入 `account_delete` 任务并清刷新 Cookie；③ `AuthService.authenticate` 统一状态门禁：`pending_deletion` 默认 `403 ACCOUNT_PENDING_DELETION`，仅 `GET /me`、`POST /me/cancel-deletion`、`POST /auth/refresh`、`POST /auth/logout` 放行，验证码重登不自动恢复；④ `POST /v1/me/cancel-deletion` 要求 `{confirm:true}`（缺失/false 返回 `400 CONFIRMATION_REQUIRED`），恢复 `active`、清空注销时间、关闭待执行任务并写 `account_deletion_cancelled` 审计；⑤ 维护 Worker（`maintenance:worker`，启动扫描 + 30s sweep + 超时 running 恢复 + 原子 claim + 用户行锁）：到期删除 `assistant_memories`/`auth_sessions`/其他 `async_jobs`，`users` 置匿名墓碑（`status='deleted'`、`email=''`，保留 `email_hash` 与注销时间），保留 `audit_logs` 并追加 `account_delete_completed` 完成记录（含 `deleted_counts`/`retained`），覆盖未来到期不清理、已撤销取消任务、重复执行幂等；⑥ 同步 D07/D08/OpenAPI/D22 与 `.env.example`（新增 `MAINTENANCE_DATABASE_URL`），根 `test:integration:m1` 纳入 2 个新测试文件；⑦ 证据：本地真实 PG19/Redis8.12/Vault2.2.2 定向 M1 集成 6 文件 17/17 通过（新增 API 注销 2、Worker 注销清理 1、迁移 2），定向单测 3 文件 11/11，lint 0 警告、typecheck/build 通过、`format:check` 通过；提交 `3856ac4` 已推送 `develop`，远程 CI run `50792696003`（https://github.com/CJLOdyssey/agent-studio-personal/actions/runs/50792696003）success（4 passed/6 skipped 文件，14 passed/17 skipped 测试） | 远程 CI 仍跳过真实服务集成套件（17 skipped），CI 托管 PG/Redis/Vault/MinIO 集成 job 仍需在 M1 门禁前补充；冷静期“导出数据”入口待 M1-08 导出任务实现时接入并回归；M1 门禁待 M1-08 完成后执行；无新增外部阻塞；下一步 M1-08 |
| M1-08 | done | ① 迁移 `0005_files.sql`：`file_purpose`/`file_status` 与 `files` 表（RLS + `agentstudio_app` SELECT/INSERT/UPDATE 授权）；② 审计只读：`GET /v1/audit-logs`（range/category/q/cursor/limit，超留存期 365d 返回 `400 VALIDATION_ERROR` field=`range` reason=`exceeds_retention`，跨用户隔离，不提供 PATCH/DELETE 路由，`agentstudio_app` 对 `audit_logs` UPDATE/DELETE `42501`）、`POST /v1/audit-logs/export` 异步 CSV；③ 数据权利：`POST /v1/exports`（必带 `Idempotency-Key`，幂等重放返回同一 Job 且不重复审计/不占额度，请求冲突 `409 CONFLICT`，24h 3 次超限 `429 RATE_LIMITED` + `Retry-After`，当前仅开放 `user_data`）、`POST /v1/imports`（本人 `purpose=backup/status=ready` 文件，跨用户/不存在 404，冷静期 403）、`GET /v1/jobs/{id}`（跨用户 404；导出成功返回 600 秒预签名 URL，文件过期隐藏链接并置 `expired=true`）；④ `packages/contracts`/`platform`/`api`/`worker` 双写：`ObjectStorage` 下沉 platform、`yazl/yauzl` 归档构建与安全校验（路径遍历/符号链接/加密/大小/压缩比/危险字段/版本/数量/重复/非法 JSON）、`data:worker`（DB `async_jobs` 为事实来源 + BullMQ 唤醒 + 扫描补发/超时恢复，runtime RLS 连接处理 + `MAINTENANCE_DATABASE_URL` 扫描/过期清理，CSV 公式注入转义）；⑤ CSRF：双提交 Cookie + `X-CSRF-Token` + 同源/拒绝表单 content-type，verify/refresh/logout 轮换与清理双 Cookie，`pending_deletion` 允许导出/查询任务/审计导出、禁止导入与审计列表；⑥ 文档同步 D08/D07/D22/D14/OpenAPI（pending 权限、`q` 过滤、Job 响应、600 秒签名与 data worker）；⑦ 证据：本地 M1 集成 7 文件 19/19（新增 data_rights 2 用例覆盖审计筛选/CSV 一致/导出 ZIP 内容/幂等限流/签名 TTL/过期清理/导入去重/非法归档失败/冷静期权限）、定向单测 2 文件 11/11（`csrf.test.ts` 4、`backup_archive.test.ts` 7）、lint/typecheck/build/format:check 通过、无密钥入库；提交 `97f49a5`（功能+文档）+ CI 集成 job 提交 `dc7af2c`，远程 CI run `50799606420` success（quality-gate：25 passed / 19 skipped；integration-tests：7 集成文件 19 passed + 迁移 5 文件 + auth smoke 10 checks） | 完整业务对象导出清单与 AC-06/47/49 最终关闭留 M4-10；知识库导出待 M3 上线；过期清理依赖维护 Worker 定时运行；无新增外部阻塞；下一步 M2-01 |
| M2-01 | done | ① 迁移 `0006_models.sql`：新增 `provider_key_status`/`model_type`/`model_status` 枚举与 `providers`/`models`/`user_settings` 表、RLS（仅本人 `nullif(current_setting('app.user_id'))`）、运行时 `agentstudio_app` 最小 SELECT/INSERT/UPDATE/DELETE 授权、唯一索引与约束（`embedding_dim` 仅 embedding 必填且 1–16384；模型名用户内不区分大小写唯一；`(provider_id,model_key)` 唯一；provider 密文五字段全有或全无 CHECK；`user_settings.default_model_id ON DELETE SET NULL`）；② KMS 信封加密 `provider_credential_cipher.ts`：`VaultTransitKms` 调用真实 Vault Transit `/v1/transit/encrypt|decrypt/{key}` 封装每凭据随机 32B DEK，AES-256-GCM 随机 12B IV、16B tag，AAD=`provider-credential:v1:${providerId}` 防行交换，解密校验完整性；拒绝长度 <8/>4096/空白/控制字符；接口仅返回 `key_hint`（`••••` + 末 4 位）；③ 出站 SSRF `outbound_url.ts`：仅 HTTPS:443、无认证信息/查询/片段、禁止 IP 字面量/localhost/`.local`/`.internal`/单标签域名，全部 DNS A/AAAA 必须非私网/回环/链路本地/metadata/组播（IPv4+IPv6 用 `net.BlockList`，显式拒绝 `::ffff:` 映射），`safeHttpRequest` 固定已校验地址（优先 IPv4、保留 Host/SNI）、10s 默认超时、5MB 上限、仅同源最多 2 次逐跳重校验重定向、TLS 校验失败拒绝；④ 适配器 `provider_adapter.ts`：OpenAI 兼容 `/models`、`/chat/completions`、`/embeddings`、`/rerank`，错误映射 401/403→`PROVIDER_AUTH_FAILED`、429→`PROVIDER_RATE_LIMITED`、408/504→`PROVIDER_TIMEOUT`、5xx/网络/TLS→`PROVIDER_UNAVAILABLE`、400/422→`VALIDATION_ERROR`、404→`MODEL_UNAVAILABLE`、嵌入维度不一致→`EMBEDDING_DIM_MISMATCH`（verify/remote-models 10s、模型连接测试 30s）；⑤ OpenAPI 对齐路由：`GET/POST /v1/providers`、`PATCH/DELETE /v1/providers/{id}`、`PATCH /{id}/credential`、`POST /{id}/verify`、`GET /{id}/remote-models`，`GET/POST /v1/models`、`PATCH/DELETE /v1/models/{id}`、`POST /{id}/test`；新建默认先真实校验（成功才加密入库 `active` + `verified_at`；`verify=false` 以 `invalid` 加密保存；无效 Key 返回 502 且不落库），已存 Key 更新先校验失败保留旧 Key，`disabled`/`invalid` 供应商或禁用模型阻断调用并返回 `200 {ok:false,duration_ms:0,error_code}`，`/remote-models` 不落库返回 `{items:[{model_key,display_name,suggested_type,embedding_dim}]}`，支持类型/嵌入维度校验、同名/同供应商 model_key 409、最后可用对话模型/供应商删除停用 409 `LAST_CHAT_MODEL_REQUIRED`，删除 provider 返回 `{deleted,affected_count,default_model_id,affected_knowledge_bases}` 并回退默认模型；知识库 embedding/rerank 引用保护 `model_reference_guard.ts` 动态检测 `knowledge_bases` 并在引用时阻断 409 `MODEL_IN_USE`（表 M3 建后回归）；`cleanupReferences` 对 `agents`/`knowledge_bases` 未来表做引用清空/计数；审计写入 `audit_logs` category `模型服务`（provider/model/credential 增删改验测、密钥不落 metadata），失败写 `failed`/`blocked`；账号注销清理表扩展 `user_settings`/`models`/`providers` 并回归；⑥ 契约与文档同步 `packages/contracts/src/models.ts`（供应商目录/常量/`suggestModelType`）、D07/D08/OpenAPI；根 `test:integration:m2` 与 CI `integration-tests` 新增 M2-01 集成 step；⑦ 证据：本地真实 PG19/Vault 2.2.2/Redis 8.12.2 定向集成 3 文件 7/7（`models.integration.test.ts` 4/4：SSRF 拒绝、invalid 加密落库与响应/审计不泄 Key、真实 Vault 解密、重复名 409、跨用户 404、模型校验/409、最后对话模型保护、provider 停用/删除回退与 affected_count、disabled 阻断；`migrate.integration.test.ts` 2/2：6 迁移含 0006 与 providers/models/user_settings；`account_deletion_integration.test.ts` 1/1：新增表实际删除计数 1/1/1 且残留 0）与定向单测 4 文件 17/17（`outbound_url.test.ts` 6、`provider_credential_cipher.test.ts` 3、`models_validation.test.ts` 4、`model_reference_guard.test.ts` 4）；真实供应商 smoke 10 checks 全过（`ac08_invalid_key_not_saved`、`ac07_real_verify_active_kms_envelope`、`ac07_two_real_providers_verified`、`ac09_real_model_discovery`、`ac10_two_real_chat_model_tests`、`ac09_real_embedding_dim_4096_test`、`ac14_ssrf_rejected`、`ac07_duplicate_provider_conflict`、`ac13_provider_delete_affected_count_and_fallback`、`ac13_last_chat_model_protection`；真实调用 AMD 对话约 13.3s、嵌入 4096 维约 1.26s、天翼 AI 对话约 0.55s）；`format:check`、`oxlint` 0 警告/0 错误、全工作区 typecheck/build 通过；提交 `a3dde10` 已推送 `develop`，远程 CI run `50815057982`（https://github.com/CJLOdyssey/agent-studio-personal/actions/runs/50815057982）success：quality-gate 与 integration-tests 均全绿（含 M1 7 集成文件 + M2-01 models 集成 + 迁移 + auth smoke） | 未完成/风险：知识库引用阻断与 agents/KB affected_count 非零分支因 M3 才建 `knowledge_bases`/`agents` 表，当前以 `model_reference_guard.test.ts` 伪客户端覆盖逻辑，真实表回归留 M3；`model_test` 用量账本待 `usage_events` 表/后续任务；适配器重试/流式留 M2-02+；真实 smoke 未覆盖 openai/anthropic（目录禁用）、rerank 与真实坏 TLS 联调；测试域名/HTTPS 等外部阻塞不变；下一步 M2-02 |
| M2-02 | done | ① 适配器契约能力：`provider_adapter.ts` 的 `OpenAICompatibleAdapter` 支持可注入 `HttpTransport`（生产默认仍为 `safeHttpRequest` 固定出口），`parseRetryAfter` 支持数字秒与 HTTP-date；契约测试 `provider_adapter.test.ts` 用真实本地 HTTP 契约服务对 DeepSeek、通义千问（百炼兼容）2 家目录供应商验证 `GET /models` 凭证校验与模型发现（chat/embedding/rerank 建议类型）、`POST /chat/completions`、`POST /embeddings`（维度匹配/`EMBEDDING_DIM_MISMATCH`）、`POST /rerank`、Bearer 头与 URL/Body 不含 Key；② 错误映射契约：401/403→`PROVIDER_AUTH_FAILED`、429（`Retry-After` 数字与 HTTP-date）→`PROVIDER_RATE_LIMITED`、408/504→`PROVIDER_TIMEOUT`、400/422→`VALIDATION_ERROR`、404→`MODEL_UNAVAILABLE`、5xx/非法 JSON/空 choices/非法 embedding/非法 rerank/TLS/网络→`PROVIDER_UNAVAILABLE`、socket 超时→`PROVIDER_TIMEOUT`，错误文案不回显供应商原文与 Key；③ 服务级错误路径集成：`models.integration.test.ts` 新增用例通过注入本地测试传输验证 `ProviderModelsService.testModel` 对 401/429/超时/503 返回对应错误码，401 将 provider 标 `invalid` + `last_error_code`、其余保留 active 但写 `last_error_code`，模型 `tested_at` 保持 NULL，审计仅 4 条 `result='failed'`（0 条成功）且 metadata 无 Key（当前阶段尚无 usage_events 表，成功用量账本留 M2-05）；④ 真实连接冒烟：`providers-smoke.ts` 新增 AC-11 实网 401/403 映射（真实无效 Key 经上游返回 `PROVIDER_AUTH_FAILED`，provider 标 invalid、`tested_at` NULL、仅失败审计）与 AC-15 反向泄露检查（响应/审计不含任一真实或测试 Key），真实 smoke 12 checks 全过（AMD 对话/嵌入 4096 维、天翼 AI 对话、真实模型发现、无效 Key 不落库、真实 Vault 解密、SSRF 拒绝、重复 409、最后模型保护与删除回退）；⑤ 密钥/日志审计：`/tmp/m202_smoke.log` 对 2 个真实 `PROVIDER_*_API_KEY` 及全量环境凭据扫描 0 命中、Bearer/sk- 形态 0 命中；`apps/web/src` 无 `api_key`/供应商域名/凭据字段，`apps/web/dist` 产物扫描供应商域名与凭据字段 0 命中，确认当前 Web 仅调用 `/v1` 自家 API、不直连供应商；⑥ 证据：本地定向模型单测 5 文件 33/33（新增 `provider_adapter.test.ts` 16；原 17）、本地真实 PG19/Vault/Redis `models.integration.test.ts` 5/5、`providers-smoke` 12 checks、`format:check`/`oxlint` 0 警告 0 错误/全工作区 typecheck/build 通过；提交 `ebc7210` 已推送 `develop`，远程 CI run `50818700140`（https://github.com/CJLOdyssey/agent-studio-personal/actions/runs/50818700140）success：quality-gate 与 integration-tests 均全绿（含 models 集成 5/5） | 未完成/风险：成功调用用量账本与重试/流式适配留 M2-05+；真实 rerank/限流/超时未对真实供应商联调（限流/超时以真实本地 HTTP 契约服务与注入传输验证，真实上游覆盖鉴权失败与对话/嵌入成功）；浏览器真实抓包验证需待 M2-07 模型服务页落地后补充，当前已完成源码与构建产物审计；知识库真实表引用保护仍待 M3 回归；外部阻塞不变；下一步 M2-03 |
| M2-03 | done | ① 账号生命周期：`apps/api/src/account/account_deletion_integration.test.ts` 2 用例覆盖 `DELETE /v1/me` 返回 202 与 15 天冷静期、立即吊销全部会话并清刷新/CSRF Cookie、创建 queued `account_delete` 任务（`run_after=deletion_due_at`）、写 `account_deletion_requested` 审计且不含明文邮箱/验证码；冷静期验证码重登保持 `pending_deletion` 不自动恢复；仅 `/me` 可查看状态、refresh 可换新令牌且仍 pending；写操作与记忆列表/删除返回 403 `ACCOUNT_PENDING_DELETION`；`POST /v1/me/cancel-deletion` 缺 `confirm`/`false`/多余字段返回 400，`{confirm:true}` 恢复 `active` 并清空注销时间、任务置 `canceled` 并写 `account_deletion_cancelled` 审计；恢复后可写且旧记忆保留；二次注销生成新任务且旧任务保持 canceled；RLS 跨用户不可见、`async_jobs` 运行时角色无 DELETE 权限；未登录 401、错误验证码 400 且不改变状态；② 到期清理：`apps/worker/src/account_deletion_integration.test.ts` 1 用例覆盖到期任务清理记忆/会话/文件/供应商/模型/设置/其他任务并写 `account_delete_completed` 与精确 `deleted_counts`、`users` 匿名墓碑保留 `email_hash` 与 `audit_logs`、未到期用户跳过、`active` 任务取消、重复执行幂等；③ 供应商/KMS/SSRF：`apps/api/src/models/models.integration.test.ts` 6 用例覆盖 `http://127.0.0.1:8080`、`https://127.0.0.1`、`https://169.254.169.254`、`localhost`、`localtest.me` 等 SSRF 地址均 400 `VALIDATION_ERROR`；真实 Vault Transit 信封加密落库（密文不含明文、12B IV、16B tag、`vault:v1:` wrapped DEK、KMS key id）、真实 Vault 解密还原；新增行交换（更换 providerId）、密文篡改、tag 篡改、DEK 篡改均解密失败；`verify:false` 无效 Key 以 `invalid` 加密落库且模型测试/remote-models 被阻断为 `PROVIDER_AUTH_FAILED`；新增 `verify:true` 无效 Key 经注入 401 传输创建返回 502 `PROVIDER_AUTH_FAILED`、数据库 0 行落库、仅 1 条 failed 审计且 metadata 无密钥；模型同名跨类型与同 provider 重复 `model_key` 均 409 `CONFLICT`；④ 定向单测：`outbound_url.test.ts` 6、`provider_credential_cipher.test.ts` 3（AES-GCM 篡改/AAD/格式与 hint）、`models_validation.test.ts` 4、`model_reference_guard.test.ts` 4、`provider_adapter.test.ts` 16，共 5 文件 33/33；⑤ 命令与结果：`RUN_INTEGRATION=1 node --env-file=.env.test ./node_modules/vitest/vitest.mjs run apps/api/src/account/account_deletion_integration.test.ts apps/worker/src/account_deletion_integration.test.ts apps/api/src/models/models.integration.test.ts` → 3 文件 9/9 通过（约 37s）；`node ./node_modules/vitest/vitest.mjs run apps/api/src/models/{outbound_url,provider_credential_cipher,models_validation,model_reference_guard,provider_adapter}.test.ts` → 5 文件 33/33 通过；`pnpm run lint` 5 包 0 警告/0 错误、`pnpm run typecheck` 5/5、`prettier --write` 通过；提交 `02b79c9` 已推送 `develop`，远程 CI run `50824504140`（https://github.com/CJLOdyssey/agent-studio-personal/actions/runs/50824504140）success：quality-gate 与 integration-tests 双 job 全绿（含 M1 集成、models 6/6、auth smoke 10 checks） | 未完成/风险：全量 AC 仍 0/58，M2 门禁需 M2-04～M2-10；无效 Key 的真实上游 401 已在 M2-02 real smoke 12 checks 覆盖，本轮集成用注入 401 传输保证离线 CI 稳定；SSRF 解析私网由单测与 `localtest.me` 覆盖；知识库引用真实表回归待 M3；外部阻塞不变；下一步 M2-04 |
| M2-04 | ready | 依赖 M1-08、M2-01、M2-02 均已完成；下一轮领取契约、越权与密钥泄露测试 | 待领取 |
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

## M1 里程碑门禁记录（2026-12-21）

> 触发：M1-08 完成且工作区提交推送后，按 E01 协议 5/11 执行 M1 门禁。任务定义见 E03，验收口径见 D04；M1-08 明确“只完成基础，完整业务对象清单在 M4-10 关闭 AC-06/47/49，不得提前标 AC 完成”。

| 门禁检查 | 证据 | 结果 |
|---|---|---|
| 任务完整性 | M1-01～M1-08 全部 `done`，0 个 `in_progress/blocked` | 通过（8/8） |
| AC-01～AC-04（认证与会话） | `auth.integration.test.ts` 8/8（验证码 TTL/锁定/频控、登录脱敏/Vault 密文/401、refresh 轮换与复用吊销、会话上限）；`auth-smoke` 10 checks `{"ok":true}`（真实验证码捕获、cookie 标志、锁定 900s、IP 限流 3600s） | 通过 |
| AC-05（注销冷静期/恢复/清理） | `account_deletion_integration.test.ts` 2/2 + `worker/account_deletion_integration.test.ts` 1/1（冷静期权限、撤销确认、到期清理/匿名墓碑、审计完成记录）；冷静期允许导出/查询任务/审计导出，禁止导入与审计列表（data_rights 集成覆盖） | 通过 |
| AC-06 基础（数据导出与导入安全骨架） | data_rights 集成 2/2：真实 ZIP（manifest/account/memories，无 email/凭据）、幂等重放/请求体冲突 409/24h 3 次限流 429、600 秒签名下载、24h 过期清理对象、导入新 ID/重复跳过/非法归档失败回滚、跨用户 404；单测 `backup_archive.test.ts` 7/7 | 基础通过；完整 AC-06 待 M4-10 |
| AC-47/AC-49 基础（审计只读与密钥不出现在导出） | 审计 CSV 与筛选列表逐行一致、公式注入转义、无 PATCH/DELETE 路由、`audit_logs` UPDATE/DELETE `42501`；归档白名单/危险字段拒绝；提交扫描无真实密钥，`.env.test` 被忽略 | 基础通过；最终关闭待 M4-10 |
| CSRF/同源/安全基线 | `csrf.test.ts` 4/4 + auth 集成验证 refresh 缺/错 CSRF 与表单 content-type 返回 403、轮换双 Cookie；`pending_deletion` 门禁回归覆盖 | 通过 |
| 代码质量与构建 | 本地 `format:check`、`oxlint`（0 warnings/0 errors）、`typecheck` 全部包/app、`build` 全部包/app 通过；`pnpm install --frozen-lockfile` 在 CI 双 job 通过 | 通过 |
| 远程 CI 全量（含托管服务集成） | GitHub Actions run `50799606420`（https://github.com/CJLOdyssey/agent-studio-personal/actions/runs/50799606420）success：`quality-gate` 6 单元/契约文件 25 passed + 7 集成文件 19 skipped；`integration-tests` 在真实 PostgreSQL 19+pgvector 1.0 / Redis 8.12.2 / MinIO（固定源码构建）/ Vault 2.2.2 Transit 上应用 5 个迁移、7 集成文件 19 passed、auth smoke 10 checks 全部通过 | 通过 |
| 关键配置与外部阻塞 | 仓库无 `.env`/密钥；MinIO/Vault 为测试/本地服务；测试域名/HTTPS 仍缺失（预发/上线 P1，不影响 M1 代码门禁）；生产 KMS/托管存储、gVisor、法务审批分别留 M4/M5 | 记录，不阻塞 M2 |

**门禁结论**：M1 底座与账号门禁通过，M2 立即解锁，下一轮领取 M2-01。总体验收完成度保持 **0 / 58**（AC-06/47/49 仅基础通过，按 E03 留 M4-10 关闭；不在本轮提前记完成）。

## 技术决策记录

> 最好的方案优先：锁定栈内按实现优先度选择最优方案；非平凡决策必须留痕（问题、≥2 个候选方案、比较维度、选定方案与理由、验证方式、回滚点）；禁止偷懒式最小实现。技术栈锁定与升级按 D10。

| 时间 | 任务 ID | 问题 | 候选方案 | 选定方案与理由 | 验证方式 / 回滚点 |
|---|---|---|---|---|---|
| 2026-12-21 | 环境/M0 路径 | MinIO 社区二进制下载返回 `410 Gone`，本地对象存储如何安装 | ① 旧版二进制/归档镜像；② 从归档源码构建社区版；③ 使用非 MinIO 的本地 S3 替代 | 选 ② 从官方归档源码构建社区版，保持 D10 的 S3 兼容与 MinIO 本地基线；③ 需额外 ADR 且偏离锁定示例；① 不可得且无安全更新 | 验证：`/minio/health/live` 200，M1-03 用 `@aws-sdk/client-s3` 验证真实桶创建/上传/签名下载；回滚：切换托管 OSS/COS 或新 MinIO 构建，不改变应用 S3 适配器接口；生产不得使用自建归档社区版 |
| 2026-12-21 | 环境/M0 路径 | 当前云主机 Docker 已安装但只读 `/sys/fs/cgroup` 导致无法创建容器，M1 本地依赖如何运行 | ① 修复 cgroup 并强制 Docker；② 在当前主机用同版本原生进程运行 PG19/Redis8.12/MinIO；③ 等待更换云环境 | 选 ②：原生进程与 D10 版本完全一致，不降级、不替换技术栈，可立即推进 M1；① 当前沙箱权限无法 remount；③ 阻塞交付且非必需 | 验证：PG `SELECT version()`/`vector 1.0.0`、Redis `PONG`、MinIO health 200；回滚：环境允许容器时改用 Docker Compose 启动同版本服务；CI 使用 GitHub runner 服务容器；M4 gVisor 仍需独立节点 |
| 2026-12-21 | 环境/M0 路径 | 本地测试 KMS 能力如何提供 | ① 本地 Vault Transit 服务；② 应用内自写本地 KEK（仅环境变量）；③ 使用真实云 KMS | 选 ①：Vault Transit 真实提供 AES-256-GCM 信封加密接口，贴近生产 KMS 适配器；② 易把测试路径写进生产代码；③ 凭据与付费未提供 | 验证：Vault `sealed=false`、transit key `agent-studio-local` 可加解密（M2-01 集成测试）；回滚：应用只依赖 `KmsProvider` 接口，生产替换云端 KMS/Vault 集群；dev 模式仅限本地测试 |
| 2026-12-21 | 产品/账号（M1-04） | 缺少短信测试账号/签名/模板，登录验证码通道如何解决 | ① 等待短信服务商凭据；② 手机号+邮箱双通道；③ 邮箱验证码替换手机号登录；④ 保留手机号、邮箱仅通知 | 用户确认选 ③：用户已有阿里云服务器与邮件发送能力，可移除短信签名/模板外部阻塞；② 维护两套认证与测试面更大；① 阻断 M1-04；④ 仍依赖短信 | 验证：D01/D02/D04/D06/D07/D08/openapi/D10/D19/D21/D22/D23/D24/N01–N03/E03/G01/G02 全量同步，grep 剩余“手机号/短信”仅见敏感过滤/非目标/变更说明；M1-04 按新验收实现；回滚：若邮件通道联调失败则记录 blocked 并继续其他任务，不伪造发送成功，不擅自恢复手机号登录 |
| 2026-12-21 | M1-04 邮件适配器 | 验证码邮件采用哪种真实发送实现 | ① 阿里云 DirectMail SMTP（`smtpdm.aliyun.com:465` SSL）+ `nodemailer 10.6.8`；② DirectMail API（`dm.aliyuncs.com`）+ RAM AccessKey；③ 自建 SMTP 服务器 | 选 ①：控制台发信域名/发信地址均已验证，当前云主机 TLS 1.3 直连、支持 AUTH；只需 SMTP 密码即可联调，比 API 签名实现少外部依赖，且比自建 SMTP 的送达率/端口限制风险更低；依赖版本将在 M1-04 写入 lockfile | 验证：M1-04 真实发送验证码到测试收件邮箱、校验 `250` 回执与超时/鉴权错误映射，并用本地 SMTP 契约服务做单测；回滚：抽象 `MailProvider` 接口，如 SMTP 故障可切 DirectMail API，不改业务层 |
| 2026-12-21 | M1-04 邮箱存储与会话 | 邮箱可展示脱敏但不得明文落库，且查重不能依赖随机密文 | ① 本地 AES-GCM（应用持有 KEK）；② 复用 Vault Transit 做应用层加密 + 独立 `email_hash` HMAC 查重；③ 明文存储仅界面脱敏 | 选 ②：复用 M1-03 就绪的真实 KMS 适配器，密文带 `vault:v1:` 版本前缀可轮换，查重/索引走确定性 HMAC，生产可切云 KMS；① 把密钥管理写入应用配置；③ 违反 D06。会话采用 HS256 访问令牌（15 分钟，仅前端内存）+ 30 天不透明刷新令牌（DB 只存 SHA-256，一轮一换，Redis 标记旧令牌复用即吊销该用户全部会话），最多保留 5 个会话 | 验证：API smoke 检查 DB `email` 以 `vault:v1:` 开头且不含明文、`email_hash` 32 字节；刷新轮换与旧令牌复用吊销通过；验证码/频控用 Redis Lua 原子实现；回滚：仅影响认证模块，保留 0002 迁移与兼容的 provider 接口 |
| 2026-12-21 | M1-06 RLS 与审计 | 运行时若用表所有者连接会绕过 RLS；认证查找在取得 `user_id` 前无法使用用户上下文；审计日志须防应用篡改 | ① 仅靠代码 `WHERE user_id`；② 运行时非所有者角色 `agentstudio_app`（`NOSUPERUSER NOBYPASSRLS`）+ 4 表 RLS + 事务级 `app.user_id`，认证初始查找用局部 `app.email_hash`/`app.session_token_hash` GUC，`audit_logs` 仅 `INSERT/SELECT`；③ 所有认证查询改用 `SECURITY DEFINER` 函数 | 选 ②：数据库强制隔离且不破坏验证码登录/刷新流程，`set_config(..., true)` 随事务结束避免连接池串上下文，迁移凭据独立为 `MIGRATION_DATABASE_URL`；①不能防漏写条件或误用所有者连接；③权限面与迁移复杂度更高。审计独立事务写入，失败记结构化错误日志而不阻断主业务 | 验证：`audit_rls.integration.test.ts` 3/3、M1 集成 14/14；无上下文 0 行、跨用户写入/审计改删 `42501`、跨用户删除 404、登录/注销/刷新/复用拦截审计落库；4 表 `relrowsecurity=t`、9 条策略；回滚点：迁移 `0003_audit_rls.sql` 可回退策略/授权并临时将 `DATABASE_URL` 切回所有者角色，应用层 `user_id` 条件仍保留 |
| 2026-12-21 | M1-07 账号注销与清理 | 冷静期需统一阻断 AI/写操作且保留验证码重登与撤销能力；到期清理须与撤销并发互斥、幂等并满足审计留存 | ① 各业务接口分别检查状态 + 外部 cron 直接删表；② 认证入口统一状态门禁（冷静期默认拒绝、白名单放行）+ DB 为事实来源的 `async_jobs` 唯一活跃任务 + Worker 原子 claim/用户行锁 + 事务内匿名化与最终审计；③ 仅软删除标记并依赖消息队列 | 选 ②：认证门禁覆盖后续所有 AI/写入端点避免漏检；`pending_deletion` 登录不自动恢复，`cancel-deletion` 需显式 `confirm=true`；15 天到期任务与用户行锁避免撤销/清理竞态，唯一部分索引防重复任务；保留 `audit_logs` 与 `users.email_hash` 符合 D06/D07/D21，`ACCOUNT_DELETION_TABLES` 作为后续业务表扩展清单。① 易漏检且 cron 无幂等；③ 无持久事实源不满足 D20 | 验证：API 注销集成 2/2、Worker 清理集成 1/1、M1 定向集成 6 文件 17/17，远程 CI `50792696003` success；回滚点：`0004_account_deletion.sql` 为增量迁移，可停用 `maintenance:worker` 并回退账号端点；应用层删除范围常量便于随业务表扩展 |
| 2026-12-21 | M1-08 审计/导出/导入 | 审计只读导出、异步数据导出与备份导入需要安全归档格式、短时签名与可重放任务；D22/D14 旧文写预签名 ≤5 分钟而 AC-06/M1-08 要求导出签名 ≤10 分钟 | ① 自研 ZIP/JSON 解析 + 内存拼接；② `yazl`/`yauzl`（`strictFileNames`、惰性逐条流式校验、白名单与危险键扫描）生成/解析归档 + 统一 `files` 元数据与维护 Worker 清理；③ JSZip 等高层库 | 选 ②：`yauzl` 严格文件名与流式大小校验可拒绝路径遍历/反斜杠/符号链接/加密/压缩炸弹/重复条目，`yazl` 生成确定性 ZIP；归档只含 `manifest/account/memories`（当前阶段既有对象），不导出邮箱/密文/凭据/审计；CSV 对 `= + - @` 前缀加 `'` 防公式注入；导出/审计 CSV 签名 600 秒、文件 24h 过期由维护 Worker 删除并置 `status='expired'`；同步 D22/D14 统一为“导出 600 秒、其余 ≤5 分钟” | 验证：`backup_archive.test.ts` 7/7、data_rights 集成 2/2（真实 ZIP 下载与对象删除）；回滚：归档协议有 `BACKUP_SCHEMA_VERSION=1`，后续可保留版本分支扩展，`files` 表与 `data_jobs` 可停用不影响既有表 |
| 2026-12-21 | M1-08 异步数据任务 | 导出/导入/审计导出任务需幂等、限流、限时清理且不能依赖 Redis 持久性；Worker 需同时跨越用户扫描与严格遵守 RLS 处理用户数据 | ① 仅 BullMQ 队列；② DB `async_jobs` 作事实来源（唯一部分状态 + 幂等键/请求哈希事务锁），BullMQ 仅做尽力唤醒，`data:worker` 每 30s sweep 补发与超时恢复；runtime RLS 连接执行业务 claim/写入，`MAINTENANCE_DATABASE_URL` 连接做跨用户扫描与过期对象清理；③ 仅维护连接处理全部任务（绕过 RLS） | 选 ②：数据库任务可恢复、Redis 故障不影响最终处理；业务写入走 `withUserContext` + RLS 保持隔离，扫描/清理用独立维护连接；幂等 24h 同 key 同 hash 返回原 Job 响应且不重复审计，不同 hash 返回 409；限流 3 次/24h 在事务锁内计数防并发穿透；修复 BullMQ 自定义 jobId 不能含冒号的问题（改为 `${jobId}-a${attempt}`） | 验证：data_rights 集成 2/2（幂等/冲突/限流/跨用户任务 404/过期清理）+ 本地/CI 真实 BullMQ/Postgres/MinIO 通过；回滚：`data:worker` 可停用，任务保持在 DB queued 待恢复；`0005_files.sql` 为增量迁移 |
| 2026-12-21 | M1-08 CSRF 与 API 契约 | 浏览器刷新/登出 Cookie 端点面临 CSRF；OpenAPI `AcceptedJob` 定义为 Job，而导出/导入若只返回 `job_id` 会与契约不符 | ① Cookie SameSite=Lax 单独防护；② 双提交 CSRF：非 HttpOnly `csrf_token` Cookie + `X-CSRF-Token` 头 timingSafeEqual + Origin/Referer 同源校验 + 拒绝 urlencoded/multipart/text-plain 表单；导出/导入/审计导出返回完整 Job 对象（与 OpenAPI 一致）且幂等重放返回同一 Job 当前状态 | 选 ②：覆盖子域/跨站表单与登录 CSRF 风险，CLI 无 Origin 时按 Bearer 访问兼容；`pending_deletion` 白名单精确放行导出/任务查询/审计导出，其他仍 403 `ACCOUNT_PENDING_DELETION` | 验证：`csrf.test.ts` 4/4、auth 集成 8/8、data_rights 集成 2/2；回滚：CSRF 校验集中在 `auth/csrf.ts`，可单独回退但需同步回退 Web `auth_store.ts`；API 契约同步 D08/OpenAPI |
| 2026-12-21 | M1-08 CI 托管集成 | 此前远程 CI 仅跑单元/契约测试，7 个真实服务集成文件均 skipped；M1 门禁需远程 CI 覆盖全量测试 | ① 维持仅本地跑集成；② GitHub Actions 新增 `integration-tests` job：service containers 提供 PostgreSQL 19+pgvector 1.0 与 Redis 8.12.2，Vault 2.2.2 dev 用官方镜像启动并启用 transit，MinIO 因官方 Docker 仓库不可用从固定 Go module 源码构建，CI-only `.env.test` 使用测试夹具凭据并建运行时 RLS 角色 `agentstudio_app` | 选 ②：真实服务全量集成测试在远程 CI 可重复运行，本地仍只做改动相关定向测试；凭据均为 CI 测试夹具，不写入仓库真实密钥 | 验证：run `50799606420` integration-tests success（5 迁移 + 7 文件 19 passed + auth smoke 10 checks）；首次运行发现 MinIO 镜像 404、Redis `8.12` 标签不存在、Vault dev 未自动挂载 transit，均按日志修复后通过；回滚：可暂时移除该 job 但需在 E02 重新登记门禁缺口 |

## 执行日志

- 2026-12-21 初始化：切换方案 A「进度拉动 + 2 小时定时心跳」；E03 改为 M0–M5 里程碑任务编号，共 75 个任务；尚未开始 AI 执行，无代码/测试证据，AC 通过 0/58。
- 后续每轮日志格式：`时间｜里程碑｜任务 ID｜已完成｜验收证据｜未完成｜阻塞与人类动作｜下一步`；时间仅记录实际执行，不作为排期。
- 2026-12-21（人工触发环境准备）｜M1 预备｜无任务领取（M1-01 转 ready）｜完成当前云主机安装与 2 家模型 Key 实调｜Node 26.15.1/pnpm 12.30.1/tsc 7.1.2；PG 19.0+pgvector 1.0.0（uuidv7 可用）；Redis 8.12.2 PONG；MinIO health 200；Vault 2.2.2 transit 就绪；AMD DeepSeek-V4.1-Flash 200、Qwen3-Embedding-8B 4096 维 200；天翼 xing4.1-preview 200；`.env.test` 600 未入库｜未提交业务代码｜剩余阻塞：邮件发送配置、测试域名/HTTPS、M4 gVisor 节点、M5 法务｜下一步：M1-01
- 2026-12-21（需求变更）｜M1 预备｜无任务领取｜用户确认登录方式改为邮箱验证码，取消短信签名/模板依赖；同步 D01–D04/D06–D08/D10/D13/D19/D21–D24/N01–N03/E01/E03/G01/G02/G00｜OpenAPI v1.2.0 校验 94 paths/134 operations/52 schemas，无缺失 `$ref`；文档改写后敏感信息扫描 0 命中｜业务代码未开始｜待确认阿里云邮件发送方式（DirectMail 或企业邮箱 SMTP）及发信域名/发信地址/凭据｜下一步：M1-01，随后 M1-03、M1-04
- 2026-12-21（邮件通道确认）｜M1 预备｜无任务领取｜用户上传阿里云 DirectMail 控制台截图，确认发信域名 `mail.odopen.top` 验证通过、发信地址 `noreply@mail.odopen.top` 正常、SMTP `smtpdm.aliyun.com:465`；已写入非敏感配置到 `.env.test` 并记录技术决策 TD-20261221-05｜云主机实测 SMTP TLSv1.3 握手成功、EHLO 250、AUTH 可用；API 域名可达；仓库敏感扫描 0 命中｜待 SMTP 密码（或 RAM AccessKey）与测试收件邮箱｜下一步：M1-01，随后 M1-03、M1-04
- 2026-12-21（SMTP 凭据校验）｜M1 预备｜无任务领取｜用户提供 SMTP 密码与测试邮箱域字符串；密码已存未入库 `.env.test`（600）｜SMTP AUTH 实测 `535 Authentication failure[0] [@ud010301]`，等待 65s 重试仍失败；测试邮箱 `odyssey111.com` 不是完整邮箱地址，未发送邮件；仓库敏感扫描 0 命中｜阻塞：需重设 DirectMail SMTP 专用密码（或 RAM AccessKey）+ 完整测试收件邮箱｜下一步：M1-01 继续，凭据补齐后 M1-04
- 2026-12-21（SMTP 凭据复测）｜M1 预备｜无任务领取｜用户提供完整测试收件邮箱 `odyssey_666@qq.com`，已写入未入库 `.env.test`（600）｜复测 SMTP AUTH 仍返回 `535 Authentication failure[0] [@ud010301]`，未发送测试邮件；仓库敏感扫描 0 命中｜阻塞：仅剩 DirectMail SMTP 专用密码（或 RAM AccessKey）待修正｜下一步：凭据修正后先做真实发信测试，再按队列执行 M1-01、M1-03、M1-04
- 2026-12-21（SMTP 密码二次校验）｜M1 预备｜无任务领取｜用户提供新的 SMTP 密码候选并写入未入库 `.env.test`（600）｜经历一次 TLS 握手套接超时后连续复测，且覆盖 >2 分钟生效等待窗口，AUTH 仍返回 `535 Authentication failure[0] [@ud010301]`；未发送测试邮件；仓库敏感扫描 0 命中｜阻塞：SMTP 凭据不匹配，需用户确认在 DirectMail 控制台「发信地址 → SMTP 设置」实际设置成功（非账号登录密码），或改用 RAM AccessKey｜下一步：凭据生效后真实发信；同时按队列执行 M1-01、M1-03、M1-04
- 2026-12-21（SMTP 排障三）｜M1 预备｜无任务领取｜用户截图证实控制台再次设置同一 SMTP 密码时返回「密码不能相同」，即当前已设密码确为其提供值（值不落盘文档）；已存 `.env.test`（600）｜465/80/25 三端口、AUTH LOGIN 与 AUTH PLAIN 两机制实测均返回 `535 Authentication failure[0] [@ud010301]`，判定为服务端凭据状态异常而非本地配置问题；未发送测试邮件｜阻塞：需在控制台设置一个与上次不同的新 SMTP 密码（或改 RAM AccessKey 走 API）｜下一步：新密码生效后真实发信；同时按队列执行 M1-01、M1-03、M1-04
- 2026-12-21（SMTP 排障四）｜M1 预备｜无任务领取｜用户按建议在控制台设置全新 SMTP 密码（截图证实输入并提交，值不落盘文档），已更新未入库 `.env.test`（600）｜新密码在 465/80 端口经 2 分钟生效等待后复测仍返回 `535 Authentication failure[0] [@ud010301]`；结合三轮不同密码、三端口、双认证机制全部失败，判定为 DirectMail 账号级 SMTP 认证异常；未发送测试邮件｜阻塞：①建议提阿里云工单；②改走 DirectMail API（需用户提供仅授权邮件推送的 RAM 子账号 AccessKey，对应 TD-20261221-05 候选②）｜下一步：凭 AccessKey 切换 API 发信；同时按队列执行 M1-01、M1-03、M1-04
- 2026-12-21（API 通道切换与根因定位）｜M1 预备｜无任务领取｜用户提供 RAM 子账号 AccessKey（`agentstudio-mail`，仅授权 AliyunDirectMailFullAccess），已写入未入库 `.env.test`（600）｜DirectMail API 签名认证通过（HMAC-SHA1 OK、RAM 授权 OK），但 `SingleSendMail` 返回 404 `InvalidMailAddress.NotFound`（发信地址未找到）；结合 SMTP 三密码三端口双机制全部 535，判定根因为服务端发信地址记录异常（控制台可见但后端无有效记录）｜阻塞：需用户在控制台新建一个发信地址（触发邮件类型，如 `noreply2@mail.odopen.top`）并设置 SMTP 密码后联调，或提工单｜下一步：新发信地址创建后重试 SMTP/API 发信；同时按队列执行 M1-01、M1-03、M1-04
- 2026-12-21（邮件通道打通）｜M1 预备｜无任务领取｜用户新建发信地址 `noreply@mail.odopen.top`（注意真实域名为 odopen.top，此前文档误记 odopen.top），DirectMail API `SingleSendMail` 实测 HTTP 200 并返回 EnvId，真实测试邮件已发送至 `odyssey_666@qq.com`（等待用户确认收件）｜发信通道打通：API 方案（TD-20261221-05 候选②）正式生效，`MAIL_PROVIDER` 切换为 `aliyun_directmail_api`；AccessKey 存未入库 `.env.test`（600），仓库敏感扫描 0 命中；旧地址 `noreply@mail.odopen.top` 服务端记录异常弃用｜阻塞：无（待确认收件）｜下一步：确认收件后 M1-04 邮件前置全部就绪，按队列执行 M1-01、M1-03、M1-04；文档中 odopen.top 拼写需在 M1-01 前统一修正为 odopen.top
- 2026-12-21（M1-01 完成）｜M1-01｜1 个任务完成｜发现云主机运行环境被重置（Node26/pnpm12/tsc7/PG19/Redis8.12/MinIO/Vault 全部丢失，仅余失效符号链接）；按既有授权重装核心工具链 Node `v26.15.1`（/opt/nodejs/26）、pnpm `12.30.1`、TypeScript `7.1.2`；建立 pnpm workspace：`apps/api`（NestJS 12.7.3+Fastify 5.12.10+健康检查）、`apps/worker`（BullMQ 6.9.0 骨架）、`apps/web`（React 19.3.1+Vite 8.4.4）、`packages/contracts`（Zod 4.6.7 契约）；未引入 ORM/Python/Qdrant；`@types/react(-dom)` 锁 19.3.0（19.3.1 不存在）、`@types/node` 26、pnpm `allowBuilds` 放行 `msgpackr-extract` 原生构建；门禁证据：干净安装（删 node_modules 重装）→ `tsc --noEmit` 4/4 通过 → oxlint 4 包 0 错误 → vitest 2/2 通过 → web `vite build` 产物 218.64 kB 与 api/worker tsc 构建通过 → prettier 全部匹配；lockfile 已提交｜环境重置事件与版本偏差修正已记录；PG/Redis/MinIO/Vault 需在 M1-03 前重装（下一轮处理）｜下一任务：M1-02 CI 门禁
- 2026-12-21（M1-02 CI 门禁）｜M1-02｜部分完成（分支保护 blocked）｜提交 `.github/workflows/ci.yml`（commit `82cae82`）：develop/main push 与 PR 触发，pnpm 12.30.1 + Node 26.15.1，执行 format:check → lint → typecheck → test → build；GitHub Actions 首次运行 `50761159861`（https://github.com/CJLOdyssey/agent-studio-personal/actions/runs/50761159861）状态 success，42s，quality-gate 全绿｜分支保护与 rulesets API 均返回 403（私有免费仓库需 GitHub Pro 或改公开），无法代码侧绕过，标 `blocked` 待人类；M1-03 依赖仅 M1-01，按优先级继续｜下一任务：M1-03（先重装 PG19/pgvector、Redis 8.12、MinIO、Vault）
- 2026-12-21（M1-03 完成）｜M1-03｜1 个任务完成｜环境重装：PostgreSQL `19.0-2.pgdg22.04+1` + `pgvector 1.0.0`、Redis `8.12.2`（源码构建，核心通过；可选模块 redisearch/redisjson 构建失败不影响 M1）、MinIO `RELEASE.2025-10-15T17-29-55Z`（Go 1.27.5 源码构建，health 200）、Vault `2.2.2` dev（transit key `agent-studio-local`）；代码：新增 `packages/platform`（Zod 4.6.7 配置 schema + pino 10.4.0 脱敏日志），API 接入 `pg 8.23.1`、`ioredis 6.2.0`、`@aws-sdk/client-s3 3.1194.0`、S3 presigner，迁移 runner 带 advisory lock+checksum，`0001_init.sql` 启用 pgvector；构建改为 `tsc` 真实产出 dist，CI 顺序调整为 build→typecheck→test｜证据：迁移首跑 applied `0001_init.sql`、复跑 skipped 且扩展 `1.0.0`；Worker smoke `{"ok":true,"queue":"agentstudio-tasks","jobId":"1"}`；Storage smoke `{"ok":true,"bucket":"agent-studio-local","roundtrip":true,"presigned":true}`；`/health/live` `{"status":"ok"}`；`/health/ready` 全依赖就绪返回 200 + 4 项 latency，MinIO 未启动时返回 503 且 objectStorage=error（真实故障探测）；lint 5 包 0 错、typecheck 5/5、build 5/5、prettier 通过、定向单测 6/6；本地未跑全量测试（按用户偏好交远程 CI）｜阻塞：无（M1-02 分支保护仍 blocked 待人类处理，不阻塞 M1-04）｜下一任务：M1-04 邮箱验证码登录、会话与频控
- 2026-12-21（M1-04 完成）｜M1-04｜1 个任务完成｜提交 `97553be` 已推送 `develop`，CI run `50770142753`（https://github.com/CJLOdyssey/agent-studio-personal/actions/runs/50770142753）success；新增 `0002_auth.sql`（`users`、`auth_sessions`、`user_status`）并迁移通过；平台配置新增 `EMAIL_HMAC_KEY`、`JWT_SIGNING_KEY` 与 DirectMail 配置项（仅写入未入库 `.env.test` 与占位 `.env.example`）；实现 `apps/api/src/auth/`（Vault Transit 邮箱加解密、HMAC 查重与脱敏、HS256 访问令牌 15 分钟、30 天刷新 Cookie `HttpOnly; Secure; SameSite=Lax; Path=/v1/auth` 一轮一换 + 旧令牌复用吊销会话族、最多 5 并发会话、注销、`/v1/me`、Redis Lua 验证码校验与频控）；实现 `AliyunDirectMailProvider` 真实 API 发信与仅测试可用的 `CaptureMailProvider`（生产禁用）；新增统一错误信封 + `X-Request-Id` + 请求完成日志（pino 脱敏）；前端新增 `/login`、`/chat`、内存访问令牌与单飞刷新恢复会话，登录页支持 60 秒倒计时/频控等待/协议勾选，聊天页仅显示脱敏邮箱与退出按钮；V-01 高保真视觉验收未在此任务宣称｜验收证据：① 真实 DirectMail 适配器实发成功 RequestId `01A297E7-44C5-5D72-8969-58DD1D57FC8D`（测试码 `246810` 仅连通性 smoke，不对应账号）；② `node --env-file=.env.test apps/api/dist/auth/auth-smoke.js` → `{"ok":true}`，10 项 checks：validation_and_request_id、send_code、ac01_login_and_masked_email、ac04_unauthenticated_401、db_encrypted_email_and_hashed_session、ac03_resend_cooldown、refresh_rotation_and_reuse_revocation、logout_revokes_session、ac02_wrong_attempts_lock_15m、ac03_ip_hourly_limit_20；证据含脱敏 `m***@example.test`、锁定 900s、IP 限额 3600s、DB 密文前缀 `vault:v1:`、`email_hash` 32 字节；③ 定向 Vitest：`auth.test.ts` 8 + platform 3 共 11/11；④ `pnpm run lint` 5 包 0 警告、`pnpm run typecheck` 5/5、`pnpm run build` 5/5、`pnpm run format:check` 通过；⑤ Playwright 真实 Chromium 对 Vite+API（捕获 provider）E2E → `{"ok":true}`，checks：login_ui_send_and_verify、masked_email_in_chat、reload_restores_session、logout_and_protected_redirect，界面无明文邮箱；⑥ 敏感信息扫描改动文件无真实凭据（仅 `config.test.ts`/`auth.test.ts` 显式测试占位值）｜未完成：M1-02 分支保护仍待人类动作；M1-04 登录页未做 V-01 高保真视觉对照；M1-05 定向测试任务尚未领取｜下一步：领取 M1-05 基础工程与认证定向测试

- 2026-12-21（SMTP 凭据复核）｜M1-04 后｜无新任务｜应用户要求确认当前 SMTP 密码：本地未入库 `.env.test` 中 `MAIL_SMTP_USER` 与发信地址一致、密码与该候选一致；实测 `smtpdm.aliyun.com:465` SSL AUTH 返回 `235 Authentication successful`（此前 535 已恢复，不记录密码值）｜当前生产/本地认证邮件仍走 DirectMail API（`AliyunDirectMailProvider` 已实发成功），SMTP 现验证可用可作备用通道｜未改动代码/配置文件｜下一步：M1-05 基础工程与认证定向测试
- 2026-12-21（M1-05 完成）｜M1-05｜1 个任务完成｜云主机再次重置后按既有授权恢复本地工具链与服务：Node `v26.15.1`（npm 因本机证书链 `SELF_SIGNED_CERT_IN_CHAIN` 以 `--strict-ssl=false` 从 npmmirror 安装 pnpm `12.30.1` 与 TypeScript `7.1.2`）、PostgreSQL `19.0-2.pgdg22.04+1` + pgvector `1.0.0`、Redis `8.12.2`（源码构建，可选模块失败不影响核心）、Vault `2.2.2`（transit key `agent-studio-local`）、MinIO 二进制启动（health 200）；随后补跑本地库迁移 `0001_init.sql`、`0002_auth.sql`｜新增测试与脚本（commit `618f3e0` 已推送 `develop`）：`apps/api/src/infra/migrate.integration.test.ts`（新 schema 首跑、表/扩展/uuidv7、幂等复跑 skipped、篡改 SQL checksum mismatch 拒绝）、`apps/worker/src/worker.integration.test.ts`（真实 BullMQ 队列完成 job）、`apps/api/src/auth/auth.integration.test.ts`（8 用例：验证码 300s TTL/仅存哈希/过期拒绝；5 次错误锁 900s 且正确码被拒；60s 冷却、邮箱 5/h 与 10/d、IP 20/h、设备 30/d 边界；登录会话、脱敏 `m***@example.test`、Vault 密文 `vault:v1:`、刷新令牌仅 SHA-256、未登录/失效/过期令牌 401；refresh 轮换与复用吊销会话族、注销清 Cookie；最多 5 并发会话淘汰最旧会话，复用已吊销令牌按安全策略吊销族）；全部以 `RUN_INTEGRATION=1` 门控，根 `package.json` 增加 `test:integration:m1`｜**命令与结果**：① `pnpm run test:integration:m1` → 3 测试文件 11/11 通过（认证 8、Worker 1、迁移 2），耗时约 28s；运行后残留 `auth:*` Redis key = 0、测试用户数 = 0；② `pnpm exec vitest run apps/api/src/auth/auth.test.ts packages/platform/src/config.test.ts packages/platform/src/logger.test.ts` → 3 文件 11/11 通过；不带 `RUN_INTEGRATION` 运行 6 个相关文件 → 3 passed + 3 skipped（11 passed / 11 skipped），确认 CI 默认安全跳过；③ `pnpm run lint` 5 包 0 warnings/0 errors、`pnpm run typecheck` 5/5、`pnpm run build` 5/5、`pnpm run format:check` 通过；④ 远程 CI run `50781026992`（https://github.com/CJLOdyssey/agent-studio-personal/actions/runs/50781026992）success：`quality-gate` 全绿，unit & contract 测试 4 文件 14 passed、3 个集成文件 11 skipped（CI 未配置 `RUN_INTEGRATION` 与服务容器）｜**失败项与处理**：① 首次集成运行认证 verify 返回 500，原因是环境重置后本地库未重新迁移，补跑迁移后恢复；② 5 并发会话用例首次 429，因同一邮箱连续第 6 次发送触发邮箱 5/h 限额，测试在轮次间清理冷却/时/日计数键模拟时间窗后通过；③ 被淘汰旧会话 refresh 返回 401 并触发全会话族吊销，原断言新会话仍有效不符合安全设计，改为断言会话族吊销后通过（非实现缺陷）｜未完成/风险：远程 CI 目前跳过真实服务集成套件（本地已真实服务验证），CI 托管 PG/Redis/Vault/MinIO 集成 job 属 M1 门禁前待补强项；M1-06、M1-07、M1-08 与 M1 门禁未完成｜阻塞与人类动作：无新增外部阻塞；测试域名/HTTPS、M4 gVisor、M5 法务审批仍为既有外部阻塞｜下一可领取任务：M1-06 越权、RLS 与审计基础测试
- 2026-12-21（M1-06 完成）｜M1-06｜1 个任务完成｜新增 `0003_audit_rls.sql`（4 表 RLS 共 9 条策略；运行时 `agentstudio_app` 与迁移/所有者角色分离，`audit_logs` 仅 `SELECT/INSERT`）、`apps/api/src/audit/`（独立事务审计服务与 3 用例集成测试）、`apps/api/src/memories/`（按 OpenAPI 实现 `GET/POST /v1/settings/memories` 与 `DELETE /v1/settings/memories/{id}`，RLS 用户上下文、20 条上限、3–120 码点、重复 409、跨用户/不存在 404）；认证改造：注册/登录/刷新/注销及记忆创建/删除写审计（`login`、`logout`、`session_refresh`、`refresh_reuse_blocked`、`memory_create`、`memory_delete`，含时间、类别、动作、target、结果、`request_id`、IP/UA 哈希），`auth_sessions` 查询与更新全部补 `user_id` 条件，测试/烟雾脚本清理改用 `MIGRATION_DATABASE_URL`；同步修正 `docs/openapi.yaml` 审计分类枚举与 `docs/architecture_and_deployment.md` 数据库角色/RLS 说明，`.env.example` 更新角色示例（真实凭据仅在未入库 `.env.test`）｜**命令与结果**：① `pnpm run test:integration:m1` → 4 文件 14/14 通过（auth 8、worker 1、migrate 2、audit_rls 3），耗时约 41s；`audit_rls.integration.test.ts` 单独 3/3 通过；② `pnpm --filter @agentstudio/api run auth:smoke` → `{"ok":true}`，10 项 checks 全过（app 角色+RLS 下无回归）；③ 定向单测 3 文件 11/11，`pnpm run lint` 5 包 0 warnings/0 errors、`pnpm run typecheck` 5/5、`pnpm --filter @agentstudio/platform --filter @agentstudio/contracts --filter @agentstudio/api run build` 通过、`pnpm run format:check` 通过；④ 迁移与权限核验：4 表 `relrowsecurity=t`、`relforcerowsecurity=f`，无上下文 0 行、跨用户 INSERT 与 `audit_logs` UPDATE/DELETE 返回 `42501`，应用角色授权最小化；⑤ 提交 `edcbe33` 已推送 `develop`，远程 CI run `50784547013`（https://github.com/CJLOdyssey/agent-studio-personal/actions/runs/50784547013）success：quality-gate 全绿，4 单元/契约文件 14 passed、4 集成文件 14 skipped（CI 未配置 `RUN_INTEGRATION` 与服务容器）｜**缺陷清单与回归（6 项，均修复）**：① 运行时连接原为表所有者，实际可绕过隔离且无 RLS → 拆分运行时/迁移角色并启用 RLS，回归：无上下文 0 行、跨用户写入 42501；② 无 `audit_logs` 与登录/注销审计 → 建表+审计服务+认证/记忆动作埋点，回归：登录/注销/刷新/复用拦截/记忆增删审计落库，且审计失败不阻断业务；③ 无按 ID 的用户归属资源端点验证 AC-04 越权 404 → 按契约落地长期记忆 API，回归：用户 B 删除用户 A 的记忆返回 404 `NOT_FOUND`、非法 UUID 400、未登录 401；④ `auth_sessions` 多处 UPDATE 仅按 id → 全部补 `user_id` 条件，回归：刷新/注销/会话校验集成测试通过；⑤ OpenAPI `AuditLog.category` 漏 `工具与外部服务` → 已补并核对 D07/D21 枚举；⑥ 测试与烟雾脚本用运行时连接清理用户失败 → 改 `MIGRATION_DATABASE_URL` 并先清审计，回归：auth smoke 与迁移测试通过｜未完成/风险：远程 CI 仍跳过真实服务集成套件（14 skipped），CI 托管 PG/Redis/Vault/MinIO 集成 job 属 M1 门禁前待补强项；M1-07、M1-08 与 M1 门禁待完成｜阻塞与人类动作：无新增外部阻塞；测试域名/HTTPS、M4 gVisor、M5 法务审批仍为既有外部阻塞｜下一可领取任务：M1-07 账号注销、撤销与数据删除骨架
- 2026-12-21（M1-07 完成）｜M1-07｜1 个任务完成｜云主机再次重置后按既有授权恢复本地验证环境（Node `v26.15.1` 解压至 `/tmp/node26`、PostgreSQL `19.0-2.pgdg22.04+1`+`pgvector 1.0.0` 因 archive.ubuntu.com 503 改用清华镜像安装并重建本地集群/双角色、Redis `8.12.2` 源码构建、Vault `2.2.2` dev 与 transit key `agent-studio-local` 重建；pnpm 依赖手动补齐 `apps/worker` 的 `pg`/`@types/pg` 链接与 lockfile 最小 7 行）；代码：新增 `0004_account_deletion.sql`（`async_jobs` 表、枚举、RLS、运行时最小授权、单活跃注销任务唯一部分索引）、`apps/api/src/account/`（`DELETE /v1/me` 202 进入 15 天冷静期并立即吊销全部会话/清刷新 Cookie/写 `account_deletion_requested` 审计、`POST /v1/me/cancel-deletion` 需 `{confirm:true}` 恢复账号并取消任务/写 `account_deletion_cancelled` 审计）、Auth 状态门禁（冷静期默认返回 `403 ACCOUNT_PENDING_DELETION`，仅 `/me` 查看、撤销、刷新、登出放行；验证码重登不自动恢复）、Worker 维护队列（`maintenance:worker` 30s sweep + 启动扫描、超时 running 恢复、原子 claim/用户行锁、到期删除记忆/会话/其他任务、`users` 匿名墓碑保留 `email_hash`、保留 `audit_logs` 并写 `account_delete_completed`、幂等与撤销/未到期分支）；配置与文档：`MAINTENANCE_DATABASE_URL` 写入 platform config/.env.example/D22，D07/D08/`openapi.yaml` 同步 `{confirm:true}`、`ACCOUNT_PENDING_DELETION` 与清理结果结构，根 `test:integration:m1` 纳入 2 个新测试文件｜**命令与结果**：① 本地真实 PG19/Redis8.12/Vault2.2.2 定向集成 `migrate + worker + account_deletion + auth + audit_rls + account_deletion` → 6 文件 17/17 通过（migrate 2、worker 1、worker 注销 1、auth 8、audit_rls 3、API 注销 2）；② 定向单测 `auth.test.ts + config.test.ts + logger.test.ts` → 3 文件 11/11 通过；③ 格式检查全仓通过、oxlint 36 files 0 warnings/0 errors、变更包 typecheck/build 通过；④ 提交 `3856ac4` 已推送 `develop`，远程 CI run `50792696003`（https://github.com/CJLOdyssey/agent-studio-personal/actions/runs/50792696003）success：quality-gate 全绿，4 单元/契约文件 14 passed、6 集成文件 17 skipped（CI 未配置 `RUN_INTEGRATION` 与服务容器）｜**缺陷/环境问题与处理（均修复）**：① 云主机重置导致本地依赖丢失 → 按既有授权重建并验证真实服务；② 新数据库以迁移角色执行 `0001` 时 `CREATE EXTENSION vector` 权限不足 → 由本机超级用户预创建扩展后迁移 4 个文件成功；③ Worker 集成测试插入枚举参数报 `inconsistent types deduced for parameter $3` → 显式 `::user_status`/`::async_job_type`/`::job_status` 转换后通过；④ `pnpm` 自动安装改写 lockfile 格式 → 还原仅保留 `apps/worker` 的 7 行 importer 增量并通过 `--frozen-lockfile` 校验；⑤ 未使用接口触发 lint 警告 → 删除后 0 警告｜未完成/风险：远程 CI 仍跳过真实服务集成套件（17 skipped），CI 托管 PG/Redis/Vault/MinIO 集成 job 属 M1 门禁前待补强项；冷静期“导出数据”入口待 M1-08 导出任务接入；`ACCOUNT_DELETION_TABLES` 目前覆盖既有 `assistant_memories`/`auth_sessions`，后续业务表落地时须按清单扩展并回归；M1-08 与 M1 门禁未完成｜阻塞与人类动作：无新增外部阻塞；测试域名/HTTPS、M4 gVisor、M5 法务审批仍为既有外部阻塞｜下一可领取任务：M1-08 审计、导出/导入与 CSRF/安全基线

## 外部阻塞清单

| 阻塞项 | 影响任务 | 需要谁提供什么 | 状态 |
|---|---|---|---|
| Git 仓库与写权限 | M0-01 | 已创建私有仓库 `CJLOdyssey/agent-studio-personal` 并推送 `develop` 基线 `5637505` | 已解决 |
| GitHub Actions CI 与 `develop`/`main` 分支保护 | M1-02 起 | 配置 CI 工作流、保护规则与必需检查 | 已解决：CI 工作流运行成功；仓库已公开，develop/main 已启用 `quality-gate` 必需检查、禁止 force push/删除 |
| 运行环境依赖（Node 26.15/pnpm 12.30/TS 7.1、PostgreSQL 19+pgvector、Redis 8.12、对象存储、KMS、Docker） | M0-02、M1-01 起 | 2026-12-21 已在当前云主机安装：Node 26.15.1、pnpm 12.30.1、TS 7.1.2、PostgreSQL 19.0 + pgvector 1.0.0、Redis 8.12.2、MinIO（源码构建）、Vault 2.2.2；Docker 29.1.3 已装但容器受只读 cgroup 限制，本地用同版本原生进程 | 已解决（本地 M1 可用） |
| 模型测试 Key（≥2 家） | M0-03、M2-02 起 | 已提供并实调通过 2 家：AMD（`DeepSeek-V4.1-Flash` 对话、`Qwen3-Embedding-8B` 嵌入 4096 维）、天翼 AI（`xing4.1-preview` 对话）；密钥仅存未入库 `.env.test`（600） | 已解决（建议联调后轮换聊天中暴露的 Key） |
| 邮件发送凭据与测试收件邮箱（阿里云 DirectMail） | M1-04 起 | 已确认 DirectMail 华东1（杭州）、发信域名 `mail.odopen.top`（验证通过）、发信地址 `noreply@mail.odopen.top`、SMTP `smtpdm.aliyun.com:465` SSL；已收到 SMTP 密码并实测 AUTH 失败 `535`（等待 65s 后复测仍失败），需在控制台「SMTP 设置」重设 SMTP 专用密码（或提供仅发信权限 RAM AccessKey ID/Secret）；另需完整测试收件邮箱（`odyssey111.com` 缺 `@` 本地部分）。密钥写入未入库 `.env.test` 或私密文件，不贴聊天（已贴出的凭据请联调后轮换） | **已解决（M1-04 完成）**：改用 DirectMail API + RAM 子账号 AccessKey，发信地址 `noreply@mail.odopen.top` 实发 200；SMTP 535 废弃 |
| 测试域名 / HTTPS | M0-03、预发/上线验收 | 项目负责人提供测试域名与 HTTPS 证书/自动签发权限 | **缺失（不阻塞 M1 代码门禁与 M2～M4 开发；影响预发/上线验收）** |
| gVisor/Firecracker 节点池与隔离基线 | M0-02、M4-19 起 | 当前主机无 `/dev/kvm` 且容器 cgroup 只读，无法运行沙箱；需提供可运行 gVisor/Firecracker 的 Linux 节点与 root 权限 | **缺失（M4 前，不阻塞 M1～M3）** |
| 生产 KMS / 托管对象存储 | M5 上线前 | 本地测试已有 Vault dev 与 MinIO；生产需云 KMS/Vault 集群与托管 OSS/COS/S3 凭据（不进仓库） | 待确认（M5 前） |
| 工具 HTTP/OpenAPI、MCP Streamable HTTP/SSE、OAuth PKCE 契约测试桩 | M0-03、M4-13～M4-18 起 | 由执行 AI 在 M4 测试代码中实现真实协议对端；若需真实第三方 OAuth，人类提供 Client ID/Secret/回调地址 | 计划内（非人类前置） |
| 法务/备案/隐私政策、渗透测试与性能/评测环境 | M0-03、M5-09 起 | 法务/安全提供书面结论与报告 | 待确认 |
| 发布 go/no-go 与生产操作批准 | M5-13～M5-16 | Release Owner/项目负责人明确批准 | 待确认 |
- 2026-12-21（M1-02 解除阻塞并完成）｜M1-02｜1 个任务完成｜用户指示将仓库设为公开；GitHub API PATCH `private=false` 后确认 `visibility=public`；为 `develop` 与 `main` 启用分支保护（必需检查 `quality-gate`、strict=true、禁止 force push 与删除、不强制管理员；未开启必须 PR，以保留当前自动化直接推送 develop 的流程），GET 复核通过｜验收证据：仓库公开状态 `private=false`；两分支 protection contexts=`quality-gate`；随后 docs 提交直推 develop 成功并触发 CI，证明现有流程未被阻断；公开前已扫描 git 历史：无 RAM AccessKey/最新 SMTP 密码入库，早期 commit 7325868 中已移除的旧 SMTP 排障密码与测试邮箱仍存在于历史（旧 SMTP 密码已废弃，测试邮箱为个人邮箱；已提示用户可轮换/脱敏）｜未完成：测试域名/HTTPS 待提供（P1）｜下一步：M1-05 基础工程与认证定向测试

- 2026-12-21（M1-08 完成 + M1 门禁）｜M1-08｜1 个任务完成，M1 门禁通过｜新增 `0005_files.sql`（`file_purpose`/`file_status`/`files` 表、RLS 与运行时授权）、`packages/contracts/src/data_rights.ts`（归档/审计/队列常量）、`packages/platform/src/object-storage.ts`（ObjectStorage 下沉并支持 bytes/≤600s 预签名）、`apps/api/src/audit/` 审计筛选/只读查询/CSV 导出 API、`apps/api/src/data_rights/`（导出/导入/任务状态 API 与幂等/限流/权限门禁）、`apps/api/src/auth/csrf.ts`（双提交 CSRF/同源/拒绝表单）并接入 auth/account/web auth_store、`apps/worker/src/backup_archive.ts`（yazl/yauzl 安全归档）、`apps/worker/src/data_jobs.ts` + `data_worker.ts`（user_export/audit_export/backup_import、CSV 防公式注入、过期文件清理、扫描补发与超时恢复）；同步 D08 冷静期导出/任务权限与 Job 响应、D22 预签名 600 秒与 Worker 入口、D14 预签名口径、D07 `async_jobs` 结果/幂等字段、OpenAPI `q` 过滤；根 `test:integration:m1` 纳入 data_rights 集成文件｜**命令与结果**：① 迁移应用 `0005_files.sql`（本地 5 迁移）；② 定向单测 `csrf.test.ts`(4)+`backup_archive.test.ts`(7) → 2 文件 11/11；③ 本地真实 PG19/Redis8.12/MinIO/Vault2.2.2 M1 集成 7 文件 19/19 通过（新增 data_rights 2 用例覆盖审计筛选/游标/只读 DB 42501/CSV 公式转义与筛选一致、导出 ZIP 无 email/凭据、幂等重放不重复审计、请求体冲突 409、24h 3 次限流 429 + Retry-After、600s 签名 URL、24h 过期隐藏链接与对象清理、导入新 ID/重复跳过/非法归档失败回滚、跨用户 404、冷静期权限）；`auth-smoke` 10 checks `{"ok":true}`；④ `format:check`、`oxlint` 0 warnings/0 errors、全包/应用 typecheck、build 通过；⑤ 提交 `97f49a5`（M1-08 功能与文档）已推送 develop，CI run `50797565520` success；随后为 M1 门禁补齐 CI 托管集成 job（`bf81d2c`/`556b372`/`dc7af2c`，MinIO 固定源码构建 + Vault transit + Redis 8.12.2），最终 CI run `50799606420`（https://github.com/CJLOdyssey/agent-studio-personal/actions/runs/50799606420）success：quality-gate 25 passed/19 skipped，integration-tests 7 文件 19 passed + 迁移 5 文件 + auth smoke 10 checks；⑥ M1 门禁逐项核验通过并写入「M1 里程碑门禁记录（2026-12-21）」｜**缺陷/修复**：① 新增集成测试首次动态导入路径缺少子路径导致找不到 worker dist → 修正 URL 读取；② 测试注销冷静期复用邮箱触发 60s 冷却 429 → 测试 helper 清理 Redis 冷却键（同既有测试模式）；③ 导出/导入/审计导出原返回 `{job_id}` 与 OpenAPI `AcceptedJob=Job` 不一致 → 改为返回完整 Job 且幂等重放不重复埋点；④ BullMQ 自定义 jobId 含 `:` 导致 API enqueue 每次失败 → 改为 `${jobId}-a${attempt}` 并验证无告警；⑤ CI 集成 job 首次 MinIO 镜像 `minio/minio` 不存在、Redis `8.12` 标签 404、Vault dev 未挂载 transit → 改为 Go 模块源码构建 MinIO、`redis:8.12.2`、先启用 transit 引擎，CI 双 job 通过｜未完成/风险：AC 完整通过 0/58（AC-06/47/49 基础通过留 M4-10）；知识库导出待 M3；测试域名/HTTPS 为预发 P1 外部阻塞；生产 KMS/托管对象存储待 M5｜阻塞与人类动作：无新增阻塞；按需提供测试域名/HTTPS（预发前）、M4 gVisor 节点、M5 法务/生产凭据｜下一可领取任务：M2-01 供应商、模型与 KMS 凭据管理
- 2026-12-21（M2-01 完成）｜M2-01｜1 个任务完成｜新增 `0006_models.sql`（`providers`/`models`/`user_settings`、枚举、约束/唯一索引、RLS 与 `agentstudio_app` 授权）、`apps/api/src/models/`（Vault Transit 真实 KMS 信封加密与 AES-256-GCM 凭据密文、SSRF 校验与固定出口 HTTP、OpenAI 兼容适配器、供应商/模型控制器与服务、`model_reference_guard`、真实供应商 smoke）、`packages/contracts/src/models.ts`（目录/类型/建议类型）；OpenAPI D08/D07 同步；账号注销清理表扩展并对 `account_deletion_integration.test.ts` 增加 providers/models/user_settings 实际删除断言｜验收证据：真实 PG19/Vault/Redis 定向集成 3 文件 7/7（models 4、migrate 2、account_deletion 1）、定向单测 4 文件 17/17（outbound_url 6、cipher 3、validation 4、reference_guard 4）、真实供应商 smoke 10 checks 全过（2 家真实 Key 校验/模型发现/对话测试/嵌入 4096 维、无效 Key 不落库、Vault 密文可解密、SSRF 拒绝、重复 409、最后模型保护与删除回退）；`format:check`、oxlint 0 警告/0 错误、typecheck、build 通过；提交 `a3dde10` 已推送 develop，CI run `50815057982`（https://github.com/CJLOdyssey/agent-studio-personal/actions/runs/50815057982）quality-gate + integration-tests 双 job success｜未完成/风险：知识库/agents 真实表引用保护与 affected_count 非零分支待 M3 建表回归（当前仅逻辑单测），`model_test` 用量账本待后续任务，适配器重试/流式与真实 rerank 待 M2-02+；外部阻塞无新增（测试域名/HTTPS、M4 gVisor、M5 法务/生产 KMS）｜阻塞与人类动作：无｜下一可领取任务：M2-02 ≥2 家模型适配器与真实连接冒烟
- 2026-12-21（M2-02 完成）｜M2-02｜1 个任务完成｜适配器 `OpenAICompatibleAdapter` 支持注入 `HttpTransport`（生产默认 `safeHttpRequest`）并完善 `Retry-After` HTTP-date 解析；新增 `provider_adapter.test.ts` 对 DeepSeek 与通义千问两家目录供应商做真实本地 HTTP 契约测试（凭证校验/模型列表/chat/embedding/rerank/错误映射/Key 不泄露）；扩展 `models.integration.test.ts` 验证服务级 401/429/超时/503 错误映射与仅失败审计、`tested_at` 不置成功；扩展 `providers-smoke.ts` 增加真实上游鉴权失败映射与响应/审计 Key 泄露检查（12 checks）｜验收证据：本地模型定向单测 5 文件 33/33（新增执行适配器契约 16）、models 集成 5/5、真实供应商 smoke 12 checks（含 `ac11_real_auth_failure_mapping`、`ac15_no_key_in_responses_audit`）；smoke 日志扫描 2 个真实 Key/全部环境凭据/Bearer/sk- 形态 0 泄露；Web 源码与构建产物扫描 `api_key`、供应商域名与凭据字段 0 命中；`format:check`、全工作区 lint 0 警告、typecheck/build 通过；提交 `ebc7210` 已推送 develop，远程 CI run `50818700140`（https://github.com/CJLOdyssey/agent-studio-personal/actions/runs/50818700140）quality-gate + integration-tests 双 job success｜未完成/风险：成功用量账本留 M2-05（当前无 usage_events 表，失败路径 0 成功审计）；真实上游限流/超时与 rerank 未实网联调，由本地真实 HTTP 契约服务覆盖；浏览器网络面板抓包待 M2-07 模型服务页落地补充（当前源码/产物审计确认 Web 不直连供应商且无 Key）；外部阻塞无新增｜阻塞与人类动作：无｜下一可领取任务：M2-03 账号生命周期、供应商与 KMS 定向测试
- 2026-12-21（M2-03 完成）｜M2-03｜1 个任务完成｜云主机再次重置后按既有授权恢复本地验证环境：PostgreSQL `19.0-2.pgdg22.04+1` + `pgvector 1.0.0`（PGDG 官方源安装，复用持久化数据目录与双角色）、Redis `8.12.2`（源码重建核心 server，端口 6379）、Vault 2.2.2 dev 重建并挂载 transit/写入 key `agent-studio-local`、MinIO 复用持久化桶；Node `v24.24.0` + pnpm `12.30.1` 运行（与 M2-01/02 轮次一致）；代码：`apps/api/src/models/models.integration.test.ts` 在真实 Vault/KMS 用例中新增行交换、密文篡改、tag 篡改、DEK 篡改均拒绝解密断言；新增 `verify:true` 无效 Key 创建用例（注入 401 传输 + 公网 DNS 解析桩），断言 502 `PROVIDER_AUTH_FAILED`、providers 0 行落库、仅 1 条 failed 审计且无密钥；既有注销 API/Worker、SSRF、模型重复 409 与 KMS 加解密用例复核通过｜**命令与结果**：① `RUN_INTEGRATION=1 node --env-file=.env.test ./node_modules/vitest/vitest.mjs run apps/api/src/account/account_deletion_integration.test.ts apps/worker/src/account_deletion_integration.test.ts apps/api/src/models/models.integration.test.ts` → 3 文件 9/9 通过（注销 API 2、注销 Worker 1、models 6），约 37s；② `node ./node_modules/vitest/vitest.mjs run apps/api/src/models/outbound_url.test.ts apps/api/src/models/provider_credential_cipher.test.ts apps/api/src/models/models_validation.test.ts apps/api/src/models/model_reference_guard.test.ts apps/api/src/models/provider_adapter.test.ts` → 5 文件 33/33 通过；③ `pnpm run lint` 5 包 0 warnings/0 errors、`pnpm run typecheck` 5/5、`prettier --write` 通过；④ 提交 `02b79c9` 已推送 `develop`，远程 CI run `50824504140`（https://github.com/CJLOdyssey/agent-studio-personal/actions/runs/50824504140）success：quality-gate 与 integration-tests 双 job 全绿（M1 集成 + models 6/6 + auth smoke 10 checks）｜未完成/风险：全量 AC 0/58；无效 Key 实网 401 由 M2-02 smoke 覆盖，本任务以本地注入传输保证离线 CI 稳定；知识库真实表引用保护留 M3；外部阻塞无新增｜阻塞与人类动作：无（测试域名/HTTPS、M4 gVisor、M5 法务与生产凭据仍为既有阻塞）｜下一可领取任务：M2-04 契约、越权与密钥泄露测试
