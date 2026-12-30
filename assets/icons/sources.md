# 原型图标外链资产

本目录存放 `docs/prototype/prototype_baseline.html` 的图标源资产，全部为官方或官方品牌来源，未自绘。

> 交付说明：主原型是单个 HTML 文件，经 CDN/文件方式单独打开时无法解析同级 `assets/` 相对路径（曾导致 `icons.css` 403、折叠按钮图标不可见）。因此 `prototype_baseline.html` 内嵌了本目录资源的 data URI 副本用于独立预览；修改本目录图标后需同步重新内嵌到原型。

## 目录

- `lucide/`：Lucide 官方 SVG，通过 `icons.css` 的 CSS mask 引用，颜色跟随 `currentColor`。
- `bootstrap/`：Bootstrap Icons 官方 SVG（`chat`、`chat-dots`，椭圆对话气泡（无点 / 三个点）），通过 `icons.css` 的 CSS mask 引用。
- `filetypes/`：Microsoft Fluent 官方文件类型图标，按扩展名映射到 Windows 文件类型语义。
- `providers/`：模型/服务商官方品牌图标，`custom.svg` 为按确认方案用 Lucide `hexagon` 加文字 `Y` 组成。
- `icons.css`：`.ui-ico` 与 `.ico-*` 样式映射。
- `sources.md`：来源与许可记录。

## 来源

| 资源 | 来源 | 版本/日期 |
| --- | --- | --- |
| Lucide 界面图标 | npm `lucide-static` 官方包（ISC） | v1.96.0，2026-12-30 |
| 对话气泡（三点）图标 | npm `bootstrap-icons` 官方包 `chat.svg`、`chat-dots.svg`（MIT） | v1.11.3，2026-12-30 |
| Fluent 文件类型图标 | Microsoft 官方 Fluent 文件类型 CDN `https://static2.sharepointonline.com/files/fabric/assets/item-types/32/<type>.svg` | 2026-12-30 |
| OpenAI | Simple Icons `simple-icons@13.21.0` `openai.svg` | 2026-12-30 |
| Anthropic / Google Gemini / OpenRouter / Ollama | Simple Icons `simple-icons@16.0.0` 官方品牌 SVG | 2026-12-30 |
| DeepSeek / 通义千问 | 原型既有官方品牌矢量路径，本次迁移为外链 SVG | 2026-12-30 |
| 硅基流动 | 官网 favicon `https://www.siliconflow.cn/favicon.ico` | 2026-12-30 |
| 智谱 AI | 官网 favicon `https://www.zhipuai.cn/favicon.png` | 2026-12-30 |
| Moonshot / Kimi | 官网 PWA 图标 `https://www.kimi.com/pwa-192.png` | 2026-12-30 |
| 火山方舟（豆包） | 火山引擎官方 favicon `https://portal.volccdn.com/obj/volcfe/misc/favicon.png` | 2026-12-30 |
| 阿里云百炼 | 阿里云官方 favicon 资源 `https://img.alicdn.com/imgextra/i1/O1CN01Es0c28049TL083Vo_!!6000000002263-2-tps-64-64.png` | 2026-12-30 |
| Azure OpenAI | Microsoft Azure 官方 logo 接口 `https://azure.microsoft.com/svghandler/azure-logo/` | 2026-12-30 |
| 自定义服务商 | Lucide 官方 `hexagon` v1.96.0 + 文字 `Y`（用户确认方案） | 2026-12-30 |

站点品牌 Logo 未纳入本次图标体系，原型中 `AVATAR_LOGO` 保持不变。
