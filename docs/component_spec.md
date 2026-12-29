# D16 · 组件规范与交互约束

> 以原型已有视觉语言为基础收敛为组件清单。每个组件必须覆盖：默认、悬停、按压、聚焦、禁用、加载、错误（适用时）、暗色主题。实现可用任意框架，但状态与可访问性语义必须一致。样式值全部引用 `design_tokens.json` 生成的变量。

## 1. 基础组件

| 组件 | 变体/尺寸 | 关键约束 |
|---|---|---|
| Button | `primary / secondary / ghost / danger / link`；`sm 28 / md 36 / lg 40` | 加载时禁用并保持原宽；图标按钮必须有 `aria-label`；危险实底仅用于删除确认框的最终按钮 |
| IconButton | 方形 28/32/36 | 触控区 ≥36（移动 ≥44）；tooltip 与 `aria-label` 一致 |
| Input / Textarea | 默认/错误/禁用；字数统计 | `label` 必须关联 `for/id`；超过 80% 最大长度时显示计数；`maxlength` 仅辅助，错误文本就地显示并 `aria-describedby` |
| Select / Dropdown | 单选、可搜索选择器 | 键盘 Up/Down/Enter/Esc 可用；自定义下拉必须实现 listbox 语义；选中项聚焦高亮 |
| Checkbox / Radio / Switch | — | Switch 用 `role="switch" aria-checked`；点击整行可切换（若行内无其他按钮）；键盘 Space 切换 |
| Tag / Badge / Pill | 状态、计数、标签 | 文案 + 颜色双编码；计数 0 时不显示；>99 显示 `99+` |
| Avatar / Initial | 首字、图标、tone 色 | 文字可读；不加载用户未授权的外部图片 |
| Tabs | 下划线、胶囊 | 使用 `role="tablist/tab/tabpanel"`；左右方向键切换；URL 同步当前页签（可刷新恢复） |
| Tooltip / Popover | 悬浮/点击 | 不承载必填信息或唯一操作入口；Esc 关闭；焦点不丢失 |
| Progress / Spinner / Skeleton | 线性/环形、不确定进度 | 显示“加载中”文本或 `aria-busy`；不让屏幕阅读器连续播报百分比 |
| Toast | success / info / warning / danger | 右上/顶部居中；成功 2.5s、错误 5s 自动消失；可手动关闭；同时最多 3 条；错误关键信息不可只靠 Toast（需保留在页面状态） |
| Banner / Alert | info / warning / danger / success，可关闭 | 重要持久状态（预算超限、项目归档、注销冷静期）用 Banner，不用 Toast |
| EmptyState | 标题 + 说明 + 行动按钮 | 按 D05 文案；不显示假数据 |
| Pagination / LoadMore | 游标加载更多 | 对话/消息/审计使用“加载更多”或无限滚动，不显示总页数；按钮加载态与失败重试 |

## 2. 业务组件

### 2.1 导航与外壳
- **Sidebar**：主导航 5 项 + 工具项（消息中心）+ 用户菜单；激活项指示条 + 背景；未读徽标；移动端抽屉 + 焦点陷阱 + 遮罩点击关闭；桌面可折叠为 64px 导轨（状态持久化在 `agentstudio.sidebar_collapsed`，展开宽 280–320px；<1024 直接作抽屉）。
- **Topbar**：页面标题；窄屏下的同一颗折叠开关（见下方口径）；用户菜单（用量统计/系统设置/退出登录）；不放全局搜索（原型无）。桌面顶栏不放折叠入口。
- **SettingsNav**：设置分组锚点（桌面左侧、移动横向滚动），当前项 `aria-current="true"`。

口径（折叠入口归属，对齐原型 2026-12-28 版）：**同一颗开关、按状态镜像**，不用两套图形。

1. 桌面（≥1024px）：入口常驻侧栏头部右缘。展开态图标 `panel-left`（竖线在左）、文案「收起侧边栏」、`aria-expanded="true"`；折叠态图标镜像成 `panel-right`（竖线在右）、文案「展开侧边栏」、`aria-expanded="false"`，按钮**留在 64px 导轨头部**而不是搬到顶栏。导轨折叠态不放品牌资产，开关水平居中，头部与展开态同高（`min-height: var(--as-topbar-height)`、`padding: 0`），两态 36×36 且垂直中心线一致。**不使用三横线汉堡图标**。
2. 窄屏（≤1023px）：侧栏是覆盖抽屉，同一颗逻辑有两处实例——顶栏左上与抽屉头右缘。两处同名同态：关闭态 `panel-right` +「打开导航」+ `aria-expanded="false"`，打开态一起翻成 `panel-left-close` +「关闭导航」+ `aria-expanded="true"`；点任一处都走同一个 `toggleSidebar()`，两处一起镜像。
3. 抽屉的关闭出口有三个：两处开关、遮罩（`aria-label="关闭导航菜单"`）、`Escape`（焦点回到顶栏那颗）。

### 2.2 对话
- **ChatComposer**：自适应高度 textarea（1–8 行，超出滚动）；`Enter` 发送，`Shift+Enter` 换行，输入法组合中不触发发送（`isComposing`）；发送按钮在空白且无附件时禁用；附件按钮弹出文件选择（`accept` 白名单）；附件 chip 可移除；模型选择器显示当前模型（未选时文案「选择模型」），不可用时禁用发送；生成中发送按钮变为“停止生成”；草稿按 对话/新对话 维度节流保存（生产节流 500ms 调用 PATCH draft 或本地草稿+发送时提交；切换会话不串话）。

输入区工具行口径（2026-12-26，对齐豆包的「少控件、行内文案」形态）：

1. 工具行只保留三类：附件 `+`（白底描边圆按钮）、模型选择（行内文案 + 小箭头，**常态无边框无底色**，悬停/展开时才给 `surface-hover` 极浅底）、发送（实底按钮）/ 停止。
2. 模型选择放在工具行**右侧紧邻发送按钮**，不跟 `+` 排在一起；下拉面板右对齐。
3. 「Enter 发送 · Shift+Enter 换行」不再占界面一行文字，只作为 `sr-only` 文案挂在 textarea 的 `aria-describedby` 上（键位提示对话屏用户仍可读）。
4. 智能体选择只在「有可选智能体」时出现（`agents.length > 0` 且未进入既有会话），没有智能体时该位置不渲染任何占位按钮；既有会话只显示只读 agent 名称（裸文本，不加底色块）。
5. 守卫：`chat_composer.test.tsx` 覆盖「无智能体时不渲染选择器」「键位提示为 sr-only 且仍被 `aria-describedby` 引用」；`neutral_surface_guard` 覆盖「模型控件 `background: transparent` + `border: 0`」「悬停才用 `surface-hover`」。

文案噪声口径（2026-12-26，判据来自外部体系，不是本产品口味）：

1. **输入容器外侧不放常驻说明**。附件类型/体积/条数限制只在用户真触发时出现（选中文件时由校验消息给出：`attachments.ts` 的「每条消息最多添加 5 个附件」「仅支持文本/代码附件…」）；豆包、Kimi、ChatGPT、Claude 的输入容器外侧都没有页脚规则行。
2. **一个原因只说一次**。禁用原因属 WCAG 2.2 3.3.1 要求「可见」，但不是要求在多处重复：页面级横幅（带 CTA）已说明「没有可用模型」时，输入区不再渲染第二份文字，只把被禁用按钮的 `aria-describedby` 指向该横幅的 `id`（`chat-models-blocker` / `chat-models-blocker-thread`）；横幅不覆盖的瞬时状态（「正在加载可用模型…」）仍由输入区自己给可见文案。
3. **空态不写与技术细节重复的副标题**。空态保留品牌图形标 + 一句大标题 + 输入框；说明文案不重复输入框占位符与「回复由某供应商生成」这类实现细节。
4. **段落式帮助内容不进页脚**。模型职责、字段清单复述这类长说明贴在对应字段旁（字段级 hint）或收进弹窗自身的 description，不常驻在表单/卡片底部。同一句话不得页面写一遍、弹窗再写一遍。
5. **字段级 hint、危险操作确认文案、错误与状态消息、法务与隐私告知不在删除范围**。判据是「是否随操作/状态出现」，而不是「是否出现在页面上」。
6. 守卫：`src/lib/copy_noise_guard.test.ts` 4 例——已删除的 6 句原样回归即报红、输入区卡片之外不得有静态 `<p>`、阻断原因单一来源且保持可编程关联、同一句不得页面与弹窗各写一遍。

- **MessageItem**：用户消息右对齐/助手左对齐（按原型）；助手正文 Markdown 白名单渲染；引用上标可点击打开 **CitationPopover/Modal**（展示文档名、分段序号、原文、得分、复制）；底部操作：复制、保存为成果（助手完成态）；错误态显示错误文案 + “重试”；停止态显示“已停止生成”；流式时末尾光标动画，`aria-live="polite"` 容器只在完成/分段时可读更新（避免逐字读屏骚扰）。
- **RunSteps**：折叠条展示真实步骤（检索/重排/生成）状态图标与耗时；失败步骤可见；工具调用由独立 `tool_call_pending/started/result` 事件与工具卡片呈现，不在 RunSteps 内重复或伪造不存在的步骤。
- **ConversationList**：分组（今天/昨天/更早），搜索，重命名（双击或菜单），删除确认，项目内对话入口。

### 2.3 我的工作
- **TodoRow / TodoBoardCard / TodoCalendarCell**：完成勾选带过渡；逾期红标；整行点击打开抽屉（勾选框与操作按钮阻止冒泡）；看板拖拽：桌面 HTML5 DnD，移动端提供“移动到…”菜单替代拖拽（保证可用）；看板底部“新建待办”按钮右对齐；日历支持月份切换与移动端左右滑动（首屏显示提示），每格最多 2 条 + “+N”。
- **TodoDrawer**：从右侧滑出（移动端全屏），显示状态切换、子任务、备注、项目、关联对话；`Esc` 关闭；关闭后焦点回到触发元素；不显示提醒。
- **ProjectCard / ProjectDetail**：归档态展示灰化标签但所有历史信息可读；禁用按钮带 `title`/旁边说明原因（生产禁用范围见 D03 2.1）；项目资料条目可预览摘录与删除；记忆列表行内删除；桌面两栏保持原型布局：左栏项目指令/待办/资料/最近对话，右栏关联知识库/记忆/定时任务/成果。
- **TaskCard / RunHistoryModal**：立即运行按钮 loading 与禁用；“更多”菜单含运行历史、删除、启停（按状态）；运行历史列表项展示状态图标、标题、触发方式 pill、时间、耗时、摘要、操作（查看成果/查看对话/重试）；点击“查看对话”必须先关闭当前弹窗再打开对话（沿用原型修复）。
- **ArtifactModal**：桌面居中大弹窗；底部操作固定：`删除 / 编辑 / 更多（复制全文、历史版本 N） / 下载 .md`；移动端底部单行不换行（按钮等宽或滚动）；“更多”菜单在空间不足时向上展开；编辑模式未保存离开需确认；历史版本恢复需确认。
- **HistoryVersionsModal**：版本列表 + 预览 + 恢复按钮；恢复后刷新成果并提示。

### 2.4 知识库
- **知识库原型模块（2026-12-29 按切片回流）**：原型内以单一 IIFE 模块 `#kb-module-js` 实现，沿用 `fg-*` 类名与 `kbn*` 内部函数，对外保留 `renderKbCards` / `renderKbDetail` / `openKbDetail` / `showKbDetailTab` 等入口；不引入切片第二套 `render()` / `ui` 状态机；颜色、字号、间距、圆角全部映射原型语义令牌，`#view-kb` / `#view-kb-detail` 范围 0 处字面色值（`scripts/check_prototype_baseline.mjs` 的 `findKbScopeHexLiterals` 守卫）。
- **KbListHead / KbSortMenu / KbNewMenu / KbKbMenu**：标题、搜索、排序下拉（6 种排序）、批量管理、新建下拉（新建知识库 / 新建文件夹）；卡片更多菜单（编辑信息 / 移动 / 导出 / 删除，文件夹为编辑信息 / 删除）；批量态悬浮条（取消选择 / 批量移动 / 批量删除）。
- **KbDetailNav / KbCollPane / KbCollTable**：面包屑 + 数据集/搜索测试页签（≤440 手机端增加居中「配置」页签，内嵌 KbInfoPanel，隐藏右侧卡）+ 导航右侧「导出」入口（B23 新增，打开 KbExportDialog）；「全部文件(N)」列头 + 搜索 + 新建/导入菜单（文件夹 / 文本数据集 / 图片数据集 / 空白数据集 / 模版导入 / 备份导入）；8 列表格（勾选、名称、处理模式、数据量、创建/更新时间、状态、启用、更多）；状态四态 `.fg-status`（ready / waiting / running / error）；行菜单（重命名 / 导出分块 / 移动 / 删除）；异常/排队入口与选中文档悬浮条。
- **KbImageDatasetDialog / KbExportDialog**（`kb_dataset_export_dialogs.tsx`，B23 新增）：图片数据集弹窗（说明 + 配置警告 + 选择图片区 + 队列逐张状态：待上传/上传中/上传失败重试/已上传并解析中真实进度/已就绪/解析失败原因 + 重试）；导出弹窗（分块数据 / 原文两个复选项默认全选 + 开始导出后：排队中 / 生成中真实进度条 / 导出失败原因 + 重试 / 导出完成后文件名、资料数、分块数与下载链接）。样式沿用原型 `.fg-modal` 与语义令牌，无字面色值。
- **KbInfoPanel**：头像 + 名称 + 编辑、说明、知识库 ID、三模型 `.fg-model-select`；不含协作者区，手机端作为「配置」页签内容展示。
- **KbSearchTestPanel**：输入文本域 + 搜索配置 + 测试按钮 + 历史列表；右侧空态/结果卡/检索参数表（含「问题优化」列）；结果顶部来源条（`data-testid=kb-rewrite-source`）按接口 `query_rewritten/effective_query/query_rewrite_error_code` 标注改写生效、失败回落原始问题（带错误码）、未改写或未开启，不静默改写。
- **KbModal 系列**（`.modal.fg-modal` / `.fg-modal-sm`）：创建通用知识库（头像 & 名称 + 三模型选择 + 合规提示）、编辑信息（头像 & 名称 + 介绍）、创建/编辑文件夹、移动知识库（根目录 + 文件夹列表）、删除知识库（输入库名确认，按钮禁用联动）、批量删除知识库、选择来源（三选一单选卡）、模版导入 / 备份导入（模版导入真实下载 `问答对导入模板.xlsx`：`问题/答案/来源`，覆盖下载中/成功/失败重试；拖拽上传 + 已选文件）、创建空白资料、新建自定义文本、新建资料文件夹、重命名、删除资料、批量删除资料、移动资料、批量移动、搜索配置（三页签 + 三模式单选卡 + 结果重排开关 + 引用上限/最低相关度滑块 + 问题优化真实模型绑定与背景描述）、选择模型（模型列表，当前项高亮）、操作确认（切换索引：当前模型 / 切换为 + 重新索引说明）、自定义提示词（编辑区 + 固定提示词尾部）、配置网站（真实调用同步接口，校验 http/https）/ 确认同步（目标站点 + 待执行/同步中/成功/无变化/空正文/站点失败重试，单站点错误隔离）、处理状态（三步进度）、异常列表（查看 / 重新处理）、排队情况、重新训练确认。
- **KbCard / KbRow**：名称、描述、文档数/分段数、更新时间、嵌入模型、状态徽标（重建中）；批量选择复选框；点击进入详情。
- **KbUploadModal**：拖拽区（`dragover` 高亮）、文件队列（名称、大小、移除）、校验失败原因即时展示；上传中每个文件状态（等待/上传中/处理中/已索引/失败）；完成后可关闭后台继续。
- **DocumentTable**：状态徽标（等待处理/处理中/已索引/失败/已停用）带 tooltip 错误原因；启停开关仅 `indexed` 可用；重试按钮仅 `failed`；重命名保留扩展名；删除确认。
- **ChunkList / ChunkDrawer**：分段序号、token 数、启用开关、内容预览（折叠）；编辑/插入/删除；操作后刷新计数。
- **SearchConfigModal**：3 个页签（搜索方式/搜索过滤/问题优化）；搜索方式卡片单选；混合模式显示权重滑块（语义/全文比例联动，步长 0.01）；重排开关 + 重排模型选择（无可用 rerank 模型时禁用开关并给去模型服务入口）；重排候选数/权重；引用上限数字+滑块（100–20000，步长 300）；最低相关度（仅支持时显示，否则说明）；问题优化开关 + AI 模型（真实拉取已启用对话模型，覆盖加载中/空/失败重试；开启时默认选中首个可用模型，无可用模型保存拦截提示）+ 对话背景描述（≤2000 字）；保存写回 `query_extension/query_extension_model_id/query_extension_prompt` 后刷新并关闭；数值输入失焦时归一化到范围。
- **SearchTestPanel**：输入 ≤512 字；运行按钮；结果折叠卡（分数、耗时、分块原文、来源标注条）；历史记录侧栏（最多 20 条，点击回填）；参数表含「问题优化」列；重建中禁用并说明。

### 2.5 模型与资源
- **ProviderWizard**：3 步进度；步骤内校验失败不清空已填；自定义供应商显示 Base URL 与别名；API Key 输入为密码框，可切换显示（仅当前输入，不回显已保存密钥）；最终提交 loading 与错误提示；“校验并保存”与“仅保存不校验”按场景出现。
- **ModelTable / ModelForm**：类型徽标；能力摘要（上下文、最大输出、图片理解等）；能力折叠区；被引用字段只读并有说明；测试连接按钮与结果内联显示。
- **ResourceTable / ResourceForm**：四页签（技能/提示词/工具/MCP）共用表格/卡片容器；技能/提示词编辑区提示变量规则；工具按 `builtin/sandbox/http_api/custom` 切换配置表单（OpenAPI/Swagger 粘贴或 HTTPS URL 导入，解析超限显示 `VALIDATION_ERROR`）；MCP 表单含 Transport（Streamable HTTP 默认/旧版 HTTP+SSE）、认证方式（无/API Key Header 或 Query/OAuth 2.0）、服务 URL 与测试连接；凭据输入密码框且已有保存时留空不覆盖；连接状态/授权状态徽标可点击重试；引用数可点击打开引用列表弹窗。
- **ToolConfirmCard**（对话内嵌卡片）：展示工具名、来源（内置/HTTP/MCP/沙箱）、风险徽标（只读/有副作用）、参数脱敏摘要与 120 秒倒计时；仅两个按钮：`允许一次`（主按钮）与 `拒绝`；提交后禁用并显示处理中；409 时刷新为已决定状态并提示；超时/断连/停止后固定显示“未执行”，不得保留可点击的允许按钮；不使用“始终允许”。
- **ToolCallCard**：展示调用状态（等待确认/运行中/成功/已拒绝/已超时/失败/已阻断）、耗时与脱敏结果摘要；结果 Markdown 走统一安全渲染（不可信内容不加信任样式）；不展示原始大结果、完整参数或凭据。
- **McpOAuthStep**：点击“保存并去授权”后展示跳转中；返回显示成功/失败/取消；不出现“模拟授权”或本地弹窗代替真实 OAuth；授权状态以服务端回调结果为准。

### 2.6 反馈与容器
- **Modal**：`mobileStyle` 默认 `sheet`（窄屏底部抽屉），知识库弹窗传 `dialog` 在 ≤440 保持居中卡片；焦点陷阱；初始焦点至标题或首个输入；关闭按钮 `aria-label="关闭"`；遮罩点击不关闭表单类弹窗（仅信息类可关）；`Esc` 关闭（未保存编辑需确认）；关闭后焦点返回触发按钮；嵌套弹窗不允许（先关后开）。
- **ConfirmDialog**：危险操作标题含对象名；正文说明后果；确认按钮用动词（`删除项目`、`清空数据`）；危险实底；需要输入确认词的弹窗（清空）或验证码（注销）提供对应输入。
- **Drawer**：右侧/底部，用于待办详情、移动端筛选面板；移动端全屏；`Esc` 关闭。
- **Menu / Popover**：单层；点击外部关闭；`Esc` 关闭并回焦点；不在菜单内放复杂表单；**必须经 `FloatingPanel` 挂到 body**，由它翻转、夹取、超限内部滚动（`position: absolute` 相对触发器会被祖先 `overflow: hidden` 裁切，也无法感知真实视口）。层级取 `--as-z-popover`（950），高于模态 900、低于 Toast 1000。

### 2.7 反馈载体选择（单一通道）

同一次失败只允许出现在一个载体上，避免「Toast + 常驻错误」重复播报。载体按场景固定分配：

| 场景 | 唯一载体 | 备注 |
|---|---|---|
| 表单字段校验失败（客户端或服务端返回字段错误） | 字段内联错误 | `aria-invalid="true"` + `aria-describedby` 指向错误文本；同时聚焦首个错误字段；不弹 Toast |
| 表单整体提交失败且无字段级错误（如网络错误、409 冲突） | 表单顶部常驻错误块 | `role="alert"`、`tabIndex={-1}`，提交失败后聚焦该块；不弹 Toast |
| 一次性操作结果（复制、保存配置、退出登录、连接测试） | Toast（成功/信息/错误） | 连接测试结果留在弹窗内结果区，不再额外弹 Toast |
| 页面渲染崩溃 | ErrorBoundary 兜底页 | 只给「刷新页面 / 返回对话页」与联系管理员指引，不展示堆栈或内部标识 |
| 长时生成/请求失败 | 消息块或卡片内错误态 + 「重试」 | 失败必须给出恢复路径；不能只有一句错误文案 |
| 需要长期可见的状态（预算超限、待处理阻塞） | Banner / Alert | 不可用会自动消失的 Toast 承载 |

落地口径：

1. **请求编号不出现在面向用户的错误主文案**：请求编号、追踪 ID 只进日志与工单，用户可见文案只描述发生了什么与下一步怎么做。
2. **失败必须可恢复**：给出「重试」「重新发送」「刷新页面」之一；重试入口与实际重放逻辑一致，不做装饰性按钮。
3. **Toast 行为固定**：成功/信息 2.5s、错误 5s 自动消失；同时最多 3 条，超出丢弃最旧一条；`Esc` 关闭最新一条；位置右上，移动端顶部居中（避开底部输入区）。
4. 实现基线：`apps/web/src/components/ui/toast.tsx`（`TOAST_DURATION_MS`、`TOAST_LIMIT`）、`apps/web/src/lib/form_feedback.ts`（`revealFormFeedback` / `revealFormFeedbackOnNextFrame`）、`apps/web/src/components/error_boundary.tsx`。

### 2.8 字体与文字色体系

字号只有 7 档，取自 `typography.font_size`，不允许出现字面像素或相对推导：

| 令牌 | 值 | 用途 |
|---|---|---|
| `sm` | 12px | 辅助信息、元数据、徽标、表格小字（最小可识别字号） |
| `base` | 14px | 正文基准（主字号），与 Ant Design、Arco Design 默认一致 |
| `lg` | 16px | 输入区正文（移动端防 iOS 聚焦缩放）、卡片标题、对话 Markdown h3 |
| `xl` | 18px | 区块标题、Markdown h2 |
| `2xl` | 20px | 页面标题、Markdown h1 |
| `3xl` | 24px | 大标题（协议页标题） |
| `4xl` | 28px | 首屏主标题、关键数字 |

口径：

1. 主字号 14px，最小 12px；11px、11.5px、12.5px、13.5px 这类值一律不出现。
2. 禁止 `font-size: 13px` 这类字面值，也禁止用 `em` 相对推导（`0.9em` 会派生 12.6px 这种非标尺值）；代码块、表格、徽标同样走令牌。
3. 层级优先用字重（400/500/600/700）与颜色表达，不靠不断加档位；回归断言见 `lib/typography_guard.test.ts`（档位集合、唯一值、最小 12、单调递增、源码内零字面 px、被删档位 `xs` 与半像素字面负向探针）。

文字色 5 档 + 实底反白，取自 `color.{light,dark}.text_*`：

| 令牌 | 浅色 | 深色 | 用途 | `surface` 实测 |
|---|---|---|---|---|
| `text-primary` | `#1f2329` | `#f4f5f8` | 标题、关键正文 | 15.78 / 16.75 |
| `text-secondary` | `#48525f` | `#c9cdd4` | 正文次要 | 7.93 / 11.45 |
| `text-muted` | `#545f6e` | `#a7aeb9` | 辅助信息、元数据、装饰图标 | 6.48 / 8.17 |
| `text-placeholder` | `#5a6574` | `#98a0ae` | 仅输入占位符 | 5.92 / 6.93 |
| `text-disabled` | `#a9b1bd` | `#6b7280` | 仅禁用态（WCAG 1.4.3 豁免） | 2.16 / 3.78 |
| `text-on-accent` | `#ffffff` | `#ffffff` | 实底按钮/徽标文字 | 6.35 / 6.45（`accent-solid`） |

口径：

1. **一个语义一个值**：不保留与 `text-muted` 同值的并列档位（历史 `text-tertiary` 已删）。想要「更淡一点」只能落到 `text-disabled`，而 `text-disabled` 不得承载需要阅读的信息。
2. `::placeholder` 只能取 `text-placeholder`，不能用 muted 或 disabled 顶替；占位符对比度同样受 AA 约束（属于用户需要读懂的提示）。
3. 状态色 `success-text` / `danger-text` / `warning-text` 必须与其 soft 底成对出现；浅色 `warning-text` 用 `#92400e`（原 `#b45309` 在 `surface-pressed` 上 4.03:1 不达标，现 5.69:1）。
4. 字体族只写系统栈（`--as-font-sans`：`-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', sans-serif`）。仓库无 `@font-face`、无字体文件、CSP 为 `font-src 'self' data:` 时不写自定义字体名——写了也永不生效，只会让「设计稿字体」与「真实渲染」脱节。要自托管必须同时提交 `@font-face` 与字体文件。
5. 守卫：`lib/token_contrast_guard.test.ts` 强制可读四档（含 placeholder）× 7 个表面 ≥4.5（`surface`/`sidebar`/`raised`/`elevated`/`card`/`hover`/`pressed`，hover 与 pressed 不作豁免）、`text-on-accent` × 实底三态、状态色 × 表面与 soft 底、tone 色 × soft 底，并断言「一语义一色值」「可读档单调」「disabled 必须弱于所有可读档」；`lib/contrast_guard.test.ts` 复用同一数学模块 `lib/color_contrast.ts`。

### 2.8b 图标色体系

`Icon` 只声明 `stroke/fill="currentColor"`，颜色完全由父级 `color` 继承——所以「图标是什么颜色」必须由它所在的表面决定，不能靠凑巧继承到某个文字色。外部通用体系同样是这个分工：Material 3 有 `on-surface` / `on-primary` 对，Ant Design 把图标色拆成 `colorIcon` 与 `colorTextLightSolid`，WCAG 2.2 AA 1.4.11 还要求非文本对比度 ≥3:1。

| 令牌 | 浅色 | 深色 | 用途 |
|---|---|---|---|
| `icon-default` | `#48525f` | `#c9cdd4` | 白底上的一等图标（工具行、顶栏、列表操作） |
| `icon-muted` | `#545f6e` | `#a7aeb9` | 白底上的次要/装饰图标（搜索、关闭、更多、移除） |
| `icon-on-accent` | `#ffffff` | `#ffffff` | **只**用于实底（accent/danger/success/warning solid、`surface-inverse`）上的图标 |
| `icon-disabled` | `#a9b1bd` | `#6b7280` | 禁用态图标（与 `text-disabled` 同值，不承载需要识读的信息） |

口径：

1. 图标按钮（`.attachTrigger`、`.collapseBtn`、`.menuBtn`、`.close`、`.moreBtn`、`.attRemove`、`.kbBack`、`.searchIcon`）读 `icon-*`，不再借 `text-*`——文字层级调整不会再把图标一起带偏。
2. 实底容器必须同时声明 `color: var(--as-color-icon-on-accent)`（或等值 `text-on-accent`），勾选框选中态（`.checkboxChecked`、`.kbCheckboxChecked`）也在其中；否则勾/箭头是深色压在深底上，等于看不见。
3. 白底/近白底上**禁止**出现 `icon-on-accent`：白图标 + 白底 = 1:1，直接违反 1.4.11。
4. `color: inherit` 只允许用在「宿主已经与实底配对」的内联小按钮（如消息气泡里的 `.inlineClose`，气泡本身是 on-accent 色）。
5. 守卫：`lib/icon_color_guard.test.ts` 5 例——图标色两主题各声明一次且 `icon-on-accent` 必须是 `#ffffff`、实底规则必须自带 `color`、白图标只能出现在实底规则里、图标控件注册表必须读 `icon-*`、禁止 `color: #fff/white` 字面。

### 2.9 中性灰职责（表面分层）

灰阶只承担「状态、层级、分割」，不承担「分区底色」。判据取自外部通用体系：Ant Design / Arco 的 `colorBgContainer` 是白（暗色为抬升面），`colorFill*` 灰阶只用于 hover / active / disabled / 分割；Material 3 的 `surface` 与 `surfaceContainer` 只差一级明度，交互反馈才用 state layer；WCAG 2.2 AA 1.4.3 要求正文对比度按真实表面计算，大面积浅灰底会把 12px 辅助文字压到临界。

| 表面令牌 | 浅色 | 深色 | 允许用途 |
|---|---|---|---|
| `surface` | `#ffffff` | `#141518` | 页面壳 / 侧栏 / 卡片主底（页面级底色只用这一档） |
| `surface-card` | `#ffffff` | `#1e2025` | 卡片、输入区、白底描边控件 |
| `surface-raised` | `#f7f8fa` | `#1e2025` | 近白次级面：表头、看板列、代码块、引用块、骨架块、进度轨道、徽标；**不得做页面壳或卡片主底** |
| `surface-sidebar` | `#ffffff`（= `surface`） | `#141518`（= `surface`） | 侧栏与折叠导轨：与主内容同表面，靠 1px `border-divider` 分隔 |
| `surface-hover` | `#f2f3f5` | `#24262c` | **仅** `:hover` 状态 |
| `surface-pressed` | `#e5e6eb` | `#2b2e35` | **仅** `:active` / `[aria-pressed]` 等按下态 |

口径：

1. 没有状态伪类（`:hover`/`:active`/`:focus`/`:disabled`/`:checked`/`[aria-*]`/`::`）的规则，**不得**把 `surface-hover` / `surface-pressed` 当 `background`。这条取代此前 69 处把悬停/按下灰当实体填充的写法。
2. 页面级底色只有一档：`html`、`body`、壳层 `.shell` 以及任何整屏容器一律用 `surface`（浅色白、深色 `#141518`），层级交给 1px `border` 与阴影；`surface-raised` 只用于表头、代码块、引用块、骨架、徽标这类近白次级面。「页面壳是近白灰、卡片是白」会让主区与卡片同时失去层次。
3. 可交互的圆形/胶囊控件（`+` 附件、模型/助手选择器、发送按钮）用白底 + `border` + 灰字，不用实心灰块；禁用态同样保持白底描边、只弱化文字色（`text-muted`），因为「禁用」不等于「灰块」。
4. 「已完成/已读」这类语义优先用划线、弱化字色、图标表达，不加整块灰底；若需要极浅提示，只能 `color-mix(surface-raised 60%, transparent)` 量级。
5. 侧栏（含折叠后的 64px 导轨、设置页主题预览）与主内容同表面（浅色 `#ffffff`、深色 `#141518`），层级由 `border-right` 分隔线承担，不做「侧栏一块灰」；侧栏内的搜索框改 1px `border` 描边成型，不靠灰填充。
6. 灰仍保留在：文字层级（`text-*`）、描边（`border*`）、禁用文字（`text-disabled`）、悬停与按下反馈、骨架（`skeleton`）、遮罩。
7. 守卫：`lib/neutral_surface_guard.test.ts` 扫描全部 CSS，断言「无状态选择器的规则不出现 `surface-hover`/`surface-pressed` 背景」「`html`/`body`/`.shell` 必须用 `surface`，且不得出现 raised/hover/pressed」「任何整屏容器（`height`/`min-height` 取 `100dvh` 一类）不得用灰面作背景，遮罩与蒙层豁免」「hover/pressed/raised 三档令牌仍在」「`.sendBtn:disabled`、`.attachTrigger`、`.pickerTrigger` 为白底 + 描边」。

### 2.10 图标按钮交互态契约（六态）

图标按钮不是「自己写一套悬停」，而是一份六态契约。判据来自外部体系：Ant 的 `colorBgContainer` 与 `colorFill*` 分工、Material 3 的 state layer、WCAG 2.2 AA 1.4.11（图标与所在表面成对）。

| 态 | 触发 | 背景 | 图标 |
|---|---|---|---|
| 静 | 默认 | `transparent`（outlined 变体为 `surface-card` + 1px `border`） | `icon-muted` |
| 悬停 | `:hover:not(:disabled)` | `surface-hover` | `icon-default` |
| 按下 | `:active:not(:disabled)` | `surface-pressed` | `icon-default` |
| 展开 | `[aria-expanded='true']` | `surface-hover` | `icon-default` |
| 选中 | `[aria-pressed='true']` | `accent-soft` | `accent` |
| 禁用 | `:disabled` | 保持原底（不铺灰） | `icon-disabled`（**不许用 `opacity` 灰化**） |

1. 基元是 `components/ui/ui.module.css` 的 `.btnIcon`（视觉 28px，触控区 40px，粗指针 48px）与 `.btnGhost`（带文字的幽灵按钮，同一套态）。新图标按钮直接用基元，不再自建悬停。
2. 三种合法变体：`ghost`（透明底）、`outlined`（白底描边，用于输入区 `+`）、`tinted`（坐在状态色浅底上，悬停/按下用同色相 `color-mix` 加深，如同 `danger-soft` 错误横幅里的关闭钮）。除此之外不接受第四种写法。
3. 已有图标控件按此归位（11 项）：`.btnIcon`、`.close`、`.moreBtn`、`.inlineClose`、`.attRemove`、`.attachTrigger`、`.kbBack`、`.collapseBtn`、`.menuBtn`、`.iconBtn`、`.submitError button`。归位内容包括：悬停底不得借用 `surface-pressed`（原 `.iconBtn`/`.moreBtn`/`.attRemove` 三处错档）、悬停图标不得借用 `text-primary`（原 8 处）、禁用不得用 `opacity`（原 3 处）。
4. 选中态必须「底 + 图标」一起换；只换图标不换底等于状态不可辨。
5. 守卫：`lib/interaction_state_guard.test.ts`（51 例）全项目扫描「`:hover` 不得用 `surface-pressed`」「`:active` 不得用 `surface-hover`」「`[aria-pressed='true']` 必须同时给 `accent-soft` 与 `accent`」，并对 11 项注册表逐项断言静/悬停/按下/禁用四态；触控热区由 `lib/hit_target_guard.test.ts` 的注册表连带覆盖 `.btnIcon`。

## 3. 组件状态与可访问性统一要求

1. 所有可点击元素用 `<button>`（非按钮跳转用 `<a href>`），禁止 `div onclick`（原型历史代码迁移时修正）。
2. 图标按钮有 `aria-label` 与可见 tooltip；装饰性 SVG `aria-hidden="true"`。
3. 表单错误：`aria-invalid="true"` + `aria-describedby` 指向错误文本；提交失败聚焦首个错误字段。
4. 焦点可见：使用 `--as-focus-ring`（`focus-visible`），禁止全局 `outline: none` 无替代。
5. 加载状态：`aria-busy="true"`；异步按钮禁用防重复提交；失败后恢复可点。
6. 弹窗/抽屉打开时背景 `inert`，关闭恢复；Toast 容器 `role="status" aria-live="polite"`，错误 Toast `role="alert"`。
7. 工具确认卡片的倒计时使用 `role="timer"` 但不逐秒抢读屏焦点；状态变化通过 `aria-live="polite"` 播报“等待确认/已执行/已拒绝/已超时”；按钮在提交后禁用且焦点留在卡片内；风险等级必须有文字标识，不仅靠颜色。
8. 空态与错误态必须区分：空态给下一步入口；错误态给重试/修复路径。
9. 同一次失败只出现一个载体（见 2.7），主错误文案不出现请求编号/追踪 ID。
10. 颜色只走令牌，且令牌分三层（原始色阶 → 语义别名 → 组件）：
    - `docs/design_tokens.json` 的 `palette` 是唯一原始色阶（blue/green/amber/red/purple/neutral/slate × 50…1000 十二档，亮度严格单向）；`color` 是语义别名，值必须是 `@族.档` 或 `@族.档@alpha`，除中性遮罩 `overlay_scrim` 外不得出现字面色。
    - 业务页面直接用全局 `--as-*` 令牌。需要独立视觉的页面（认证页、协议页、注销冷静期页）允许定义页内变量（`--auth-*` / `--legal-*` / `--pending-*`），但值只能是 `var(--as-*)` 映射，**不再自带浅/深两套色值**；主题切换由令牌层负责，页面不得再写 `:root[data-theme='dark']` 覆盖块。
    - `color:` 只允许文字语义令牌（`text-primary/secondary/muted/placeholder/disabled/on-accent/inverse` 与 `accent`、`*-text`）；状态色分四态使用：文字用 `*-text`、实底与指示点/条用 `*-solid`、浅底用 `*-soft`、描边与焦点环用 `*-border`。把 `*-solid` 当文字色（如 `#ff4444` 白底 3.41:1）或把 `surface` 当文字色都是错的。
    - 禁止 `var(--as-color-x, #hex)` 带字面色 fallback：令牌名笔误时会静默渲染成另一个颜色。
    - 规范细节与依据见 `docs/color_system_spec.md`；回归断言见 `lib/palette_scale_guard.test.ts`（12 档齐全、亮度单向、语义层无字面、两主题同构、四态齐全、全站无字面色、`color:` 白名单，另含 4 条判别力探针）。
11. 品牌标识只有一个源：正式字标位图 + 冻结的深浅两版，图形不得重绘：
    - 正式资产是产品负责人验收过的 496×85 位图字标（图形标 + 字标一体），浅色版深海军蓝 `#1f2a44` + 品牌蓝 `#4d6bfe`，深色版 `#f4f5f8` + `#7da4ff`。只存放于 `apps/web/public/brand/`，禁止另存第二套、禁止描摹或自绘替代图形。
    - 路径、固有尺寸、sha256 指纹、字标色值、字标尺寸档只写在 `lib/brand.ts`（`BRAND_WORDMARK` / `BRAND_WORDMARK_INTRINSIC` / `BRAND_WORDMARK_COLORS` / `BRAND_MARK_SIZES`）；渲染只在 `components/ui/brand_mark.tsx` 一处，`BrandMark` 与 `BrandLockup` 同一实现。
    - 位图不参与令牌着色，因此深浅两版由 `brand_mark.module.css` 按 `:root[data-theme='dark']` 切换显隐：只切 `display`，禁止 `filter: invert(...)` / `hue-rotate` 兜底，也禁止在 TSX 里写死色值。
    - 深色版两项色值必须等于深色主题的 `--as-color-text-primary` 与 `--as-color-accent`；浅色版的深海军蓝是品牌专有色，不是 `--as-color-text-primary`（`#1f2329`），不得被令牌值顶替。守卫解析 `styles/tokens.css` 逐项比对。
    - 标签页图标由字标左侧图形标裁切生成（`brand/favicon-32.png`、`brand/favicon-32-dark.png`、`brand/apple-touch-icon.png`），不重绘；`index.html` 必须按 `prefers-color-scheme` 分流引用，缺深色版会让深色浏览器栏上的海军蓝图形不可见。
    - 字标内含产品名，因此签名位不再拼接第二段文本：一行里出现两次名称、或位图写 `Agentstudio` 而文本写 `AgentStudio`，都是必须拦下的漂移。
    - 窄位放不下整条字标时（桌面侧栏折叠成 64px 导轨），用同一字标左侧图形标裁切出的方形件 `agentstudio_glyph.png` / `agentstudio_glyph_dark.png`（64×64，`BRAND_GLYPH` / `BRAND_GLYPH_INTRINSIC`），经 `BrandMark variant="glyph"` 渲染，尺寸取 `BRAND_MARK_SIZES.rail`（24，须满足 `rail*2 < 64` 以便两侧留边）；折叠态不得把整块品牌位隐藏起来，那等于导航里没有品牌。
    - 折叠导轨头部竖排：64px 放不下「图形标 24 + 间距 + 折叠按钮 36」（含两侧 8px 内边距需 72），横排会把品牌链接压成 0 宽（点不到）并让按钮压在图形标上，故 `.sidebarCollapsed .sideHead` 改 `flex-direction: column`、`gap: space-4`，品牌链接 `flex: none`；断言见采集场景 `sidebar_collapsed_glyph` 的 `brandClickable` 与 `noOverlap`。
    - 对话空态正中的品牌位同样用这枚图形标（`BRAND_MARK_SIZES.hero` = 40），禁止再放与品牌无关的星形/几何装饰替代；空态图形标属页面内容，不占导航标识的「一处」名额。
    - 位图尺寸必须由属性 `width/height` 与固有比例共同决定，CSS 只给 `display: block`：给 `.asset` 写 `width: auto; max-width: 100%` 会在 shrink-to-fit 容器（折叠导轨、空态正方块）里把宽度算成 0，实测出现 `0x24` 的隐形品牌位。
    - 品牌名唯一写法为 `AgentStudio`（不得出现 `Agentstudio` / `FastGPT` 等），文案守卫与品牌守卫各拦一处。
    - 回归断言见 `lib/brand_mark_guard.test.ts`（12 例：两版指纹与声明一致、两版固有尺寸一致、深色版色值等于深色令牌、浅色版品牌色不得被正文色顶替、图标尺寸与三条引用齐全、`public/brand` 外无品牌位图、资源路径只在数据源、图形标指纹与 64×64 及 `rail*2<64`、渲染方无色值与滤镜、尺寸只走档位、品牌名唯一写法、空态用图形标且尺寸取 `BRAND_MARK_SIZES.hero`）。
12. 文字与背景对比度必须达 WCAG 2.1 AA：正文/小字 ≥4.5:1，大字号（≥24px 或 ≥18.66px 加粗）≥3:1；禁用态与纯装饰图标不受此约束。半透明底色（soft 面）测对比度时必须先叠到页面底色再算，不能拿 rgba 的原始 RGB 当实底。
13. 实底按钮必须用 `accent-solid` 系列做背景、`text-on-accent` 做文字；`accent` 只用于链接/强调文字。把浅色 `accent` 当按钮底色会让白字对比度掉到 2.4:1。
14. 图标按钮的触控区按视觉尺寸 + `::after` 扩边实现：桌面 ≥36，粗指针（`@media (pointer: coarse)`）≥44，视觉尺寸不变；扩边不得覆盖另一个不同操作的控件。
15. 后台任务（导出、导入、清空、解析等）失败、被取消或下载链接过期时，失败横幅内必须直接给出恢复动作，不得只留一段「请稍后重试」的死文案：可重复创建的任务给「重新导出 / 重新导入」；不可重放的一次性动作（如清空业务数据依赖单次邮箱验证码）不给重试按钮，改为把用户引回完整流程入口。恢复动作用 `styles.jobRetry / exportRetry` 同款样式（`flex: none; margin-left: auto`）贴在错误文案右侧，且失败只由这一处载体播报。
16. 任务横幅按状态分通道，同一容器不得一条通道走到底：
    - 进行中 / 成功：`role="status"` + `aria-live="polite"`（不抢读屏）。
    - 失败 / 已取消：`role="alert"` + `aria-live="assertive"`（立即播报）。
    - 文案固定前缀区分状态：「导出失败：{原因}」「导出已取消，可重新发起」「正在生成…」「已导出 N 条」；同一语义在设置页、操作记录页、用量页必须一致，不因页面不同而换一种说法或换一种角色。
    - 色调随状态：成功/进行中用 `accent-soft` 底；失败/取消用 `danger-soft` 底 + `danger-text` 字 + danger 描边（禁止让错误横幅沿用强调色，错误必须看起来像错误；颜色只是辅助，文案与角色才是主要通道）。
    - 失败块独立成块：错误块的边框与底色已足够表达容器，不得再套一层状态容器（禁止「浅蓝容器里嵌红块」的双层边框）。
    - 实现基线：`pages/audit_page.tsx`（失败块独立于状态容器）、`features/usage/usage_page.tsx`（`exportJobFailed` 决定 role）、`pages/settings_page.tsx`（`JobFeedback`）。回归断言见 `features/usage/usage_page.test.tsx`「失败横幅即唯一 alert」。
17. 字号只能取 2.8 的 7 档令牌（禁止字面 px 与 `em` 推导）；文字色只能取 2.8 的 5 档加实底反白；对比度必须在真实表面（含 `hover`/`pressed`，soft 底先合成到底色）上测量，不在令牌原始 RGB 上推理。
18. 数据表格按表格语义实现，不伪装成网格：
    - 每个 `<th>` 必须带 `scope="col"`（行表头用 `scope="row"`），禁止只靠视觉加粗表达表头。
    - 每张 `<table>` 必须有可访问名称：`aria-label`（简单表）或 `aria-labelledby` 指向同区块标题（有 `h2` 时优先后者）。
    - 表头列宽要给足，日文/长中文文件名允许换行但不许撑破表格。
    - 实现基线：`features/knowledge/knowledge_detail_page.tsx`（文件列表）、`pages/audit_page.tsx`（操作记录）。
    - 回归断言见 `lib/table_semantics_guard.test.ts`（含判别自检：裸 `<th>` 必须被标记）。
19. 横向滚动的容器必须键盘可达，且焦点必须真的看得见：
    - 容器加 `role="region"` + `aria-label="…，可横向滚动"` + `tabIndex={0}`；命名要让读屏用户知道这里能滚。
    - 焦点指示用**内嵌** `outline` + 负 `outline-offset`，颜色取 `--as-focus-color`（深色为亮蓝）。禁止只靠外扩 `box-shadow`：祖先 `overflow: hidden` 会把它裁掉，此时 `getComputedStyle` 仍返回环值，只有截图能发现"焦点不可见"。
    - 判定方式按真实 Tab 序列取证，不读属性回填：`scripts/external_standards_capture.mjs` 记录 `keyboardReach.reachedAtTabStep` 与 `focusIndicator`。
20. 动效时长必须走令牌，装饰动画必须尊重减少动效偏好：
    - `transition` / `animation` 的时长取 `--as-duration-fast|base|slow`，禁止字面 `0.15s` `220ms`；缓动取 `--as-ease-standard|decelerate`。
    - 无限循环动画分两类：装饰类（呼吸点、闪烁光标）必须在 `prefers-reduced-motion: reduce` 块内 `animation: none`；加载指示类（`spinner`）可保留，但要在守卫里登记为带理由的例外。
    - 回归断言见 `lib/motion_guard.test.ts`（字面时长 + 6 个循环动画的降级登记）。
21. 断点只取 4 档，`max-width` 一律写「档位 − 1」：
    - 宽度值只能来自 `layout.breakpoints`（480/768/1024/1280），或档位 −1（479/767/1023/1279）；`max-width` 不得等于档位本身，否则与 `min-width` 在边界像素双命中。
    - 380/420/620/640/720/760/900/980/1080 这类零散值必须归位到最近档，不得新造。
    - 回归断言见 `lib/layout_breakpoint_guard.test.ts`（档位来源、−1 规则、每档在用、唯一值数上限）。
22. 图标只取 6 档，描边单点声明：
    - `<Icon size={ICON_SIZE.md} />`，类型为 `IconSize` 联合类型，写任意数字编译即失败；同组图标（工具条、列表行、按钮内）必须同档。
    - 描边只在 `components/ui/icon.tsx` 引用 `ICON_STROKE`，不得在调用点覆盖。
    - 回归断言见 `lib/icon_size_guard.test.ts`（档位与令牌逐值一致、禁字面数字、描边单点在用）。
23. 间距与圆角只取令牌，零字面像素：
    - `padding` / `margin` / `gap` 只能用 `var(--as-space-*)`（16 档 4pt 刻度）；`border-radius` 只能取 7 档（4/8/10/12/16/20/full）或 `0` / `50%` / `inherit`；禁止把 spacing 令牌当圆角用。
    - 流体边界（`clamp()` 等视口函数）不写在组件里，登记到 `layout.fluid` 并以 `var(--as-fluid-*)` 引用；`max(var(--as-space-*), env(safe-area-inset-*))` 作为安全区兜底允许内联。
    - 回归断言见 `lib/spacing_mode_guard.test.ts`（外部刻度硬编码比对、字面 px 零容忍、流体边界令牌化、radius 档位与用途、令牌已定义、每档在用）。
24. 定位与位移只取刻度，热区外扩单点声明：
    - `top/right/bottom/left/inset*` 不写字面像素；负偏移写 `calc(-1 * var(--as-*))`，1px 压盖用 `--as-space-hairline`（写 `--as-space-1` 会让整条声明失效）。
    - `transform` 位移取间距刻度；`scale`/`rotate` 不在此列。
    - 触控目标不足时用伪元素 `inset: calc(-1 * var(--as-tap-expand-sm|md))` 外扩，禁止在组件里各写一个负数。
    - 回归断言见 `lib/positioning_guard.test.ts`（偏移/位移禁字面 px、负偏移走刻度、引用必须已定义、热区档位在用）与 `lib/hit_target_guard.test.ts`（令牌感知的 ≥36/≥44 判定）。
25. 首屏加载态用骨架屏占位，不用「spinner + 一行文字」：
    - 首屏（列表、表格、详情、卡片网格、消息列表）一律用 `components/ui/skeleton.tsx` 的 `SkeletonList`（`variant` 取 `row|table|grid|detail`）；骨架几何要与真实内容同尺，避免数据到达时整页跳动。
    - 容器 `role="status" aria-busy="true" aria-live="polite"`，可读文案放 `.sr-only`（不得把「正在加载…」当可见正文重复播报）；每块带 `data-skeleton` 供取证计数。
    - 骨架着色只走 `--as-color-surface-*` 令牌；脉冲动画只在 `@media (prefers-reduced-motion: no-preference)` 内启用（`tokens.css` 在 reduce 下把 duration 归零，若不禁用会变成高频闪烁）。
    - 分页/加载更多仍用按钮文字，不与首屏占位混用同一套文案。
    - 回归断言见 `lib/skeleton_guard.test.ts`（首屏不得再用 JSX 正文文本占位、`SkeletonList` 必须带 label、动画可被 reduce 关闭、骨架无字面色）。
26. 长列表用 CSS 级虚拟化，不引入 JS 窗口化：
    - 累积型列表（可「加载更多」、DOM 会无限增长）在容器或列表元素上打 `data-long-list="row|table|grid"`，由 `styles/base.css` 统一给子项 `content-visibility: auto` + `contain-intrinsic-size: auto <行高>`（row 56 / table 44 / grid 96）。
    - 不得给靠 `scrollHeight` 自动滚底的容器打标（对话消息列表刻意不加），否则会破坏「滚到底」。
    - 判据与改判阈值见 `docs/long_list_spec.md`；实测断言见 `scripts/state_expression_capture.mjs` 的 `long_list_conversations`（`childContentVisibility === 'auto'` 且 `containIntrinsicSize` 含行高）。
27. 数据格式只有一个源（`lib/format.ts`）：
    - 字节、相对时间、精确时间、金额、时长、数字一律调 `formatBytes` / `formatRelativeTime` / `formatExactDateTime` / `formatCurrency` / `formatDuration` / `formatNumber`，禁止在页面内再写私有实现，禁止裸调 `toLocaleString('zh-CN')`。
    - 空值与非法值统一显示 `—`（不得显示 `0`、空串或 `NaN`）；`formatBytes(0)` 必须是 `0 B`，不得进位成 `1 B`。
    - 相对时间 >7 天回落 `M月D日`，跨年带年份；展示处套 `<time dateTime title={formatExactDateTime(...)}>`，让悬停能看到精确值。
    - 回归断言见 `lib/format.test.ts`（14 例，含「formatBytes/relativeTime/formatCost 只有 lib/format 一处」与「组件不得裸调 toLocaleString」两条结构守卫）。
28. 前置条件不满足时必须给出可见、可读的原因，不能只写 `title`：
    - 原生 `disabled` 不可聚焦，`title` 在触屏与键鼠键盘导航下都读不到，屏读也不播报，因此「因缺前置条件而禁用」的控件必须补 `aria-describedby` 指向一段可见原因（`components/ui/disabled_reason.tsx` 的 `<DisabledReason id={disabledReasonId(scope,key)}>`，样式取 `--as-font-size-sm` + `--as-color-text-muted`）。
    - 本产品无 RBAC（单用户版，资源按 `user_id` + RLS 隔离），权限相关表达只有两类：账号状态门禁（`status`）与资源前置条件（无模型、密钥不可用、供应商停用）。不得虚构角色/权限矩阵文案。
    - 同一原因在触发点与结果页说法一致（如「供应商密钥已停用，请先启用」），并给出修复入口。
    - 实测断言见 `scripts/state_expression_capture.mjs` 的 `models_disabled_reason`（`aria-describedby` 可解析、原因可见、颜色取令牌）与 `chat_send_blocked_reason`（发送按钮 disabled 且关联原因）。
29. 文案与格式走 i18n 基础层，不散写 locale：
    - locale 只写在 `src/i18n/index.ts`（`DEFAULT_LOCALE` / `formatLocale()`）；任何文件不得再出现字面 `'zh-CN'`。
    - 枚举词表（待办状态/优先级/重复规则、运行状态、通用词）只能来自 `t()` 的字典，同一语义不得在两处各建一份（如 `TODO_STATUS_LABEL` 与 `PROJECT_TODO_STATUS` 必须同源）。
    - 缺 key 时 `t()` 回退为 key 本身（可被测试发现），不静默返回空串。
    - 全站业务长文案未抽取为字典，边界与迁移策略见 `docs/i18n_spec.md`；回归断言见 `src/i18n/i18n_guard.test.ts`（5 例）。

## 4. 组件验收清单（每个组件 PR 自查）

- [ ] 仅使用令牌（无裸颜色/圆角/断点）
- [ ] 亮/暗主题正常
- [ ] 键盘可操作、焦点可见、语义角色正确
- [ ] 加载/空/错误/禁用状态齐全
- [ ] 移动端 390px 无溢出、触控目标 ≥44px
- [ ] 文案符合 D05（无演示/占位）
- [ ] 截图回归或视觉快照加入测试（核心组件）
- [ ] 失败只走单一载体，且给出可用的重试/修复入口（见 2.7）
- [ ] 页内自定义颜色变量浅/深成对定义、键集同构、规则体无字面色（见第 3 节第 10 条）
- [ ] 品牌只用 `BrandMark`/`BrandLockup`，无位图、无 invert、无假渐变、品牌名写法统一（见第 3 节第 11 条）
- [ ] 后台任务失败/取消/下载过期时横幅内有恢复动作（见第 3 节第 15 条）
- [ ] 任务横幅进行中/成功用 `status`+`polite`，失败/取消用 `alert`+`assertive`，三页文案前缀一致（见第 3 节第 16 条）
- [ ] 新增失败态恢复入口有页面级 jsdom 测试，且去掉按钮能让测试变红（见第 3 节第 15 条）
- [ ] 无字面 `font-size` 与 `em` 字号，字号取 7 档令牌；文字色取 5 档令牌，`::placeholder` 用 `text-placeholder`（见 2.8）
- [ ] 新增文字/底色组合有 `token_contrast_guard` 覆盖，且关系/禁用档断言在位（见 2.8）
- [ ] 视觉基线在 `docs/visual_baselines/manifest.json` 里登记且 sha256 与磁盘一致；新增/重截图后跑 `generate_visual_manifest.mjs`，不得用未签署或已作废的截图当 golden
- [ ] 数据表格每个 `<th>` 带 `scope`、每张表有 `aria-label`/`aria-labelledby`（见第 3 节第 18 条）
- [ ] 横向滚动容器有 `role="region"`+`aria-label`+`tabIndex={0}`，且按真实 Tab 聚焦后截图能看到焦点环（见第 3 节第 19 条）
- [ ] 动效时长取令牌，装饰类循环动画在 `prefers-reduced-motion` 下停止，或已在 `motion_guard` 登记为例外（见第 3 节第 20 条）
- [ ] 业务页面走 `lazyRoute`，未把大依赖塞进入口 chunk；改动后跑 `pnpm run bundle:check`（见 `docs/performance_budget.md`）
- [ ] 断点只出现 479/767/1023/1279（max）与 768/1280（min），无零散值（见第 3 节第 21 条）
- [ ] 图标 `size` 用 `ICON_SIZE.*` 档位，无字面数字、无调用点覆盖描边（见第 3 节第 22 条）
- [ ] `padding/margin/gap` 与 `border-radius` 无字面 px，流体边界走 `--as-fluid-*`（见第 3 节第 23 条）
- [ ] 定位与 `transform` 位移无字面 px，热区外扩走 `--as-tap-expand-*`（见第 3 节第 24 条）
- [ ] 首屏用骨架屏而非「spinner + 文字」，容器 `role=status aria-busy`，动画可被 reduce 关闭（见第 3 节第 25 条）
- [ ] 累积型长列表打了 `data-long-list`，且未给自动滚底容器打标（见第 3 节第 26 条）
- [ ] 字节/时间/金额/数字走 `lib/format.ts`，无私有实现、无裸 `toLocaleString`（见第 3 节第 27 条）
- [ ] 因前置条件禁用的控件有 `aria-describedby` + 可见原因，且给出修复入口（见第 3 节第 28 条）
- [ ] locale 与枚举词表只在 `src/i18n` 与 `lib/format.ts`，无字面 `'zh-CN'`、无重复词表（见第 3 节第 29 条）
