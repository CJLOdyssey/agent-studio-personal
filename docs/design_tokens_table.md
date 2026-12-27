# 设计令牌表（自动生成）

> 由 `scripts/generate_tokens.mjs` 从 `docs/design_tokens.json` 生成，请勿手改。版本：3.3.0
> 消费方式：组件样式只用 `--as-*` 变量，JS 侧用 `apps/web/src/styles/tokens.gen.ts` 的 `TOKEN_CSS_VARS`。

### 调色板（primitive）

| 令牌 | 类型 | 值 |
| --- | --- | --- |
| `palette.blue.50` | color | `#eaf1ff` |
| `palette.blue.100` | color | `#b3ccff` |
| `palette.blue.200` | color | `#9cbbff` |
| `palette.blue.300` | color | `#8bb0fd` |
| `palette.blue.400` | color | `#7da4ff` |
| `palette.blue.500` | color | `#4a82ff` |
| `palette.blue.600` | color | `#2463eb` |
| `palette.blue.700` | color | `#2156d0` |
| `palette.blue.800` | color | `#1c4abd` |
| `palette.blue.900` | color | `#173ea6` |
| `palette.blue.950` | color | `#123287` |
| `palette.blue.1000` | color | `#0d2768` |
| `palette.green.50` | color | `#e8f8ef` |
| `palette.green.100` | color | `#ccf1de` |
| `palette.green.200` | color | `#aeeccf` |
| `palette.green.300` | color | `#8fe9c1` |
| `palette.green.400` | color | `#71eab9` |
| `palette.green.500` | color | `#5fe3af` |
| `palette.green.600` | color | `#4ddba6` |
| `palette.green.700` | color | `#34d399` |
| `palette.green.800` | color | `#21c386` |
| `palette.green.900` | color | `#16ac71` |
| `palette.green.950` | color | `#0d925c` |
| `palette.green.1000` | color | `#067647` |
| `palette.amber.50` | color | `#fffbee` |
| `palette.amber.100` | color | `#fef3e4` |
| `palette.amber.200` | color | `#ffeacc` |
| `palette.amber.300` | color | `#ffe2b4` |
| `palette.amber.400` | color | `#feda9c` |
| `palette.amber.500` | color | `#fed384` |
| `palette.amber.600` | color | `#fdc754` |
| `palette.amber.700` | color | `#fbbf24` |
| `palette.amber.800` | color | `#f59e0b` |
| `palette.amber.900` | color | `#d5750a` |
| `palette.amber.950` | color | `#b45309` |
| `palette.amber.1000` | color | `#92400e` |
| `palette.red.50` | color | `#fef3f2` |
| `palette.red.100` | color | `#fdd8d6` |
| `palette.red.200` | color | `#fcbbb8` |
| `palette.red.300` | color | `#ffa2a0` |
| `palette.red.400` | color | `#ff7a7a` |
| `palette.red.500` | color | `#ff5f5f` |
| `palette.red.600` | color | `#ff4444` |
| `palette.red.700` | color | `#f2352d` |
| `palette.red.800` | color | `#e72d23` |
| `palette.red.900` | color | `#d92d20` |
| `palette.red.950` | color | `#c81e1e` |
| `palette.red.1000` | color | `#b42318` |
| `palette.purple.50` | color | `#f2ecff` |
| `palette.purple.100` | color | `#e6dbff` |
| `palette.purple.200` | color | `#dac9ff` |
| `palette.purple.300` | color | `#cfb7ff` |
| `palette.purple.400` | color | `#c3a6ff` |
| `palette.purple.500` | color | `#b796ff` |
| `palette.purple.600` | color | `#ac87ff` |
| `palette.purple.700` | color | `#9368ff` |
| `palette.purple.800` | color | `#875af5` |
| `palette.purple.900` | color | `#7c4fe8` |
| `palette.purple.950` | color | `#7247d8` |
| `palette.purple.1000` | color | `#6941c6` |
| `palette.neutral.50` | color | `#ffffff` |
| `palette.neutral.100` | color | `#f7f9fc` |
| `palette.neutral.200` | color | `#f2f2f4` |
| `palette.neutral.300` | color | `#e5e6eb` |
| `palette.neutral.400` | color | `#d0d5dd` |
| `palette.neutral.500` | color | `#a8b0bd` |
| `palette.neutral.600` | color | `#7c8494` |
| `palette.neutral.700` | color | `#2b2e35` |
| `palette.neutral.800` | color | `#24262c` |
| `palette.neutral.900` | color | `#1e2126` |
| `palette.neutral.950` | color | `#1b1c20` |
| `palette.neutral.1000` | color | `#141518` |
| `palette.slate.50` | color | `#ffffff` |
| `palette.slate.100` | color | `#f4f5f8` |
| `palette.slate.200` | color | `#c9cdd4` |
| `palette.slate.300` | color | `#b5bdca` |
| `palette.slate.400` | color | `#a4abb5` |
| `palette.slate.500` | color | `#98a0ae` |
| `palette.slate.600` | color | `#6b7280` |
| `palette.slate.700` | color | `#5b6676` |
| `palette.slate.800` | color | `#535e6c` |
| `palette.slate.900` | color | `#48525f` |
| `palette.slate.950` | color | `#333a44` |
| `palette.slate.1000` | color | `#1f2329` |

### 语义色 · 亮色

| 令牌 | 类型 | 值 |
| --- | --- | --- |
| `color.light.surface` | color | `#ffffff` |
| `color.light.surface_sidebar` | color | `#ffffff` |
| `color.light.surface_raised` | color | `#f7f9fc` |
| `color.light.surface_overlay` | color | `#ffffff` |
| `color.light.surface_elevated` | color | `#ffffff` |
| `color.light.surface_hover` | color | `#f2f2f4` |
| `color.light.surface_pressed` | color | `#e5e6eb` |
| `color.light.surface_card` | color | `#ffffff` |
| `color.light.surface_inverse` | color | `#1e2126` |
| `color.light.text_primary` | color | `#1f2329` |
| `color.light.text_secondary` | color | `#48525f` |
| `color.light.text_muted` | color | `#535e6c` |
| `color.light.text_disabled` | color | `#b5bdca` |
| `color.light.text_placeholder` | color | `#5b6676` |
| `color.light.text_on_accent` | color | `#ffffff` |
| `color.light.text_inverse` | color | `#ffffff` |
| `color.light.icon_default` | color | `#48525f` |
| `color.light.icon_muted` | color | `#535e6c` |
| `color.light.icon_on_accent` | color | `#ffffff` |
| `color.light.icon_disabled` | color | `#b5bdca` |
| `color.light.border` | color | `#e5e6eb` |
| `color.light.border_subtle` | color | `#f2f2f4` |
| `color.light.border_strong` | color | `#d0d5dd` |
| `color.light.accent` | color | `#2156d0` |
| `color.light.accent_border` | color | `rgba(33, 86, 208, 0.22)` |
| `color.light.accent_hover` | color | `#173ea6` |
| `color.light.accent_pressed` | color | `#0d2768` |
| `color.light.accent_soft` | color | `rgba(33, 86, 208, 0.1)` |
| `color.light.success` | color | `#34d399` |
| `color.light.success_text` | color | `#067647` |
| `color.light.success_border` | color | `rgba(52, 211, 153, 0.34)` |
| `color.light.success_soft` | color | `#e8f8ef` |
| `color.light.danger` | color | `#ff4444` |
| `color.light.danger_text` | color | `#c81e1e` |
| `color.light.danger_border` | color | `rgba(255, 68, 68, 0.28)` |
| `color.light.danger_soft` | color | `#fef3f2` |
| `color.light.warning` | color | `#f59e0b` |
| `color.light.warning_text` | color | `#92400e` |
| `color.light.warning_border` | color | `rgba(245, 158, 11, 0.36)` |
| `color.light.warning_soft` | color | `#fffbee` |
| `color.light.accent_solid` | color | `#2156d0` |
| `color.light.accent_solid_hover` | color | `#173ea6` |
| `color.light.accent_solid_pressed` | color | `#0d2768` |
| `color.light.danger_solid` | color | `#d92d20` |
| `color.light.success_solid` | color | `#067647` |
| `color.light.warning_solid` | color | `#b45309` |
| `color.light.danger_solid_hover` | color | `#b42318` |
| `color.light.tone_blue_soft` | color | `#eaf1ff` |
| `color.light.tone_blue_text` | color | `#2463eb` |
| `color.light.tone_green_soft` | color | `#e8f8ef` |
| `color.light.tone_green_text` | color | `#067647` |
| `color.light.tone_amber_soft` | color | `#fef3e4` |
| `color.light.tone_amber_text` | color | `#b45309` |
| `color.light.tone_purple_soft` | color | `#f2ecff` |
| `color.light.tone_purple_text` | color | `#6941c6` |
| `color.light.overlay_scrim` | color | `rgba(16, 24, 40, 0.42)` |

### 语义色 · 暗色

| 令牌 | 类型 | 值 |
| --- | --- | --- |
| `color.dark.surface` | color | `#141518` |
| `color.dark.surface_sidebar` | color | `#141518` |
| `color.dark.surface_raised` | color | `#1e2126` |
| `color.dark.surface_overlay` | color | `#1e2126` |
| `color.dark.surface_elevated` | color | `#1e2126` |
| `color.dark.surface_hover` | color | `#24262c` |
| `color.dark.surface_pressed` | color | `#2b2e35` |
| `color.dark.surface_card` | color | `#1b1c20` |
| `color.dark.surface_inverse` | color | `#f7f9fc` |
| `color.dark.text_primary` | color | `#f4f5f8` |
| `color.dark.text_secondary` | color | `#c9cdd4` |
| `color.dark.text_muted` | color | `#b5bdca` |
| `color.dark.text_disabled` | color | `#6b7280` |
| `color.dark.text_placeholder` | color | `#98a0ae` |
| `color.dark.text_on_accent` | color | `#ffffff` |
| `color.dark.text_inverse` | color | `#141518` |
| `color.dark.icon_default` | color | `#c9cdd4` |
| `color.dark.icon_muted` | color | `#a4abb5` |
| `color.dark.icon_on_accent` | color | `#ffffff` |
| `color.dark.icon_disabled` | color | `#6b7280` |
| `color.dark.border` | color | `rgba(255, 255, 255, 0.1)` |
| `color.dark.border_subtle` | color | `rgba(255, 255, 255, 0.06)` |
| `color.dark.border_strong` | color | `rgba(255, 255, 255, 0.16)` |
| `color.dark.accent` | color | `#7da4ff` |
| `color.dark.accent_border` | color | `rgba(125, 164, 255, 0.32)` |
| `color.dark.accent_hover` | color | `#9cbbff` |
| `color.dark.accent_pressed` | color | `#b3ccff` |
| `color.dark.accent_soft` | color | `rgba(125, 164, 255, 0.16)` |
| `color.dark.success` | color | `#34d399` |
| `color.dark.success_text` | color | `#71eab9` |
| `color.dark.success_border` | color | `rgba(77, 219, 166, 0.38)` |
| `color.dark.success_soft` | color | `rgba(52, 211, 153, 0.14)` |
| `color.dark.danger` | color | `#ff4444` |
| `color.dark.danger_text` | color | `#ffa2a0` |
| `color.dark.danger_border` | color | `rgba(255, 122, 122, 0.34)` |
| `color.dark.danger_soft` | color | `rgba(255, 68, 68, 0.14)` |
| `color.dark.warning` | color | `#f59e0b` |
| `color.dark.warning_text` | color | `#fbbf24` |
| `color.dark.warning_border` | color | `rgba(251, 191, 36, 0.40)` |
| `color.dark.warning_soft` | color | `rgba(245, 158, 11, 0.14)` |
| `color.dark.accent_solid` | color | `#2156d0` |
| `color.dark.accent_solid_hover` | color | `#1c4abd` |
| `color.dark.accent_solid_pressed` | color | `#123287` |
| `color.dark.danger_solid` | color | `#d92d20` |
| `color.dark.success_solid` | color | `#16ac71` |
| `color.dark.warning_solid` | color | `#f59e0b` |
| `color.dark.danger_solid_hover` | color | `#b42318` |
| `color.dark.tone_blue_soft` | color | `rgba(74, 130, 255, 0.18)` |
| `color.dark.tone_blue_text` | color | `#9cbbff` |
| `color.dark.tone_green_soft` | color | `rgba(52, 211, 153, 0.16)` |
| `color.dark.tone_green_text` | color | `#71eab9` |
| `color.dark.tone_amber_soft` | color | `rgba(245, 158, 11, 0.16)` |
| `color.dark.tone_amber_text` | color | `#fbbf24` |
| `color.dark.tone_purple_soft` | color | `rgba(147, 104, 255, 0.18)` |
| `color.dark.tone_purple_text` | color | `#cfb7ff` |
| `color.dark.overlay_scrim` | color | `rgba(0, 0, 0, 0.60)` |

### 排版

| 令牌 | 类型 | 值 |
| --- | --- | --- |
| `typography.font_family_sans` | fontFamily | `-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', sans-serif` |
| `typography.font_family_mono` | fontFamily | `ui-monospace, SFMono-Regular, Menlo, Consolas, monospace` |
| `typography.font_size.sm` | dimension | `12px` |
| `typography.font_size.base` | dimension | `14px` |
| `typography.font_size.lg` | dimension | `16px` |
| `typography.font_size.xl` | dimension | `18px` |
| `typography.font_size.2xl` | dimension | `20px` |
| `typography.font_size.3xl` | dimension | `24px` |
| `typography.font_size.4xl` | dimension | `28px` |
| `typography.line_height.tight` | number | `1.25` |
| `typography.line_height.snug` | number | `1.4` |
| `typography.line_height.normal` | number | `1.6` |
| `typography.line_height.relaxed` | number | `1.75` |
| `typography.font_weight.regular` | fontWeight | `400` |
| `typography.font_weight.medium` | fontWeight | `500` |
| `typography.font_weight.semibold` | fontWeight | `600` |
| `typography.font_weight.bold` | fontWeight | `700` |
| `typography.letter_spacing.normal` | string | `0` |
| `typography.letter_spacing.wide` | string | `0.02em` |

### 间距

| 令牌 | 类型 | 值 |
| --- | --- | --- |
| `spacing.2` | dimension | `2px` |
| `spacing.4` | dimension | `4px` |
| `spacing.6` | dimension | `6px` |
| `spacing.8` | dimension | `8px` |
| `spacing.12` | dimension | `12px` |
| `spacing.16` | dimension | `16px` |
| `spacing.20` | dimension | `20px` |
| `spacing.24` | dimension | `24px` |
| `spacing.28` | dimension | `28px` |
| `spacing.32` | dimension | `32px` |
| `spacing.36` | dimension | `36px` |
| `spacing.40` | dimension | `40px` |
| `spacing.48` | dimension | `48px` |
| `spacing.56` | dimension | `56px` |
| `spacing.64` | dimension | `64px` |
| `spacing.hairline` | dimension | `1px` |

### 图标

| 令牌 | 类型 | 值 |
| --- | --- | --- |
| `icon.size.xs` | dimension | `12px` |
| `icon.size.sm` | dimension | `14px` |
| `icon.size.md` | dimension | `16px` |
| `icon.size.lg` | dimension | `20px` |
| `icon.size.xl` | dimension | `24px` |
| `icon.stroke_width` | number | `1.8` |

### 圆角

| 令牌 | 类型 | 值 |
| --- | --- | --- |
| `radius.xs` | dimension | `4px` |
| `radius.sm` | dimension | `8px` |
| `radius.md` | dimension | `10px` |
| `radius.lg` | dimension | `12px` |
| `radius.xl` | dimension | `16px` |
| `radius.2xl` | dimension | `20px` |
| `radius.full` | dimension | `9999px` |

### 阴影

| 令牌 | 类型 | 值 |
| --- | --- | --- |
| `shadow.sm` | string | `0 1px 2px rgba(16, 24, 40, 0.06)` |
| `shadow.md` | string | `0 4px 12px rgba(16, 24, 40, 0.10)` |
| `shadow.lg` | string | `0 8px 24px rgba(0, 0, 0, 0.14)` |
| `shadow.xl` | string | `0 20px 48px rgba(0, 0, 0, 0.20)` |
| `shadow.dark_lg` | string | `0 8px 24px rgba(0, 0, 0, 0.45)` |
| `shadow.sheet` | string | `0 -12px 32px rgba(15, 23, 42, 0.18)` |
| `shadow.dark_sheet` | string | `0 -12px 32px rgba(0, 0, 0, 0.5)` |

### 动效

| 令牌 | 类型 | 值 |
| --- | --- | --- |
| `motion.duration.fast` | duration | `120ms` |
| `motion.duration.base` | duration | `180ms` |
| `motion.duration.slow` | duration | `260ms` |
| `motion.easing.standard` | cubicBezier | `cubic-bezier(0.2, 0, 0, 1)` |
| `motion.easing.decelerate` | cubicBezier | `cubic-bezier(0, 0, 0, 1)` |
| `motion.reduced_motion` | string | `prefers-reduced-motion: reduce 时所有非必要动画时长设为 0.01ms` |

### 布局

| 令牌 | 类型 | 值 |
| --- | --- | --- |
| `layout.sidebar_width` | string | `clamp(280px, 18vw, 320px)` |
| `layout.sidebar_width_collapsed` | string | `64px` |
| `layout.topbar_height` | string | `56px` |
| `layout.content_max_width` | string | `1280px` |
| `layout.reading_max_width` | string | `760px` |
| `layout.input_radius` | string | `16px` |
| `layout.fluid.auth_hero_top` | string | `clamp(68px, 22vh, 210px)` |
| `layout.fluid.auth_form_top` | string | `clamp(44px, 8vh, 96px)` |
| `layout.tap_expand.sm` | dimension | `6px` |
| `layout.tap_expand.md` | dimension | `10px` |
| `layout.control_height.sm` | dimension | `28px` |
| `layout.control_height.md` | dimension | `32px` |
| `layout.control_height.lg` | dimension | `36px` |
| `layout.control_height.xl` | dimension | `40px` |
| `layout.breakpoints.sm` | dimension | `480px` |
| `layout.breakpoints.md` | dimension | `768px` |
| `layout.breakpoints.lg` | dimension | `1024px` |
| `layout.breakpoints.xl` | dimension | `1280px` |
| `layout.container.sm` | dimension | `440px` |
| `layout.container.md` | dimension | `727px` |
| `layout.container.lg` | dimension | `800px` |
| `layout.z_index.base` | number | `0` |
| `layout.z_index.sticky` | number | `100` |
| `layout.z_index.sidebar_drawer` | number | `300` |
| `layout.z_index.dropdown` | number | `500` |
| `layout.z_index.modal_backdrop` | number | `800` |
| `layout.z_index.modal` | number | `900` |
| `layout.z_index.popover` | number | `950` |
| `layout.z_index.toast` | number | `1000` |

### 焦点

| 令牌 | 类型 | 值 |
| --- | --- | --- |
| `focus.ring` | string | `0 0 0 2px var(--as-color-surface), 0 0 0 4px var(--as-focus-color)` |
| `focus.ring_dark` | string | `0 0 0 2px var(--as-color-surface), 0 0 0 4px var(--as-focus-color)` |
| `focus.offset` | string | `2px` |
| `focus.color` | color | `#2156d0` |
| `focus.color_dark` | color | `#4a82ff` |
