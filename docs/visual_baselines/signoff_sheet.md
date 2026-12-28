# 视觉基线确认清单

> 用途：基线的两重确认——人类确认「这张图仍代表当前实现」，机器确认「这张图本身站得住」。
> 发现某条已过期时，指出文件名，按 `docs/ui_system_spec.md` 的口径重采并作废旧条目。
> 本文件由 `scripts/generate_signoff_sheet.mjs` 从 `manifest.json` 生成，手改会在 `--check` 里判红。

共 105 条、12 组。**签署：产品负责人（92/105 条 `signature_kind: human`，状态 signed 92 条）；清单生成于 2026-12-28T20:04:56.223Z**（机器复核报告见 `machine_check_report.json`）。

| 组 | 条数 | 覆盖内容 |
|---|---|---|
| `feedback_ui` | 14 | 错误 / 成功 / 加载 / 空态的反馈形态 |
| `typography` | 16 | 字号标尺与文字层级在各页面的实际呈现 |
| `external_standards` | 11 | 按外部体系判据对齐后的表单、表格、对话框形态 |
| `token_scale` | 8 | 色阶、文字色与状态色在真实页面上的对比度 |
| `layout_breakpoints` | 6 | 五档断点下的栅格与溢出 |
| `floating_overlay` | 6 | 浮层翻转、贴合与滚动容器内的定位 |
| `state_expression` | 9 | 禁用原因、骨架、空态与品牌位的状态表达 |
| `composer_attachments` | 11 | 输入区附件回显、模型与知识库选择的浮层几何 |
| `icon_states` | 5 | 图标静 / 悬停 / 按下三态与配对色 |
| `nav_toggle` | 4 | 侧栏折叠入口与抽屉的桌面 / 窄屏形态 |
| `copy_noise` | 5 | 常驻说明文案清理后的页面留白 |
| `components` | 10 | 组件层 Showcase：按钮 / 图标按钮 / 输入框 / 列表项 / 卡片 / 弹窗外壳 / 表格行的组合态与暗色 |

## feedback_ui（14 条）

| 文件 | 视口 | 主题 | 采集日 | 备注 |
|---|---|---|---|---|
| `audit_export_failed_desktop_light.png` | 1440x900@2x | light | 2026-12-27 |  |
| `legal_desktop_dark.png` | 1440x900@2x | dark | 2026-12-27 |  |
| `login_desktop_dark.png` | 1440x900@2x | dark | 2026-12-27 |  |
| `logout_toast_desktop_light.png` | 1440x900@2x | light | 2026-12-27 |  |
| `settings_export_failed_desktop_light.png` | 1440x900@2x | light | 2026-12-27 |  |
| `settings_export_retry_desktop_light.png` | 1440x900@2x | light | 2026-12-27 |  |
| `settings_theme_from_account_desktop_dark.png` | 1440x900@2x | dark | 2026-12-27 |  |
| `toast_error_desktop_light.png` | 1440x900@2x | light | 2026-12-27 |  |
| `toast_esc_desktop_light.png` | 1440x900@2x | light | 2026-12-27 |  |
| `toast_mobile_light.png` | 390x844@2x | light | 2026-12-27 |  |
| `toast_stack_desktop_light.png` | 1440x900@2x | light | 2026-12-27 |  |
| `toast_success_desktop_dark.png` | 1440x900@2x | dark | 2026-12-27 |  |
| `toast_success_desktop_light.png` | 1440x900@2x | light | 2026-12-27 |  |
| `usage_export_failed_desktop_dark.png` | 1440x900@2x | dark | 2026-12-27 |  |

## typography（16 条）

| 文件 | 视口 | 主题 | 采集日 | 备注 |
|---|---|---|---|---|
| `chat_desktop_dark.png` | 1440x900@2x | dark | 2026-12-27 |  |
| `chat_desktop_light.png` | 1440x900@2x | light | 2026-12-27 |  |
| `chat_mobile_light.png` | 390x844@2x | light | 2026-12-27 |  |
| `chat_thread_desktop_light.png` | 1440x900@2x | light | 2026-12-27 |  |
| `legal_desktop_light.png` | 1440x900@2x | light | 2026-12-27 |  |
| `login_desktop_light.png` | 1440x900@2x | light | 2026-12-27 |  |
| `login_mobile_light.png` | 390x844@2x | light | 2026-12-27 |  |
| `pending_desktop_dark.png` | 1440x900@2x | dark | 2026-12-27 |  |
| `pending_desktop_light.png` | 1440x900@2x | light | 2026-12-27 |  |
| `pending_mobile_light.png` | 390x844@2x | light | 2026-12-27 |  |
| `settings_desktop_light.png` | 1440x900@2x | light | 2026-12-27 |  |
| `type_spec_desktop_dark.png` | 1440x900@2x | dark | 2026-12-27 | 裁剪样张 2880x1568 |
| `type_spec_desktop_light.png` | 1440x900@2x | light | 2026-12-27 | 裁剪样张 2880x1568 |
| `usage_desktop_light.png` | 1440x900@2x | light | 2026-12-27 |  |
| `workspace_desktop_dark.png` | 1440x900@2x | dark | 2026-12-27 |  |
| `workspace_desktop_light.png` | 1440x900@2x | light | 2026-12-27 |  |

## external_standards（11 条）

| 文件 | 视口 | 主题 | 采集日 | 备注 |
|---|---|---|---|---|
| `audit_table_desktop_dark.png` | 1440x900@2x | dark | 2026-12-27 |  |
| `audit_table_desktop_dark_keyboard_focus.png` | 1440x900@2x | dark | 2026-12-27 |  |
| `audit_table_desktop_light.png` | 1440x900@2x | light | 2026-12-27 |  |
| `audit_table_desktop_light_keyboard_focus.png` | 1440x900@2x | light | 2026-12-27 |  |
| `kb_table_desktop_dark.png` | 1440x900@2x | dark | 2026-12-27 |  |
| `kb_table_desktop_dark_keyboard_focus.png` | 1440x900@2x | dark | 2026-12-27 |  |
| `kb_table_desktop_light.png` | 1440x900@2x | light | 2026-12-27 |  |
| `kb_table_desktop_light_keyboard_focus.png` | 1440x900@2x | light | 2026-12-27 |  |
| `kb_table_mobile_light.png` | 390x844@2x | light | 2026-12-27 |  |
| `kb_table_mobile_light_keyboard_focus.png` | 390x844@2x | light | 2026-12-27 |  |
| `models_table_desktop_light.png` | 1440x900@2x | light | 2026-12-27 |  |

## token_scale（8 条）

| 文件 | 视口 | 主题 | 采集日 | 备注 |
|---|---|---|---|---|
| `login_error_desktop_dark.png` | 1440x900@2x | dark | 2026-12-27 |  |
| `login_error_desktop_light.png` | 1440x900@2x | light | 2026-12-27 |  |
| `login_mobile_dark.png` | 360x800@2x | dark | 2026-12-27 |  |
| `models_desktop_dark.png` | 1440x900@2x | dark | 2026-12-27 |  |
| `models_desktop_light.png` | 1440x900@2x | light | 2026-12-27 |  |
| `pending_deletion_desktop_dark.png` | 1440x900@2x | dark | 2026-12-27 |  |
| `pending_deletion_desktop_light.png` | 1440x900@2x | light | 2026-12-27 |  |
| `register_desktop_dark.png` | 1440x900@2x | dark | 2026-12-27 |  |

## layout_breakpoints（6 条）

| 文件 | 视口 | 主题 | 采集日 | 备注 |
|---|---|---|---|---|
| `agents_1024.png` | 1024x768@2x | light | 2026-12-27 |  |
| `agents_768.png` | 768x1024@2x | light | 2026-12-27 |  |
| `login_375.png` | 375x812@2x | light | 2026-12-27 |  |
| `models_1024.png` | 1024x768@2x | light | 2026-12-27 |  |
| `models_768.png` | 768x1024@2x | light | 2026-12-27 |  |
| `workspace_1280.png` | 1280x800@2x | light | 2026-12-27 |  |

## floating_overlay（6 条）

| 文件 | 视口 | 主题 | 采集日 | 备注 |
|---|---|---|---|---|
| `sidebar_last_item_menu.png` | 1280x800@2x | light | 2026-12-27 |  |
| `sidebar_last_item_menu_flip.png` | 1280x560@2x | light | 2026-12-27 |  |
| `sidebar_user_menu.png` | 1280x800@2x | light | 2026-12-27 |  |
| `sidebar_user_menu_flip.png` | 1280x560@2x | dark | 2026-12-27 |  |
| `workspace_artifact_more_menu.png` | 1280x800@2x | light | 2026-12-27 |  |
| `workspace_move_menu.png` | 1280x800@2x | light | 2026-12-27 |  |

## state_expression（9 条）

| 文件 | 视口 | 主题 | 采集日 | 备注 |
|---|---|---|---|---|
| `audit_skeleton.png` | 1280x800@2x | dark | 2026-12-28 |  |
| `chat_send_blocked_reason.png` | 1280x800@2x | light | 2026-12-28 |  |
| `knowledge_skeleton.png` | 1280x800@2x | light | 2026-12-28 |  |
| `legal_brand_light.png` | 1280x800@2x | light | 2026-12-28 |  |
| `login_brand_dark.png` | 390x844@2x | dark | 2026-12-28 |  |
| `login_brand_light.png` | 1280x800@2x | light | 2026-12-28 |  |
| `long_list_conversations.png` | 1280x800@2x | light | 2026-12-28 |  |
| `models_disabled_reason.png` | 1280x900@2x | light | 2026-12-28 |  |
| `sidebar_collapsed_toggle.png` | 1280x800@2x | light | 2026-12-28 |  |

## composer_attachments（11 条）

| 文件 | 视口 | 主题 | 采集日 | 备注 |
|---|---|---|---|---|
| `composer_attach_menu_light.png` | 1440x900@2x | light | 2026-12-27 |  |
| `composer_attachments_light.png` | 1440x960@2x | light | 2026-12-27 |  |
| `composer_default_light.png` | 1440x900@2x | light | 2026-12-27 |  |
| `composer_kb_empty_light.png` | 1440x900@2x | light | 2026-12-27 |  |
| `composer_kb_picker_dark.png` | 1440x960@2x | dark | 2026-12-27 |  |
| `composer_kb_picker_light.png` | 1440x960@2x | light | 2026-12-27 |  |
| `composer_mobile_kb_menu.png` | 390x844@2x | light | 2026-12-27 |  |
| `composer_mobile_light.png` | 390x844@2x | light | 2026-12-27 |  |
| `composer_mobile_model_menu.png` | 390x844@2x | light | 2026-12-27 |  |
| `composer_model_empty_light.png` | 1440x900@2x | light | 2026-12-27 |  |
| `composer_model_menu_light.png` | 1440x900@2x | light | 2026-12-27 |  |

## icon_states（5 条）

| 文件 | 视口 | 主题 | 采集日 | 备注 |
|---|---|---|---|---|
| `actions_desktop_dark.png` | 1280x900@2x | dark | 2026-12-27 |  |
| `actions_desktop_light.png` | 1280x900@2x | light | 2026-12-27 |  |
| `actions_desktop_light_hover.png` | 1280x900@2x | light | 2026-12-27 |  |
| `actions_desktop_light_pressed.png` | 1280x900@2x | light | 2026-12-27 |  |
| `actions_mobile_light.png` | 390x844@2x | light | 2026-12-27 |  |

## nav_toggle（4 条）

| 文件 | 视口 | 主题 | 采集日 | 备注 |
|---|---|---|---|---|
| `desktop_collapsed_light.png` | 1440x900@2x | light | 2026-12-28 |  |
| `desktop_expanded_light.png` | 1440x900@2x | light | 2026-12-28 |  |
| `mobile_compact_light.png` | 390x844@2x | light | 2026-12-28 | 裁剪样张 780x240 |
| `mobile_drawer_open_light.png` | 390x844@2x | light | 2026-12-28 |  |

## copy_noise（5 条）

| 文件 | 视口 | 主题 | 采集日 | 备注 |
|---|---|---|---|---|
| `chat_home_light.png` | 1280x800@2x | light | 2026-12-27 |  |
| `knowledge_detail_light.png` | 1280x900@2x | light | 2026-12-27 |  |
| `models_list_light.png` | 1280x800@2x | light | 2026-12-27 |  |
| `register_light.png` | 1280x900@2x | light | 2026-12-27 |  |
| `workspace_todo_drawer_light.png` | 1440x900@2x | light | 2026-12-27 |  |

## components（10 条）

| 文件 | 视口 | 主题 | 采集日 | 备注 |
|---|---|---|---|---|
| `button_states.png` | 1440x900@2x | light | 2026-12-28 |  |
| `button_variants.png` | 1440x900@2x | light | 2026-12-28 |  |
| `card_states.png` | 1440x900@2x | light | 2026-12-28 |  |
| `dark_theme_panel.png` | 1440x900@2x | dark | 2026-12-28 |  |
| `icon_button_states.png` | 1440x900@2x | light | 2026-12-28 |  |
| `input_families.png` | 1440x900@2x | light | 2026-12-28 |  |
| `input_states.png` | 1440x900@2x | light | 2026-12-28 |  |
| `list_item_states.png` | 1440x900@2x | light | 2026-12-28 |  |
| `modal_shell_states.png` | 1440x900@2x | light | 2026-12-28 |  |
| `table_row_states.png` | 1440x900@2x | light | 2026-12-28 |  |

