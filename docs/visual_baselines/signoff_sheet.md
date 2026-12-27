# 视觉基线人类签署清单

> 用途：把 95 条 automated 签署的基线升级为 human 签署。逐组确认「这一组截图仍然代表当前实现」即可；
> 发现某条已过期时，指出文件名，按 `docs/ui_system_spec.md` 的口径重采并作废旧条目。

共 95 条、11 组。**2026-12-27 已由产品负责人全部确认并签署为 `signature_kind: human`**（95/95）。

| 组 | 条数 | 覆盖内容 |
|---|---|---|
| `feedback_ui` | 14 | 错误/成功/加载/空态的反馈形态 |
| `typography` | 16 | 字号标尺与文字层级在各页面的实际呈现 |
| `external_standards` | 11 | 按外部体系判据对齐后的表单、表格、对话框形态 |
| `token_scale` | 8 | 间距/圆角/断点档位落地效果 |
| `layout_breakpoints` | 6 | 1440 / 1024 / 768 / 390 断点布局 |
| `floating_overlay` | 6 | 弹窗、浮层、下拉的几何与层级 |
| `state_expression` | 9 | 交互状态表达（悬停、禁用、阻断原因、折叠等） |
| `composer_attachments` | 11 | 输入区与附件回显（含移动端） |
| `icon_states` | 5 | 图标按钮静/悬停/按下/深色四态 |
| `nav_toggle` | 4 | 导航折叠开关两态与移动抽屉 |
| `copy_noise` | 5 | 常驻说明文案清理后的页面 |

## feedback_ui（14 条）

覆盖：错误/成功/加载/空态的反馈形态

| 文件 | 视口 | 主题 | 采集日 |
|---|---|---|---|
| `audit_export_failed_desktop_light.png` | 1440x900@2x | light | 2026-12-26 |
| `legal_desktop_dark.png` | 1440x900@2x | dark | 2026-12-26 |
| `login_desktop_dark.png` | 1440x900@2x | dark | 2026-12-26 |
| `logout_toast_desktop_light.png` | 1440x900@2x | light | 2026-12-26 |
| `settings_export_failed_desktop_light.png` | 1440x900@2x | light | 2026-12-26 |
| `settings_export_retry_desktop_light.png` | 1440x900@2x | light | 2026-12-26 |
| `settings_theme_from_account_desktop_dark.png` | 1440x900@2x | dark | 2026-12-26 |
| `toast_error_desktop_light.png` | 1440x900@2x | light | 2026-12-26 |
| `toast_esc_desktop_light.png` | 1440x900@2x | light | 2026-12-26 |
| `toast_mobile_light.png` | 390x844@2x | light | 2026-12-26 |
| `toast_stack_desktop_light.png` | 1440x900@2x | light | 2026-12-26 |
| `toast_success_desktop_dark.png` | 1440x900@2x | dark | 2026-12-26 |
| `toast_success_desktop_light.png` | 1440x900@2x | light | 2026-12-26 |
| `usage_export_failed_desktop_dark.png` | 1440x900@2x | dark | 2026-12-26 |

## typography（16 条）

覆盖：字号标尺与文字层级在各页面的实际呈现

| 文件 | 视口 | 主题 | 采集日 |
|---|---|---|---|
| `chat_desktop_dark.png` | 1440x900@2x | dark | 2026-12-25 |
| `chat_desktop_light.png` | 1440x900@2x | light | 2026-12-25 |
| `chat_mobile_light.png` | 390x844@2x | light | 2026-12-25 |
| `chat_thread_desktop_light.png` | 1440x900@2x | light | 2026-12-25 |
| `legal_desktop_light.png` | 1440x900@2x | light | 2026-12-25 |
| `login_desktop_light.png` | 1440x900@2x | light | 2026-12-25 |
| `login_mobile_light.png` | 390x844@2x | light | 2026-12-25 |
| `pending_desktop_dark.png` | 1440x900@2x | dark | 2026-12-25 |
| `pending_desktop_light.png` | 1440x900@2x | light | 2026-12-25 |
| `pending_mobile_light.png` | 390x844@2x | light | 2026-12-25 |
| `settings_desktop_light.png` | 1440x900@2x | light | 2026-12-25 |
| `type_spec_desktop_dark.png` | 1440x900@2x | dark | 2026-12-25 |
| `type_spec_desktop_light.png` | 1440x900@2x | light | 2026-12-25 |
| `usage_desktop_light.png` | 1440x900@2x | light | 2026-12-25 |
| `workspace_desktop_dark.png` | 1440x900@2x | dark | 2026-12-25 |
| `workspace_desktop_light.png` | 1440x900@2x | light | 2026-12-25 |

## external_standards（11 条）

覆盖：按外部体系判据对齐后的表单、表格、对话框形态

| 文件 | 视口 | 主题 | 采集日 |
|---|---|---|---|
| `audit_table_desktop_dark.png` | 1440x900@2x | dark | 2026-12-26 |
| `audit_table_desktop_dark_keyboard_focus.png` | 1440x900@2x | dark | 2026-12-26 |
| `audit_table_desktop_light.png` | 1440x900@2x | light | 2026-12-26 |
| `audit_table_desktop_light_keyboard_focus.png` | 1440x900@2x | light | 2026-12-26 |
| `kb_table_desktop_dark.png` | 1440x900@2x | dark | 2026-12-26 |
| `kb_table_desktop_dark_keyboard_focus.png` | 1440x900@2x | dark | 2026-12-26 |
| `kb_table_desktop_light.png` | 1440x900@2x | light | 2026-12-26 |
| `kb_table_desktop_light_keyboard_focus.png` | 1440x900@2x | light | 2026-12-26 |
| `kb_table_mobile_light.png` | 390x844@2x | light | 2026-12-26 |
| `kb_table_mobile_light_keyboard_focus.png` | 390x844@2x | light | 2026-12-26 |
| `models_table_desktop_light.png` | 1440x900@2x | light | 2026-12-26 |

## token_scale（8 条）

覆盖：间距/圆角/断点档位落地效果

| 文件 | 视口 | 主题 | 采集日 |
|---|---|---|---|
| `login_error_desktop_dark.png` | 1440x900@2x | dark | 2026-12-25 |
| `login_error_desktop_light.png` | 1440x900@2x | light | 2026-12-25 |
| `login_mobile_dark.png` | 390x844@2x | dark | 2026-12-26 |
| `models_desktop_dark.png` | 1440x900@2x | dark | 2026-12-26 |
| `models_desktop_light.png` | 1440x900@2x | light | 2026-12-26 |
| `pending_deletion_desktop_dark.png` | 1440x900@2x | dark | 2026-12-25 |
| `pending_deletion_desktop_light.png` | 1440x900@2x | light | 2026-12-25 |
| `register_desktop_dark.png` | 1440x900@2x | dark | 2026-12-25 |

## layout_breakpoints（6 条）

覆盖：1440 / 1024 / 768 / 390 断点布局

| 文件 | 视口 | 主题 | 采集日 |
|---|---|---|---|
| `agents_1024.png` | 1024x768@2x | light | 2026-12-26 |
| `agents_768.png` | 768x1024@2x | light | 2026-12-26 |
| `login_375.png` | 375x812@2x | light | 2026-12-26 |
| `models_1024.png` | 1024x768@2x | light | 2026-12-26 |
| `models_768.png` | 768x1024@2x | light | 2026-12-26 |
| `workspace_1280.png` | 1280x800@2x | light | 2026-12-26 |

## floating_overlay（6 条）

覆盖：弹窗、浮层、下拉的几何与层级

| 文件 | 视口 | 主题 | 采集日 |
|---|---|---|---|
| `sidebar_last_item_menu.png` | 1280x800@2x | light | 2026-12-25 |
| `sidebar_last_item_menu_flip.png` | 1280x560@2x | light | 2026-12-25 |
| `sidebar_user_menu.png` | 1280x800@2x | light | 2026-12-25 |
| `sidebar_user_menu_flip.png` | 1280x560@2x | dark | 2026-12-25 |
| `workspace_artifact_more_menu.png` | 1280x800@2x | light | 2026-12-25 |
| `workspace_move_menu.png` | 1280x800@2x | light | 2026-12-25 |

## state_expression（9 条）

覆盖：交互状态表达（悬停、禁用、阻断原因、折叠等）

| 文件 | 视口 | 主题 | 采集日 |
|---|---|---|---|
| `audit_skeleton.png` | 1280x800@2x | dark | 2026-12-26 |
| `chat_send_blocked_reason.png` | 1280x800@2x | light | 2026-12-26 |
| `knowledge_skeleton.png` | 1280x800@2x | light | 2026-12-26 |
| `legal_brand_light.png` | 1280x800@2x | light | 2026-12-26 |
| `login_brand_dark.png` | 390x844@2x | dark | 2026-12-26 |
| `login_brand_light.png` | 1280x800@2x | light | 2026-12-26 |
| `long_list_conversations.png` | 1280x800@2x | light | 2026-12-26 |
| `models_disabled_reason.png` | 1280x900@2x | light | 2026-12-26 |
| `sidebar_collapsed_glyph.png` | 1280x800@2x | light | 2026-12-26 |

## composer_attachments（11 条）

覆盖：输入区与附件回显（含移动端）

| 文件 | 视口 | 主题 | 采集日 |
|---|---|---|---|
| `composer_attach_menu_light.png` | 1440x900@2x | light | 2026-12-26 |
| `composer_attachments_light.png` | 1440x960@2x | light | 2026-12-26 |
| `composer_default_light.png` | 1440x900@2x | light | 2026-12-26 |
| `composer_kb_empty_light.png` | 1440x900@2x | light | 2026-12-26 |
| `composer_kb_picker_dark.png` | 1440x960@2x | dark | 2026-12-26 |
| `composer_kb_picker_light.png` | 1440x960@2x | light | 2026-12-26 |
| `composer_mobile_kb_menu.png` | 390x844@2x | light | 2026-12-26 |
| `composer_mobile_light.png` | 390x844@2x | light | 2026-12-26 |
| `composer_mobile_model_menu.png` | 390x844@2x | light | 2026-12-26 |
| `composer_model_empty_light.png` | 1440x900@2x | light | 2026-12-26 |
| `composer_model_menu_light.png` | 1440x900@2x | light | 2026-12-26 |

## icon_states（5 条）

覆盖：图标按钮静/悬停/按下/深色四态

| 文件 | 视口 | 主题 | 采集日 |
|---|---|---|---|
| `actions_desktop_dark.png` | 1440x900@2x | dark | 2026-12-26 |
| `actions_desktop_light.png` | 1440x900@2x | light | 2026-12-26 |
| `actions_desktop_light_hover.png` | 1440x900@2x | light | 2026-12-26 |
| `actions_desktop_light_pressed.png` | 1440x900@2x | light | 2026-12-26 |
| `actions_mobile_light.png` | 390x844@2x | light | 2026-12-26 |

## nav_toggle（4 条）

覆盖：导航折叠开关两态与移动抽屉

| 文件 | 视口 | 主题 | 采集日 |
|---|---|---|---|
| `desktop_collapsed_light.png` | 1440x900@2x | light | 2026-12-26 |
| `desktop_expanded_light.png` | 1440x900@2x | light | 2026-12-26 |
| `mobile_compact_light.png` | 390x844@2x | light | 2026-12-26 |
| `mobile_drawer_open_light.png` | 390x844@2x | light | 2026-12-26 |

## copy_noise（5 条）

覆盖：常驻说明文案清理后的页面

| 文件 | 视口 | 主题 | 采集日 |
|---|---|---|---|
| `chat_home_light.png` | 1280x800@2x | light | 2026-12-26 |
| `knowledge_detail_light.png` | 1280x900@2x | light | 2026-12-26 |
| `models_list_light.png` | 1280x800@2x | light | 2026-12-26 |
| `register_light.png` | 1280x900@2x | light | 2026-12-26 |
| `workspace_todo_drawer_light.png` | 1440x900@2x | light | 2026-12-26 |

## 签署方式

1. 逐组核对上表；手机上主要看每组代表图（组内同名不同断点的图差异只在宽度）。
2. 确认无误后回复「全部确认」或「X 组确认」，执行（按组或全部）：

```bash
node scripts/sign_visual_baseline.mjs --as "<签署人>" --scopes typography,feedback_ui
node scripts/sign_visual_baseline.mjs --as "<签署人>"          # 不指定范围 = 全部待签署条目
```

3. 脚本把对应组的 `status` 改为 `signed`、`signature_kind` 改为 `human`，写入签署人与日期，并同步清单顶层的 `signed_at` / `signed_by`；`visual_baseline_guard` 会校验签署字段完整。重新采集导致 sha256 变化时，该条会退回待签。
