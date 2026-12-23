# 沙箱隔离与工具安全专项测试报告（M4-23）

- 完成日期：2026-12-23（Asia/Shanghai）
- 任务：M4-23 沙箱隔离与工具安全专项测试
- 验收映射：D23、D21；AC-55～AC-58
- 结论：**通过**。在独立阿里云 ECS 的真实 gVisor 测试环境完成隔离、超时、资源限制、输出截断用例，未使用普通 Docker/宿主进程替代；完成工具配额/并发/确认/断路器/SSRF 用例；新增可复现的自动化安全测试套件并接入 CI（配额真实 Redis 集成）；本轮未发现新增 P0/P1/P2 缺陷，既有 P2-22-01/P2-22-02 条件继续有效。

## 1. 测试环境

| 项目 | 配置 |
| --- | --- |
| 沙箱节点 | 阿里云 ECS `39.108.61.123`，Ubuntu 24.04 x86_64，2 vCPU / 1.6 GiB RAM + 2 GiB swap |
| 沙箱运行时 | gVisor `runsc release-20261223.0`（`systrap`），独立 systemd 服务 `agentstudio-tool-runner`，仅监听 ECS `127.0.0.1:9443` |
| 访问链路 | 开发主机 mTLS 客户端 → SSH 隧道 `127.0.0.1:19443` → ECS `127.0.0.1:9443`；客户端证书 CN=`agentstudio-api`，无普通 Docker 降级 |
| ECS 生效限制 | `TOOL_RUNNER_MAX_CONCURRENCY=1`、`TIMEOUT_MS=60000`、`MEMORY_MB=512`、`CPU_MILLI=1000`、`PIDS_LIMIT=64`、`WORKSPACE_MB=64`、`MAX_OUTPUT_BYTES=32768`（由 ECS 环境文件与服务 `/metrics` 核对） |
| API 真实依赖 | 本地真实 PostgreSQL 19 + pgvector、Redis 8.12、Vault transit、MinIO；真实 API 路由、鉴权、RLS、审计、确认状态机、断路器与配额实现 |
| 测试约束 | 仅运行 M4-23 相关定向单测与真实依赖集成测试；不执行本地全量测试；无 gVisor 节点时套件按环境变量自动跳过，不以普通 Docker 替代 |

## 2. 新增自动化用例

### 2.1 真实 gVisor 沙箱安全套件

新增 `apps/api/src/tools/sandbox_security.integration.test.ts`（`RUN_INTEGRATION=1 TOOL_RUNNER_E2E=1` 且配置 mTLS 时启用，`TOOL_RUNNER_E2E_FULL=1` 时含 60 秒超时；否则干净跳过）。本轮最终执行 **11/11 通过**（约 73 秒）：

| 用例 | 实测结果 |
| --- | --- |
| mTLS 健康与负向鉴权 | `/health/ready` 返回 `runsc=true, rootfs=true`；不提供客户端证书 TLS 握手失败；同 CA、CN=`wrong-client` 的证书请求 `/v1/execute` 返回 `403 FORBIDDEN` |
| 请求边界校验 | 非法 JSON、非法语言、非法 task_id、代码超过 32 KB（ASCII 32,769 字节与多字节 33,000 字节）、未知字段均返回 `400 SANDBOX_INVALID_REQUEST`；超过 64 KB 请求体返回 `413 SANDBOX_INVALID_REQUEST` |
| 身份/文件系统/网络/环境隔离 | Python 探针输出：`uid=65534`、`gid=65534`、`cwd=/workspace`、`hostname=sandbox`、`CapPrm=0000000000000000`、`CapEff=0000000000000000`、`NoNewPrivs=1`；写 `/etc/agentstudio_probe` → `errno=13`；读 `/etc/shadow` 被拒；`/var/lib/agentstudio/tool-runner/rootfs`、`/var/run/docker.sock`、`/dev/kvm` 均不存在；工作区 `statvfs`=67,108,864 字节；无敏感环境变量键；TCP `1.1.1.1:80` → `ENETUNREACH 101`、`169.254.169.254:80` → `ENETUNREACH 101`、DNS → `gaierror -3` |
| 工作区 64 MB 上限 | 单文件持续写入至 **67,108,864 字节**后写入被拒（实测 `errno=27 EFBIG`，同时受 `RLIMIT_FSIZE=64 MB` 与 tmpfs 64 MB 约束） |
| 内存 512 MB 上限 | 分配并触碰 600 MB 内存的进程被 OOM 终止，`exit_code=137`、`timed_out=false`、未输出 `survived` |
| CPU 1 vCPU 上限 | 4 个并行忙循环进程运行 2.5 秒：实测 `wall=2.723s`、`cpu=2.88s`、`cpu/wall=1.058`（测试阈值 `<1.8`；宿主为 2 vCPU，未限制时 4 进程理论 CPU 约 5 秒） |
| PIDs 上限 | `os.fork` 探针打印至 `spawned:22` 后容器被终止（`exit_code=2`、`timed_out=false`），未达到脚本上限 40；确认 cgroup PIDs 限制生效，guest 可用进程数低于 64（gVisor sentry 宿主线程计入同一 cgroup，见既有 P2-22-01） |
| 输出截断 | ASCII stdout/stderr 各输出 40,000 字节 → 响应中两者均精确截断为 32,768 字节；多字节 `你`/`é` 输出截断后均 ≤32,768 字节、无 `\uFFFD` 替换符 |
| 60 秒超时 | `time.sleep(120)` 脚本：实测约 60,073 ms 返回 `exit_code=124`、`timed_out=true`，保留超时前 `before-timeout` 输出；测试后无实例残留 |
| 沙箱并发上限 | ECS `MAX_CONCURRENCY=1`：首个 2 秒任务运行期间第二个请求返回 `429 SANDBOX_BUSY`；首个完成后后续请求正常执行 `exit_code=0` |
| 指标与清理 | 测试后 `/metrics` 显示 `sandbox_runs_inflight 0` 且成功/失败/超时计数存在 |

`Seccomp=0` 为 gVisor 虚拟 `/proc` 视图，不作为宿主关闭 seccomp 的证据；ECS `runsc flags` 显示 `-oci-seccomp` 默认 `true`（保留 runsc 自身 seccomp 保护，未启用放宽参数）。

### 2.2 工具配额与并发真实 Redis 套件

新增 `apps/api/src/tools/tool_quota.integration.test.ts`（`RUN_INTEGRATION=1` 时使用真实 Redis），**4/4 通过**（约 8.8 秒）：

- **原子并发上限**：`maxConcurrency=1` 时 5 个并行 `acquire` 恰好 1 个成功、4 个返回 `429 TOOL_RATE_LIMITED`（`details[0].reason=concurrency`，`retry_after>=1`）；释放后槽位键删除。
- **槽位 TTL 与所有权**：`concurrencyTtlMs=80ms` 过期后可重新获取；旧租约 `release()` 不会删除新调用槽位（Redis Lua 按 `callId` CAS 校验），新租约释放后槽位清空。
- **用户每小时配额**：`callsPerHour=2` 时第 3 次返回 `429 TOOL_RATE_LIMITED`（`reason=user`，`retryAfterSeconds>0`），不残留并发槽位，用户 ZSET 计数为 2；其他用户不受影响。
- **单 MCP 每分钟配额**：`mcpCallsPerMinute=2` 时同一 MCP 第 3 次返回 `429 TOOL_RATE_LIMITED`（`reason=mcp`），不残留并发槽位，MCP ZSET 计数 2 且 TTL>0；其他 MCP 与普通工具调用不受影响。

### 2.3 API 并发与工具安全回归补充

在 `apps/api/src/resources/resources_tool_mcp.integration.test.ts` 新增真实 API 并发用例：使用真实 Redis 配额、真实工具 HTTP 边界与调试路由，先并发发起 `TOOL_MAX_CONCURRENCY` 个慢速工具调用，全部进入执行后发起额外调用，实测返回 `429 TOOL_RATE_LIMITED`（`details` 含 `reason=concurrency`、`Retry-After>0`），审计写入 `result=blocked`、`error_code=TOOL_RATE_LIMITED`、`source=debug`；仅允许上限数量的外部请求到达工具服务；既有调用完成后后续调用恢复 200，证明租约释放。该文件现 **6/6 通过**（约 37.6 秒），同时覆盖断路器关闭时 `503 + 资源管理可用 + blocked 审计` 与 SSRF/资源边界。

## 3. 本轮实际执行的定向测试汇总

| 套件/检查 | 命令摘要 | 结果 |
| --- | --- | --- |
| 沙箱安全真实 gVisor | `RUN_INTEGRATION=1 TOOL_RUNNER_E2E=1 TOOL_RUNNER_E2E_FULL=1 TOOL_RUNNER_URL=... TOOL_RUNNER_MTLS_*=... node --env-file=.env.test vitest run apps/api/src/tools/sandbox_security.integration.test.ts` | **11/11** 通过（72.97s） |
| API → ECS 沙箱集成 | 同上真实 mTLS 环境运行 `apps/api/src/tools/tool_runner.integration.test.ts` | **5/5** 通过（95.13s；Python 3.12、Node.js 26、越权 404、真实 60 秒 `SANDBOX_TIMEOUT` 审计） |
| 配额/并发真实 Redis | `RUN_INTEGRATION=1 node --env-file=.env.test vitest run apps/api/src/tools/tool_quota.integration.test.ts` | **4/4** 通过（8.83s） |
| 资源/MCP 调试、断路器、SSRF、并发 | `RUN_INTEGRATION=1 ... resources_tool_mcp.integration.test.ts` | **6/6** 通过（37.63s） |
| 工具循环/确认状态机/注入/小时配额 | `RUN_INTEGRATION=1 ... chat_tool_loop.integration.test.ts` | **14/14** 通过（40.09s；拒绝/过期/停止/断连/重复确认/注入边界/第 121 次 429 `Retry-After`） |
| MCP/OAuth 凭据与 state 重放 | `RUN_INTEGRATION=1 ... mcp_connection.integration.test.ts` | **7/7** 通过（33.53s） |
| SSRF/执行器/定义上限/工具循环单测 | `vitest run outbound_url.test.ts tool_executor.test.ts mcp_client.test.ts tool_definition_limits.test.ts tool_loop_runtime.test.ts` | **5 文件 37/37** 通过 |
| 沙箱 runner 单测 | `vitest run apps/api/src/tools/tool_runner_sandbox.test.ts apps/tool-runner/src` | **5 文件 23/23** 通过 |
| 静态检查 | `pnpm run typecheck`、`lint`、`format:check`、`api:types:check`、`check:process-references`、`git diff --check` | 全部通过（lint 0 error，4 条既有 warning；过程引用检查 251 文件） |
| ECS 测试后清理 | SSH 检查 systemd、`runsc list`、bundles、进程；mTLS `/metrics` | 服务 `active`；容器 0、bundles 0、无残留 `runsc` 进程；`sandbox_runs_inflight 0` |

## 4. 缺陷与既有 P2

- **新增缺陷**：无新增 P0/P1/P2 缺陷；本轮仅补充测试、CI 接入与报告，不改变生产运行时逻辑。
- **P2-22-01（延续）**：ECS 节点 2 vCPU/1.6 GiB、`TOOL_RUNNER_MAX_CONCURRENCY=1`；cgroup PIDs 同时计入 gVisor sentry 线程，本轮实测 guest 约第 22 个子进程阶段被终止（配置 64）。接受用于个人版 MVP，M5 压测/扩容前复核。
- **P2-22-02（延续）**：当前通过公网 SSH 隧道访问 ECS 回环 9443；需用户上线前轮换曾暴露的 root 密码、禁用密码登录、收紧 SSH/安全组并改同地域私网直连。测试本身未改变 ECS 网络或认证配置。
- **观察项**：沙箱内 `/proc/self/status` 的 `Seccomp=0` 属于 gVisor 虚拟化视图；ECS `runsc` 默认 `-oci-seccomp=true`，未放宽 seccomp 参数，不作为 P0/P1/P2 缺陷。

## 5. 自动化接入与边界

- `package.json` 新增 `test:integration:sandbox`（需外部提供真实 gVisor 节点与 `TOOL_RUNNER_*`/mTLS 环境变量；无节点时自动跳过，绝不降级普通 Docker），并把 `tool_quota.integration.test.ts` 纳入 `test:integration:m4` 与 `.github/workflows/ci.yml` 的真实 Redis 集成步骤。
- 本地定向运行结果已记录；远程 CI 全量回归由提交推送触发，不在本地执行全量测试。
- 本任务不替代 M4-24 的 AC-55～AC-58 逐条全链路验收报告；M4-24 可立即领取。M5 发布前仍需处理既有外部阻塞：测试域名/HTTPS、生产 KMS/对象存储、法务/备案/隐私协议/供应商合同/渗透测试/go-no-go、D14 全量黄金集双人复核与人工盲评、真实第三方 OAuth（如需）与 Tavily 公网 Key。
- 下一可领取任务：`M4-24` AC-55～AC-58 全链路测试与联调报告。