# 前端体积预算

## 为什么有这份预算

体积不是审美问题：首屏 JS 每多 100 KB（gzip），低端移动设备的主线程解析与执行约多 120–180 ms，直接抬高低 FCP/LCP 与 INP。因此预算按"首屏必须多少"倒推，而不是按"现在构建出来多大"记录。

## 预算线

| 指标 | 预算 | 口径 |
| --- | --- | --- |
| 首屏 JS（未压缩） | ≤ 500 KB | `index.html` 里的入口 `<script>` + 全部 `rel="modulepreload"` 的 `.js` |
| 首屏 CSS（未压缩） | ≤ 120 KB | `index.html` 里全部 `rel="stylesheet"` 的 `.css` |
| 单个 chunk | ≤ 500 KB | `dist/assets/*.js` 任一文件，与 Vite 警告阈值一致 |

门禁脚本：`node scripts/check_bundle_budget.mjs`（根 `pnpm run bundle:check`），在 CI `quality-gate` 的 `Build` 步骤之后执行，超线即失败并打印逐文件明细。

## 当前实测

基线（拆分前，单包）：`index.js` 1,057.74 KB（gzip 304.40）+ `index.css` 264.35 KB（gzip 37.23），合计 1,289 KB。

现状（拆分后）：首屏 JS 354.9 KB（gzip ≈ 115 KB）+ 首屏 CSS 43.6 KB（gzip ≈ 9 KB），合计 398.5 KB，较基线下降 69%。

## 拆分方式

1. **路由级代码分割**：`apps/web/src/lib/lazy_route.tsx` 提供 `lazyRoute(loader, name)`，`app.tsx` 除登录页外全部改为按路由加载；`<Suspense>` 边界用 `RouteFallback`（`role="status"` + 预留 60vh 高度，避免切换时布局跳动）。
2. **登录页保持同步导入**：未登录访客的首屏不能多付一次网络往返。
3. **vendor 分组**：`vite.config.ts` 的 `manualChunks` 把 `react`/`react-dom`/`react-router`/`scheduler`、`@tanstack/*`、`marked`/`dompurify` 分为 `vendor-react` / `vendor-query` / `vendor-markdown`，其余第三方归 `vendor`。产品迭代只失效自己改动的 chunk。

## 证据

`scripts/external_standards_capture.mjs` 在 `vite preview`（真实构建产物）上记录每次访问实际拉取的 chunk：未登录 `/login` 只请求入口组（`index` / `rolldown-runtime` / `vendor-react` / `vendor-query` / `errors` / `cn` / `modal`），业务页 chunk 为 0；`/knowledge/:id`、`/models`、`/settings/audit` 各自按需加载对应页面 chunk。结果见 `docs/visual_baselines/external_standards/capture_results.json`。

## 维护约定

- 新增依赖前先看它会进入哪个分组；把大库塞进入口组会直接顶穿首屏预算。
- 新页面必须走 `lazyRoute`，禁止从 `app.tsx` 静态导入业务页（登录页除外）。
- 调高预算必须同时给出性能依据，并在本文件记录改动原因与实测值。
