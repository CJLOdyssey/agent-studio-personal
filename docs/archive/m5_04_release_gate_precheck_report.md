# M5-04 备份恢复演练、依赖/镜像扫描与发布门禁预检报告

- 完成日期：2026-12-24（Asia/Shanghai）
- 任务：M5-04 备份恢复演练、依赖/镜像扫描与发布门禁预检
- 对应依据：D24、D21、D01、AC-52、AC-54
- **任务结论：`blocked`（不标记 `done`）**。依赖/secret/生产构建扫描与 4 个候选容器镜像的 Trivy 扫描已通过（镜像 Critical/High/Unknown 0、secret 0），本地 PITR + 对象恢复演练通过；但预发环境恢复演练（AC-52）尚无真实执行证据，按规则保持阻塞，不以本地演练替代。候选镜像由 Buildah + chroot 按 Dockerfile 步骤等价构建（本机 `/sys/fs/cgroup` 只读，`docker buildx build` 未执行），Dockerfile 原生构建验证仍需在具备 cgroup 的环境/CI 补跑。

## 1. 验收证据总览

| 验收项 | 状态 | 本轮证据 | 未完成/阻塞原因 |
| --- | --- | --- | --- |
| ① 预发数据库 PITR + 对象存储恢复演练，抽样一致且 RTO/RPO 对比 D01 | **blocked** | `docs/archive/m5_04_restore_drill_local.json`：隔离本地 PostgreSQL 19 集群 + 临时 MinIO 真实执行 base backup、WAL 归档、命名恢复点、版本化对象备份/恢复；RTO 1.294s、RPO 0.096s，3 行恢复、恢复点后的写入/更新/对象版本均被排除，对象校验和与数据库引用一致 | 运行在本地隔离实例，`staging_evidence=false`、`acceptance_gate_satisfied=false`；没有人类提供的预发 PostgreSQL/对象存储/备份与恢复目标环境，不能作为 AC-52 预发证据 |
| ② 依赖/镜像/secret 扫描无未接受的 Critical/High | **通过** | 依赖：`docs/archive/m5_04_release_gate_scan.json` 的 OSV 扫描 561 个锁文件包，Critical/High/Moderate/Low/Unknown 均为 0；secret：287 个运行时文件 0 命中，tracked 敏感文件 0；镜像：`docs/archive/m5_04_image_scan.json` 记录 4 个候选镜像（api/worker/tool-runner/web）经 Trivy 0.77.0 `--scanners vuln,secret` 扫描，Critical/High/Medium/Low/Unknown 均 0、secrets 0，manifest/config digest 与 OS 版本均已留证 | 无（镜像扫描门禁通过）；本机 `docker buildx build` 因 cgroup 只读未执行，Dockerfile 原生构建与同 digest 部署验证归预发/CI 环境 |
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
- 依赖扫描口径：锁文件全部包（含 devDependencies）；无网络时脚本会显式 `skipped` 而不是伪通过。镜像构建与漏洞扫描见第 3.3 节。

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

### 3.3 容器镜像构建、加固与 Trivy 扫描

- **镜像定义**：新增 `Dockerfile` 与 `.dockerignore`。多阶段构建：`node_base/build` 安装 `pnpm@12.30.1` 并执行 `pnpm install --frozen-lockfile`、`pnpm run build`；`api_build/worker_build/tool_runner_build` 分别执行 `pnpm --filter ... deploy --prod` 并清理 `src`、tsconfig、`*.map` 与 workspace 包源码；运行时基于 `node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33`，执行 `apk upgrade --no-cache` 并删除 `/usr/local/lib/node_modules`（npm）及 `npm`/`npx`/`corepack` 入口，仅保留 Node 运行时与生产依赖，以 `USER node` 运行。Web 阶段基于 `nginxinc/nginx-unprivileged:stable-alpine@sha256:f5116ed4606f3eb015dd4a8e28cb9b351476dc0ad4bc6e9f93b19cec130cdf03`，执行 `apk upgrade --no-cache`，取消基础镜像对 nginx 的版本锁定并移除未使用的 geoip/image-filter/njs/xslt 动态模块，升级 nginx 至 `1.30.9-r0`，写入 8080 监听、CSP/安全头、`/v1/` SSE 反代与 SPA fallback 配置，复制 web dist，以 `USER 101` 运行。
- **首轮扫描发现与处置**：最初基于 `node:26.15.1-bookworm-slim`（运行时保留自带 npm）与未升级 nginx 的 `stable-alpine` 构建候选镜像，Trivy 扫描显示 api/worker/tool-runner 各 1 Critical + 34 High（12 条 Debian OS 包 + 23 条来自基础镜像自带 npm 的 `tar@7.5.22`/`promzard@3.0.1`），web 5 Critical + 34 High（Alpine 包与 nginx 1.30.6-r1 均有修复版本）。采用上述 Alpine 运行时、移除 npm/corepack、Alpine 包升级与 nginx 1.30.9 升级后重新构建并扫描，4 个镜像 Critical/High/Medium/Low/Unknown 与 secrets 全部清零。
- **本机构建方式与限制（透明记录）**：本机安装 Docker 29.10.2 后，`dockerd --storage-driver=vfs --iptables=false --ip6tables=false --bridge=none` 可启动，但 `/sys/fs/cgroup` 为只读挂载，BuildKit/runc 无法创建构建容器（`mkdir /sys/fs/cgroup/docker: read-only file system`），`docker buildx build` 未能在本机执行。候选镜像改用 Buildah 1.23.1 拉取基础镜像并挂载 rootfs，在 chroot 中按 `Dockerfile` 等价步骤执行 Node 26.15.1/pnpm 12.30.1 安装、构建、`pnpm deploy`、运行时升级与文件组装，再以 `buildah commit --format oci` 提交并导出 OCI archive；`Dockerfile` 原生 `docker buildx build` 验证与同 digest 部署仍需在具备 cgroup 的环境或 CI/预发补跑。
- **镜像清单与 Trivy 结果**（扫描器 Trivy 0.77.0，`--scanners vuln,secret`，漏洞库 `UpdatedAt=2026-12-23T19:14:37Z`；完整结构化结果见 `docs/archive/m5_04_image_scan.json`）：

| 镜像 | manifest digest | config digest（image ID） | 基础镜像 / OS | 用户 | Critical / High / Medium / Low / Unknown | secrets | 结论 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| api | `sha256:2e53adeea98f10731a245dcb32283ba42048fda448674aef1963b79e5f5fcdc2` | `sha256:8f48a905185a27e2722695979c9fbfed64c5a000f15b13ecd66d82eab77906fc` | node:26.15.1-alpine / Alpine 3.25.1 | node (1000) | 0 / 0 / 0 / 0 / 0 | 0 | passed |
| worker | `sha256:6abdc5182b2999780326375f8975fd57a124ca053b744bebfa03f19d08206cf7` | `sha256:17e117b247b0477fa07296da40cffcc2961dcd2c2fcdc64933708f0267176ed6` | node:26.15.1-alpine / Alpine 3.25.1 | node (1000) | 0 / 0 / 0 / 0 / 0 | 0 | passed |
| tool-runner | `sha256:9a9cfb70586952dcde94411ad9706e5e92ca2baefeecb7550fcb06bf30d29ff9` | `sha256:4b0b7ab73fa1111106d2fa0c043a6af9bd4b44ea3e244e2f840ab9dc7890a08c` | node:26.15.1-alpine / Alpine 3.25.1 | node (1000) | 0 / 0 / 0 / 0 / 0 | 0 | passed |
| web | `sha256:69ffe34de53093fb1153ad5fe581fa8404f03be94ced10fc761b2e6c0ee15422` | `sha256:9e710c0097a304194edb1a28edbd19840b4082454030a0946acbdbf1c678007d` | nginx-unprivileged:stable-alpine / Alpine 3.24.2（nginx 1.30.9-r0） | 101 | 0 / 0 / 0 / 0 / 0 | 0 | passed |

- **构建产物与运行前检查**：api/worker/tool-runner 生产包包含 `dist` 与裁剪后的 `node_modules`；worker 使用 Alpine/musl 可选原生依赖（`@napi-rs/canvas-linux-x64-musl@1.2.1`、`msgpackr-extract` musl 二进制）；以 uid 1000 在 chroot 中执行 `node --check` 检查入口、读取权限与 tool-runner `state/bundles` 目录可写验证通过；web 以 uid 101 在补齐 `/dev/stdout`/`/dev/stderr` 与上游 `api` hosts 条目后执行 `nginx -t` 通过（配置语法与 upstream 解析正常），并清理了 root 测试产生的 `/tmp/nginx.pid`，最终镜像内无残留 PID 文件。
- **门禁脚本接入**：`scripts/release_artifact_scan.mjs` 新增 `--image-scan`（默认读取 `docs/archive/m5_04_image_scan.json`），校验 4 个必选镜像、schema、manifest digest 格式、Critical/High/Unknown/secret/blocking 计数与 `all_images_passed`；任一缺失/失败/非法摘要会置 `image_scan=blocked|failed` 并阻止门禁。重跑 `pnpm run scan:release` 结果：依赖 561 包 0 漏洞、secret 287 文件 0 命中、build 249 文件 0 禁止词/0 敏感日志、image 4/4 passed、`blockers=[]`、`automated_checks_passed=true`、`release_gate_passed=true`（该字段仅表示依赖/镜像/secret/构建四项自动化门禁，AC-52 预发恢复演练仍单独保持 blocked）。

## 4. 本地备份恢复演练结果

> 结论边界：该演练使用隔离临时端口（PostgreSQL 55439→55440、MinIO 19000）和临时目录，不触碰本地业务数据库；脚本为 `scripts/backup_restore_drill.mjs`，原始输出 `docs/archive/m5_04_restore_drill_local.json`。它证明恢复脚本/流程可执行，**不是预发或生产恢复演练证据**。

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
| 功能与质量 | D14 全量黄金集与 20% 人工盲评 | blocked | `docs/archive/m5_03_golden_dataset_readiness.json` 15 项缺口；需人工标注/双人复核 |
| 功能与质量 | D22 性能基线 | 自动化项通过，含边界整改 | `docs/archive/m5_03_performance_baseline_report.md`：13/13 延迟预算通过；2C4G VM，未纳入 KB 队列端到端，需 4C8G 参考环境复测 |
| 功能与质量 | 生产构建无假连接/mock/demo/种子/敏感日志 | 通过 | 本轮 OSV + secret + build 扫描 JSON；249 个 dist 文件 0 命中 |
| 功能与质量 | 预发真实供应商 smoke、staging 冒烟、回滚/备份恢复演练 | blocked | 无预发环境；本地演练不等价，待 M5-07/M5-11 |
| 安全 | 依赖 Critical/High | 通过 | OSV 561 包 0 漏洞；已修复 4 High + 9 Moderate 初始发现 |
| 安全 | 镜像漏洞 Critical/High | 通过 | `docs/archive/m5_04_image_scan.json`：4 个候选镜像（api/worker/tool-runner/web）Trivy 0.77.0 扫描 Critical/High/Medium/Low/Unknown 0、secrets 0；manifest/config digest、基础镜像与 OS 已记录；本机 docker buildx 未执行（cgroup 只读），Dockerfile 原生构建验证在具备 cgroup 的环境/CI 补跑 |
| 安全 | secret 扫描 | 通过 | 285 运行时文件 0 命中，无 tracked 敏感文件；E2E 本地占位明确豁免 |
| 安全 | 正式渗透测试、生产密钥 KMS、域名/HTTPS/WAF/安全组与 ECS 凭据轮换 | blocked | D21/M4-22 既有外部阻塞；ECS 暴露 root 密码需轮换并禁密码登录、收紧 SSH/安全组，上线前改私网直连 |
| 合规与法务 | 隐私政策、用户协议、AI 标识、备案/算法备案、数据出境、供应商合同、Tavily/第三方 OAuth 合规 | blocked | 归 M5-09 与人类/法务；未签字前不得公开上线 |
| 运维 | staging 同 digest 部署、迁移/回滚、监控告警与 Runbook 演练、on-call | blocked | 无 staging/生产编排与监控环境，归 M5-07/M5-08/M5-10 |
| 发布决策 | 上线检查单打勾与 go/no-go | blocked | 本报告仅供预检，不替代 Release Owner 的 go/no-go；存在 blocked 项时不得上线 |

## 6. 阻塞与最小人类动作

1. **预发恢复演练（AC-52）**：提供与生产同架构的预发 PostgreSQL 19 + WAL/PITR（或托管实例恢复目标）和对象存储版本化备份/恢复桶/权限；指定可清空的恢复验证实例。拿到环境后可执行并记录真实 RTO/RPO、抽样一致性、备份 ID 与恢复日志。
2. **镜像构建验证与 Registry（非当前扫描阻塞）**：本轮已用 Buildah + chroot 等价执行 Dockerfile 步骤并完成 Trivy 扫描（4 个镜像 0 Critical/High、0 secrets），无需再提供扫描器；仍需在具备可写 cgroup 的 Docker/CI 环境执行原生 `docker buildx build` 并推送 Registry，供 M5-07/M5-11 以同一 digest 部署验证。
3. **既有外部门禁**：D14 黄金集人工标注双人复核与盲评；测试域名/HTTPS、生产 KMS/托管对象存储、法务/备案/隐私协议/数据出境/供应商合同/渗透测试/go-no-go、真实 Tavily 公网 Key、真实第三方 OAuth（如需）；ECS 凭据轮换与 SSH/安全组收紧。
4. **当前任务状态**：`M5-04` 保持 `blocked`；M5-05～M5-16 依赖 M5-04 或后续 staging/发布条件，当前可领取任务 **0**。

## 7. 复现命令

```bash
# 依赖/镜像/secret/生产构建门禁扫描（生成 docs/archive/m5_04_release_gate_scan.json；构建约 20s）
pnpm run scan:release

# 镜像扫描（在具备 Docker cgroup 或已导出 OCI archive 的环境；本机因 cgroup 只读未执行 docker buildx）
# docker buildx build --target api --build-arg REVISION=<git-sha> -t agentstudio-api:<tag> .
# trivy image --scanners vuln,secret --format json -o docs/archive/m5_04_image_scan.json agentstudio-api:<tag>
# 本机实际扫描：trivy image --input /tmp/agentstudio-images/<service>-alpine-oci --cache-dir /tmp/trivy-cache --scanners vuln,secret --format json -o /tmp/trivy-alpine-<service>.json

# 本地 PITR + 对象恢复演练（生成 docs/archive/m5_04_restore_drill_local.json）
node scripts/backup_restore_drill.mjs

# 解析器定向单测（依赖修复回归）
node ./node_modules/vitest/vitest.mjs run apps/worker/src/kb_parser.test.ts
```

## 8. 证据文件

- `docs/archive/m5_04_release_gate_scan.json`：OSV 依赖扫描、运行时 secret 扫描、生产构建扫描与镜像扫描通过（读取 image scan manifest）的结构化输出。
- `docs/archive/m5_04_image_scan.json`：4 个候选镜像的构建方式、Dockerfile SHA-256、基础镜像、manifest/config digest、Trivy 0.77.0 扫描计数（0 漏洞/0 secret）与运行前检查记录。
- `Dockerfile`、`.dockerignore`：多阶段 Alpine 镜像定义与构建上下文排除规则。
- `docs/archive/m5_04_restore_drill_local.json`：本地 PITR + 对象恢复演练原始实测，含 `staging_evidence=false` 与 `acceptance_gate_satisfied=false`。
- `scripts/release_artifact_scan.mjs`、`scripts/backup_restore_drill.mjs`：可复现扫描与演练脚本。
- `docs/execution_progress.md`：任务状态、提交 SHA、CI 与下一任务。
