# L07 · 改动验证分级（快速路径）

> 目的：让一次小改动在**一到两分钟**内拿到可信结论，把全量与重型构建留给 CI。
> 判据不是「跑得多」而是「跑对了」——同一类改动只跑它真能弄坏的东西。

## 1. 一条命令

```bash
node scripts/verify_changed.mjs          # 相对 origin/develop + 工作区改动
node scripts/verify_changed.mjs --base HEAD~1
node scripts/verify_changed.mjs --build  # 显式要求时才构建前端
```

脚本按改动文件的归属决定动作，任一桶命中才跑对应检查：

| 改动类型 | 自动执行 | 实测耗时 |
|---|---|---|
| 任意 `.ts/.tsx/.mjs` | prettier `--check` + oxlint（仅改动文件） | ≈2s |
| `apps/web/src/**` | `tsc -p apps/web --noEmit --incremental` | ≈7s |
| `apps/web/src/**/*.css` | 上一条 + **18 个读 CSS 的守卫**（自动按文件内容筛选） | ≈20s |
| 改动文件有同名 `.test.ts(x)` | 只跑那几个测试 | 视文件 |
| `apps/api` / `apps/worker` | 对应 `tsc -p` | ≈5–10s |
| `docs/openapi.yaml` | `api:types:check` | ≈2s |
| `docs/design_tokens.json` | `tokens:check` | ≈2s |
| `scripts/**.mjs` | `node --check` | ≈0s |

相对全量 `pnpm test && pnpm -r build`（5–8 分钟）的收益来自三处：类型检查走增量缓存、
样式守卫只跑真正读 CSS 的那 18 个、测试只跑与改动同名的文件。

## 2. 分级与出口

| 级别 | 触发条件 | 本地必做 | 出口 |
|---|---|---|---|
| L0 文档/注释/脚本 | 只动 `.md` / 注释 / `scripts/*.mjs` | `verify_changed` | 可直接提交 |
| L1 局部实现 | 单个组件、单个接口、单处样式 | `verify_changed` + 受影响的定向测试 | 提交，等 CI |
| L2 界面可见变化 | 任何用户看得见的视觉/文案/交互改动 | L1 + `vite build` + **改动屏截图（改前/改后）** | 截图拍板后才 push |
| L3 契约/迁移/依赖 | `openapi.yaml`、数据库迁移、依赖升级 | L1 + 对应集成测试命令 | 推送后由 CI 跑全量 |

L2 的拍板是硬门槛：**未拍板不算验收、不合入**。基准口径见 `ui_system_spec.md` 与项目验收约定。

## 3. 禁止项

- 同一轮改动多次 push：一次推完，等结果。
- 用 `sleep` / 反复 `Wait` 轮询 CI：用 `gh run watch <run-id> --exit-status` 一次拿到结论。
- 报错后无条件重跑全套：先看失败步骤的输出，只重跑那一步。
- 用「跑全量」替代「想清楚改了什么」：全跑一遍不等于覆盖到真风险。

## 4. 什么时候仍然必须跑全量

- 推送前的最后一次确认（CI 本身就是全量，不需要本地重复）。
- 改动触及共享基础设施：`styles/tokens.css`、`styles/base.css` 的层顺序、`main.tsx` 的引入顺序、`package.json` 依赖。
- 排查「本地过、CI 红」的差异，需要本地复现完整环境时。

## 5. 已知边界

- 脚本只按**文件归属**推断影响面，不做跨文件调用图分析；改了 `apps/web/src/lib/format.ts` 这种被多处引用的模块时，同名测试未必覆盖调用方，这时按 L1 手动补跑对应页面测试。
- 增量 `tsc` 依赖 `.tsbuildinfo` 缓存；换了分支或 `node_modules` 后首次会慢，属正常。
- 集成测试需要 PostgreSQL / Redis / MinIO，本机没有依赖时只能在 CI 跑（见 `test_quality_spec.md`）。
