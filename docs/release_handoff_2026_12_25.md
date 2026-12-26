# 发布交接说明（反馈体系与视觉基线整改）

> 日期：2026-12-25
> 分支：`develop`（`main` 未合并）
> 适用范围：本次反馈体系精修、令牌化、守卫与视觉基线机制上线时的操作与责任边界

## 1. 当前状态

| 环节 | 状态 | 证据 |
|---|---|---|
| 代码提交 | 已完成，4 个提交推送到 `develop` | `feat(web)` 反馈载体与重试、`feat(web)` 令牌化与深色字标、`test(web)` 四类守卫与页面级测试、`docs` 规范与基线 |
| 静态检查 | 通过 | `tsc --noEmit` 0 error；`oxlint` 120 文件 / 96 规则 0 warning 0 error |
| 定向测试 | 通过 | 守卫 6 组 + 页面级 3 组，合计 15 文件 98 例 |
| 远程 CI | 以 `develop` 最新一次 `ci` 运行为准 | GitHub Actions，`quality-gate` / `integration-tests` / `browser-e2e` |
| 构建产物冒烟 | 通过 | `vite build` + `vite preview:3000`，3 张截图，`pageErrors=[]`、`failedRequests=[]` |
| 预发部署（含数据库） | **未执行** | 本机无 PostgreSQL/Redis，需预发环境与人类授权 |
| 生产部署 | **未执行** | 合规与生产凭据未闭环，见第 4 节 |
| `main` 合并 | PR 已提交，等待审核 | 保护规则要求 PR 审核 + 人类批准，自动化不自行合并 |

## 2. 预发部署步骤（需人类授权后执行）

```bash
# 1) 确认待发布提交与 CI 状态
git fetch origin develop
git log --oneline origin/develop -5
gh run list -R CJLOdyssey/agent-studio-personal -L 1 --json headSha,status,conclusion,url

# 2) 在预发环境拉取并构建（不使用本地构建产物）
git checkout -B release/preview-2026-12-25 origin/develop
pnpm install --frozen-lockfile
pnpm run build
pnpm run scan:release          # 依赖/密钥/镜像扫描门禁，要求 passed=true、blockers=[]

# 3) 启动并冒烟（端口按预发既有约定 3000）
systemctl start agentstudio-api agentstudio-web    # 或等价容器编排入口
curl -fsS http://127.0.0.1:3000/health/ready
```

冒烟必须覆盖本次改动面：登录页深色主题字标、协议页深色版本行、注销冷静期页（`/account/pending-deletion`）、设置页导出失败后的「重新导出」、用量页与审计页导出失败后的「重新导出」、登出 Toast。

## 3. 回滚

| 层级 | 操作 | 说明 |
|---|---|---|
| 应用 | 回退到上一发布镜像/上一提交并重启 | `develop` 历史保留，不做 force push |
| 静态资源 | 回滚 `apps/web/public/` 与 `tokens.css` | 品牌渲染只在 `components/ui/brand_mark.tsx`，正式资产为 `public/brand/` 下验收位图字标深浅两版（`agentstudio_wordmark.png` / `_dark.png`）与由图形标裁切出的标签页图标；回滚只需回退该目录与令牌产物，不影响数据库 |
| 数据 | 无迁移变更 | 本次改动不涉及表结构与数据格式 |

## 4. 生产前的阻塞项（不是本次代码能解决的）

1. **生成式 AI 合规**：尚未办理，按现行要求不得对外公开运营。
2. **域名与备案**：`ragbase.odopen.top` 个人备案流程未完成。
3. **生产凭据**：SMTP 已验证；对象存储与 KMS 的生产配置、密钥轮换待人类执行。
4. **法务文本**：隐私政策与用户协议 v1 已随页面渲染，正式对外前需法务确认署名主体。
5. **视觉基线人类签署**：`docs/visual_baselines/manifest.json` 中 20 张截图目前只有机器复核签名（`signature_kind=automated`），发布验收前需人类签署（`node scripts/sign_visual_baseline.mjs --as "姓名"`）。
6. **D14 黄金集与人工盲评**：与本次改动无关但仍是总体验收前置，按既有计划推进。

## 5. 责任边界

- 本次所有改动、验证与截图都在本机工作区完成并已提交到 `develop`；`main` 与生产环境未触碰。
- 生产部署、`main` 合并、远程保护规则变更、生产配置与数据修改，均需人类明确授权后执行。
- 若 CI 在本次运行中失败，以失败 job 的日志为准修复后重新推送，不以本地通过替代远程结论。
