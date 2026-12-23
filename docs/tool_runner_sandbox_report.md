# tool-runner 沙箱服务与隔离基线报告

- 完成日期：2026-12-23（Asia/Shanghai）
- 对应任务：M4-19 `tool-runner` 沙箱服务与隔离基线；关联 AC-57、D10、D13、D21、D23
- 运行节点：独立阿里云 ECS（Ubuntu 24.04.4 LTS x86_64，内核 6.8.0-124-generic，2 vCPU，1.6 GiB RAM + 2 GiB swap，40 GB 磁盘），由当前开发主机通过 SSH 隧道访问，ECS 服务仅监听 `127.0.0.1:9443`
- 沙箱运行时：gVisor `release-20261223.0`（`/usr/local/bin/runsc`，平台 `systrap`），不使用普通共享 Docker 或宿主进程执行用户代码
- 沙箱根文件系统：`/var/lib/agentstudio/tool-runner/rootfs`（Ubuntu 24.04 + Python 3.12.3 + 官方 Node.js 26.15.1，只读挂载；Docker 仅用于准备可信 rootfs，不用于运行用户代码）

## 1. 交付内容

### 1.1 独立服务 `apps/tool-runner`

- 独立 Node/TypeScript 服务与 systemd 单元 `agentstudio-tool-runner.service`，与 API/Worker 不同进程。
- 监听 HTTPS mTLS（TLS 1.2+，`requestCert + rejectUnauthorized`），校验客户端证书 CN 为 `agentstudio-api`。
- 接口：
  - `GET /health/live`：进程存活；
  - `GET /health/ready`：检查 `runsc --version` 与 rootfs 可读；
  - `POST /v1/execute`：严格校验 `{task_id, language, code}`，代码 UTF-8 不超过 32 KB；
  - `GET /metrics`：Prometheus 文本，含 `sandbox_runs_total{language,status}`、`sandbox_runs_inflight`、`sandbox_run_duration_seconds_sum/count`。
- 每次运行生成一次性 OCI bundle，仅把 `config.json` 写入宿主临时目录；用户代码通过 stdin 交给 `python3.12 -I -` 或 `node --input-type=module -`，不落盘用户源码。
- OCI 隔离配置：
  - rootfs `readonly: true`；
  - uid/gid `65534`、`noNewPrivileges: true`、capabilities 全空；
  - `--network=none`，无网络 namespace 接入，DNS 与云元数据均不可达；
  - 仅挂载 `/proc`（nosuid/noexec/nodev）、`/dev`（tmpfs 64 MB，仅允许 null/zero/random/urandom 设备节点）、`/workspace`（tmpfs 64 MB、mode 1777、noexec/nodev/nosuid）；
  - 内存 512 MB、swap 0（memory.swap 与 limit 相同）、CPU 1 vCPU（`quota=100000, period=100000`）、PIDs 64、RLIMIT_NPROC 64、NOFILE 128、FSIZE 64 MB；
  - 不挂载宿主目录、Docker socket、云元数据地址或其他用户密钥。
- 超时控制：60 秒后向 `runsc` 发送 `SIGKILL`，执行 `runsc kill <id> KILL` 与 `runsc delete -force <id>`，清理 bundle 目录；超时返回 `{exit_code:124, timed_out:true}`。
- 输出截断：stdout/stderr 各按 UTF-8 边界截断至 32 KB（避免截断多字节字符）；结构化日志只记录 task/language/status/duration/exit_code/bytes，不记录代码与输出。
- 并发控制：ECS 部署配置 `TOOL_RUNNER_MAX_CONCURRENCY=1`（1.6 GiB 内存节点保守取值），超限返回 `429 SANDBOX_BUSY`；默认配置为 2。

### 1.2 API 接入

- `packages/contracts/src/sandbox.ts`：新增 `sandboxRunRequestSchema`、`sandboxRunResultSchema`、`toolRunnerHealthSchema` 与 32 KB/60 秒常量。
- `packages/platform/src/config.ts`：新增 `TOOL_RUNNER_URL`、`TOOL_RUNNER_MTLS_CA_PATH`、`TOOL_RUNNER_MTLS_CERT_PATH`、`TOOL_RUNNER_MTLS_KEY_PATH`、`TOOL_RUNNER_TIMEOUT_MS`；四项 mTLS 配置必须同时出现且 URL 为 HTTPS，否则启动失败。
- `apps/api/src/tools/tool_runner_client.ts`：基于 Node `https` + `Agent` 的 mTLS 客户端，65 秒整体超时；仅向调用方暴露脱敏后的 `SANDBOX_TIMEOUT` / `SANDBOX_FAILED`，不透出宿主路径或内部错误。
- `apps/api/src/tools/tool_executor.ts`：`ToolRuntimeOptions.sandboxRunner`；校验任务 ID/语言/代码字节数，调用 runner；`timed_out=true` 或客户端超时映射 `SANDBOX_TIMEOUT`；非零退出码作为真实执行结果返回；结果 JSON 总字节超过 `TOOL_RESULT_MAX_BYTES` 时在保持 JSON 合法的前提下对 stdout/stderr 同步裁剪；未配置 runner 时 fail-closed 返回 `SANDBOX_FAILED`。
- `apps/api/src/tools/tool_debug_service.ts`：配置校验（空 body）在沙箱场景调用真实 `/health/ready`，就绪时返回 `exit_code:null`；带 `tool_name=run_code` 时经配额与 `executeTool` 真实执行并返回 `exit_code`；继续写 `tool.test`/`tool.debug` 脱敏审计与 `tools.last_test_status`，审计 metadata 仅含 call_id/source/risk_level/status/duration_ms/error_code/arguments_hash/result_bytes。
- `apps/api/src/tools/tool_loop_runtime.ts`：移除沙箱提前返回 `SANDBOX_FAILED` 的阻断分支，side_effect 确认后的执行走统一 `executeTool`；既有确认状态机、配额与 `tool.call` 审计保持不变。
- `apps/api/src/main.ts`：根据配置创建 `ToolRunnerClient` 并注入 `ToolLoopRuntime` 与 `ResourcesService`；关闭应用时销毁连接池。
- Worker：定时任务仍对 `risk_level=side_effect` 工具统一以 `TOOL_CONFIRM_REQUIRED` 阻断（不自动执行沙箱），符合“仅人工批准后执行一次”的约束；Worker 只读自动执行链路不变。

## 2. ECS 部署摘要

1. 由开发主机生成独立 ed25519 SSH 密钥并写入 ECS `root` 的 `authorized_keys`；ECS 上 `runsc`、`containerd-shim-runsc-v1` 与 `gvisor-bin/` 安装于 `/usr/local/bin`。
2. 通过 Docker 构建 `agentstudio-sandbox-runtime` 镜像并导出 rootfs 到 `/var/lib/agentstudio/tool-runner/rootfs`；宿主机与沙箱内均验证 Python 3.12.3、Node.js 26.15.1。
3. 生成独立 CA、服务端证书（SAN `IP:127.0.0.1, DNS:localhost`）、客户端证书（CN `agentstudio-api`）与错误 CN 负向测试证书；ECS 证书目录 `/etc/agentstudio/tool-runner`，私钥权限 `600`。
4. `pnpm --filter @agentstudio/tool-runner deploy --prod` 生成自包含发布包并解压到 `/opt/agentstudio/tool-runner`；使用 Node 26.15.1 运行 `dist/main.js`。
5. `systemd` 环境文件 `/etc/agentstudio/tool-runner/tool-runner.env`（权限 `600`）配置 mTLS 路径、`TOOL_RUNNER_MAX_CONCURRENCY=1`、`TOOL_RUNNER_TIMEOUT_MS=60000`、512 MB/1 vCPU/64 PIDs/64 MB workspace/32 KB 输出上限；服务仅监听 `127.0.0.1:9443`。
6. 开发主机通过 `ssh -N -L 127.0.0.1:19443:127.0.0.1:9443` 隧道访问；API 配置 `TOOL_RUNNER_URL=https://127.0.0.1:19443` 与本地 CA/客户端证书私钥路径。生产环境应改为私网直连并限制安全组仅允许 API 主机访问。

## 3. 真实隔离与资源限制验证结果

所有结果来自部署到 ECS 的真实 systemd 服务（占位地址 `https://127.0.0.1:19443`，经 SSH 隧道），非 mock、非容器共享降级。

| 验证项 | 实测结果 | 结论 |
| --- | --- | --- |
| mTLS 存活/就绪 | 合法客户端证书：`/health/live` → `200 {"status":"ok"}`；`/health/ready` → `200 {"status":"ok","checks":{"runsc":true,"rootfs":true}}` | 通过 |
| mTLS 负向 | 同 CA 但 CN 为 `wrong-client` 的证书 → `403 {"error":{"code":"FORBIDDEN",...}}`；无客户端证书 → TLS `certificate required` 握手失败；明文端口仅监听回环 | 通过 |
| Python 3.12 | `python 3.12.3`、`uid 65534 65534`、`cwd /workspace`、`EXIT 0` | 通过 |
| Node.js 26 | `node v26.15.1`、`uid 65534`、`cwd /workspace`、`platform linux`、`EXIT 0` | 通过 |
| 只读根文件系统 | 写 `/etc/agentstudio_probe` → `PermissionError errno 13`；`/tmp` 已存在；工作区为唯一可写 tmpfs | 通过 |
| 无网络/DNS/元数据 | TCP `1.1.1.1:80` → `OSError errno 101 ENETUNREACH`；DNS `example.com` → `gaierror -3`；`169.254.169.254:80` → `OSError errno 101` | 通过 |
| 宿主文件/容器 socket | `/var/lib/agentstudio/tool-runner/rootfs`、`/var/run/docker.sock`、`/dev/kvm` 均不存在；hostname 为 `sandbox`；`/proc/1/root/etc/hostname` 位于沙箱自身 rootfs，非宿主根 | 通过 |
| 权限/能力 | `Uid=65534`、`Gid=65534`；`CapPrm=0`、`CapEff=0`；`NoNewPrivs=1`；`Seccomp` 由 runsc `--oci-seccomp` 默认启用 | 通过 |
| 工作区上限 | `statvfs('/workspace') = 67,108,864` 字节；第一文件写入 47,185,920 字节成功，第二文件写入 19,922,944 字节后 `ENOSPC`；总写入 67,108,864 字节 | 通过（精确 64 MB） |
| 内存上限 | 分配 400 MB 成功并读写首尾字节；分配 600 MB 进程被 OOM 终止（`exit_code=137`，`timed_out=false`） | 通过（512 MB 限制） |
| PIDs 上限 | `RLIMIT_NPROC=(64,64)`；并发 fork 探针在第 21 个子进程后沙箱被终止（`exit_code=2`，非超时），无残留；cgroup pids.max=64 同时约束 gVisor sentry 宿主线程，因此 guest 可同时创建进程数低于 64 | 限制生效，记录真实行为 |
| CPU 上限 | 4 个 CPU 忙循环子进程运行 2.23 秒，累计 CPU 2.73 秒（ratio 1.23；宿主为 2 vCPU，未限制时理论可达约 4 秒 CPU） | 通过（1 vCPU quota 生效） |
| stdout/stderr 截断 | 各输出 40,000 字节 → 响应中 stdout 32,768 字节、stderr 32,768 字节，内容完整字符、无替换符 | 通过 |
| 60 秒超时 | `time.sleep(120)` 脚本：请求耗时 60 秒，返回 `{"exit_code":124,"stdout":"start\n","stderr":"waiting\n","timed_out":true}` | 通过 |
| 实例清理 | 超时与常规运行后 `/var/lib/agentstudio/tool-runner/bundles` 无本次 bundle、`runsc list` 无容器、无 runsc/PID 残留；旧手工测试 `test1/test2` 已清理 | 通过 |
| 审计与指标 | 每次运行写 `sandbox.run.started` / `sandbox.run.completed` 结构化日志（仅 task_id/language/status/duration/exit_code/字节数，无源码/输出）；`/metrics` 输出计数与耗时，`sandbox_runs_inflight 0`；API 侧 `tool.debug` 审计结果含状态、耗时、错误码、`result_bytes`，不含源码或 stdout 原文 | 通过 |

### 3.1 API 真实联调结果

在本地真实 PostgreSQL 19 / Redis 8.12 / Vault / MinIO 与 ECS 真实 tool-runner 之间运行 `apps/api/src/tools/tool_runner.integration.test.ts`（`RUN_INTEGRATION=1 TOOL_RUNNER_E2E=1 TOOL_RUNNER_E2E_FULL=1`，通过真实 `TOOL_RUNNER_*` 环境变量由 `createApp` 自动装配 `ToolRunnerClient`）：

- 4/4 用例通过（另补 Node 26 用例后复跑 5/5）：
  1. 沙箱配置校验调用真实 `/health/ready`，返回 `ok:true, exit_code:null`；
  2. 真实 Python 3.12 代码执行返回 `ok:true, exit_code:0`，`tools.last_test_status=succeeded`，`audit_logs` 新增 `action=tool.debug,result=success`，metadata 不含代码与 stdout；
  3. 真实 Node 26 代码执行返回 `ok:true, exit_code:0`；
  4. 用户 B 访问用户 A 的沙箱资源返回 `404`；
  5. 真实 60 秒超时经 API 映射为 `ok:false, error_code=SANDBOX_TIMEOUT`，审计记录 `result=failed` 与 `error_code=SANDBOX_TIMEOUT`。

### 3.2 定向自动化测试与静态检查

- `apps/tool-runner/src`：13/13 通过（OCI spec 隔离断言、BoundedByteBuffer UTF-8 截断、config 默认值与错误不回显、RunscSandboxRunner 注入 fake spawn 验证 32 KB 截断/非零退出码/超时 kill+delete/并发上限/启动失败与清理）。
- `apps/api/src/tools/tool_executor.test.ts` + `tool_runner_sandbox.test.ts`：26/26 通过（原有 16 + 新增 10：真实调用映射、`SANDBOX_TIMEOUT`、无 runner fail-closed、代码 >32 KB 字节拒绝、总输出 JSON 合法裁剪、错误信息脱敏、非零退出码原样返回等）。
- 格式、lint、typecheck、build、过程引用检查与 API 契约检查在提交前执行并通过。

## 4. 边界与后续

- 本报告关闭 M4-19 的服务实现、真实 gVisor 隔离基线与 API 侧真实联调；沙箱工具在对话/试运行中的确认卡片端到端、拒绝/超时不启动实例、断连/停止恢复归 M4-20/M4-21。
- ECS 节点为 2 vCPU/1.6 GiB，当前 `TOOL_RUNNER_MAX_CONCURRENCY=1`；正式多用户压测/节点池与生产监控接入归后续任务。生产应改用私网地址与最小安全组，不通过 SSH 隧道。
- 供应 ECS root 密码仅在首次配置时用于写入 SSH 公钥；后续应更换 root 密码并禁止密码登录，仅保留密钥登录和受限来源安全组。
- ECS 的 pids cgroup 同时计入 gVisor sentry 宿主线程，实测 guest 并发 fork 约 21 个即触发终止；配置与验收值仍为 64 PIDs，若未来需要更多 guest 进程，需要在不放宽总 PIDs 的前提下评估 gVisor 线程占用或节点规格。