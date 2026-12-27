# 05 · 对话模块配置真实性核验

**结论**：0 处配置不成立；1 处白名单差集（W1，P2，可选但必拒）；1 处外部能力空挂（视觉相关，归 01 的 K3 / 03 的 `supports_vision`）。对话主链路的每个可配项都有真实读取点，是本项目最稳的一段。

**入口**：`/`（首页输入区）、`/chat/:id`（会话）、项目内对话、智能体试运行
**代码**：`apps/web/src/features/chat/*`、`apps/api/src/chat/*`、`apps/api/src/files/*`

**复现命令**：
```bash
sed -n 14,16p apps/web/src/features/chat/chat_composer.tsx
sed -n 10,30p apps/api/src/files/files_validation.ts
grep -n "write('done'" -A 12 apps/api/src/chat/chat.service.ts
```

---

## 一、逐字段核验（10 项真实）

| 字段 | 界面 | ① 请求体 | ② schema | ③ 业务读取 | 判定 |
|---|---|---|---|---|---|
| `content` | 输入框（≤20000） | 有 | `apps/api/src/chat/chat_validation.ts:17-21`（非空 + 上限） | 直接进 prompt，空串被拒 | 真实 |
| `conversation_id` | 隐式 | 有 | 同上 `:15` | 存在则续写；加锁防并发（`status='replying'` → 409，`apps/api/src/chat/chat.service.ts:1146-1150`） | 真实 |
| `model_id` | 输入区模型胶囊（per-request） | 有 | `apps/api/src/chat/chat_validation.ts:20` | `resolveChatModel` 严格校验归属与可用性，失败回落默认并带 `action.route`（`apps/api/src/models/provider_models.service.ts:532-575`） | 真实 |
| `kb_ids`（≤10） | 输入区知识库选择 | 有 | `.max(10)`（`apps/api/src/chat/chat_validation.ts:19`） | 检索注入 + 引用面板；`mergeKbIds` 二次去重截断（`apps/api/src/chat/project_context.ts:10-22`） | 真实 |
| `agent_id` | 试运行 / 会话绑定 | 有 | `apps/api/src/chat/chat_validation.ts:18` | 决定系统提示词、技能、工具、知识库装配（`apps/api/src/chat/chat.service.ts:1670-1760`） | 真实 |
| `project_id` | 项目内对话 | 有 | 同上 `:16` | 项目块 = 指令（≤1000 字符）+ 记忆（随机边界包裹）+ 可读资料摘要（`apps/api/src/chat/project_context.ts:34-70`）；装配点 `apps/api/src/chat/chat.service.ts:1201/1484` | 真实 |
| `attachment_file_ids`（≤5） | 输入区附件 | 有 | `.max(5)`（`apps/api/src/chat/chat_validation.ts:25`） | 逐文件抽取正文（≤6000 字符，`apps/api/src/files/files_validation.ts:6/139`）拼进用户消息；类型/大小在上传阶段即拒（`apps/api/src/files/files_validation.ts:92-130`） | 真实 |
| 停止生成 | 停止按钮 | `POST /conversations/:id/stop` + `message_id` | `stopConversationSchema`（`apps/api/src/chat/chat.controller.ts:235-246`） | 落库 `stopped` 并中断流 | 真实 |
| 失败重试 | 助手消息失败态 | `POST /conversations/:id/messages/:message_id/retry` | 同路由（`apps/api/src/chat/chat.controller.ts:249-251`） | 仅允许失败消息重试，重建 prompt 与预算预留 | 真实 |
| 引用溯源 | 消息内引用条 | — | — | 引用读取路由 `apps/api/src/chat/chat.controller.ts:216`；落库 `message_citations` | 真实 |

另有 1 处白名单差集与 1 处外部空挂，见下：

| 项 | 现象 | 判定 |
|---|---|---|
| 附件 `accept` 声明 | `ACCEPT` 末尾带 `text/*`（`apps/web/src/features/chat/chat_composer.tsx:14-15`），后端是 20 项固定扩展名 | **白名单差集 W1（④弱）** |
| 图片输入 | 无入口；`supports_vision` 仅在知识库侧被用于下拉过滤，对话不接受图片 | 外部能力空挂（归 01/03） |

---

## 二、白名单差集 W1：附件 `accept` 大于可提交集合（P2 · 类型④）

- **现象**：选择器能选到 `.sh`、`.sql`、`.toml`、`.ini`、`.conf`、`.bat` 等（它们都属 `text/*`），选完在附件卡上能预览，上传时才收到"不支持的文件类型"。
- **证据链**：`apps/web/src/features/chat/chat_composer.tsx:14-15` 的 `ACCEPT` 末尾 `text/*`；后端 `apps/api/src/files/files_validation.ts:10-29` 是 20 项固定集合（txt/md/markdown/json/csv/tsv/log/js/jsx/ts/tsx/py/java/go/html/htm/css/xml/yaml/yml）；前端选择前校验用同一 20 项集合（`apps/web/src/features/chat/attachments.ts:8-28`，校验点 `:49-52`）。后端 `isAllowedAttachmentMime` 虽放行 `text/*`，但扩展名检查先于 MIME 生效（`apps/api/src/files/files_validation.ts:99-112`），所以拒绝是确定的。
- **三问判定**：请求体 ✓ / schema ✓ / 落库 ✓ —— 断在"前端声明范围 > 后端白名单"，即类型④。逐文件上传，单文件被拒，不会整批失败。
- **影响面**：浪费一次拖拽 + 一次失败提示；用户会怀疑"这个平台连 txt 之外都不收"。
- **处置（批次 C，契约守卫）**：删掉 `text/*`，`accept` 由共享扩展名常量生成（常量上移到 `@agentstudio/contracts`）；前端选择时对未知扩展名立即拒绝，复用现有 toast 通道，不新增 UI。
- **验收**：选择器不再列出后端不收的扩展名；拖拽 `.sh` 立即提示"不支持的文件类型"，不发起上传；单测断言 `accept.split(',') 集合 === 后端扩展名集合`。
- **守卫**：`ATTACHMENT_ACCEPT_SINGLE_SOURCE` 用例（前后端集合相等），任一侧扩张即红。

---

## 三、已确认真实的关键点（回归基线）

1. **幂等**：`idempotencyKey` + 请求体哈希（含 project/agent/model/attachments/kb），重放返回既有结果而不是二次扣费（`apps/api/src/chat/chat.service.ts:1088-1101`）。
2. **预算预留**：出站前 `reserveBudget`，失败回滚；预算读取在 `apps/api/src/usage/budget.ts:103-112`（与嵌入/重排同源同一列，见 07）。
3. **敏感词过滤**：输入侧先过滤（`apps/api/src/chat/chat.service.ts:663-669` 读设置），命中写审计但原文不入库。
4. **流式失败可恢复**：状态机 `pending→replying→complete/stopped/failed`，断连后消息保持可重试，不产生半截消息。
5. **上下文装配顺序**：全局指令 → 智能体提示 → 技能块 → 项目块 → 检索块 → 历史 → 当前输入（`apps/api/src/chat/chat.service.ts:1722-1735`），超预算从最旧历史开始丢。
6. **无"假完成"**：SSE `done` 事件携带 `outcome`（completed/failed/stopped，`apps/api/src/chat/chat.service.ts:2773-2786`），前端按事件判完成，不看 HTTP 200。
7. **项目块防注入**：项目记忆与资料摘录用每次请求随机 `untrusted_<nonce>` 边界包裹，并转义伪造闭合标签（`apps/api/src/chat/project_context.ts:25-32/45-70`）——07 的长期记忆接线必须复用这套机制。

## 四、守卫建议

1. **白名单单源**：`CHAT_ATTACHMENT_EXTENSIONS` 上移契约包，`accept` 与前端校验都由它生成；断言"三段（accept/前端校验/后端校验）集合相等"。
2. **请求体键集合对齐**：`chat_validation.ts` 是 `.strict()`，新增前端字段立即 400——保留这条作为"控件有、提交体无"的反向保护。
3. **装配 golden**：固定输入 → 固定消息数组（含项目块边界 nonce 形状），任何装配顺序或注入方式变化都会被捕获。

## 五、闭环自检

- 计数：字段行 10 行全真实；另有 1 处白名单差集（W1）、1 处外部空挂（不计入本模块不成立数）。
- 结构：W1 含 现象 / 证据链 / 三问 / 影响 / 处置 / 验收 / 守卫。
- 归属：W1 → 批次 C（契约守卫）。
- 交叉引用：视觉空挂 ↔ 01 的 K3、03 的 `supports_vision`；预算读取点 ↔ 07；记忆注入机制 ↔ 07 的 K1 建议。
