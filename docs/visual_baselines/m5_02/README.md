# m5_02 视觉基线

## 已失效（勿作为回归真值）

- `login_1440_light.png`、`login_390_light.png`：拍于认证页重设计**之前**（卡片式布局，含「登录你的工作台」「获取验证码」）。
  现行认证页已改为品牌页布局，用它做像素差分会产生 16%–45% 的假差异。

现行认证页基线请用 `../token_migration/login_{desktop,mobile}_{light,dark}.png`（2× DPR，1440 / 390 视口）。

原因记录见 `docs/archive/systemic_defect_review_2026_12_25.md` 第 7.4 节。

## 机制化

以上两张已登记为 `obsolete`（见 `../manifest.json` 的 `obsolete[]`），`apps/web/src/lib/visual_baseline_guard.test.ts` 会校验：
作废条目必须有原因与时间、不得同时出现在签署范围内、文件不得被删除。文件保留仅为追溯，不再作为任何回归真值。
