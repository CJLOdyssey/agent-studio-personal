# M2-07 视觉对照基线报告（V-01）

- 任务：M2-07 前端主壳、设计令牌与模型服务页面
- 日期：2026-12-22
- 基线：高保真 HTML `/home/user/Doubao/chats/38460583545246722/output/personal_prototype.html` + D15/D16/D17 + D02 + G01
- 对照范围：主壳（侧栏/Topbar）、`/models` 模型列表页签、`/models` 供应商页签、添加供应商弹窗（第 1 步）、`/settings` 外观区块；主题覆盖浅色/深色；视口覆盖 1440×900 与 390×844（另做五视口溢出审计）

## 1. 采集环境与业务状态

- 生产前端：`pnpm --filter @agentstudio/web run build` 产物，`vite preview` 运行于 `http://127.0.0.1:14173`，`/v1` 代理到本机 API（`http://127.0.0.1:18082`）。
- 真实本地服务：PostgreSQL 19.0 + pgvector 0.8.7（复用既有数据目录）、Redis 6.2.14、Vault dev（已挂载 transit 并创建 `agent-studio-local` 密钥）、MinIO（`/health/ready` 四项依赖均为 `ok`）。
- 浏览器：Playwright 驱动本机 Chromium；生产浏览器仅访问 `127.0.0.1:14173`，未发出外部请求。
- 测试账号与数据：通过真实 API 完成邮箱验证码登录与真实供应商/模型创建（本地测试环境邮件 provider 为代码内置的非生产 `capture`，不发送真实邮件；未改动产品代码）；数据库无预置种子或演示数据。当前业务状态为 2 个真实供应商（AMD连接池、天翼AI）、3 个真实模型（DeepSeek-V4.1-Flash、Xing4.1-Preview、Qwen3-Embedding-8B 4096 维）、默认模型已设置、本月预算 2,000,000 Token（未开启硬限制）。供应商创建与密钥校验走真实上游接口，页面只显示 `key_hint` 尾号。

## 2. 截图对照索引

所有截图位于本目录；下表为同业务状态原型/生产配对（生产设置页原型对照见第 3 节）。

| 对照状态 | 原型截图 | 生产截图 |
|---|---|---|
| 模型列表 · 1440×900 · 浅色 | [prototype_models_1440_light.png](./prototype_models_1440_light.png) | [production_models_1440_light.png](./production_models_1440_light.png) |
| 模型列表 · 1440×900 · 深色 | [prototype_models_1440_dark.png](./prototype_models_1440_dark.png) | [production_models_1440_dark.png](./production_models_1440_dark.png) |
| 模型列表 · 390×844 · 浅色 | [prototype_models_390_light.png](./prototype_models_390_light.png) | [production_models_390_light.png](./production_models_390_light.png) |
| 模型列表 · 390×844 · 深色 | [prototype_models_390_dark.png](./prototype_models_390_dark.png) | [production_models_390_dark.png](./production_models_390_dark.png) |
| 供应商页签 · 1440×900 · 浅色 | [prototype_providers_1440_light.png](./prototype_providers_1440_light.png) | [production_providers_1440_light.png](./production_providers_1440_light.png) |
| 供应商页签 · 1440×900 · 深色 | [prototype_providers_1440_dark.png](./prototype_providers_1440_dark.png) | [production_providers_1440_dark.png](./production_providers_1440_dark.png) |
| 供应商页签 · 390×844 · 浅色 | [prototype_providers_390_light.png](./prototype_providers_390_light.png) | [production_providers_390_light.png](./production_providers_390_light.png) |
| 供应商页签 · 390×844 · 深色 | [prototype_providers_390_dark.png](./prototype_providers_390_dark.png) | [production_providers_390_dark.png](./production_providers_390_dark.png) |
| 添加供应商弹窗 · 1440×900 · 浅色 | [prototype_add_provider_1440_light.png](./prototype_add_provider_1440_light.png) | [production_add_provider_1440_light.png](./production_add_provider_1440_light.png) |
| 添加供应商弹窗 · 1440×900 · 深色 | [prototype_add_provider_1440_dark.png](./prototype_add_provider_1440_dark.png) | [production_add_provider_1440_dark.png](./production_add_provider_1440_dark.png) |
| 添加供应商弹窗 · 390×844 · 浅色 | [prototype_add_provider_390_light.png](./prototype_add_provider_390_light.png) | [production_add_provider_390_light.png](./production_add_provider_390_light.png) |
| 系统设置（外观）· 1440×900 · 浅色 | [prototype_settings_1440_light.png](./prototype_settings_1440_light.png) | [production_settings_1440_light.png](./production_settings_1440_light.png) |
| 系统设置（外观）· 1440×900 · 深色 | [prototype_settings_1440_dark.png](./prototype_settings_1440_dark.png) | [production_settings_1440_dark.png](./production_settings_1440_dark.png) |
| 系统设置（外观）· 390×844 · 浅色 | [prototype_settings_390_light.png](./prototype_settings_390_light.png) | [production_settings_390_light.png](./production_settings_390_light.png) |
| 系统设置（外观）· 390×844 · 深色 | [prototype_settings_390_dark.png](./prototype_settings_390_dark.png) | [production_settings_390_dark.png](./production_settings_390_dark.png) |

## 3. 差异清单（原因 / 影响页面 / 批准依据）

| 编号 | 差异 | 原因与影响页面 | 批准/处理依据 |
|---|---|---|---|
| V-M2-07-01 | 生产侧栏移除「演示主线」「演示」标签与演示凭据文案；用户区显示脱敏邮箱 `v***@example.test` 与登录状态 | 生产禁止 demo/假连接/种子；影响主壳侧栏 | G01/D01 明确生产删减；`page_inventory.md` 第 1 节 |
| V-M2-07-02 | `/models` 新增「本月预算」卡（位于默认对话模型卡上方） | 任务要求模型服务页提供预算卡与调整入口；原型预算卡仅在用量页。影响 `/models` 模型列表页签 | E03 M2-07 验收标准③；D02/D07/D11 |
| V-M2-07-03 | 模型表格行增加 `model_key` 副标题与「测试」操作；供应商卡片增加真实「密钥有效」、最近校验时间、Base URL、「测试连接」操作 | 生产需真实连接测试与密钥状态展示，替换原型演示凭据文案；影响 `/models` 两页签 | E03 M2-07 验收标准③④；D07/D08 |
| V-M2-07-04 | 添加供应商弹窗移除「演示模式」提示与无法使用的目录，保留可真实配置的供应商目录及自定义 OpenAI 兼容向导；生产引导文案为「连接真实模型供应商；密钥会加密保存，页面之后仅展示脱敏提示」 | 生产禁止假连接/模拟目录；影响 `/models` 添加供应商弹窗 | G01/D01；E03 M2-07 验收标准①③ |
| V-M2-07-05 | 侧栏暂无「搜索对话/最近对话」列表；对话历史列表随对话页面实现 | 当前里程碑 M2-07 仅交付主壳；对话列表属于 M2-08，未用假会话占位。影响主壳侧栏 | E03 M2-08「对话页面」范围；无演示/种子约束 |
| V-M2-07-06 | 手机（<768）模型列表由表格改为卡片列表；弹窗在 390px 贴底单列；Topbar 手机高 52px、桌面 56px | 按 D17 归一断点与移动端可用性要求；影响 390px 模型页与弹窗 | `layout_accessibility_spec.md` 第 1、2 节（<768 卡片化、Topbar 52px、底部弹窗） |
| V-M2-07-07 | 生产 `/models`、`/settings` 持续显示 56px Topbar 与页面标题；原型在模型/设置视图隐藏主标题栏 | 按 D17 统一主导航结构；影响桌面模型页、设置页顶部 | `layout_accessibility_spec.md` 第 1 节（桌面主区顶部 56px Topbar）；`page_inventory.md` 第 2 节标题规则 |
| V-M2-07-08 | 默认对话模型卡增加左侧图标强调 | 视觉层级增强，不改变信息架构与操作；影响模型列表页 | 本地设计实现登记（D15/D16 令牌化组件）；M5-02 全站复核 |
| V-M2-07-09 | `/settings` 除「外观」主题切换外，其余设置为诚实占位说明（不含伪表单/假成功）；原型展示完整设置页 | 完整助手偏好/隐私/账号/审计设置分别由后续里程碑实现；影响 `/settings` | 已登记待办；不伪造不可用设置；M5-02 全站视觉复核 |
| V-M2-07-10 | 业务数据不同：原型为 4 个演示模型/2 个演示供应商；生产截图为本地真实配置 2 个供应商/3 个真实模型，模型规格显示「未配置」（未填写能力元数据） | 测试业务状态数据差异，非 UI 结构差异；影响模型列表/供应商列表数据内容 | 测试账号真实配置数据；无演示种子 |

除上述已登记差异外，未发现未登记的视觉结构偏差：主壳侧栏/Topbar/卡片/弹窗层级、配色与明暗主题、表单控件、状态徽标与空/错/加载态视觉均按 D15–D17/D16 与原型结构对齐。

## 4. 五视口与布局尺寸审计

五视口自动化检查（`/models` 模型列表、供应商页签；浅色；Chromium）结果：

| 视口 | innerWidth | scrollWidth | 横向溢出 | 侧栏 | Topbar 高度 | 内容左右内边距 |
|---|---:|---:|---|---|---:|---|
| 1440×900 | 1440 | 1440 | 否 | 固定 280px | 56px | 32px / 32px |
| 1280×800 | 1280 | 1280 | 否 | 固定 280px | 56px | 32px / 32px |
| 1024×768 | 1024 | 1024 | 否 | 固定 280px | 56px | 24px / 24px |
| 768×1024 | 768 | 768 | 否 | 抽屉（-280px 隐藏） | 56px | 20px / 20px |
| 390×844 | 390 | 390 | 否 | 抽屉（-280px 隐藏） | 52px | 12px / 12px |

- 供应商页签五视口 `scrollWidth == innerWidth`，均无横向溢出。
- 五视口审计 `console_errors=[]`、`page_errors=[]`、`bad_responses=[]`。

## 5. 浏览器安全与控制台审计

- 生产浏览器共扫描 137 个 `/v1` 与页面静态响应：完整 Key 命中 0、`credential_ciphertext`/`credential_dew_wrapped`/`api_key` 字段命中 0、页面 DOM 完整 Key 命中 0。
- 浏览器请求主机仅 `127.0.0.1:14173`（同源代理），外部主机 0，确认前端不直连模型供应商。
- 页面控制台错误 0、页面运行时异常 0、HTTP ≥400 响应 0（已补充 `/favicon.svg` 消除默认 favicon 404）。
- `key_hint` 仅显示尾号（如 `••••df88`、`••••e4e7`），截图不含完整密钥。

## 6. 结论

M2-07 主壳/模型服务页 V-01 视觉基线已建立：1440×900 与 390×844 亮暗主题、模型列表/供应商/添加供应商弹窗/主题设置均有原型与生产同状态截图及差异清单；五视口无横向溢出、无控制台错误、无完整 Key 泄露。当前无阻塞 M2-07 的视觉问题，已登记差异待 M2-08（侧栏会话列表）与 M5-02（全站逐页对照）继续收口。