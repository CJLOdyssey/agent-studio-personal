# D18 · 前端工程与编码规范

> 技术基线（2026-12-21 锁定，完整版本见 D10 第 2 节）：React 19.3 + TypeScript 7.1 + Vite 8.4（Rolldown/Oxc）+ React Router 8.5 + TanStack Query 5.108 + React Hook Form 7.94 + Zod 4.6；Markdown `marked 18` + DOMPurify 3.5；测试 Vitest 5.1 + Testing Library + Playwright 1.66；lint `oxlint 1.98` + Prettier 3.10。纯 SPA，不使用 SSR/RSC；替换主版本须走 ADR，且必须满足本文件的安全、状态与可访问性约束。

## 1. 目录结构（新文件/目录统一 `lower_case_with_underscores`）

```text
src/
  app/                    # 入口、路由、全局 Provider、错误边界
  api/                    # OpenAPI 生成类型、fetch 客户端、SSE 解析器、错误映射
  components/
    ui/                   # button.tsx、input.tsx、modal.tsx 等无业务基础组件
    layout/               # sidebar.tsx、topbar.tsx、app_shell.tsx
  features/
    auth/                 # 登录页与认证状态
    chat/                 # 对话首页/线程/输入/消息/引用
    workspace/            # 待办、项目、定时任务、成果
    agents/               # 列表、详情、试运行
    knowledge/            # 知识库列表、详情、文档、分块、搜索测试
    resources/            # 技能/提示词/工具/MCP（四页签全部可用）
    models/               # 模型与供应商
    usage/                # 用量统计
    notifications/        # 消息中心
    settings/             # 系统设置、操作记录
  stores/                 # 仅存跨页面 UI 状态（侧栏抽屉、主题偏好缓存）
  lib/                    # 工具：format、markdown 净化、clipboard、文件校验
  styles/                 # tokens.css（生成）、base.css、utilities.css
  tests/                  # 单元测试与 fixtures（与源码同级的 *.test.tsx 亦可）
```

- 文件名、目录名只用小写字母、数字、下划线；组件导出名用 PascalCase（代码标识符，不受文件名规则限制）。不创建冗余空目录。
- 一个 feature 内聚：页面、组件、hooks、API 查询函数放在同一目录；跨 feature 复用提升到 `components/` 或 `lib/`，禁止跨 feature 直接引用内部文件。

## 2. API 访问层

- 从 `docs/openapi.yaml` 用 `openapi-typescript 7.13` 生成 TypeScript 类型（生成产物入库或 CI 校验无差异）；所有请求/响应使用生成类型，禁止手写重复接口类型。
- 统一 `apiClient`：
  - `baseURL=/v1`；`credentials: 'include'` 仅用于 auth 刷新/退出接口；
  - 访问令牌只存内存（模块变量/内存 store），刷新页面先调用 `POST /v1/auth/refresh`（Cookie）恢复；刷新失败跳 `/login?next=`；
  - 并发 401 时单飞刷新（single-flight），其余请求等待后重放一次；仍失败清空状态跳登录；
  - 请求带 `X-Request-Id`（前端生成 UUID，可被服务端覆盖/回传用于排障）、`Idempotency-Key`（适用的 POST）；
  - 对 GET/幂等请求的网络错误自动重试 1 次（500ms 退避）；SSE 与写操作不自动重试（除显式调用）；
  - 统一解析错误包为 `ApiError{code,message,details,requestId,status}`，错误映射文案集中维护（D05）。
- SSE 客户端：
  - 用 `fetch` + `ReadableStream` + `TextDecoder` 手写事件解析，按 `\n\n` 分帧、支持 `event:`/`data:` 多行、忽略 `: ping` 注释；按 `seq` 去重排序；
  - 处理 `meta/run_step/citations/tool_call_pending/tool_call_started/tool_call_result/delta/usage/done/error`；收到 `meta` 后把新 `conversation_id` 写入 URL 与查询缓存；收到 `tool_call_pending` 时在助手消息内插入/更新工具调用卡片，若 `confirmation_required=true` 展示 120 秒确认卡片并保持 SSE 读取，用户点击“允许一次/拒绝”分别调用 `POST /v1/tool-calls/{call_id}/confirm`（不通过 SSE 发送确认，不关闭流）；收到 409 时停止本地倒计时并等待/刷新消息；`tool_call_result` 更新状态与耗时；重载后从 `messages.tool_calls` / `run_steps` 还原且不保留原始参数与结果；
  - 停止生成：调用 `POST /conversations/{id}/stop` 后 `AbortController.abort()`，消息最终状态为 `stopped`（`finish_reason=stopped`），保留已输出文本；用户离开页面时若在生成，先调用 stop 再保存已输出片段（状态 `stopped`），不静默丢失或继续计费；
  - 流中断（非用户中止，如网络断开/上游异常）：保留已输出片段，消息状态为 `failed`（`finish_reason=error`），界面标“已中断”，提供重试按钮；不自动重连重复计费。SSE 断开、用户停止或离开页面时，本地把所有未确认工具卡片置为已取消并停止倒计时，不调用确认接口；
  - 工具事件不触发全局 toast 轰炸；确认按钮防重复点击（提交中禁用），倒计时结束置为“已超时”且不再允许确认。
- 轮询：文档处理中每 2s 轮询，超过 1 分钟退避到 5s，页面不可见时暂停；异步任务/JOBS 类似；未读消息每 60s 或窗口聚焦时刷新。

## 3. 状态管理

| 状态类型 | 存放位置 | 规则 |
|---|---|---|
| 服务端数据（列表、详情、任务状态、用量） | TanStack Query | queryKey 带 `user_id` 维度隔离（退出清空 QueryClient）；变更后精准失效相关 key（如归档项目失效项目、任务、对话列表） |
| 页面/视图/筛选/页签 | URL 查询参数与路径 | `/workspace?tab=todos&view=board&project=...`；刷新与分享（站内）可恢复；不把敏感值放 URL |
| 全局 UI（主题、侧栏抽屉） | 小型 store + `user_settings` | 主题以服务端设置为准，首屏前应用本地缓存避免闪烁，登录后同步 |
| 表单 | 组件内 / RHF | 不进入全局 store；离开未保存提示（成果编辑、项目指令、工具/MCP 编辑等有未保存态表单）；API Key / OAuth Client Secret 使用 password 输入，不写 URL、localStorage、sessionStorage、React Query cache 或日志，保存成功后清空内存值，只保留 `credential_hint` 显示 |
| 草稿 | `sessionStorage`（键含 `user_id` 与对话 ID） | 退出登录/切换账号清空；不写 `localStorage` 长期保存正文；不保存附件二进制（仅文件名提示不可恢复）；最多保存最近 20 条草稿 |
| 试运行记录 | 内存 / `sessionStorage` | 刷新清空，不落库正文；工具确认卡片与正式对话共用组件规则 |

- 禁止把服务端列表复制到全局 store；禁止用 URL 同步弹窗内的临时表单。

## 4. 渲染安全

1. **禁止** `dangerouslySetInnerHTML` 渲染未净化 HTML；Markdown 渲染统一走 `lib/markdown`：解析 → DOMPurify（允许标签白名单 `p,br,h1-h6,ul,ol,li,blockquote,pre,code,strong,em,del,a,table,thead,tbody,tr,th,td,hr`；禁止 `script,style,iframe,object,embed,form,input,img,svg,math` 与全部事件属性；`a` 仅允许 `http/https/mailto`，统一加 `target="_blank" rel="noopener noreferrer nofollow"`）。
2. 远程图片不自动加载（防追踪像素与数据外泄）；显示为链接或“图片已省略”。
3. 文件下载/预览 URL 一律使用后端接口或短时签名链接，不拼接用户字符串为 HTML。
4. 不使用 `eval`、`new Function`、动态远程脚本；第三方脚本仅限错误监控且禁止发送 DOM/正文（隐私白名单）。
5. 所有用户可见文本通过 React 文本节点渲染，默认转义；`href` 白名单协议校验；`target` 不混用。
6. 不在 `console.log`、埋点、错误上报中输出 API Key、Token、OAuth token、工具/MCP 凭据、对话正文、文档原文、邮箱完整值；错误上报 `beforeSend` 过滤。
7. 工具/MCP 名称、描述、列出工具、参数摘要、结果摘要和确认卡片均按不可信文本渲染（React 文本节点/Markdown 白名单净化），禁止用 `dangerouslySetInnerHTML` 拼接；工具来源、风险级别与确认按钮样式不得仅依赖外部返回的字段决定，必须按服务端 `risk_level/confirmation_required` 渲染固定文案。

## 5. 结构与可维护性

- TypeScript 7.1 配置 `strict: true` 与 `noUncheckedIndexedAccess: true`，禁止 `any`（如不可避免用 `unknown` + 收窄）；公共函数显式返回类型。Vite 8 只负责转译与打包，类型检查统一由 TypeScript 7.1 原生 `tsc --noEmit` 在本地定向与 CI 执行。
- 组件单一职责：页面组件只做编排与布局，数据 hook 放 `use_*.ts`；单个组件文件建议 ≤300 行，超出拆分但不过度抽象。
- 样式：CSS Modules + 令牌变量（令牌见 D15）；禁止内联硬编码颜色（动态进度宽度等运行时数值除外）；不引入第二套 UI 主题库造成样式冲突。
- 动效：优先使用 CSS transition/animation；如需页面或列表过渡，可使用 React 19.3 已稳定的 `<ViewTransition>`，但必须在 `startTransition`/Suspense 场景下使用，并遵守 `prefers-reduced-motion`，不得把业务状态或导航正确性绑定到过渡动画。
- 文案集中：错误/空态/状态文案引用 D05 的常量或 i18n key（先做中文），不在 JSX 中散落重复字符串。
- 日期/数字使用统一 `lib/format`（D05 格式），不直接 `toLocaleString` 各处写法不一。
- 表单校验规则由共享 schema（Zod）定义，与 D07 限制一致；服务端仍会复验，前端错误优先展示服务端 `details[].field`。

## 6. 性能预算与检查

| 项 | 初始目标 | 检查 |
|---|---|---|
| 首屏 JS（gzip，登录/首页） | ≤300 KB | 构建报告与 CI 体积预算 |
| LCP（宽带桌面，登录/首页） | ≤2.5s | Lighthouse CI（预发） |
| INP | ≤200ms | Lighthouse / RUM（脱敏） |
| 路由级代码分割 | 模型服务、知识库详情、用量、设置、操作记录按需加载 | 构建产物分析 |
| 长列表 | 消息 >200 条、分块 >200 条、表格 >100 行使用分页或虚拟滚动 | 手测 + 性能用例 |
| 流式渲染 | delta 合并按动画帧（rAF）或 50ms 批量更新，避免每 token setState | 代码评审 + 长回答手测 |
| 图片/图标 | 内联 SVG 图标按需引入，不引入整套图标库 | 构建报告 |

## 7. 错误边界、离线与可恢复

- 顶层与路由级 ErrorBoundary：展示“页面出错了”+ 刷新/返回首页，不显示堆栈；记录脱敏错误 ID。
- 网络离线：全局细条“网络连接已断开”，恢复后自动重试可重试的查询；写操作不自动重放（用户重试）。
- 表单提交失败保留输入；SSE 失败保留草稿与已输出；上传失败可移除/重试；不在失败时乐观清除列表项。
- 版本更新提示：检测到新部署（`/version` 或构建哈希变化）时提示“有新版本，刷新后使用”，不在用户编辑/生成中强制刷新。

## 8. 测试与质量门禁

- 单元测试（Vitest 5.1）：格式化/校验/SSE 解析/错误映射/权限守卫工具/复杂 reducer；组件测试（Testing Library）覆盖关键交互与可访问性角色。
- E2E（Playwright 1.66）：D04 的 P0 场景（登录可用测试桩/测试环境固定验证码，生产禁用测试验证码）；视口矩阵见 D17；axe 扫描。
- **用户偏好**：本地仅运行改动相关的定向测试（例如 `vitest run src/features/chat` 或单个 Playwright spec），禁止本地无差别跑全量（易 OOM 且耗时长）；全量测试推送到远程 GitHub `origin/develop` 触发 CI 执行。详见 D23。
- 提交前：lint（`oxlint 1.98`）+ 格式检查（Prettier 3.10）+ 类型检查（`tsc --noEmit`）+ 定向测试 + 过程引用检查（`pnpm run check:process-references`）；提交信息与代码/注释/UI 文案必须遵守 `git_conventions.md` 与 `code_comment_conventions.md`，非必要不得引入开发过程外部描述/编号；CI 执行完整单元、契约、E2E 与构建体积检查（Vite 8 产物）。前端定向测试至少覆盖：SSE 工具三事件解析、副作用确认卡片（允许/拒绝/超时/断连/409）、`messages.tool_calls` 还原、工具/MCP 弹窗凭据不回显、OAuth 回跳 Toast、失效 URL、四页签渲染。

## 9. 从原型的迁移边界

- 不直接把 `docs/prototype/prototype_baseline.html` 的字符串拼接 DOM/innerHTML 搬入生产；按本规范重写为组件。
- 视觉与交互细节沿用 G01 第 4 节“保留”清单；原型中的演示视图（demo）、演示种子、模拟定时器、工具调试假成功、MCP 假连接与模拟 OAuth、`auditTableHtml`、localStorage 快照全部移除，工具/MCP 页面必须接真实 API 与真实状态。
- 原型中大量重复内联样式在迁移时替换为令牌与组件类，不在生产复制。