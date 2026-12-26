# 发布外部阻塞项登记表

- 登记日期：2026-12-25（Asia/Shanghai）
- 适用范围：AgentStudio 个人版发布候选 `develop@168de8f`
- 状态枚举：`open`（已明确、待启动）/ `blocked`（缺外部条件）/ `ready`（材料齐、待执行）/ `closed`
- 负责人一栏写**责任角色**，具体姓名与承诺日期由 Release Owner 在发布评审会上确认；本表不虚构日期与签字。
- 更新规则：每次发布评审逐项复核；未关闭项不得进入 `GO`；状态变化必须附证据链接。

## 1. 发布阻断项

| ID | 阻塞项 | 关联任务 / 验收 | 当前状态 | 现有证据与缺口 | 最小人类输入 | 责任角色 | 目标日期 | 关闭判定证据 |
|---|---|---|---|---|---|---|---|---|
| EB-01 | 预发 PostgreSQL PITR + 对象存储恢复实测（AC-52） | M5-04 / M5-11 / AC-52 | `blocked` | 已有本地隔离演练 `docs/archive/m5_04_restore_drill_local.json`（RTO 1.294s、RPO 0.096s、对象校验一致），明确标注 `staging_evidence=false`；缺同架构预发环境 | 提供与生产同架构的预发 PostgreSQL 19 + WAL/PITR 与版本化对象存储、可清空的恢复验证实例、备份/恢复账号权限 | 运维 / SRE、技术负责人 | 待 Release Owner 排期 | 预发恢复演练记录：备份 ID、恢复日志、实测 RTO/RPO 对比 D01、抽样一致性、签字 |
| EB-02 | D14 全量黄金集与人工盲评 | M5-03 / D14 | `blocked` | `docs/archive/m5_03_golden_dataset_readiness.json`：当前 3 KB / 6 篇 / 18 分段 / 9 题，人工复核 0 题，15 项缺口，`ready_for_full_d14_evaluation=false` | 提供全量黄金集 JSON：3 类 KB（product_manual / policy / data_table）、40–60 篇文档、300–500 分段、≥80 题且满足 7 类题型最低数量；每题含不同 annotator / reviewer、approved、reviewed_at；安排每轮 20% 人工盲评 | 产品负责人、算法 / 评测负责人 | 待排期 | 就绪检查 `ready=true`；完整评测报告达标；人工盲评与自动评分一致率记录 |
| EB-03 | Docker buildx 原生镜像构建与不可变 Registry digest | M5-04 / M5-07 / M5-13 | `blocked` | 4 个候选镜像已用 Buildah + chroot 等价构建并通过 Trivy 0 Critical/High/Unknown、0 secrets（`docs/archive/m5_04_image_scan.json`）；本机 cgroup 只读，未执行 `docker buildx build` | 提供具备可写 cgroup 的 Docker / CI 构建环境与镜像 Registry 推送权限 | 运维 / SRE、技术负责人 | 待排期 | 原生 `docker buildx build` 成功日志；4 个镜像 manifest digest 入库；staging 以同一 digest 部署验证 |
| EB-04 | 测试 / 发布域名与 HTTPS 证书 | M0-03 / M5-07 | `open` | 域名与证书未提供，影响预发 / 上线 HTTPS 验收 | 指定域名、DNS 解析权限、证书签发 / 上传权限 | 项目负责人、运维 / SRE | 待排期 | 域名可解析、HTTPS 证书有效（建议剩余有效期 ≥30 天）、HTTPS 冒烟通过 |
| EB-05 | 生产 KMS 与托管对象存储 | M5-07 / M5-11 | `open` | 本地测试使用 Vault dev 与 MinIO；生产 KMS / Vault 集群与托管 OSS/S3 凭据未提供 | 云 KMS / Vault 集群地址与密钥策略、托管对象存储桶及最小权限凭据（通过密钥管理注入，不进仓库） | 运维 / SRE、项目负责人 | 待排期 | staging / 生产配置通过 KMS / 环境注入；凭据扫描不入仓库镜像日志；对象存储读写、版本化、生命周期验证通过 |
| EB-06 | 法务、备案与合规书面结论 | M5-09 / AC-54 | `blocked` | `docs/legal_compliance_pack.md` 为定稿大纲与清单，尚无 Privacy / 用户协议 / AI 说明法务定稿及备案结论 | 法务定稿隐私政策、用户协议、AI 生成内容说明与版本号；生成式 AI / 算法备案适用性书面结论；ICP / 公安备案（如适用）；数据出境 / PIA（如启用境外模型或 Tavily 等境外服务）；供应商合同与合规确认 | 法务 / 合规、产品负责人 | 待排期 | 法务书面结论与签字；协议页面上线可访问并写入版本；上线检查单合规项逐项打勾 |
| EB-07 | 正式渗透测试与中高危修复验证 | M5-09 / P2-22-03 | `blocked` | 本地安全验收与越权 / SSRF / 注入测试已完成，尚无第三方或独立安全团队正式渗透报告 | 由具备资质的安全团队在预发 / 生产候选环境执行 Web 渗透测试 | 安全负责人 | 待排期 | 渗透测试报告归档；高危 / 中危修复并复测；P0 / P1 清零与风险接受记录 |
| EB-08 | 真实第三方 OAuth / 公网 Tavily 联调（如启用） | P2-22-03 / M5-09 | `blocked` | 当前使用真实协议本地对端；真实第三方账号与公网 Key 未提供 | 若纳入首发：提供 OAuth Client ID / Secret / 回调地址、Tavily 公网 Key；若不纳入：由产品负责人书面决定关闭该能力并确保无入口暴露 | 产品负责人、技术负责人 | 待产品决定 | 真实连接 / 授权 / 清理证据，或书面“不启用”决定与界面关闭核验 |
| EB-09 | ECS 运维加固与容量边界确认 | P2-22-01/02 | `open`（人工运维项） | 真实 gVisor 节点与 mTLS 已部署验收；ECS root 密码曾暴露于聊天，当前经公网 IP SSH 隧道访问 | 用户侧轮换 root 密码、禁用密码登录、SSH 安全组仅限运维来源、生产改同地域私网直连并移除公网 SSH 隧道；复核 2 vCPU / 1.6 GiB 与 PIDs 限制 | 用户（运维）、Release Owner | 待排期 | 运维操作记录与登录策略核验；生产私网连通验证；容量边界复核记录 |
| EB-10 | staging 部署、迁移、回滚、监控与 Runbook 演练 | M5-07 / M5-08 / M5-11 | `blocked` | 无 staging 编排、监控告警、on-call 环境；D24 Runbook 文档已编写但未实际演练 | 提供 staging 计算 / 数据库 / Redis / 对象存储 / 监控环境与运维访问；指定发布窗口与值班人员 | 运维 / SRE、技术负责人 | 待排期 | 同 digest 部署、迁移、回滚计时、核心链路 smoke、监控告警、日志脱敏抽查、断路器与队列积压 Runbook 演练全部留证 |
| EB-11 | Release Owner go/no-go 审批与发布批准 | M5-10 / M5-12 / M5-13～M5-16 | `blocked` | 测试侧已输出 `docs/archive/release_go_no_go_report.md`（建议 NO-GO），正式评审未召开 | Release Owner 组织评审，确认已知风险、发布窗口、灰度与回滚阈值、值班表并签字 | Release Owner / 项目负责人 | 待排期 | 签字后的 go/no-go 记录、发布批准、发布窗口与回滚待命安排 |

## 2. 非发布阻断但需登记的质量残项

| ID | 残项 | 现状 | 影响 | 责任角色 | 计划与验收 |
|---|---|---|---|---|---|
| QR-01 | axe `moderate` 24 项 | M5-02 报告登记，集中在 3 个弹窗的 4 组主题 / 视口扫描 | 无障碍体验债务，未达阻断级 | 前端负责人、测试负责人 | 输出逐项清单（页面 / 规则 / 元素 / WCAG 等级），按影响排期修复并复跑 axe |
| QR-02 | 7 个历史 E2E 脚本未纳入当前 CI | `agent_trial_notifications_e2e`、`chat_safety_e2e`、`data_rights_e2e`、`m3_04_browser_e2e`、`m3_12_full_chain_e2e`、`scheduled_tasks_e2e`、`tools_mcp_browser_e2e` 仅在历史报告留证 | 回归依赖人工 / 历史证据，CI 未覆盖 | 测试负责人、后端 / 前端负责人 | 逐个给出“接入 CI / 改造后接入 / 退役”结论；需外部配置的登记前置条件，不将历史证据写成当前通过 |
| QR-03 | 2 个沙箱集成文件与 3 条 full-run 条件用例未在托管 CI 执行 | `sandbox_security.integration.test.ts`、`tool_runner.integration.test.ts` 需真实 gVisor 节点与 `TOOL_RUNNER_E2E_FULL=1` | 托管 CI 不覆盖真实沙箱隔离回归 | 测试负责人、运维 / SRE | 在自有 ECS gVisor 节点按计划执行并归档 `TOOL_RUNNER_E2E_FULL=1` 结果；未执行前保持 blocked |
| QR-04 | D22 性能基线为 2C4G 共享 VM 结果 | 13/13 延迟预算通过；KB 入库队列与嵌入供应商未纳入混合负载 | 不能作为最终容量签署 | 测试负责人、运维 / SRE | 在 4C8G 参考环境与独立部署复跑，纳入真实入库队列并记录积压 / 延迟 |
| QR-05 | CI 重跑与 flaky 统计未结构化 | 当前靠日志与文档人工记录（M5-01 记录 4 项测试环境/用例问题、本轮修复 2 项稳定性问题），无自动趋势 | 难以度量 flake 率与门禁有效性 | 测试负责人 | 在 CI 或报告产物中记录重试次数、隔离用例清单与责任人，按迭代输出趋势 |

## 3. 按责任角色汇总

| 责任角色 | 负责项 |
|---|---|
| 项目负责人 / Release Owner | EB-04、EB-05、EB-11；指定各项负责人与截止日期；主持 go/no-go |
| 运维 / SRE | EB-01、EB-03、EB-04、EB-05、EB-09、EB-10 |
| 技术负责人 | EB-01、EB-03、EB-08、EB-10；回滚与架构确认 |
| 产品负责人 | EB-02、EB-06、EB-08；确认首发功能边界与已知风险 |
| 法务 / 合规 | EB-06；协议定稿、备案与合规书面结论 |
| 安全负责人 | EB-07；渗透测试与风险接受 |
| 测试负责人 | go/no-go 报告维护、QR-01～QR-05、发布后复测与证据复核 |
| 用户（运维） | EB-09 ECS 密码轮换、SSH / 安全组收紧、私网直连 |

## 4. 最小下一步（按优先级）

1. **Release Owner**：在发布评审会上确认每项责任人与目标日期，尤其 EB-01、EB-02、EB-03、EB-06、EB-10。
2. **运维 / SRE**：先提供 EB-01 预发恢复环境、EB-03 可写 cgroup 构建环境与 EB-04 域名 / HTTPS；这是解除 AC-52 / buildx / staging 的前置。
3. **产品 / 算法**：启动 EB-02 D14 黄金集补齐与人工双人复核；同步确认 EB-08 首发是否启用境外 OAuth / Tavily。
4. **法务 / 安全**：启动 EB-06 协议与备案材料定稿、EB-07 渗透测试排期。
5. **测试负责人**：在外部条件等待期间完成 QR-01 axe moderate 清单、QR-02 历史 E2E 去留方案、QR-03 自有 ECS gVisor 全量执行计划与 QR-05 flaky 统计字段设计。